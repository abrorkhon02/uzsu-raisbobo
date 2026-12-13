import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImapMailClient, MAIL_BODY_MAX_FAILED_READS } from '../../src/mail/client';
import { decideMailRun, MAIL_STALL_LIMIT } from '../../src/mail/cursor';
import type { MailEnvelope, MailListResult, MailWatchState } from '../../src/mail/types';

// The invariants I1 to I5 documented above `decideMailRun`, checked on the
// real IMAP client (scripted imapflow, no socket) driving the real cursor rule
// run after run, the way the watch does.

const mock = vi.hoisted(() => ({
  fetchCalls: [] as number[][],
  /** Uids whose read fails; every read that includes one fails. */
  failing: new Set<number>(),
  /** True: no connection opens at all. */
  down: false,
  reset(): void {
    this.fetchCalls = [];
    this.failing = new Set<number>();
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
      if (range.some((uid) => mock.failing.has(uid))) throw new Error('NO');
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
  /** Every uid that was passed, with the stored count it had before that run. */
  passed: { uid: number; priorCount: number }[];
  /** The fetch calls of each run. */
  reads: number[][][];
  outcomes: string[];
}

/** One mailbox holding `uids`; each run lists what is above the stored cursor. */
function harness(uids: number[], start: MailWatchState): Harness & { run(): Promise<void> } {
  const h: Harness = { state: start, delivered: [], passed: [], reads: [], outcomes: [] };
  const run = async (): Promise<void> => {
    const messages = uids.filter((uid) => BigInt(uid) > h.state.lastUid).map(envelope);
    const listing: MailListResult = { uidValidity: 5n, lastUid: BigInt(Math.max(...uids)), messages };
    mock.fetchCalls = [];
    const fetched = await client.fetchTexts(
      messages.map((message) => message.uid),
      5n,
      h.state.failedUids,
    );
    h.reads.push(mock.fetchCalls);
    if (fetched === 'reset') throw new Error('unexpected reset');
    const plan = decideMailRun(h.state, listing, fetched);
    h.outcomes.push(plan.outcome);
    if (plan.outcome === 'unread') return;
    if (plan.outcome === 'advance') {
      for (const covered of plan.covered) {
        const body = fetched.get(covered.uid);
        h.passed.push({ uid: covered.uid, priorCount: body === 'failed' ? (h.state.failedUids[String(covered.uid)] ?? 0) : MAIL_STALL_LIMIT });
      }
      for (const text of plan.texts) h.delivered.push(Number(text.text.replace('Message ', '')));
    }
    h.state = plan.next;
  };
  return Object.assign(h, { run });
}

const START: MailWatchState = { uidValidity: 5n, lastUid: 9n, failedUids: {} };

beforeEach(() => {
  mock.reset();
});

describe('mail body read order (I1 to I5)', () => {
  it('three failing uids before a readable one: counts grow every run, 13 is delivered once (I1, I2, I3, I5)', async () => {
    mock.failing = new Set([10, 11, 12]);
    const h = harness([10, 11, 12, 13], START);

    await h.run();
    expect(h.state).toEqual({ uidValidity: 5n, lastUid: 9n, failedUids: { '10': 1, '11': 1 } });
    await h.run();
    expect(h.state).toEqual({ uidValidity: 5n, lastUid: 9n, failedUids: { '10': 2, '11': 2, '12': 1 } });
    expect(h.delivered).toEqual([]);

    for (let run = 3; run <= 6 && h.delivered.length === 0; run += 1) await h.run();

    expect(h.delivered).toEqual([13]);
    expect(h.state.lastUid).toBe(13n);
    expect(h.reads).toHaveLength(4);
    // I1: nothing failing was passed before its own second counted failure.
    for (const entry of h.passed.filter((item) => item.uid < 13)) expect(entry.priorCount).toBeGreaterThanOrEqual(MAIL_STALL_LIMIT);
    // I5: failed reads stay within the budget; every run here reads a failing set plus at most the probe.
    for (const calls of h.reads) expect(calls.length).toBeLessThanOrEqual(MAIL_BODY_MAX_FAILED_READS + 1);
  });

  it('eight consecutive failing uids before a readable one end the same way (I3)', async () => {
    mock.failing = new Set([10, 11, 12, 13, 14, 15, 16, 17]);
    const h = harness([10, 11, 12, 13, 14, 15, 16, 17, 18], START);

    for (let run = 1; run <= 30 && h.delivered.length === 0; run += 1) {
      await h.run();
      // the first run already produced evidence against the head of the batch
      if (run === 1) expect(h.state.failedUids['10']).toBe(1);
    }

    expect(h.delivered).toEqual([18]);
    expect(h.reads.length).toBeLessThanOrEqual(12);
    expect(h.state.lastUid).toBe(18n);
    for (const entry of h.passed.filter((item) => item.uid < 18)) expect(entry.priorCount).toBeGreaterThanOrEqual(MAIL_STALL_LIMIT);
    for (const calls of h.reads) expect(calls.length).toBeLessThanOrEqual(MAIL_BODY_MAX_FAILED_READS + 1);
  });

  it('a readable probe that is the only readable uid: failures count, nothing passes before the limit (I1)', async () => {
    mock.failing = new Set([10, 11]);
    const h = harness([10, 11, 12], START);

    await h.run();
    expect(h.state).toEqual({ uidValidity: 5n, lastUid: 9n, failedUids: { '10': 1, '11': 1 } });
    await h.run();
    expect(h.state).toEqual({ uidValidity: 5n, lastUid: 9n, failedUids: { '10': 2, '11': 2 } });
    expect(h.delivered).toEqual([]);
    await h.run();
    expect(h.state).toEqual({ uidValidity: 5n, lastUid: 12n, failedUids: {} });
    expect(h.delivered).toEqual([12]);
  });

  it('an outage, the probe included, changes no count and no cursor (I4)', async () => {
    const stored: MailWatchState = { uidValidity: 5n, lastUid: 9n, failedUids: { '10': 1 } };
    mock.failing = new Set([10, 11, 12, 13]);
    const failedAll = harness([10, 11, 12, 13], stored);
    await failedAll.run();
    expect(failedAll.state).toEqual(stored);
    expect(failedAll.delivered).toEqual([]);
    for (const calls of failedAll.reads) expect(calls.length).toBeLessThanOrEqual(MAIL_BODY_MAX_FAILED_READS + 1);

    mock.reset();
    mock.down = true;
    const down = harness([10, 11, 12, 13], stored);
    await down.run();
    expect(down.state).toEqual(stored);
    expect(down.outcomes).toEqual(['unread']);
  });

  it('reads the newest uid alone first, then a lowest uid with a stored failure, then the rest (I3, I5)', async () => {
    mock.failing = new Set([10]);
    const h = harness([10, 11, 12], { uidValidity: 5n, lastUid: 9n, failedUids: { '10': 1 } });

    await h.run();

    expect(h.reads[0]).toEqual([[12], [10], [11]]);
  });
});
