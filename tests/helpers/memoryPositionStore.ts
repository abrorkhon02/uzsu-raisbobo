import { KeyedLock } from '../../src/keyedLock';
import { samePlace } from '../../src/positions/rules';
import type { DepartureStore, DepartureWrites } from '../../src/positions/departures';
import type { GroupLeavingStore } from '../../src/positions/groupLeavings';
import type { InviteWrites } from '../../src/positions/invites';
import type { Position, PositionChange, PositionStore, PositionWrites } from '../../src/positions/types';

const inDatabase = (): Promise<never> => Promise.reject(new Error('departures are only in the database'));

/** Nobody ever left: departures are tested against the database, so the reads give nothing and the writes reject. */
export const noDepartures: DepartureStore & DepartureWrites = {
  find: () => Promise.resolve(null),
  latest: () => Promise.resolve(null),
  underWay: () => Promise.resolve([]),
  stopped: () => Promise.resolve([]),
  since: () => Promise.resolve([]),
  dropPictures: () => Promise.resolve(0),
  add: inDatabase,
  change: inDatabase,
  keepPicture: inDatabase,
  carryPicture: inDatabase,
  closeQuestions: inDatabase,
  takePicture: inDatabase,
  returnPicture: inDatabase,
};

/** Nobody left a group: this too is tested against the database. */
export const noGroupLeavings: GroupLeavingStore = {
  find: () => Promise.resolve(null),
  open: () => Promise.resolve([]),
  left: () => Promise.reject(new Error('group leavings are only in the database')),
  move: () => Promise.resolve(false),
};

/** The positions in memory, with the same rules as the database. One transaction runs at a time. */
export class MemoryPositionStore implements PositionStore {
  private rows = new Map<string, Position>();
  private readonly lock = new KeyedLock();
  /** The invites, which one transaction writes together with the positions. */
  invites!: InviteWrites & { kept(): () => void };

  find(id: string): Promise<Position | null> {
    return Promise.resolve(structuredClone(this.rows.get(id) ?? null));
  }

  of(userId: number): Promise<Position[]> {
    return Promise.resolve(structuredClone([...this.rows.values()].filter((row) => row.userId === userId)));
  }

  all(): Promise<Position[]> {
    return Promise.resolve(structuredClone([...this.rows.values()]));
  }

  locked<T>(_userIds: readonly number[] | 'all', work: (positions: PositionWrites) => Promise<T>): Promise<T> {
    return this.lock.run('all', async () => {
      const before = structuredClone(this.rows);
      const undoInvites = this.invites.kept();
      try {
        return await work({ find: (id) => this.find(id), of: (userId) => this.of(userId), all: () => this.all(), add: (position) => this.add(position), change: (id, change) => this.change(id, change), invites: this.invites, departures: noDepartures });
      } catch (error) {
        this.rows = before;
        undoInvites();
        throw error;
      }
    });
  }

  private async add(position: Position): Promise<void> {
    if (this.rows.has(position.id)) throw new Error('position check failed: id');
    await this.put(position);
  }

  private async change(id: string, change: PositionChange): Promise<void> {
    const row = this.rows.get(id);
    if (row === undefined) throw new Error('position check failed: none to change');
    await this.put({ ...row, ...change });
  }

  private async put(position: Position): Promise<void> {
    const others = (await this.of(position.userId)).filter((row) => row.id !== position.id && row.state === position.state);
    if (position.state === 'claimed' && others.length > 0) throw new Error('position check failed: a second open claim');
    if (position.state === 'confirmed' && others.some((row) => samePlace(row, position))) throw new Error('position check failed: confirmed twice');
    this.rows.set(position.id, structuredClone(position));
  }
}
