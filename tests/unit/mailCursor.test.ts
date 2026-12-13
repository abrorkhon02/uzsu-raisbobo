import { describe, expect, it } from 'vitest';
import { decideMailRun } from '../../src/mail/cursor';
import type { MailBody, MailEnvelope, MailListResult, MailText, MailWatchState } from '../../src/mail/types';

const ENVELOPE: MailEnvelope = {
  uid: 10,
  fromName: 'Amina',
  fromAddress: 'amina@example.org',
  subject: 'Hall booking',
  date: new Date('2026-11-08T08:00:00.000Z'),
  arrivedAt: new Date('2026-11-08T08:00:00.000Z'),
  seen: false,
  messageId: '<one@example.org>',
};
const T: MailText = {
  from: 'Amina <amina@example.org>',
  to: 'it@studentsunion.uz',
  subject: 'Hall booking',
  date: ENVELOPE.date,
  text: 'The hall is booked for Friday.',
  attachments: [],
};

const E = (uid: number): MailEnvelope => ({ ...ENVELOPE, uid });
const S = (lastUid: bigint, failedUids: Record<string, number> = {}): MailWatchState => ({
  uidValidity: 5n,
  lastUid,
  failedUids,
});
const L = (lastUid: bigint, uids: number[]): MailListResult => ({ uidValidity: 5n, lastUid, messages: uids.map(E) });
const B = (entries: [number, MailBody][]): Map<number, MailBody> => new Map(entries);
const uidsOf = (envelopes: MailEnvelope[]): number[] => envelopes.map((envelope) => envelope.uid);

function advance(plan: ReturnType<typeof decideMailRun>) {
  if (plan.outcome !== 'advance') throw new Error(`expected advance, got ${plan.outcome}`);
  return plan;
}

describe('decideMailRun', () => {
  it('advances to the listing cursor when every body was read', () => {
    const plan = advance(decideMailRun(S(9n), L(12n, [10, 11, 12]), B([[10, T], [11, T], [12, T]])));
    expect(uidsOf(plan.covered)).toEqual([10, 11, 12]);
    expect(plan.texts).toHaveLength(3);
    expect(plan.next).toEqual(S(12n));
  });

  it('advances over an empty listing and clears the counts', () => {
    const plan = advance(decideMailRun(S(10n, { '10': 2 }), L(10n, []), B([])));
    expect(plan.covered).toEqual([]);
    expect(plan.next).toEqual(S(10n));
  });

  it('passes everything when no body was wanted', () => {
    const plan = advance(decideMailRun(S(9n), L(12n, [10, 11, 12]), null));
    expect(uidsOf(plan.covered)).toEqual([10, 11, 12]);
    expect(plan.texts).toHaveLength(0);
    expect(plan.next).toEqual(S(12n));
  });

  it('stops before the first unreached uid', () => {
    const plan = advance(decideMailRun(S(9n), L(12n, [10, 11, 12]), B([[10, T]])));
    expect(uidsOf(plan.covered)).toEqual([10]);
    expect(plan.deferred).toBe(2);
    expect(plan.next).toEqual(S(10n));
  });

  it('never passes a uid that fails for the first time, even with a later text', () => {
    const plan = decideMailRun(S(9n), L(12n, [10, 11, 12]), B([[10, 'failed'], [11, T], [12, T]]));
    expect(plan).toEqual({ outcome: 'stall', next: S(9n, { '10': 1 }) });
  });

  it('delivers the readable prefix and holds the cursor at a first-time failure', () => {
    const plan = advance(decideMailRun(S(9n), L(12n, [10, 11, 12]), B([[10, T], [11, 'failed'], [12, T]])));
    expect(uidsOf(plan.covered)).toEqual([10]);
    expect(plan.skipped).toBe(0);
    expect(plan.deferred).toBe(2);
    expect(plan.next).toEqual(S(10n, { '11': 1 }));
  });

  it('does not count a failure with no text read after it', () => {
    const plan = advance(decideMailRun(S(9n), L(12n, [10, 11, 12]), B([[10, T], [11, 'failed']])));
    expect(uidsOf(plan.covered)).toEqual([10]);
    expect(plan.deferred).toBe(2);
    expect(plan.next).toEqual(S(10n));
  });

  it('treats a run where every body failed as an outage: no count, no advance', () => {
    expect(decideMailRun(S(9n), L(11n, [10, 11]), B([[10, 'failed'], [11, 'failed']]))).toEqual({
      outcome: 'stall',
      next: S(9n),
    });
    expect(decideMailRun(S(9n, { '10': 5 }), L(11n, [10, 11]), B([[10, 'failed'], [11, 'failed']]))).toEqual({
      outcome: 'stall',
      next: S(9n, { '10': 5 }),
    });
  });

  it('counts the second failure of the same uid', () => {
    expect(decideMailRun(S(9n, { '10': 1 }), L(11n, [10, 11]), B([[10, 'failed'], [11, T]]))).toEqual({
      outcome: 'stall',
      next: S(9n, { '10': 2 }),
    });
  });

  it('passes a uid whose own read failed in the limit of earlier runs, and the newer mail', () => {
    const plan = advance(decideMailRun(S(9n, { '10': 2 }), L(12n, [10, 11, 12]), B([[10, 'failed'], [11, T], [12, T]])));
    expect(uidsOf(plan.covered)).toEqual([10, 11, 12]);
    expect(plan.texts).toHaveLength(2);
    expect(plan.skipped).toBe(1);
    expect(plan.next).toEqual(S(12n));
  });

  it('does not pass a long-failing uid in an outage run', () => {
    const plan = decideMailRun(S(9n, { '10': 2 }), L(11n, [10, 11]), B([[10, 'failed'], [11, 'failed']]));
    expect(plan.outcome).toBe('stall');
  });

  it('does not pass a first-time failure behind a long-failing one', () => {
    const plan = advance(
      decideMailRun(S(9n, { '10': 2 }), L(13n, [10, 11, 12, 13]), B([[10, 'failed'], [11, 'failed'], [12, T], [13, T]])),
    );
    expect(uidsOf(plan.covered)).toEqual([10]);
    expect(plan.skipped).toBe(1);
    expect(plan.deferred).toBe(3);
    expect(plan.next).toEqual(S(10n, { '11': 1 }));
  });

  it('keeps the count of a uid the read did not reach', () => {
    const plan = advance(decideMailRun(S(9n, { '11': 1 }), L(12n, [10, 11, 12]), B([[10, T]])));
    expect(plan.next).toEqual(S(10n, { '11': 1 }));
  });

  it('changes nothing when the first message was not reached', () => {
    for (const stored of [S(9n), S(9n, { '10': 2 }), null]) {
      expect(decideMailRun(stored, L(10n, [10]), B([]))).toEqual({ outcome: 'unread' });
    }
  });

  it('pins the position on a first-run stall', () => {
    const listing: MailListResult = { uidValidity: 7n, lastUid: 30n, messages: [E(21), E(22)] };
    expect(decideMailRun(null, listing, B([[21, 'failed']]))).toEqual({
      outcome: 'stall',
      next: { uidValidity: 7n, lastUid: 20n, failedUids: {} },
    });
  });

  it('starts over, with no counts, on a changed UIDVALIDITY', () => {
    const stored = { uidValidity: 5n, lastUid: 40n, failedUids: { '2': 2 } };
    const listing: MailListResult = { uidValidity: 9n, lastUid: 3n, messages: [E(2), E(3)] };
    expect(decideMailRun(stored, listing, B([[2, 'failed'], [3, T]]))).toEqual({
      outcome: 'stall',
      next: { uidValidity: 9n, lastUid: 1n, failedUids: { '2': 1 } },
    });
  });

  it("takes the new mailbox's cursor on a changed UIDVALIDITY", () => {
    const stored = { uidValidity: 5n, lastUid: 40n, failedUids: { '2': 2 } };
    const listing: MailListResult = { uidValidity: 9n, lastUid: 3n, messages: [E(2), E(3)] };
    const plan = advance(decideMailRun(stored, listing, B([[2, T], [3, T]])));
    expect(plan.next).toEqual({ uidValidity: 9n, lastUid: 3n, failedUids: {} });
  });

  it('counts an unreadable message and passes it', () => {
    const plan = advance(decideMailRun(S(9n), L(11n, [10, 11]), B([[10, 'unreadable'], [11, T]])));
    expect(uidsOf(plan.covered)).toEqual([10, 11]);
    expect(plan.texts).toHaveLength(1);
    expect(plan.unreadable).toBe(1);
    expect(plan.next).toEqual(S(11n));
  });

  it('an unreadable message is no witness', () => {
    expect(decideMailRun(S(9n), L(11n, [10, 11]), B([[10, 'failed'], [11, 'unreadable']]))).toEqual({
      outcome: 'stall',
      next: S(9n),
    });
  });

  it('orders by uid', () => {
    const listing: MailListResult = { uidValidity: 5n, lastUid: 12n, messages: [E(12), E(10), E(11)] };
    const plan = advance(decideMailRun(S(9n), listing, B([[10, T], [11, T]])));
    expect(uidsOf(plan.covered)).toEqual([10, 11]);
    expect(plan.deferred).toBe(1);
    expect(plan.next).toEqual(S(11n));
  });

  it('uses the listing cursor, not the last uid, when all is covered', () => {
    const plan = advance(decideMailRun(S(9n), L(15n, [10]), B([[10, T]])));
    expect(plan.next).toEqual(S(15n));
  });
});
