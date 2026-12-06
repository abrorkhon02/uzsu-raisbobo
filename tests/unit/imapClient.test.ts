import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImapMailClient, MAIL_BODY_CHUNK_SIZE } from '../../src/mail/client';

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
    released: 0,
    errorListeners: -1,
    mailbox: { uidValidity: 5n, uidNext: 101 },
    search: (_criteria: unknown): number[] => [],
    fetch: (_range: unknown): MockMessage[] => [],
    hang: (_range: unknown): boolean => false,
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
      state.released = 0;
      state.errorListeners = -1;
      state.mailbox = { uidValidity: 5n, uidNext: 101 };
      state.search = () => [];
      state.fetch = () => [];
      state.hang = () => false;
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
      return Promise.resolve();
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
  });

  it('reads a batch of uids with one connection, one lock and one fetch', async () => {
    mock.mailbox = { uidValidity: 5n, uidNext: 10 };
    mock.fetch = () => [source(1), source(2), source(3)];

    const texts = await client().fetchTexts([1, 2, 3]);

    expect(mock.connectCalls).toBe(1);
    expect(mock.lockCalls).toHaveLength(1);
    expect(mock.fetchCalls).toHaveLength(1);
    expect(mock.fetchCalls[0]).toMatchObject({ range: [1, 2, 3] });
    expect(mock.fetchCalls[0]!.options).toEqual({ uid: true });
    expect(mock.logoutCalls).toBe(1);
    expect(texts.get(1)?.text).toBe('Message 1');
    expect(texts.get(2)?.text).toBe('Message 2');
    expect(texts.get(3)?.text).toBe('Message 3');
  });

  it('gives every chunk of twenty uids its own deadline and keeps the other chunks', async () => {
    vi.useFakeTimers();
    try {
      const uids = Array.from({ length: 45 }, (_, index) => index + 1);
      mock.mailbox = { uidValidity: 5n, uidNext: 46 };
      mock.fetch = (range) => (Array.isArray(range) ? range.map(source) : []);
      // The middle chunk hangs past its deadline.
      mock.hang = (range) => Array.isArray(range) && range[0] === MAIL_BODY_CHUNK_SIZE + 1;

      const pending = client().fetchTexts(uids);
      // The hung chunk is given its full deadline; every timer that follows
      // (the third chunk's and the logout's) resolves at once.
      await vi.runAllTimersAsync();
      const texts = await pending;

      expect(mock.connectCalls).toBe(1);
      expect(mock.fetchCalls.map((call) => call.range)).toEqual([
        uids.slice(0, 20),
        uids.slice(20, 40),
        uids.slice(40, 45),
      ]);
      expect(texts.get(1)?.text).toBe('Message 1');
      expect(texts.get(20)?.text).toBe('Message 20');
      expect(texts.get(21)).toBeNull();
      expect(texts.get(40)).toBeNull();
      expect(texts.get(41)?.text).toBe('Message 41');
      expect(texts.get(45)?.text).toBe('Message 45');
    } finally {
      vi.useRealTimers();
    }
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
