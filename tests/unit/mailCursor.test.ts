import { describe, expect, it } from 'vitest';
import { decideMailRun, MAIL_MAX_OWED, MAIL_STALL_LIMIT, planMailReads } from '../../src/mail/cursor';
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
const S = (lastUid: bigint, failedUids: Record<string, number> = {}, owedAfter = 0n): MailWatchState => ({
  uidValidity: 5n,
  lastUid,
  failedUids,
  owedAfter,
});
const L = (lastUid: bigint, uids: number[]): MailListResult => ({ uidValidity: 5n, lastUid, messages: uids.map(E) });
const B = (entries: [number, MailBody][]): Map<number, MailBody> => new Map(entries);
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const each = (uids: number[], count: number): Record<string, number> =>
  Object.fromEntries(uids.map((uid) => [String(uid), count]));

describe('decideMailRun', () => {
  it('advances to the listing cursor when every body was read', () => {
    const plan = decideMailRun(S(9n), L(12n, [10, 11, 12]), B([[10, T], [11, T], [12, T]]));
    expect(plan.covered).toEqual([10, 11, 12]);
    expect(plan.texts).toHaveLength(3);
    expect(plan.next).toEqual(S(12n));
    expect(plan.retry).toBe(false);
  });

  it('advances over an empty listing and keeps the owed uids', () => {
    const plan = decideMailRun(S(10n, { '4': 2 }), L(10n, []), B([]));
    expect(plan.covered).toEqual([]);
    expect(plan.next).toEqual(S(10n, { '4': 2 }));
  });

  it('passes everything when no body was wanted, and keeps the owed state', () => {
    const plan = decideMailRun(S(9n, { '4': 2 }, 4n), L(12n, [10, 11, 12]), null);
    expect(plan.covered).toEqual([10, 11, 12]);
    expect(plan.texts).toHaveLength(0);
    expect(plan.next).toEqual(S(12n, { '4': 2 }, 4n));
    expect(plan.retry).toBe(false);
  });

  it('with no destination and an empty listing, an owed uid stays owed and is read on the next run that has one', () => {
    const skipped = decideMailRun(S(9n, { '8': 1 }, 0n), L(9n, []), null);
    expect(skipped.next).toEqual({ uidValidity: 5n, lastUid: 9n, failedUids: { '8': 1 }, owedAfter: 0n });

    const reads = planMailReads(skipped.next, L(9n, []));
    expect(reads).toEqual({ owed: [8], fresh: [] });
    const later = decideMailRun(skipped.next, L(9n, []), B([[8, T]]));
    expect(later.covered).toEqual([8]);
    expect(later.texts).toHaveLength(1);
    expect(later.next).toEqual({ uidValidity: 5n, lastUid: 9n, failedUids: {}, owedAfter: 8n });
  });

  it('with no destination, a changed UIDVALIDITY still drops the owed state', () => {
    const stored: MailWatchState = { uidValidity: 5n, lastUid: 40n, failedUids: { '2': 2 }, owedAfter: 2n };
    const listing: MailListResult = { uidValidity: 9n, lastUid: 3n, messages: [E(2), E(3)] };
    expect(decideMailRun(stored, listing, null).next).toEqual({ uidValidity: 9n, lastUid: 3n, failedUids: {}, owedAfter: 0n });
  });

  it('starts over, with no owed state, on a changed UIDVALIDITY', () => {
    const stored: MailWatchState = { uidValidity: 5n, lastUid: 40n, failedUids: { '2': 2 }, owedAfter: 2n };
    const listing: MailListResult = { uidValidity: 9n, lastUid: 3n, messages: [E(2), E(3)] };
    const plan = decideMailRun(stored, listing, B([[2, T], [3, T]]));
    expect(plan.next).toEqual({ uidValidity: 9n, lastUid: 3n, failedUids: {}, owedAfter: 0n });
    expect(planMailReads(stored, listing).owed).toEqual([]);
  });

  it('a first run or a changed UIDVALIDITY that stops at the first fresh uid stores that uid minus 1', () => {
    const listing: MailListResult = { uidValidity: 7n, lastUid: 30n, messages: [E(21), E(22)] };
    expect(decideMailRun(null, listing, B([])).next).toEqual({ uidValidity: 7n, lastUid: 20n, failedUids: {}, owedAfter: 0n });
    const stored: MailWatchState = { uidValidity: 5n, lastUid: 40n, failedUids: { '2': 2 }, owedAfter: 2n };
    expect(decideMailRun(stored, listing, B([])).next).toEqual({ uidValidity: 7n, lastUid: 20n, failedUids: {}, owedAfter: 0n });
  });

  it('counts an unreadable message and passes it', () => {
    const plan = decideMailRun(S(9n), L(11n, [10, 11]), B([[10, 'unreadable'], [11, T]]));
    expect(plan.covered).toEqual([10, 11]);
    expect(plan.texts).toHaveLength(1);
    expect(plan.unreadable).toBe(1);
    expect(plan.next).toEqual(S(11n));
  });

  it('orders by uid and stops before a uid with no outcome', () => {
    const listing: MailListResult = { uidValidity: 5n, lastUid: 12n, messages: [E(12), E(10), E(11)] };
    const plan = decideMailRun(S(9n), listing, B([[10, T], [11, T]]));
    expect(plan.covered).toEqual([10, 11]);
    expect(plan.next).toEqual(S(11n));
    expect(plan.retry).toBe(false);
  });

  it('uses the listing cursor when nothing stopped', () => {
    const plan = decideMailRun(S(9n), L(15n, [10]), B([[10, T]]));
    expect(plan.next).toEqual(S(15n));
  });

  it('an unreadable message is no witness (I2)', () => {
    const plan = decideMailRun(S(9n), L(11n, [10, 11]), B([[10, 'failed'], [11, 'unreadable']]));
    expect(plan.next).toEqual(S(11n, { '10': 0 }));
    expect(plan.covered).toEqual([11]);
    expect(plan.retry).toBe(true);
  });

  it('a text read before a failure is no witness (I2)', () => {
    const plan = decideMailRun(S(9n), L(11n, [10, 11]), B([[10, T], [11, 'failed']]));
    expect(plan.next).toEqual(S(11n, { '11': 0 }));
    expect(plan.retry).toBe(false);
  });

  it('gives up only with a count of 2 and a later text (I1)', () => {
    const stored = S(12n, { '10': 2, '11': 1 });
    const given = decideMailRun(stored, L(13n, [13]), B([[10, 'failed'], [11, 'failed'], [13, T]]));
    expect(given.skipped).toBe(1);
    expect(given.covered).toEqual([10, 13]);
    expect(given.next).toEqual(S(13n, { '11': 2 }, 11n));

    const held = decideMailRun(stored, L(13n, [13]), B([[10, 'failed'], [11, 'failed'], [13, 'failed']]));
    expect(held.skipped).toBe(0);
    expect(held.next).toEqual(S(13n, { '10': 2, '11': 1, '13': 0 }, 11n));
    expect(held.retry).toBe(true);
    expect(MAIL_STALL_LIMIT).toBe(2);
  });

  it('stops before a uid with no outcome and ignores a text behind it (I3)', () => {
    const plan = decideMailRun(S(9n), L(12n, [10, 11, 12]), B([[10, T], [12, T]]));
    expect(plan.covered).toEqual([10]);
    expect(plan.next).toEqual(S(10n));
    expect(plan.retry).toBe(false);
  });

  it('an owed uid that was not reached keeps its count; the pointer moves to the last owed uid read (I3)', () => {
    const plan = decideMailRun(S(12n, { '3': 1, '5': 2 }, 3n), L(12n, []), B([[5, 'failed']]));
    expect(plan.next).toEqual(S(12n, { '3': 1, '5': 2 }, 5n));
  });

  it('the owed limit holds the cursor (I6)', () => {
    const bodies = B([
      ...range(1, 6).map((uid): [number, MailBody] => [uid, 'failed']),
      [60, 'failed'],
      [61, T],
      [62, T],
    ]);
    const full = decideMailRun(S(59n, each(range(1, MAIL_MAX_OWED), 1)), L(62n, [60, 61, 62]), bodies);
    expect(full.next.lastUid).toBe(59n);
    expect(Object.keys(full.next.failedUids)).toHaveLength(50);
    expect(full.next.failedUids).toEqual({ ...each(range(1, 6), 2), ...each(range(7, 50), 1) });
    expect(full.next.owedAfter).toBe(6n);
    expect(full.covered).toEqual([]);
    expect(full.deferred).toBe(0);
    expect(full.blocked).toBe(true);
    expect(full.retry).toBe(false);

    const room = decideMailRun(S(59n, each(range(1, 49), 1)), L(62n, [60, 61, 62]), bodies);
    expect(room.next.lastUid).toBe(62n);
    expect(room.next.failedUids['60']).toBe(1);
    expect(room.covered).toEqual([61, 62]);
    expect(room.deferred).toBe(1);
    expect(room.blocked).toBe(false);
  });
});

describe('planMailReads', () => {
  it('owed round-robin and the 100 uid bound (I5, I6)', () => {
    const plan = planMailReads(S(59n, each(range(1, 50), 1), 20n), L(119n, range(60, 119)));
    expect(plan.owed).toHaveLength(50);
    expect(plan.owed[0]).toBe(21);
    expect(plan.owed[49]).toBe(20);
    expect(plan.fresh).toEqual(range(60, 109));
  });
});

/** mulberry32: a seeded generator, so the random runs are repeatable. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('decideMailRun, random runs', () => {
  it('2,000 seeded random runs keep I1 to I4 and I7', () => {
    const random = mulberry32(1);
    const int = (max: number): number => Math.floor(random() * (max + 1));
    for (let round = 0; round < 2000; round += 1) {
      const owedKeys: Record<string, number> = {};
      for (let uid = 1; uid <= 20; uid += 1) if (random() < 0.3) owedKeys[String(uid)] = int(3);
      const stored = S(20n, owedKeys, BigInt(int(20)));
      const listed = range(21, 20 + int(12));
      const listing = L(listed.length > 0 ? BigInt(20 + listed.length) : 20n, listed);
      const queue = [...planMailReads(stored, listing).owed, ...planMailReads(stored, listing).fresh];
      const bodies = new Map<number, MailBody>();
      for (const uid of queue) {
        if (random() < 0.15) break;
        const pick = random();
        bodies.set(uid, pick < 1 / 3 ? T : pick < 2 / 3 ? 'failed' : 'unreadable');
      }
      const plan = decideMailRun(stored, listing, bodies);
      const where = `round ${round}`;
      const lastText = queue.reduce((last, uid, index) => {
        const body = bodies.get(uid);
        return body !== undefined && body !== 'failed' && body !== 'unreadable' ? index : last;
      }, -1);
      const covered = new Set(plan.covered);
      const next = plan.next;

      expect(next.lastUid >= 20n, where).toBe(true);
      for (const key of Object.keys(next.failedUids)) expect(BigInt(key) <= next.lastUid, where).toBe(true);

      const known = [...Object.keys(owedKeys).map(Number), ...listed];
      for (const uid of known) {
        const key = String(uid);
        const body = bodies.get(uid);
        const isOwed = key in owedKeys;
        const states = [covered.has(uid), key in next.failedUids, BigInt(uid) > next.lastUid].filter(Boolean);
        if (body === undefined && isOwed) {
          expect(next.failedUids[key], where).toBe(owedKeys[key]);
        } else if (body === undefined) {
          expect(BigInt(uid) > next.lastUid, where).toBe(true);
        }
        // I3: exactly one place (a uid above the cursor is never also covered or owed).
        expect(states, `${where} uid ${uid}`).toHaveLength(1);

        const index = queue.indexOf(uid);
        const witnessed = body === 'failed' && index < lastText;
        if (isOwed && key in next.failedUids && body !== undefined) {
          const growth = next.failedUids[key]! - owedKeys[key]!;
          expect(growth, where).toBe(witnessed ? 1 : 0);
        }
        if (isOwed && covered.has(uid) && body === 'failed') {
          expect(owedKeys[key]!, where).toBeGreaterThanOrEqual(MAIL_STALL_LIMIT);
          expect(witnessed, where).toBe(true);
        }
        if (!isOwed && key in next.failedUids) expect(next.failedUids[key], where).toBe(witnessed ? 1 : 0);
      }

      if (lastText < 0) {
        expect(plan.skipped, where).toBe(0);
        expect(plan.texts, where).toHaveLength(0);
        for (const [key, count] of Object.entries(next.failedUids)) {
          if (key in owedKeys) expect(count, where).toBe(owedKeys[key]);
          else expect(count, where).toBe(0);
        }
      }
    }
  });
});

describe('a refused connection in the owed stage', () => {
  it('still delivers fresh mail in the same run and the cursor passes it', () => {
    const stored = S(9n, { '8': 0, '9': 0 });
    const listing = L(10n, [10]);
    const bodies = B([[8, 'failed'], [10, T]]);

    expect(planMailReads(stored, listing)).toEqual({ owed: [8, 9], fresh: [10] });
    const plan = decideMailRun(stored, listing, bodies);

    expect(plan.covered).toEqual([10]);
    expect(plan.texts).toHaveLength(1);
    expect(plan.next).toEqual({ uidValidity: 5n, lastUid: 10n, failedUids: { '8': 1, '9': 0 }, owedAfter: 8n });
    expect(plan.retry).toBe(false);
  });
});
