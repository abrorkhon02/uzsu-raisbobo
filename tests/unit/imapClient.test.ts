import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailBody, MailReadPlan } from '../../src/mail/types';
import { ImapMailClient } from '../../src/mail/client';

// The IMAP client is exercised against a scripted imapflow module: no socket
// is opened, and every connect, lock, fetch and search is recorded.

interface MockMessage {
  uid: number;
  envelope?: { from?: { name?: string; address?: string }[]; subject?: string; date?: Date; messageId?: string };
  internalDate?: Date;
  flags?: Set<string>;
  source?: Buffer;
}

interface Emitter {
  emit(event: string, ...args: unknown[]): boolean;
  listenerCount(event: string): number;
}

const mock = vi.hoisted(() => {
  const state = {
    connectCalls: 0,
    lockCalls: [] as { path: string; options?: unknown }[],
    fetchCalls: [] as { range: unknown; query: unknown; options?: unknown }[],
    searchCalls: [] as { criteria: unknown; options?: unknown }[],
    fetchOneCalls: [] as { range: unknown; options?: unknown }[],
    logoutCalls: 0,
    closeCalls: 0,
    released: 0,
    errorListeners: -1,
    mailbox: { uidValidity: 5n, uidNext: 101 },
    search: (_criteria: unknown): number[] => [],
    fetch: (_range: unknown): MockMessage[] => [],
    hang: (_range: unknown): boolean => false,
    connectError: (_call: number): Error | null => null,
    fetchError: (_range: unknown): Error | null => null,
    delay: (_range: unknown): number => 0,
    fetchOne: (_range: unknown): MockMessage | null => null,
    /** When set, fetchOne rejects with it after beforeFetchOne ran. */
    fetchOneError: null as Error | null,
    beforeFetchOne: null as ((client: Emitter) => Promise<void>) | null,
    reset(): void {
      state.connectCalls = 0;
      state.lockCalls = [];
      state.fetchCalls = [];
      state.searchCalls = [];
      state.fetchOneCalls = [];
      state.logoutCalls = 0;
      state.closeCalls = 0;
      state.released = 0;
      state.errorListeners = -1;
      state.mailbox = { uidValidity: 5n, uidNext: 101 };
      state.search = () => [];
      state.fetch = () => [];
      state.hang = () => false;
      state.connectError = () => null;
      state.fetchError = () => null;
      state.delay = () => 0;
      state.fetchOne = () => null;
      state.fetchOneError = null;
      state.beforeFetchOne = null;
    },
  };
  return state;
});

vi.mock('imapflow', async () => {
  const { EventEmitter } = await import('node:events');
  class MockImapFlow extends EventEmitter {
    get mailbox(): { uidValidity: bigint; uidNext: number } {
      return mock.mailbox;
    }

    connect(): Promise<void> {
      mock.connectCalls += 1;
      const error = mock.connectError(mock.connectCalls);
      return error === null ? Promise.resolve() : Promise.reject(error);
    }

    getMailboxLock(path: string, options?: unknown): Promise<{ release: () => void }> {
      mock.lockCalls.push({ path, options });
      return Promise.resolve({
        release: () => {
          mock.released += 1;
        },
      });
    }

    async *fetch(range: unknown, query: unknown, options?: unknown): AsyncGenerator<MockMessage> {
      mock.fetchCalls.push({ range, query, options });
      // A hung chunk never yields and never settles, as a slow server does.
      if (mock.hang(range)) await new Promise<void>(() => {});
      const delay = mock.delay(range);
      if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
      const failure = mock.fetchError(range);
      if (failure) throw failure;
      for (const message of mock.fetch(range)) {
        await Promise.resolve();
        yield message;
      }
    }

    search(criteria: unknown, options?: unknown): Promise<number[]> {
      mock.searchCalls.push({ criteria, options });
      return Promise.resolve(mock.search(criteria));
    }

    async fetchOne(range: unknown, _query: unknown, options?: unknown): Promise<MockMessage | null> {
      mock.fetchOneCalls.push({ range, options });
      mock.errorListeners = this.listenerCount('error');
      const result = mock.fetchOne(range);
      if (mock.beforeFetchOne) await mock.beforeFetchOne(this);
      if (mock.fetchOneError) throw mock.fetchOneError;
      return result;
    }

    close(): void {
      mock.closeCalls += 1;
    }

    logout(): Promise<void> {
      mock.logoutCalls += 1;
      return Promise.resolve();
    }
  }
  return { ImapFlow: MockImapFlow };
});

const client = (): ImapMailClient =>
  new ImapMailClient({
    label: 'IT',
    host: 'mail.example.org',
    port: 993,
    user: 'it@studentsunion.uz',
    pass: 'not a real password',
  });

function envelope(uid: number): MockMessage {
  return {
    uid,
    envelope: { from: [{ name: 'Amina', address: 'amina@example.org' }], subject: `Mail ${uid}`, date: new Date() },
    internalDate: new Date(),
    flags: new Set<string>(),
  };
}

function source(uid: number): MockMessage {
  return {
    ...envelope(uid),
    source: Buffer.from(`From: Amina <amina@example.org>\r\nSubject: Mail ${uid}\r\n\r\nMessage ${uid}`, 'utf8'),
  };
}

const U = Array.from({ length: 45 }, (_, index) => index + 1);
const ranges = (): unknown[] => mock.fetchCalls.map((call) => call.range);
const textOf = (bodies: Map<number, MailBody>, uid: number): string | undefined => {
  const body = bodies.get(uid);
  return typeof body === 'object' ? body.text : undefined;
};

/** Advances fake time until the pending call settles. */
async function settle<T>(pending: Promise<T>): Promise<T> {
  let done = false;
  const tracked = pending.finally(() => {
    done = true;
  });
  while (!done) await vi.advanceTimersByTimeAsync(1_000);
  return tracked;
}

const plan = (owed: readonly number[], fresh: readonly number[]): MailReadPlan => ({ owed, fresh });

/** A batch read that must come back as bodies; `timed` runs it under the fake clock. */
async function texts(read: MailReadPlan, timed = false): Promise<Map<number, MailBody>> {
  const pending = client().fetchTexts(read, 5n);
  const result = timed ? await settle(pending) : await pending;
  if (result === 'reset') throw new Error('unexpected reset');
  return result;
}

beforeEach(() => {
  mock.reset();
});

describe('the IMAP client', () => {
  it('opens INBOX read-only and reads from the cursor with one uid range', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 101 };
    mock.fetch = () => [envelope(11), envelope(12)];

    const result = await client().listSince({ kind: 'cursor', uidValidity: 5n, lastUid: 10n }, 10);

    expect(mock.lockCalls).toEqual([{ path: 'INBOX', options: { readOnly: true } }]);
    expect(mock.fetchCalls).toHaveLength(1);
    expect(mock.fetchCalls[0]).toMatchObject({ range: '11:100' });
    expect(mock.fetchCalls[0]!.options).toEqual({ uid: true });
    expect(result).toMatchObject({ uidValidity: 5n, lastUid: 100n });
    expect(result.messages.map((message) => message.uid)).toEqual([11, 12]);
    expect(mock.logoutCalls).toBe(1);
    expect(mock.released).toBe(1);
  });

  it('falls back to a date search when UIDVALIDITY changed, and returns the highest uid as the new cursor', async () => {
    mock.mailbox = { uidValidity: 9n, uidNext: 101 };
    mock.search = () => [50, 60];
    mock.fetch = () => [envelope(50), envelope(60)];

    const result = await client().listSince({ kind: 'cursor', uidValidity: 5n, lastUid: 40n }, 10);

    expect(mock.searchCalls).toHaveLength(1);
    expect(mock.fetchCalls[0]).toMatchObject({ range: [50, 60] });
    expect(result.uidValidity).toBe(9n);
    expect(result.lastUid).toBe(100n);
    expect(result.messages.map((message) => message.uid)).toEqual([50, 60]);
  });

  it('turns an error event during a read into the wrapped mailbox error, never a crash', async () => {
    const socket = Object.assign(new Error('socket reset'), { name: 'SocketError' });
    mock.fetchOne = () => null;
    mock.beforeFetchOne = async (emitter) => {
      emitter.emit('error', socket);
      // Give the guard a turn before the read returns, as a real socket does.
      await new Promise((resolve) => setTimeout(resolve, 5));
    };

    const error = await client().fetchText(1).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: 'MailError', label: 'IT', errorClass: 'SocketError' });
    // The listener was attached before the event, so Node never threw it.
    expect(mock.errorListeners).toBe(1);
    expect(mock.closeCalls).toBe(1);
    expect(mock.logoutCalls).toBe(0);
  });

  it('voids the whole batch when a connection reports another UIDVALIDITY', async () => {
    mock.mailbox = { uidValidity: 6n, uidNext: 50 };
    mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);

    expect(await client().fetchTexts(plan([], U), 5n)).toBe('reset');
    expect(mock.fetchCalls).toHaveLength(0);
  });

  it('reads owed uids one by one, then fresh uids in chunks', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);

    const bodies = await texts(plan([3, 7], U.slice(20)));

    expect(ranges()).toEqual([[3], [7], U.slice(20, 40), U.slice(40, 45)]);
    expect(mock.connectCalls).toBe(4);
    expect(mock.logoutCalls).toBe(4);
    expect(mock.closeCalls).toBe(0);
    expect(bodies.size).toBe(27);
    expect([...bodies.values()].every((body) => typeof body === 'object')).toBe(true);
    expect(textOf(bodies, 3)).toBe('Message 3');
    expect(textOf(bodies, 45)).toBe('Message 45');
  });

  it('a failed chunk is read message by message, once each (K2)', async () => {
    vi.useFakeTimers();
    try {
      const uids = U.slice(0, 20);
      mock.mailbox = { uidValidity: 5n, uidNext: 50 };
      mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
      mock.hang = (range) => Array.isArray(range) && range.includes(5);

      const bodies = await texts(plan([], uids), true);

      expect(ranges()).toEqual([uids, ...uids.map((uid) => [uid])]);
      expect(ranges()).toHaveLength(21);
      expect(bodies.size).toBe(20);
      expect(bodies.get(5)).toBe('failed');
      expect([...bodies.values()].filter((body) => typeof body === 'object')).toHaveLength(19);
      expect(textOf(bodies, 4)).toBe('Message 4');
      expect(textOf(bodies, 20)).toBe('Message 20');
    } finally {
      vi.useRealTimers();
    }
  });

  it('each stage stops after six failed reads and has its own budget', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetchError = () => new Error('NO');

    const bodies = await texts(plan(U.slice(0, 8), U.slice(20, 45)));

    expect(ranges()).toEqual([[1], [2], [3], [4], [5], [6], U.slice(20, 40), [21], [22], [23], [24], [25]]);
    expect(Object.fromEntries(bodies)).toEqual({
      1: 'failed',
      2: 'failed',
      3: 'failed',
      4: 'failed',
      5: 'failed',
      6: 'failed',
      21: 'failed',
      22: 'failed',
      23: 'failed',
      24: 'failed',
      25: 'failed',
    });
    expect(bodies.has(7)).toBe(false);
    expect(bodies.has(26)).toBe(false);
  });

  it("a chunk of one uid is that uid's own read", async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetchError = () => new Error('NO');

    const bodies = await texts(plan([], [9]));

    expect(ranges()).toEqual([[9]]);
    expect(Object.fromEntries(bodies)).toEqual({ 9: 'failed' });
  });

  it('starts no read once a stage has run 120 seconds', async () => {
    vi.useFakeTimers();
    try {
      mock.mailbox = { uidValidity: 5n, uidNext: 50 };
      mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
      mock.hang = (range) => Array.isArray(range) && range.length > 1;
      mock.delay = (range) => (Array.isArray(range) && range.length === 1 ? 15_000 : 0);

      const bodies = await texts(plan([], U.slice(0, 20)), true);

      expect(ranges()).toHaveLength(8);
      expect([...bodies.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect([...bodies.values()].every((body) => typeof body === 'object')).toBe(true);
      expect(bodies.has(8)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refused connection in the owed stage ends that stage only, and fresh mail is still read', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
    mock.fetchError = (range) => (Array.isArray(range) && range[0] === 8 ? new Error('NO') : null);
    mock.connectError = (call) => (call === 2 ? new Error('login refused') : null);

    const bodies = await texts(plan([8, 9], [10]));

    expect(ranges()).toEqual([[8], [10]]);
    expect(bodies.get(8)).toBe('failed');
    expect(bodies.has(9)).toBe(false);
    expect(textOf(bodies, 10)).toBe('Message 10');
  });

  it('a refused connection in the fresh stage ends the batch', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
    mock.connectError = (call) => (call === 2 ? new Error('login refused') : null);

    const bodies = await texts(plan([], U));

    expect(ranges()).toEqual([U.slice(0, 20)]);
    expect([...bodies.keys()]).toEqual(U.slice(0, 20));
  });

  it('returns a reset and no bodies when a later connection sees another UIDVALIDITY', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
    const original = Object.getOwnPropertyDescriptor(mock, 'mailbox');
    let opened = 0;
    Object.defineProperty(mock, 'mailbox', {
      configurable: true,
      get: () => {
        opened += 1;
        return { uidValidity: opened <= 1 ? 5n : 6n, uidNext: 50 };
      },
      set: () => undefined,
    });
    try {
      const result = await client().fetchTexts(plan([3, 4], []), 5n);

      expect(result).toBe('reset');
      expect(ranges()).toEqual([[3]]);
    } finally {
      if (original) Object.defineProperty(mock, 'mailbox', original);
    }
  });

  it('a wall-clock step backwards does not extend a stage past its budget', async () => {
    vi.useFakeTimers();
    try {
      mock.mailbox = { uidValidity: 5n, uidNext: 50 };
      mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
      mock.delay = () => 15_000;

      const pending = client().fetchTexts(plan([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], []), 5n);
      // After the first read the wall clock jumps back a day.
      await vi.advanceTimersByTimeAsync(45_000);
      vi.setSystemTime(new Date(Date.now() - 24 * 60 * 60 * 1000));
      const bodies = await settle(pending);
      if (bodies === 'reset') throw new Error('unexpected reset');

      // 15 s per read: reads 1 to 8 start before 120 s, read 9 would start at 120 s.
      expect([...bodies.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns an empty map when the first connection fails', async () => {
    mock.connectError = () => new Error('login refused');

    const bodies = await texts(plan([], U));

    expect(bodies.size).toBe(0);
  });

  it('maps a uid the server no longer returns to unreadable', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetch = () => [source(1), source(3)];

    const bodies = await texts(plan([], [1, 2, 3]));

    expect(bodies.get(2)).toBe('unreadable');
    expect(ranges()).toEqual([[1, 2, 3]]);
    expect(mock.closeCalls).toBe(0);
  });

  it('isolates a FETCH the server refuses', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
    mock.fetchError = (range) => (Array.isArray(range) && range.includes(2) ? new Error('NO') : null);

    const bodies = await texts(plan([], [1, 2, 3]));

    expect(ranges()).toEqual([[1, 2, 3], [1], [2], [3]]);
    expect(bodies.get(2)).toBe('failed');
    expect(textOf(bodies, 1)).toBe('Message 1');
    expect(textOf(bodies, 3)).toBe('Message 3');
    expect(mock.closeCalls).toBe(2);
    expect(mock.logoutCalls).toBe(2);
  });

  it('does not leave an unhandled rejection when the error event wins the race', async () => {
    const socket = Object.assign(new Error('socket reset'), { name: 'SocketError' });
    mock.fetchOneError = new Error('late failure');
    mock.beforeFetchOne = async (emitter) => {
      emitter.emit('error', socket);
      // The abandoned read rejects after the guard already won.
      await new Promise((resolve) => setTimeout(resolve, 10));
    };
    const unhandled: unknown[] = [];
    const listener = (error: unknown): void => {
      unhandled.push(error);
    };
    process.on('unhandledRejection', listener);
    try {
      const error = await client().fetchText(1).catch((caught: unknown) => caught);

      expect(error).toMatchObject({ name: 'MailError', label: 'IT', errorClass: 'SocketError' });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });
});
