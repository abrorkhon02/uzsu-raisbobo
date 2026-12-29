import { workspaceCountry, type WorkspaceCountry } from '../linear/country';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { DepartmentsConfig, TaskGroup } from '../reminders/departments';
import { reminderDirectory } from '../reminders/directory';
import type { LinearUsers } from '../reminders/dueReads';
import type { TeamKey } from '../statusRound';
import type { Store } from '../store/types';
import { teamOf } from './files';
import type { LivePositions } from './live';
import type { HeldPositions } from './rules';
import type { Position, PositionCountry, PositionRank } from './types';

// Where somebody's tasks are shown: by their confirmed position, and by the member lists of departments.json where no
// position says. A place shows and never gives a right: who is posted about stays the access register's to say.

/** The holder of positions with the lower-case addresses their tasks may stand under in Linear. */
export interface PlacedHolder extends HeldPositions {
  emails: readonly string[];
}

const HEIGHT: Readonly<Record<PositionRank, number>> = { member: 0, officer: 1, executive: 2, leadership: 3 };

/** The positions that place somebody in this country, the highest first and among equals the newest. A member's places nobody. */
function placing({ standing }: HeldPositions, country: PositionCountry): Position[] {
  return standing
    .filter((position) => position.country === country && position.rank !== 'member')
    .sort((a, b) => HEIGHT[b.rank] - HEIGHT[a.rank] || (b.decidedAt?.getTime() ?? 0) - (a.decidedAt?.getTime() ?? 0));
}

/** The one country of a group's boards; null for boards of two or of none, whose lists stand as they are. */
export function countryOfGroup({ boards }: Pick<TaskGroup, 'boards'>): WorkspaceCountry | null {
  const countries = [...new Set(boards.map(({ workspace }) => workspaceCountry(workspace)))];
  return countries.length === 1 ? countries[0]! : null;
}

/**
 * The lists stand for somebody with no position in the country. A position somebody above ended takes their names off them.
 * A position read in from the files leaves what it cannot say: the leadership list, a department of no known team, a
 * leader listed in a department, and which of the groups of a country lists somebody.
 */
function placedGroup(group: TaskGroup, all: readonly TaskGroup[], holders: readonly PlacedHolder[]): TaskGroup {
  const country = countryOfGroup(group);
  if (country === null || group.topic !== undefined) return group;
  const departments = group.departments.map((department) => ({ ...department, members: [...department.members] }));
  let leadershipFor = [...group.leadershipFor];
  for (const holder of holders) {
    const positions = placing(holder, country);
    const removed = holder.removed.includes(country);
    if (positions.length === 0 && !removed) continue;
    const theirs = (email: string): boolean => holder.emails.includes(email.toLowerCase());
    const listed = departments.filter(({ members }) => members.some(theirs));
    const best = positions.find(({ rank, team }) => rank === 'leadership' || departments.some((department) => teamOf(department) === team));
    const fromFiles = positions.every(({ source }) => source === 'files');
    if (!removed && best === undefined && fromFiles) continue;
    if (!removed && best?.source === 'files') {
      if (leadershipFor.some(theirs) || listed.some((department) => teamOf(department) === null) || (best.rank === 'leadership' && listed.length > 0)) continue;
      const names = (other: TaskGroup): boolean => other.leadershipFor.some(theirs) || other.departments.some(({ members }) => members.some(theirs));
      if (!names(group) && all.some((other) => countryOfGroup(other) === country && names(other))) continue;
    }
    for (const department of departments) department.members = department.members.filter((email) => !theirs(email));
    leadershipFor = leadershipFor.filter((email) => !theirs(email));
    if (best === undefined) continue;
    if (best.rank === 'leadership') leadershipFor.push(...holder.emails);
    else {
      // Two departments of one team: the one the lists have them in.
      const home = listed.find((department) => teamOf(department) === best.team) ?? departments.find((department) => teamOf(department) === best.team)!;
      home.members.push(...holder.emails);
    }
  }
  return { ...group, departments, leadershipFor };
}

/** departments.json with everybody who holds a position placed by it. */
export function placedDepartments(config: DepartmentsConfig, holders: readonly PlacedHolder[]): DepartmentsConfig {
  return { leadership: config.leadership, groups: config.groups.map((group) => placedGroup(group, config.groups, holders)) };
}

export interface AddressSources {
  store: Pick<Store, 'findRegisterPeople'>;
  people: People;
  users: Pick<LinearUsers, 'read'>;
}

/** The addresses of each of these accounts, as the daily run matches them to Linear and as the lists may name them. */
export async function addressesOf(userIds: readonly number[], { store, people, users }: AddressSources): Promise<Map<number, string[]>> {
  const { recipients } = await reminderDirectory({ store, people, users: await users.read() });
  const wanted = new Set(userIds);
  const linked = new Set(recipients.map(({ assigneeEmail }) => assigneeEmail));
  return new Map(
    recipients
      .filter(({ entry }) => wanted.has(entry.telegramId))
      .map(({ entry, assigneeEmail }) => {
        // An entry's own address counts too, unless somebody else's tasks stand under it: a mistyped one must not move them.
        const own = entry.linearEmail.toLowerCase();
        return [entry.telegramId, linked.has(own) ? [assigneeEmail] : [assigneeEmail, own]];
      }),
  );
}

/** A holder with the address of people.json, which needs no read, beside those that were read. */
export function withAddresses(held: readonly HeldPositions[], people: People, addresses: ReadonlyMap<number, readonly string[]>): PlacedHolder[] {
  return held.map((holder) => {
    const listed = people.byTelegramId(holder.userId)?.linearEmail.toLowerCase();
    return { ...holder, emails: [...new Set([...(listed === undefined ? [] : [listed]), ...(addresses.get(holder.userId) ?? [])])] };
  });
}

export interface PlacementOptions extends AddressSources {
  positions: Pick<LivePositions, 'held' | 'version'>;
  logger: Logger;
}

/** The places as the positions in memory give them now. Only the addresses are read, by `refresh`. */
export class Placement {
  private addresses: ReadonlyMap<number, string[]> = new Map();
  /** Counts the reads of the addresses. */
  private read = 0;
  private cached: { config: DepartmentsConfig; version: number; read: number; placed: DepartmentsConfig } | null = null;

  constructor(private readonly options: PlacementOptions) {}

  /** Reads who has which address. A failure keeps what was read before. */
  async refresh(): Promise<void> {
    const userIds = this.options.positions.held().map(({ userId }) => userId);
    if (userIds.length === 0) return;
    try {
      this.addresses = await addressesOf(userIds, this.options);
      this.read += 1;
    } catch (error) {
      logError(this.options.logger, error, 'position_addresses_failed');
    }
  }

  /** `config` with its groups always as the positions have them at the moment they are asked. */
  departments(config: DepartmentsConfig): DepartmentsConfig {
    const groups = (): TaskGroup[] => this.placed(config).groups;
    return {
      leadership: config.leadership,
      get groups() {
        return groups();
      },
    };
  }

  /**
   * The team whose topic takes a status ask in a chat of this country. `named` is what the Structure pages and the
   * register say: a claimed position that was confirmed goes before it, one from the files only fills a gap.
   */
  teamIn(userId: number, country: PositionCountry, named: TeamKey | null): TeamKey | null {
    const held = this.options.positions.held().find((holder) => holder.userId === userId);
    if (held === undefined) return named;
    const [best] = placing(held, country);
    const own = best === undefined ? null : (best.team ?? 'leadership');
    return best?.source === 'claim' || held.removed.includes(country) ? own : (named ?? own);
  }

  private placed(config: DepartmentsConfig): DepartmentsConfig {
    const { positions, people } = this.options;
    const { version } = positions;
    const known = this.cached;
    if (known !== null && known.config === config && known.version === version && known.read === this.read) return known.placed;
    const placed = placedDepartments(config, withAddresses(positions.held(), people, this.addresses));
    this.cached = { config, version, read: this.read, placed };
    return placed;
  }
}
