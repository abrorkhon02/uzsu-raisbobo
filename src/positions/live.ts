import type { AccessRegister, ClaimLookups, GlobalRole, GroupCountry, Leader } from '../accessRegister';
import type { Clock } from '../clock';
import { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import { isPersonName } from '../people';
import type { Store } from '../store/types';
import { readFileNames, type FileNames, type FileSources, type NamedRole } from './files';
import { countFill, fillPositions, planFill, type FillCounts } from './fill';
import { execThrough, heldNow, heldPositions, rightsOf, standing, UNSURE, type FileRanks, type HeldPositions, type PositionRights } from './rules';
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
  /** The countries whose exec groups somebody is in, asked of Telegram; one that could not be asked is left out. */
  execGroupsOf: (userId: number, lookups?: ClaimLookups) => Promise<readonly GroupCountry[]>;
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
  /** What the rows of somebody may be instead, after a write whose end is unknown; empty again with the next read. */
  private doubts = new Map<number, Position[][]>();
  private exec: readonly number[] = [];
  /** The execs the listener last heard of. */
  private heard = '';
  private leaders: readonly Leader[] = [];
  private globalRoles: readonly GlobalRole[] = [];
  private readonly called = new Map<number, string>();
  /** False after a failed read, until the next one that works. */
  private readable = true;
  /** Counts what was taken into memory, so that a read that overlapped it is known to be old. */
  private taken = 0;
  /** Numbers the reads of the table as they begin, and keeps the newest one that worked. */
  private begun = 0;
  private worked = 0;
  /** Counts the judgements, so that what was made from one is known to be old. */
  private judged = 0;
  private toldLists = false;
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
        execIn: (userId, country) => execThrough(live.rightsNow(userId), country),
        shut: (userId) => live.rightsNow(userId).shut,
        taken: (userId) => live.former.includes(userId),
        suspended: (userId) => live.rightsNow(userId).unsure,
        anySuspended: () => {
          live.current();
          return [...live.rights.values()].some(({ unsure }) => unsure);
        },
        execGroups: async (userId, lookups) => (live.rightsNow(userId).claimed.length === 0 ? [] : options.execGroupsOf(userId, lookups)),
        held: (userId, inExecGroupsOf) => {
          const rights = live.rightsNow(userId);
          const held = heldNow(rights, inExecGroupsOf);
          const { execByFiles } = rights;
          return { ...held, execByFiles, leads: held.leads.filter((country) => country !== 'Global'), globalRoles: live.globalRolesOf(userId, rights, held.claimed) };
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
      if (!(await this.read())) return;
    } catch (error) {
      logError(this.options.logger, error, 'positions_read_failed');
      this.readable = false;
      this.judgeAll();
      // Nothing was ever read, so no position says where anybody stands.
      if (this.worked === 0 && !this.toldLists) {
        this.toldLists = true;
        this.options.logger.warn({ event: 'positions_unread_teams_from_lists' }, 'positions never read: teams come from departments.json');
      }
      return;
    }
    await this.settle();
  }

  /** Takes the table into memory. False, with nothing changed, when a read that began later has worked meanwhile, however this one ended. */
  private async read(): Promise<boolean> {
    for (;;) {
      const mine = ++this.begun;
      const before = this.taken;
      let rows: Position[];
      try {
        rows = await this.options.store.positions.all();
      } catch (error) {
        if (mine > this.worked) throw error;
        logError(this.options.logger, error, 'positions_read_failed');
        return false;
      }
      if (mine < this.worked) return false;
      // A write was taken meanwhile: what was read may be from before it.
      if (before !== this.taken) continue;
      this.worked = mine;
      this.rows = new Map();
      this.doubts = new Map();
      this.take(rows);
      this.readable = true;
      return true;
    }
  }

  private take(positions: readonly Position[]): void {
    for (const position of positions) this.rows.set(position.userId, [...(this.rows.get(position.userId) ?? []), position]);
    this.taken += 1;
  }

  /** Counts what is in memory at once, then looks up the names it needs. */
  private async settle(): Promise<void> {
    this.current();
    this.judgeAll();
    const execs = [...this.exec].sort().join();
    if (execs !== this.heard) this.changed();
    this.heard = execs;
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

  /**
   * What counts for somebody. It is what the rows give while the table can be read. Otherwise claims rest, and after a
   * write whose end is unknown the rows may be the ones before or after it: whoever would have other rights by one of
   * these than by another gets nothing until the next read, the owner excepted.
   */
  private judge(userId: number): PositionRights {
    const files = this.names.ranks(userId);
    const rows = this.rows.get(userId) ?? [];
    const rights = rightsOf({ userId, files, positions: rows }, { claims: true });
    if (files.owner) return rights;
    const known = JSON.stringify(rights);
    const same = [rows, ...(this.doubts.get(userId) ?? [])].every((positions) =>
      (this.readable ? [true] : [true, false]).every((claims) => JSON.stringify(rightsOf({ userId, files, positions }, { claims })) === known),
    );
    return same ? rights : UNSURE;
  }

  private judgeAll(): void {
    this.judged += 1;
    const { files } = this.options;
    const roles = files.globalRoles ?? [];
    const everybody = new Set([...files.exec, ...(files.leaders ?? []).map(({ telegramId }) => telegramId), ...roles.map(({ telegramId }) => telegramId), ...this.rows.keys(), ...this.doubts.keys()]);
    this.rights = new Map([...everybody].map((userId) => [userId, this.judge(userId)]));
    const of = (userId: number): PositionRights => this.rights.get(userId)!;
    this.exec = [...everybody].filter((userId) => of(userId).execIn?.length !== 0);
    // The leaders of the files first, in their order.
    const listed = (files.leaders ?? []).filter(({ telegramId, country }) => of(telegramId).leads.includes(country));
    const claimed = [...everybody].flatMap((telegramId) =>
      of(telegramId).claimed.flatMap(({ country, rank }): Leader[] =>
        rank !== 'leadership' || country === 'Global' || listed.some((leader) => leader.telegramId === telegramId && leader.country === country) ? [] : [{ telegramId, country }],
      ),
    );
    this.leaders = [...listed, ...claimed];
    const inFiles = [...new Set(roles.map(({ telegramId }) => telegramId))];
    this.globalRoles = [...inFiles, ...[...everybody].filter((userId) => !inFiles.includes(userId))].flatMap((userId) => this.globalRolesOf(userId, of(userId), of(userId).claimed));
  }

  private globalRolesOf(userId: number, rights: PositionRights, claimed: PositionRights['claimed']): GlobalRole[] {
    return [
      ...(this.options.files.globalRoles ?? []).filter(({ telegramId, level, team }) => telegramId === userId && (level === 'chairperson' ? rights.leads.includes('Global') : rights.globalTeams.includes(team))),
      ...claimed.filter(({ country }) => country === 'Global').map(({ team }): GlobalRole => ({ telegramId: userId, level: team === null ? 'chairperson' : 'executive', team: team ?? 'leadership' })),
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
      let stored: Position[] | null = null;
      let result: T;
      try {
        result = await this.options.store.positions.locked(userIds, async (positions) => {
          const done = await work(positions);
          stored = userIds === 'all' ? await positions.all() : (await Promise.all([...new Set(userIds)].map((userId) => positions.of(userId)))).flat();
          return done;
        });
      } catch (error) {
        // An answer lost on the way may still have been stored. An error of the work itself has undone everything.
        if (stored !== null) this.doubt(userIds, stored);
        await this.refresh();
        throw error;
      }
      for (const userId of userIds === 'all' ? [...this.rows.keys(), ...this.doubts.keys()] : userIds) {
        this.rows.delete(userId);
        this.doubts.delete(userId);
      }
      this.take(stored ?? []);
      await this.settle();
      return result;
    });
  }

  /** Counts at once, and makes a read that was under way start again: it may have been from before the write. */
  private doubt(userIds: readonly number[] | 'all', stored: readonly Position[]): void {
    const touched = new Set(userIds === 'all' ? [...this.rows.keys(), ...this.doubts.keys(), ...stored.map(({ userId }) => userId)] : userIds);
    for (const userId of touched) this.doubts.set(userId, [...(this.doubts.get(userId) ?? []), stored.filter((position) => position.userId === userId)]);
    this.taken += 1;
    this.judgeAll();
  }

  /** Changes whenever `held` may answer differently. */
  get version(): number {
    this.current();
    return this.judged;
  }

  /** Everybody with a position, as the last read of the table and the writes since have it. It gives no right. */
  held(): HeldPositions[] {
    this.current();
    return [...this.rows].map(([userId, positions]) => heldPositions({ userId, files: this.names.ranks(userId), positions }));
  }

  /** The confirmed positions that count, from memory. One that a write of unknown end may have ended is left out. */
  confirmed(): Position[] {
    return [...this.rows].flatMap(([userId, positions]) => {
      const doubted = new Set((this.doubts.get(userId) ?? []).flat().flatMap(({ id, state }) => (state === 'confirmed' ? [] : [id])));
      return standing({ userId, files: this.byFiles(userId), positions }).filter(({ id }) => !doubted.has(id));
    });
  }
}
