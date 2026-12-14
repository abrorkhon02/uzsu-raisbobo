import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImapMailClient } from '../../src/mail/client';
import { decideMailRun, planMailReads } from '../../src/mail/cursor';
import type { MailEnvelope, MailListResult, MailWatchState } from '../../src/mail/types';

// The invariants I1 to I7 documented above `decideMailRun`, checked on the
// real IMAP client (scripted imapflow, no socket) driving the real cursor rule
// run after run, the way the watch does.

const mock = vi.hoisted(() => ({
  fetchCalls: [] as number[][],
  /** Uids whose read fails; every read that includes one fails. */
  failing: new Set<number>(),
  /** Every uid that was set failing since the last reset (for the bound check). */
  everFailing: new Set<number>(),
  /** True: no connection opens at all. */
  down: false,
  reset(): void {
    this.fetchCalls = [];
    this.failing = new Set<number>();
    this.everFailing = new Set<number>();
    this.down = false;
  },
}));

vi.mock('imapflow', async () => {
  const { EventEmitter } = await import('node:events');
  class MockImapFlow extends EventEmitter {
    get mailbox(): { uidValidity: bigint; uidNext: number } {
      return { uidValidity: 5n, uidNext: 1000 };
    }
    connect(): Promise<void> {
      return mock.down ? Promise.reject(new Error('refused')) : Promise.resolve();
    }
    getMailboxLock(): Promise<{ release: () => void }> {
      return Promise.resolve({ release: () => undefined });
    }
    async *fetch(range: number[]): AsyncGenerator<unknown> {
      mock.fetchCalls.push([...range]);
      if (range.some((uid) => mock.failing.has(uid))) {
        for (const uid of mock.failing) mock.everFailing.add(uid);
        throw new Error('NO');
      }
      for (const uid of range) {
        await Promise.resolve();
        yield { uid, source: Buffer.from(`From: A <a@example.org>\r\nSubject: M${uid}\r\n\r\nMessage ${uid}`, 'utf8') };
      }
    }
    close(): void {}
    logout(): Promise<void> {
      return Promise.resolve();
    }
  }
  return { ImapFlow: MockImapFlow };
});

const client = new ImapMailClient({ label: 'IT', host: 'mail.example.org', port: 993, user: 'it@x.org', pass: 'not a real password' });

const envelope = (uid: number): MailEnvelope => ({
  uid,
  fromName: null,
  fromAddress: null,
  subject: `M${uid}`,
  date: new Date(0),
  arrivedAt: new Date(0),
  seen: false,
  messageId: null,
});

interface Harness {
  state: MailWatchState;
  delivered: number[];
  skipped: number;
  covered: number[];
  /** The fetch calls of each run. */
  reads: number[][][];
  retries: boolean[];
  arrive(...uids: number[]): void;
  run(): Promise<void>;
}

/** One mailbox holding `uids`; each run lists what is above the stored cursor. */
function harness(initial: number[], start: MailWatchState): Harness {
  const uids = [...initial];
  const h = {
    state: start,
    delivered: [] as number[],
    skipped: 0,
    covered: [] as number[],
    reads: [] as number[][][],
    retries: [] as boolean[],
    arrive(...more: number[]): void {
      uids.push(...more);
    },
    async run(): Promise<void> {
      const above = uids.filter((uid) => BigInt(uid) > h.state.lastUid);
      const listing: MailListResult = {
        uidValidity: 5n,
        lastUid: above.length === 0 ? h.state.lastUid : BigInt(Math.max(...above)),
        messages: above.map(envelope),
      };
      mock.fetchCalls = [];
      const reads = planMailReads(h.state, listing);
      const fetched = await client.fetchTexts(reads, 5n);
      h.reads.push(mock.fetchCalls);
      if (fetched === 'reset') throw new Error('unexpected reset');
      const plan = decideMailRun(h.state, listing, fetched);
      h.covered = plan.covered;
      h.skipped = plan.skipped;
      h.retries.push(plan.retry);
      for (const text of plan.texts) h.delivered.push(Number(text.text.replace('Message ', '')));
      h.state = plan.next;
    },
  };
  return h;
}

const START: MailWatchState = { uidValidity: 5n, lastUid: 9n, failedUids: {}, owedAfter: 0n };
const state = (lastUid: bigint, failedUids: Record<string, number>, owedAfter: bigint): MailWatchState => ({
  uidValidity: 5n,
  lastUid,
  failedUids,
  owedAfter,
});
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const each = (uids: number[], count: number): Record<string, number> =>
  Object.fromEntries(uids.map((uid) => [String(uid), count]));

/** I6: failed reads and distinct uids of one run. */
function expectBounded(reads: number[][]): void {
  const failed = reads.filter((call) => call.some((uid) => mock.everFailing.has(uid))).length;
  expect(failed).toBeLessThanOrEqual(12);
  expect(new Set(reads.flat()).size).toBeLessThanOrEqual(100);
}

beforeEach(() => {
  mock.reset();
});

describe('mail cursor with the real client (I1 to I7)', () => {
  it('three failing uids before a readable one: the readable one is delivered in the first run (I1, I2; Sol 03ece24)', async () => {
    mock.failing = new Set([10, 11, 12]);
    const h = harness([10, 11, 12, 13], START);

    await h.run();
    expect(h.reads[0]).toEqual([[10, 11, 12, 13], [10], [11], [12], [13]]);
    expect(h.delivered).toEqual([13]);
    expect(h.state).toEqual(state(13n, { '10': 1, '11': 1, '12': 1 }, 0n));
    expect(h.retries[0]).toBe(false);

    h.arrive(14);
    await h.run();
    expect(h.reads[1]).toEqual([[10], [11], [12], [14]]);
    expect(h.state).toEqual(state(14n, { '10': 2, '11': 2, '12': 2 }, 12n));
    expect(h.delivered).toEqual([13, 14]);

    h.arrive(15);
    await h.run();
    expect(h.skipped).toBe(3);
    expect(h.covered).toEqual([10, 11, 12, 15]);
    expect(h.state).toEqual(state(15n, {}, 12n));
    for (const reads of h.reads) expectBounded(reads);
  });

  it('failing uids on both sides of a readable one (I5; Sol b3c0347)', async () => {
    mock.failing = new Set([10, 11, 12, 14]);
    const h = harness(range(10, 14), START);

    await h.run();
    expect(h.reads[0]).toEqual([[10, 11, 12, 13, 14], [10], [11], [12], [13], [14]]);
    expect(h.delivered).toEqual([13]);
    expect(h.state).toEqual(state(14n, { '10': 1, '11': 1, '12': 1, '14': 0 }, 0n));
    expect(h.retries[0]).toBe(false);

    await h.run();
    expect(h.reads[1]).toEqual([[10], [11], [12], [14]]);
    expect(h.state).toEqual(state(14n, { '10': 1, '11': 1, '12': 1, '14': 0 }, 14n));
    expect(h.retries[1]).toBe(true);
    expect(h.delivered).toEqual([13]);

    h.arrive(15);
    await h.run();
    expect(h.state).toEqual(state(15n, { '10': 2, '11': 2, '12': 2, '14': 1 }, 14n));

    h.arrive(16);
    await h.run();
    expect(h.skipped).toBe(3);
    expect(h.state).toEqual(state(16n, { '14': 2 }, 14n));

    h.arrive(17);
    await h.run();
    expect(h.skipped).toBe(1);
    expect(h.state).toEqual(state(17n, {}, 14n));
    expect(h.delivered).toEqual([13, 15, 16, 17]);
    for (const reads of h.reads) expectBounded(reads);
  });

  it('eight failing uids in a row: the budget runs out and the next run continues (I5, I6)', async () => {
    mock.failing = new Set(range(10, 17));
    const h = harness(range(10, 18), START);

    await h.run();
    expect(h.reads[0]).toEqual([range(10, 18), [10], [11], [12], [13], [14]]);
    expect(h.state).toEqual(state(14n, each(range(10, 14), 0), 0n));
    expect(h.retries[0]).toBe(true);
    expect(h.delivered).toEqual([]);

    await h.run();
    expect(h.reads[1]).toEqual([[10], [11], [12], [13], [14], [15, 16, 17, 18], [15], [16], [17], [18]]);
    expect(h.delivered).toEqual([18]);
    expect(h.state).toEqual(state(18n, each(range(10, 17), 1), 14n));
    expect(h.retries[1]).toBe(false);
    for (const reads of h.reads) expectBounded(reads);
  });

  it('every arrangement of failing uids among 10 to 17 delivers each readable uid once within two runs (I5)', async () => {
    const all = range(10, 17);
    for (let mask = 0; mask < 255; mask += 1) {
      mock.reset();
      const failing = all.filter((_, bit) => (mask & (1 << bit)) !== 0);
      const readable = all.filter((uid) => !failing.includes(uid));
      mock.failing = new Set(failing);
      const h = harness(all, START);
      let runs = 0;
      while (runs < 3 && h.delivered.length < readable.length) {
        await h.run();
        runs += 1;
      }
      expect(runs, `failing ${failing.join(',')}`).toBeLessThanOrEqual(2);
      expect([...h.delivered].sort((a, b) => a - b)).toEqual(readable);
      expect(new Set(h.delivered).size).toBe(h.delivered.length);
      expect(h.skipped).toBe(0);
    }
  });

  it('a body outage loses nothing, a count of 2 included (I4; Sol 7d04836)', async () => {
    mock.failing = new Set([8, 10, 11, 12, 13]);
    const h = harness([8, 10, 11, 12, 13], state(9n, { '8': 2 }, 0n));

    await h.run();
    expect(h.reads[0]).toEqual([[8], [10, 11, 12, 13], [10], [11], [12], [13]]);
    expect(h.state).toEqual(state(13n, { '8': 2, '10': 0, '11': 0, '12': 0, '13': 0 }, 8n));
    expect(h.retries[0]).toBe(true);
    expect(h.delivered).toEqual([]);
    expect(h.skipped).toBe(0);

    await h.run();
    expect(h.reads[1]).toEqual([[10], [11], [12], [13], [8]]);
    expect(h.state).toEqual(state(13n, { '8': 2, '10': 0, '11': 0, '12': 0, '13': 0 }, 8n));
    expect(h.retries[1]).toBe(true);

    mock.failing = new Set();
    await h.run();
    expect([...h.delivered].sort((a, b) => a - b)).toEqual([8, 10, 11, 12, 13]);
    expect(h.state).toEqual(state(13n, {}, 8n));
    expect(h.retries[2]).toBe(false);
  });

  it('a mailbox that does not open changes nothing (I4)', async () => {
    mock.down = true;
    const start = state(9n, { '8': 2 }, 0n);
    const h = harness(range(10, 13), start);

    await h.run();
    expect(h.state).toEqual(start);
    expect(h.retries[0]).toBe(true);
    expect(h.delivered).toEqual([]);
  });

  it('owed uids are read round-robin, so a readable one behind six failing ones is reached (I5)', async () => {
    mock.failing = new Set(range(1, 7));
    const h = harness([], state(9n, each(range(1, 8), 0), 0n));

    await h.run();
    expect(h.reads[0]).toEqual([[1], [2], [3], [4], [5], [6]]);
    expect(h.state.owedAfter).toBe(6n);
    expect(h.retries[0]).toBe(true);

    await h.run();
    expect(h.reads[1]).toEqual([[7], [8], [1], [2], [3], [4], [5]]);
    expect(h.delivered).toEqual([8]);
    expect(h.state).toEqual(state(9n, { ...each(range(1, 6), 0), '7': 1 }, 5n));
    expect(h.retries[1]).toBe(false);
    for (const reads of h.reads) expectBounded(reads);
  });
});
