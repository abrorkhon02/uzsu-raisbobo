import type { MailBody, MailEnvelope, MailListResult, MailText, MailWatchState } from './types';

// The one rule that moves a mailbox cursor. Pure: no I/O, no clock. Every
// cursor write of the watch stores `next` of this decision unchanged.

/** Separate runs a uid's own read must have failed before the cursor may pass it. */
export const MAIL_STALL_LIMIT = 2;

export type MailRunPlan =
  | {
      outcome: 'advance';
      next: MailWatchState;
      covered: MailEnvelope[];
      texts: MailText[];
      unreadable: number;
      skipped: number;
      deferred: number;
    }
  | { outcome: 'stall'; next: MailWatchState }
  | { outcome: 'unread' };

/*
 * Invariants of the cursor rule, held together with the read order of
 * `ImapMailClient.fetchTexts` (newest uid probed first, uids with a stored
 * failure read last). Each one has a test (tests/unit/mailBodyOrder.test.ts).
 *
 * I1: a message is passed without a text only after its own read failed in at
 *     least MAIL_STALL_LIMIT earlier qualifying runs.
 * I2: a run is evidence against a uid only if some later uid in that run was
 *     read as text.
 * I3: if any listed uid after the failing ones is readable, every run produces
 *     that evidence within the budget, however many consecutive uids fail
 *     (the probe reads the newest uid first).
 * I4: a run with no text read (outage) changes no count and no cursor.
 * I5: the reads per run stay bounded by the failed-read budget plus at most
 *     one extra probe read.
 */
/**
 * Decides what one run does with the cursor.
 *
 * `bodies` is null when no body was wanted (no eligible destination): every
 * listed message is passed. Otherwise the covered messages are a uid-ordered
 * prefix of the listing: a message with no outcome is never passed. A
 * `'failed'` message is passed only when its own read has failed in at least
 * `MAIL_STALL_LIMIT` earlier runs and this run read some message as a text.
 * A failure counts for a uid only in a run where a later message was read as
 * a text: a run in which no body could be read is an outage and counts
 * against nobody. A run whose first message failed and cannot be passed is a
 * stall: the position stays.
 */
export function decideMailRun(
  stored: MailWatchState | null,
  listing: MailListResult,
  bodies: ReadonlyMap<number, MailBody> | null,
): MailRunPlan {
  const ordered = [...listing.messages].sort((a, b) => a.uid - b.uid);
  const same = stored !== null && stored.uidValidity === listing.uidValidity;
  const prior: Record<string, number> = same ? stored.failedUids : {};
  const end: MailWatchState = { uidValidity: listing.uidValidity, lastUid: listing.lastUid, failedUids: {} };

  if (bodies === null) {
    return { outcome: 'advance', next: end, covered: ordered, texts: [], unreadable: 0, skipped: 0, deferred: 0 };
  }

  let lastText = -1;
  ordered.forEach((envelope, index) => {
    const body = bodies.get(envelope.uid);
    if (body !== undefined && body !== 'failed' && body !== 'unreadable') lastText = index;
  });
  const anyText = lastText >= 0;

  const covered: MailEnvelope[] = [];
  const texts: MailText[] = [];
  let unreadable = 0;
  let skipped = 0;
  for (const envelope of ordered) {
    const body = bodies.get(envelope.uid);
    if (body === undefined) break;
    if (body === 'failed' && !(anyText && (prior[String(envelope.uid)] ?? 0) >= MAIL_STALL_LIMIT)) break;
    covered.push(envelope);
    if (body === 'failed') skipped += 1;
    else if (body === 'unreadable') unreadable += 1;
    else texts.push(body);
  }

  // The counts that stay: for each uid not passed, its earlier count, plus
  // one when its own read failed in this run before a read text.
  const failedUids: Record<string, number> = {};
  for (const [index, envelope] of ordered.entries()) {
    if (index < covered.length) continue;
    const key = String(envelope.uid);
    const body = bodies.get(envelope.uid);
    const before = prior[key] ?? 0;
    if (body === 'failed' && index < lastText) failedUids[key] = before + 1;
    else if ((body === undefined || body === 'failed') && before > 0) failedUids[key] = before;
  }

  if (covered.length === ordered.length) {
    return { outcome: 'advance', next: end, covered, texts, unreadable, skipped, deferred: 0 };
  }
  if (covered.length > 0) {
    const last = covered[covered.length - 1]!;
    return {
      outcome: 'advance',
      next: { uidValidity: listing.uidValidity, lastUid: BigInt(last.uid), failedUids },
      covered,
      texts,
      unreadable,
      skipped,
      deferred: ordered.length - covered.length,
    };
  }
  const first = ordered[0]!;
  if (bodies.get(first.uid) === 'failed') {
    const base = same
      ? { uidValidity: stored.uidValidity, lastUid: stored.lastUid }
      : { uidValidity: listing.uidValidity, lastUid: BigInt(first.uid - 1) };
    return { outcome: 'stall', next: { ...base, failedUids } };
  }
  return { outcome: 'unread' };
}
