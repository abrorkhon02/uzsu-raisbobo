import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailBody } from '../../src/mail/types';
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

/** A batch read that must come back as bodies; `timed` runs it under the fake clock. */
async function texts(uids: readonly number[], timed = false): Promise<Map<number, MailBody>> {
  const pending = client().fetchTexts(uids, 5n);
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

    expect(await client().fetchTexts(U, 5n)).toBe('reset');
    expect(mock.fetchCalls).toHaveLength(0);
  });

  it('reads 45 uids as three chunks, one connection each', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);

    const bodies = await texts(U);

    expect(ranges()).toEqual([U.slice(0, 20), U.slice(20, 40), U.slice(40)]);
    expect(mock.connectCalls).toBe(3);
    expect(mock.logoutCalls).toBe(3);
    expect(mock.closeCalls).toBe(0);
    expect(bodies.size).toBe(45);
    expect(textOf(bodies, 1)).toBe('Message 1');
    expect(textOf(bodies, 45)).toBe('Message 45');
  });

  it('isolates one message whose read always hangs and reads all the others (K2)', async () => {
    vi.useFakeTimers();
    try {
      mock.mailbox = { uidValidity: 5n, uidNext: 50 };
      mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
      mock.hang = (range) => Array.isArray(range) && range.includes(25);

      const bodies = await texts(U, true);

      const expected: number[][] = [U.slice(0, 20), U.slice(20, 40)];
      for (let uid = 21; uid <= 40; uid += 1) expected.push([uid]);
      expected.splice(expected.findIndex((r) => r[0] === 25 && r.length === 1), 0, [25]);
      expected.push(U.slice(40));
      expect(ranges()).toEqual(expected);
      expect(ranges()).toHaveLength(24);
      expect(mock.connectCalls).toBe(24);
      expect(mock.closeCalls).toBe(3);
      expect(mock.logoutCalls).toBe(21);
      expect(bodies.size).toBe(45);
      expect(bodies.get(25)).toBe('failed');
      expect(textOf(bodies, 24)).toBe('Message 24');
      expect(textOf(bodies, 26)).toBe('Message 26');
      expect(textOf(bodies, 45)).toBe('Message 45');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads a stalled chunk message by message', async () => {
    vi.useFakeTimers();
    try {
      const uids = U.slice(0, 20);
      mock.mailbox = { uidValidity: 5n, uidNext: 50 };
      mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
      mock.hang = (range) => Array.isArray(range) && range.length === 20;

      const bodies = await texts(uids, true);

      expect(ranges()).toEqual([uids, ...uids.map((uid) => [uid])]);
      expect(ranges()).toHaveLength(21);
      expect(bodies.size).toBe(20);
      expect([...bodies.values()].filter((body) => body === 'failed')).toEqual([]);
      expect(textOf(bodies, 20)).toBe('Message 20');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops after six failed reads', async () => {
    vi.useFakeTimers();
    try {
      mock.mailbox = { uidValidity: 5n, uidNext: 50 };
      mock.hang = () => true;

      const bodies = await texts(U, true);

      expect(ranges()).toEqual([U.slice(0, 20), [1], [1], [2], [2], [3]]);
      expect(Object.fromEntries(bodies)).toEqual({ 1: 'failed', 2: 'failed' });
      expect(bodies.has(3)).toBe(false);
      expect(mock.closeCalls).toBe(6);
      expect(mock.logoutCalls).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts no read after the time budget', async () => {
    vi.useFakeTimers();
    try {
      mock.mailbox = { uidValidity: 5n, uidNext: 50 };
      mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
      mock.hang = (range) => Array.isArray(range) && range.length === 20;
      mock.delay = (range) => (Array.isArray(range) && range.length === 1 ? 15_000 : 0);

      const bodies = await texts(U.slice(0, 20), true);

      expect(ranges()).toHaveLength(8);
      expect([...bodies.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect([...bodies.values()].every((body) => typeof body === 'object')).toBe(true);
      expect(bodies.has(8)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns what it has when the mailbox cannot be opened again', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
    mock.connectError = (call) => (call === 2 ? new Error('login refused') : null);

    const bodies = await texts(U);

    expect([...bodies.keys()]).toEqual(U.slice(0, 20));
    expect(ranges()).toHaveLength(1);
  });

  it('returns an empty map when the first connection fails', async () => {
    mock.connectError = () => new Error('login refused');

    const bodies = await texts(U);

    expect(bodies.size).toBe(0);
  });

  it('maps a uid the server no longer returns to unreadable', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetch = () => [source(1), source(3)];

    const bodies = await texts([1, 2, 3]);

    expect(bodies.get(2)).toBe('unreadable');
    expect(ranges()).toHaveLength(1);
    expect(mock.closeCalls).toBe(0);
  });

  it('isolates a FETCH the server refuses', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 50 };
    mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
    mock.fetchError = (range) => (Array.isArray(range) && range.includes(2) ? new Error('NO') : null);

    const bodies = await texts([1, 2, 3]);

    expect(ranges()).toEqual([[1, 2, 3], [1], [2], [2], [3]]);
    expect(bodies.get(2)).toBe('failed');
    expect(textOf(bodies, 1)).toBe('Message 1');
    expect(textOf(bodies, 3)).toBe('Message 3');
    expect(mock.closeCalls).toBe(3);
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
