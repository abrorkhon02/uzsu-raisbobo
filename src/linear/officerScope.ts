import type { Clock } from '../clock';
import type { PendingKind, RegisterPerson, Store } from '../store/types';
import type { LinearClient, UserTeams } from './types';
import { emailId } from './workspaces';

/** How long the teams of one Linear user are trusted without asking Linear again. */
export const OFFICER_TEAMS_TTL_MS = 10 * 60 * 1000;

/** The card kinds an officer, and a member with a linked Linear account, may propose and run: the Linear changes, never an archive, poll, Notion or register card. */
export const OFFICER_CHANGE_KINDS: readonly PendingKind[] = ['set_due_date', 'set_state', 'assign', 'update_issue', 'update_issues', 'linear_batch', 'add_comment', 'create_issue'];

/** An officer, or a member with a linked account, as Linear knows them: the register name, the Linear user and the teams they are a member of. */
export interface OfficerScope {
  /** The name of the register entry: the name the change logs show. */
  name: string;
  /** The Linear user, as the Linear client names them. */
  userId: string;
  /** The Linear email; "me" resolves by it in every workspace. */
  email: string;
  /** The ids of the teams the officer is a member of, as the Linear client names them. */
  teamIds: ReadonlySet<string>;
  /** The tasks assigned to them count too, whatever the team. */
  ownTasks?: boolean;
  /** Cut to the teams a group chat may be shown (`TeamScope`). */
  chat?: boolean;
}

export interface OfficerScopesOptions {
  store: Store;
  linear: LinearClient;
  clock: Clock;
}

/** The Linear id of a person's own register entry; none for a Telegram id that a username alone attached. */
export function linkOf(entry: RegisterPerson | null, telegramId: number): string | null {
  return entry === null || entry.telegramId !== telegramId || entry.telegramIdByUsername ? null : entry.linearId;
}

/**
 * Resolves an officer's Linear teams: Telegram id -> register entry ->
 * `linear_id` -> the teams of that Linear user, cached per Linear user for
 * ten minutes. No register entry, no `linear_id`, or a Linear user that is
 * gone or inactive means no Linear at all for that officer.
 */
export class OfficerScopes {
  private readonly cache = new Map<string, { at: number; teams: UserTeams }>();

  constructor(private readonly options: OfficerScopesOptions) {}

  /** Whether the person's register entry carries a Linear id; makes no Linear call. */
  async linked(telegramId: number): Promise<boolean> {
    const person = await this.options.store.findRegisterPersonByContact({ telegramId });
    return linkOf(person, telegramId) !== null;
  }

  /**
   * The officer's scope, or null when they have no linked Linear user. With
   * `fresh`, Linear is asked again past the cache and the answer replaces it.
   * A failed Linear call rejects: the caller refuses, never widens.
   */
  async forTelegram(telegramId: number, options: { fresh?: boolean } = {}): Promise<OfficerScope | null> {
    const person = await this.options.store.findRegisterPersonByContact({ telegramId });
    const linearId = linkOf(person, telegramId);
    if (person === null || linearId === null) return null;
    return this.scopeOf(person.name, linearId, options);
  }

  /** The same for a person known by the address of their Linear account alone. */
  async forEmail(name: string, email: string, options: { fresh?: boolean } = {}): Promise<OfficerScope | null> {
    // Over several workspaces an account goes by its address, so the teams kept under it need no lookup first.
    const known = options.fresh !== true && this.kept(emailId(email)) !== undefined ? emailId(email) : (await this.options.linear.findUserByEmail(email))?.id;
    if (known !== undefined) return this.scopeOf(name, known, options);
    this.drop(email);
    return null;
  }

  private async scopeOf(name: string, linearId: string, options: { fresh?: boolean }): Promise<OfficerScope | null> {
    const teams = await this.teamsOf(linearId, options.fresh === true);
    return teams === null ? null : { name, userId: teams.user.id, email: teams.user.email, teamIds: new Set(teams.teamIds) };
  }

  private kept(linearId: string): UserTeams | undefined {
    const cached = this.cache.get(linearId);
    return cached !== undefined && this.options.clock().getTime() - cached.at < OFFICER_TEAMS_TTL_MS ? cached.teams : undefined;
  }

  /** Forgets what is kept of the account with this address, under whichever id. */
  private drop(email: string): void {
    for (const [id, { teams }] of this.cache) if (emailId(teams.user.email) === emailId(email)) this.cache.delete(id);
  }

  private async teamsOf(linearId: string, fresh: boolean): Promise<UserTeams | null> {
    const now = this.options.clock().getTime();
    const kept = fresh ? undefined : this.kept(linearId);
    if (kept !== undefined) return kept;
    const teams = await this.options.linear.userTeams(linearId);
    // Only a found user is cached: a user Linear does not know now is asked again next time.
    if (teams === null) {
      const gone = this.cache.get(linearId);
      if (gone !== undefined) this.drop(gone.teams.user.email);
    } else this.cache.set(linearId, { at: now, teams });
    return teams;
  }
}
