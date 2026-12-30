import type { KnowledgeWorkspace } from '../store/types';
import { NotionError } from './types';

export const FRESH_MS = 10 * 60 * 1000;
/** How long a kept value is served when Notion does not answer. */
export const KEPT_MS = 24 * 60 * 60 * 1000;
/** After a failed read Notion is left alone this long, so a broken one does not hold its queue. */
const RETRY_MS = 30 * 1000;

export type Read<T> = { state: 'ok'; value: T; stale: boolean } | { state: 'gone' } | { state: 'down' };

/** Live reads kept in memory: one at a time per key however many ask, and the last one served while Notion does not answer. */
export class KeptReads<T> {
  private readonly kept = new Map<string, { value: T; at: number; version: string }>();
  private readonly running = new Map<string, Promise<Read<T>>>();
  /** Until when a key whose read failed is not asked for again. */
  private readonly failed = new Map<string, number>();

  constructor(
    private readonly now: () => number,
    /** Until when each branch is left alone; shared by every kind of read of it. */
    private readonly resting: Map<KnowledgeWorkspace, number>,
    private readonly onError: (error: unknown) => void,
    /** How long a kept value of a version stays fresh, ten minutes by default. */
    private readonly freshFor: (version: string, at: number) => number = () => FRESH_MS,
  ) {}

  /** Whether this key holds a fresh value of this version. */
  covers(key: string, version: string): boolean {
    const kept = this.kept.get(key);
    return kept !== undefined && kept.version === version && this.now() - kept.at < this.freshFor(version, kept.at);
  }

  /** The value last read of this version, fresh or not. */
  known(key: string, version: string): T | undefined {
    const kept = this.kept.get(key);
    return kept?.version === version ? kept.value : undefined;
  }

  /** What `load` gives for this key; a kept value of another `version` is not fresh. */
  async read(branch: KnowledgeWorkspace, key: string, version: string, load: () => Promise<T>): Promise<Read<T>> {
    if (this.covers(key, version)) return { state: 'ok', value: this.kept.get(key)!.value, stale: false };
    if (this.now() < Math.max(this.failed.get(key) ?? 0, this.resting.get(branch) ?? 0)) return this.last(key);
    const asked = this.running.get(key);
    if (asked !== undefined) return asked;
    const running = this.load(branch, key, version, load);
    this.running.set(key, running);
    void running.finally(() => this.running.delete(key));
    return running;
  }

  private last(key: string): Read<T> {
    const kept = this.kept.get(key);
    return kept !== undefined && this.now() - kept.at <= KEPT_MS ? { state: 'ok', value: kept.value, stale: true } : { state: 'down' };
  }

  private async load(branch: KnowledgeWorkspace, key: string, version: string, load: () => Promise<T>): Promise<Read<T>> {
    try {
      const value = await load();
      for (const [other, { at }] of this.kept) if (this.now() - at > KEPT_MS) this.kept.delete(other);
      this.kept.set(key, { value, at: this.now(), version });
      this.failed.delete(key);
      return { state: 'ok', value, stale: false };
    } catch (error) {
      this.onError(error);
      // A refusal is an answer: what was kept may no longer be shown.
      if (error instanceof NotionError && (error.status === 401 || error.status === 403 || error.status === 404)) {
        this.kept.delete(key);
        return { state: 'gone' };
      }
      this.failed.set(key, this.now() + RETRY_MS);
      // Without a status Notion was not reached at all, so the other reads of the branch would only wait as long.
      if (error instanceof NotionError && error.status === undefined) this.resting.set(branch, this.now() + RETRY_MS);
      return this.last(key);
    }
  }
}
