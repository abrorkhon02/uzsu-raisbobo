import type { MailBody, MailEnvelope, MailListResult, MailText, MailWatchState } from './types';

// The one rule that moves a mailbox cursor. Pure: no I/O, no clock. Every
// cursor write of the watch stores `next` of this decision unchanged.

/** Runs in a row that may stall at one position; the next run passes the unread message. */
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

/**
 * Decides what one run does with the cursor.
 *
 * `bodies` is null when no body was wanted (no eligible destination): every
 * listed message is passed. Otherwise the covered messages are a uid-ordered
 * prefix of the listing: a message with no outcome is never passed. A
 * `'failed'` message is passed only when a later message was read as a text in
 * the same run, or when the previous runs already stalled at this position
 * `MAIL_STALL_LIMIT` times. A run whose first message failed and cannot be
 * passed is a stall: the position stays and the counter grows.
 */
export function decideMailRun(
  stored: MailWatchState | null,
  listing: MailListResult,
  bodies: ReadonlyMap<number, MailBody> | null,
): MailRunPlan {
  const ordered = [...listing.messages].sort((a, b) => a.uid - b.uid);
  const same = stored !== null && stored.uidValidity === listing.uidValidity;
  const stalls = same ? stored.stalledRuns : 0;
  const end: MailWatchState = { uidValidity: listing.uidValidity, lastUid: listing.lastUid, stalledRuns: 0 };

  if (bodies === null) {
    return { outcome: 'advance', next: end, covered: ordered, texts: [], unreadable: 0, skipped: 0, deferred: 0 };
  }

  const force = stalls >= MAIL_STALL_LIMIT;
  let lastText = -1;
  ordered.forEach((envelope, index) => {
    const body = bodies.get(envelope.uid);
    if (body !== undefined && body !== 'failed' && body !== 'unreadable') lastText = index;
  });

  const covered: MailEnvelope[] = [];
  const texts: MailText[] = [];
  let unreadable = 0;
  let skipped = 0;
  for (const [index, envelope] of ordered.entries()) {
    const body = bodies.get(envelope.uid);
    if (body === undefined) break;
    if (body === 'failed' && !force && index > lastText) break;
    covered.push(envelope);
    if (body === 'failed') skipped += 1;
    else if (body === 'unreadable') unreadable += 1;
    else texts.push(body);
  }

  if (covered.length === ordered.length) {
    return { outcome: 'advance', next: end, covered, texts, unreadable, skipped, deferred: 0 };
  }
  if (covered.length > 0) {
    const last = covered[covered.length - 1]!;
    return {
      outcome: 'advance',
      next: { uidValidity: listing.uidValidity, lastUid: BigInt(last.uid), stalledRuns: 0 },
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
    return { outcome: 'stall', next: { ...base, stalledRuns: stalls + 1 } };
  }
  return { outcome: 'unread' };
}
