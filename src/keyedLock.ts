/**
 * Serialises async work per key inside this process: work for one key runs
 * strictly one after another, work for different keys runs freely. The bot
 * runs as a single instance, so an in-process lock is enough.
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(work, work);
    const tail = result.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }

  /** Keys with work queued or running. Exposed for tests. */
  get size(): number {
    return this.tails.size;
  }
}

/**
 * A non-blocking claim per key inside this process: `tryAcquire` takes the key
 * when it is free and returns its release, or null while another holder has
 * it. A release only frees the hold it was returned for, so a late or repeated
 * call never frees a later holder's claim.
 */
export class KeyGuard {
  private readonly held = new Map<string, symbol>();

  tryAcquire(key: string): (() => void) | null {
    if (this.held.has(key)) return null;
    const token = Symbol(key);
    this.held.set(key, token);
    return () => {
      if (this.held.get(key) === token) this.held.delete(key);
    };
  }

  /** Keys held now. Exposed for tests. */
  get size(): number {
    return this.held.size;
  }
}
