import type { AccessRegister, GlobalRole, GroupCountry, Leader } from '../accessRegister';
import type { Clock } from '../clock';
import { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import { isPersonName } from '../people';
import type { Store } from '../store/types';
import { readFileNames, type FileNames, type FileSources, type NamedRole } from './files';
import { countFill, fillPositions, planFill, type FillCounts } from './fill';
import { rightsOf, type FileRanks, type PositionRights } from './rules';
import type { Position, PositionStore, PositionWrites } from './types';

/** How often the table is read again. */
export const POSITIONS_REFRESH_MS = 60_000;
/** The name of an exec whom neither people.json nor the people register names. */
export const UNNAMED_EXEC = 'UzSU executive';

export interface LivePositionsOptions extends Omit<FileSources, 'register'> {
  /** The register of the files. */
  files: AccessRegister;
  store: Pick<Store, 'positions' | 'findRegisterPersonByContact' | 'getRegisterPerson' | 'listStructureRoles'>;
  clock: Clock;
  logger: Logger;
}

/** The Structure roles whose person the people register knows. */
export async function namedRoles(store: Pick<Store, 'listStructureRoles' | 'getRegisterPerson'>): Promise<NamedRole[]> {
  const named: NamedRole[] = [];
  for (const role of await store.listStructureRoles()) {
    const person = role.registerPersonId === null ? null : await store.getRegisterPerson(role.registerPersonId);
    if (person !== null) named.push({ role, person });
  }
  return named;
}

/** What a filling would write now; nothing is written. */
export async function dryFill(sources: FileSources, store: LivePositionsOptions['store']): Promise<FillCounts> {
  const names = readFileNames(sources, await namedRoles(store));
  return countFill(planFill(await store.positions.all(), names), names);
}

/**
 * The one reader of who has which rights. `register` is the register of the files with its execs, leaders and Global
 * roles as the positions change them, and always answers from memory, so that no check waits for the database. Every
 * write goes through here and counts as soon as it is stored. Before the first read the files alone count.
 */
export class LivePositions implements PositionStore {
  readonly register: AccessRegister;
  private rows = new Map<number, Position[]>();
  private names!: FileNames;
  private roles: readonly NamedRole[] = [];
  /** The lists of the files that the rights were last judged from. */
  private seen: readonly unknown[] = [];
  private rights = new Map<number, PositionRights>();
  /** What the rows give when claims count, whether or not they do now. */
  private known = new Map<number, PositionRights>();
  private exec: readonly number[] = [];
  private leaders: readonly Leader[] = [];
  private globalRoles: readonly GlobalRole[] = [];
  private readonly called = new Map<number, string>();
  /** False after a failed read, until the next one that works. */
  private readable = true;
  /** Counts what was taken into memory, so that a read that overlapped it is known to be old. */
  private taken = 0;
  private readonly writes = new KeyedLock();
  private changed: () => void = () => undefined;

  constructor(private readonly options: LivePositionsOptions) {
    const { files } = options;
    // The object is handed around whole, so the lists that change are read anew at each use.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const live = this;
    this.register = {
      ...files,
      get exec() {
        live.current();
        return live.exec;
      },
      get leaders() {
        live.current();
        return live.leaders;
      },
      get globalRoles() {
        live.current();
        return live.globalRoles;
      },
      positions: {
        execIn: (userId) => live.rightsNow(userId).execIn,
        execByFiles: (userId) => live.rightsNow(userId).execByFiles,
        claimedIn: (userId) => live.rightsNow(userId).claimedIn,
        lapsed: (userId) => live.rightsNow(userId).lapsed,
        taken: (userId) => live.former.includes(userId),
        suspended: (userId) => {
          live.current();
          return !live.readable && JSON.stringify(live.known.get(userId)) !== JSON.stringify(live.rights.get(userId));
        },
        name: (userId) => live.called.get(userId) ?? UNNAMED_EXEC,
      },
    };
    this.current();
  }

  private get sources(): FileSources {
    const { files, people, departments } = this.options;
    return { register: files, people, departments };
  }

  /** The lists of the files are read where they stand, so that one put in their place counts at the next check. */
  private current(): void {
    const { exec, leaders, globalRoles } = this.options.files;
    const lists = [exec, leaders, globalRoles];
    if (this.seen.length === lists.length && lists.every((list, at) => list === this.seen[at])) return;
    this.seen = lists;
    this.names = readFileNames(this.sources, this.roles);
    this.judgeAll();
  }

  /** What the files alone name somebody. */
  byFiles(userId: number): FileRanks {
    this.current();
    return this.names.ranks(userId);
  }

  /** Execs of the files or of a position who are none now. */
  get former(): number[] {
    this.current();
    const once = [...this.options.files.exec, ...[...this.rows].filter(([, own]) => own.some(({ endedWhy, rank }) => endedWhy === 'removed' && (rank === 'executive' || rank === 'leadership'))).map(([userId]) => userId)];
    return [...new Set(once)].filter((userId) => !this.exec.includes(userId));
  }

  /** `listener` hears of every change of the exec list that comes from the table itself, not of a failed read. */
  onExecChange(listener: () => void): void {
    this.changed = listener;
  }

  /** The first read. It fails with the database, because nobody would know whose rights have ended. */
  async load(): Promise<void> {
    await this.read();
    this.roles = await namedRoles(this.options.store);
    this.seen = [];
    this.current();
    await this.settle();
  }

  /** Writes the positions of the files that the table lacks. */
  async fill(): Promise<FillCounts> {
    const { clock, logger } = this.options;
    this.current();
    const counts = await fillPositions(this, this.names, clock);
    logger.info({ event: 'positions_filled', ...counts.added, ended: counts.ended, unplaced: counts.unplaced }, 'positions filled from the files');
    return counts;
  }

  /** Reads the table again. When that fails, whatever ended stays ended and what a claim alone gave rests. */
  async refresh(): Promise<void> {
    try {
      await this.read();
    } catch (error) {
      logError(this.options.logger, error, 'positions_read_failed');
      this.readable = false;
      this.judgeAll();
      return;
    }
    await this.settle();
  }

  private async read(): Promise<void> {
    let before: number;
    let rows: Position[];
    do {
      before = this.taken;
      rows = await this.options.store.positions.all();
    } while (before !== this.taken);
    this.rows = new Map();
    this.take(rows);
    this.readable = true;
  }

  private take(positions: readonly Position[]): void {
    for (const position of positions) this.rows.set(position.userId, [...(this.rows.get(position.userId) ?? []), position]);
    this.taken += 1;
  }

  /** Counts what is in memory at once, then looks up the names it needs. */
  private async settle(): Promise<void> {
    const before = [...this.exec].sort().join();
    this.current();
    this.judgeAll();
    if ([...this.exec].sort().join() !== before) this.changed();
    const { people, store, logger } = this.options;
    const taken = new Set(people.all.map(({ name }) => name.toLowerCase()));
    for (const userId of this.exec) {
      if (people.byTelegramId(userId) !== undefined) continue;
      try {
        const entry = await store.findRegisterPersonByContact({ telegramId: userId });
        const proven = entry !== null && entry.telegramId === userId && !entry.telegramIdByUsername;
        const name = proven ? entry.name.trim().replace(/\s+/g, ' ') : '';
        // Nobody is called what people.json calls somebody else.
        if (isPersonName(name) && !taken.has(name.toLowerCase())) this.called.set(userId, name);
        else this.called.delete(userId);
      } catch (error) {
        logError(logger, error, 'position_name_failed');
      }
    }
  }

  private rightsNow(userId: number): PositionRights {
    this.current();
    return this.rights.get(userId) ?? this.judge(userId);
  }

  private judge(userId: number, claims = this.readable): PositionRights {
    return rightsOf({ userId, files: this.names.ranks(userId), positions: this.rows.get(userId) ?? [] }, { claims });
  }

  private judgeAll(): void {
    const { files } = this.options;
    const roles = files.globalRoles ?? [];
    const everybody = new Set([...files.exec, ...(files.leaders ?? []).map(({ telegramId }) => telegramId), ...roles.map(({ telegramId }) => telegramId), ...this.rows.keys()]);
    this.rights = new Map([...everybody].map((userId) => [userId, this.judge(userId)]));
    this.known = this.readable ? this.rights : new Map([...everybody].map((userId) => [userId, this.judge(userId, true)]));
    const of = (userId: number): PositionRights => this.rights.get(userId)!;
    this.exec = [...everybody].filter((userId) => of(userId).execIn?.length !== 0);
    // The leaders of the files first, in their order.
    const listed = (files.leaders ?? []).filter(({ telegramId, country }) => of(telegramId).leads.includes(country));
    const claimed = [...everybody].flatMap((telegramId) =>
      of(telegramId).leads.flatMap((country): Leader[] =>
        country === 'Global' || listed.some((leader) => leader.telegramId === telegramId && leader.country === country) ? [] : [{ telegramId, country: country satisfies GroupCountry }],
      ),
    );
    this.leaders = [...listed, ...claimed];
    this.globalRoles = [
      ...roles.filter(({ telegramId, level }) => (level === 'chairperson' ? of(telegramId).leads.includes('Global') : of(telegramId).globalByFiles)),
      ...[...everybody].flatMap((telegramId) =>
        of(telegramId).globalByClaim.map(({ team }): GlobalRole => ({ telegramId, level: team === null ? 'chairperson' : 'executive', team: team ?? 'leadership' })),
      ),
    ];
  }

  find(id: string): Promise<Position | null> {
    return this.options.store.positions.find(id);
  }

  of(userId: number): Promise<Position[]> {
    return this.options.store.positions.of(userId);
  }

  all(): Promise<Position[]> {
    return this.options.store.positions.all();
  }

  /** One write at a time, so that memory takes them in the order the database does. */
  locked<T>(userIds: readonly number[] | 'all', work: (positions: PositionWrites) => Promise<T>): Promise<T> {
    return this.writes.run('positions', async () => {
      let stored: Position[] = [];
      let result: T;
      try {
        result = await this.options.store.positions.locked(userIds, async (positions) => {
          const done = await work(positions);
          stored = userIds === 'all' ? await positions.all() : (await Promise.all([...new Set(userIds)].map((userId) => positions.of(userId)))).flat();
          return done;
        });
      } catch (error) {
        // An answer lost on the way may still have been stored.
        await this.refresh();
        throw error;
      }
      if (userIds === 'all') this.rows = new Map();
      else for (const userId of userIds) this.rows.delete(userId);
      this.take(stored);
      await this.settle();
      return result;
    });
  }
}
