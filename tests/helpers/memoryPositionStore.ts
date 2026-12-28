import { KeyedLock } from '../../src/keyedLock';
import { samePlace } from '../../src/positions/rules';
import type { Position, PositionChange, PositionStore, PositionWrites } from '../../src/positions/types';

/** The positions in memory, with the same rules as the database. One transaction runs at a time. */
export class MemoryPositionStore implements PositionStore {
  private rows = new Map<string, Position>();
  private readonly lock = new KeyedLock();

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
      try {
        return await work({ find: (id) => this.find(id), of: (userId) => this.of(userId), all: () => this.all(), add: (position) => this.add(position), change: (id, change) => this.change(id, change) });
      } catch (error) {
        this.rows = before;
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
