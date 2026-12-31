import { berlinDate, berlinDayStart, type Clock } from '../clock';
import type { PendingKind, RegisterPerson, Store } from '../store/types';
import type { LinearClient, UserTeams } from './types';

/** How long the teams of one Linear user are trusted without asking Linear again. */
export const OFFICER_TEAMS_TTL_MS = 10 * 60 * 1000;

/** Confirmed Linear changes one officer may make per Berlin day. */
export const OFFICER_DAILY_CHANGES = 20;

/** The card kinds an officer may propose and run: the Linear changes, never an archive, poll, Notion or register card. */
export const OFFICER_CHANGE_KINDS: readonly PendingKind[] = ['set_due_date', 'set_state', 'assign', 'update_issue', 'update_issues', 'linear_batch', 'add_comment', 'create_issue'];

/** Officer Linear writes, done or unconfirmed, whose audit row failed to write, counted in this process per store, user and Berlin day. */
const unloggedSuccesses = new WeakMap<Store, Map<string, number>>();

function unloggedKey(clock: Clock, telegramUserId: number): string {
  return `${telegramUserId}:${berlinDate(clock())}`;
}

/** Counts one officer Linear write that landed, or may have, although its audit row could not be stored. */
export function recordUnloggedOfficerChange(store: Store, clock: Clock, telegramUserId: number): void {
  let byKey = unloggedSuccesses.get(store);
  if (byKey === undefined) {
    byKey = new Map();
    unloggedSuccesses.set(store, byKey);
  }
  const key = unloggedKey(clock, telegramUserId);
  byKey.set(key, (byKey.get(key) ?? 0) + 1);
}

/** Officer Linear writes of today whose audit row could not be stored, so the cap still counts them. */
export function unloggedOfficerSuccesses(store: Store, clock: Clock, telegramUserId: number): number {
  return unloggedSuccesses.get(store)?.get(unloggedKey(clock, telegramUserId)) ?? 0;
}

/** Options for counting an officer's Linear changes today against the daily cap. */
export interface OfficerChangesOptions {
  /** The pending action being checked, its own running row left out. */
  excludeId?: string;
  /** Whether other running rows count. Defaults to true; the check inside the officer lock sets false. */
  countRunning?: boolean;
}

/**
 * The officer's Linear changes counted against the daily cap: done or
 * unconfirmed today (Berlin day), including unlogged in-process ones, plus still running
 * rows unless `countRunning` is false, except the action `excludeId`.
 */
export async function officerChangesToday(
  store: Store,
  clock: Clock,
  telegramUserId: number,
  options: OfficerChangesOptions = {},
): Promise<number> {
  const logged = await store.countChanges({
    telegramUserId,
    since: berlinDayStart(berlinDate(clock())),
    kinds: OFFICER_CHANGE_KINDS,
    ...(options.excludeId === undefined ? {} : { excludeId: options.excludeId }),
    ...(options.countRunning === undefined ? {} : { countRunning: options.countRunning }),
  });
  return logged + unloggedOfficerSuccesses(store, clock, telegramUserId);
}

/** An officer as Linear knows them: the register name, the Linear user and the teams they are a member of. */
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
    const user = await this.options.linear.findUserByEmail(email);
    return user === null ? null : this.scopeOf(name, user.id, options);
  }

  private async scopeOf(name: string, linearId: string, options: { fresh?: boolean }): Promise<OfficerScope | null> {
    const teams = await this.teamsOf(linearId, options.fresh === true);
    return teams === null ? null : { name, userId: teams.user.id, email: teams.user.email, teamIds: new Set(teams.teamIds) };
  }

  private async teamsOf(linearId: string, fresh: boolean): Promise<UserTeams | null> {
    const now = this.options.clock().getTime();
    const cached = this.cache.get(linearId);
    if (!fresh && cached && now - cached.at < OFFICER_TEAMS_TTL_MS) return cached.teams;
    const teams = await this.options.linear.userTeams(linearId);
    // Only a found user is cached: a user Linear does not know now is asked again next time.
    if (teams === null) this.cache.delete(linearId);
    else this.cache.set(linearId, { at: now, teams });
    return teams;
  }
}
