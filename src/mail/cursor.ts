import {
  MAX_WATCH_MESSAGES,
  type MailBody,
  type MailListResult,
  type MailReadPlan,
  type MailText,
  type MailWatchState,
} from './types';

// The one rule that moves a mailbox cursor. Pure: no I/O, no clock. Two
// functions own it: `planMailReads` (which uids, in which order) and
// `decideMailRun` (what the outcomes mean, the one next state). Every cursor
// write of the watch stores `next` of the decision unchanged.

/** Counted failures a uid's own read must already have before a further witnessed failure gives it up. */
export const MAIL_STALL_LIMIT = 2;
/** Most uids owed at once; beyond it the cursor holds. */
export const MAIL_MAX_OWED = 50;

export interface MailRunPlan {
  next: MailWatchState;
  /** Settled uids (delivered as text, counted unreadable, or given up), ascending. */
  covered: number[];
  /** The texts of the settled uids, in uid order. */
  texts: MailText[];
  unreadable: number;
  /** Uids given up. */
  skipped: number;
  /** Fresh uids newly owed. */
  deferred: number;
  /** The run read no text and left mail unread or owed without a counted failure: fail the claim. */
  retry: boolean;
  /** The owed limit holds the cursor. */
  blocked: boolean;
}

/*
 * Invariants of the cursor rule. Terms. Settled: delivered as text, counted
 * unreadable, or given up. Owed: a key of `failedUids` (a uid at or below
 * `lastUid` still to be read). Witnessed: the uid's own single read failed and
 * a text was read later in the same run, in read order. Each one has a test
 * (tests/unit/mailBodyOrder.test.ts, tests/unit/mailCursor.test.ts).
 *
 * I1 (give up): a uid is given up only in a run where its own read is
 *    witnessed, and only when its stored count is at least MAIL_STALL_LIMIT.
 *    Its own read has then failed in three separate witnessed runs.
 * I2 (count): a count grows only by a witnessed failure, by exactly 1 per run.
 *    An unreadable message is never a witness.
 * I3 (conservation): after a run every uid that was listed or owed is exactly
 *    one of: settled in this run, a key of `next.failedUids`, or above
 *    `next.lastUid`. A uid with no outcome keeps its place.
 * I4 (outage): a run that reads no text grows no count, gives up nothing and
 *    delivers no text. It may only move uids whose own read failed from above
 *    the cursor into `failedUids` with count 0.
 * I5 (progress): in every run where the mailbox opens, the lowest unread uid
 *    gets an outcome and the cursor passes it (while fewer than MAIL_MAX_OWED
 *    uids are owed), and at least one owed uid is read, in round-robin order. With fewer than MAIL_MAX_OWED failing uids
 *    outstanding every readable uid is delivered once, except that a summary
 *    already accepted by Telegram can be sent again whenever the cursor is
 *    not durably stored after it, whether the write fails or the process
 *    stops before or during the write; a retry in the same hour or the next slot repeats it.
 * I6 (bounds): one run reads at most MAX_WATCH_MESSAGES uids, bounded failed
 *    reads per stage and a bounded time per stage (ImapMailClient.fetchTexts);
 *    `failedUids` never holds more than MAIL_MAX_OWED keys.
 * I7 (monotonic): for one UIDVALIDITY `lastUid` never decreases and every key
 *    of `failedUids` is at or below `lastUid`. A changed UIDVALIDITY drops
 *    `failedUids` and `owedAfter`.
 */

function isText(body: MailBody | undefined): body is MailText {
  return body !== undefined && body !== 'failed' && body !== 'unreadable';
}

function listedUids(listing: MailListResult): number[] {
  return listing.messages.map((message) => message.uid).sort((a, b) => a - b);
}

/** Which uids one run reads, in which order: owed round-robin first, then fresh. */
export function planMailReads(stored: MailWatchState | null, listing: MailListResult): MailReadPlan {
  const same = stored !== null && stored.uidValidity === listing.uidValidity;
  const prior: Record<string, number> = same ? stored.failedUids : {};
  const keys = Object.keys(prior)
    .map(Number)
    .sort((a, b) => a - b);
  const after = same ? Number(stored.owedAfter) : 0;
  const owed = [...keys.filter((uid) => uid > after), ...keys.filter((uid) => uid <= after)];
  const fresh = listedUids(listing)
    .filter((uid) => !(String(uid) in prior))
    .slice(0, Math.max(0, MAX_WATCH_MESSAGES - owed.length));
  return { owed, fresh };
}

/**
 * Decides what one run does with the cursor. `bodies` is null when no body
 * was wanted (no eligible destination): every listed message is passed and
 * the stored debt is kept (a changed UIDVALIDITY drops it).
 */
export function decideMailRun(
  stored: MailWatchState | null,
  listing: MailListResult,
  bodies: ReadonlyMap<number, MailBody> | null,
): MailRunPlan {
  const same = stored !== null && stored.uidValidity === listing.uidValidity;
  const prior: Record<string, number> = same ? stored.failedUids : {};
  const listed = listedUids(listing);

  if (bodies === null) {
    // Debt is kept (same UIDVALIDITY only): the owed uids are read on the next
    // run that has a destination.
    const lastUid = same && stored.lastUid > listing.lastUid ? stored.lastUid : listing.lastUid;
    return {
      next: {
        uidValidity: listing.uidValidity,
        lastUid,
        failedUids: same ? { ...stored.failedUids } : {},
        owedAfter: same ? stored.owedAfter : 0n,
      },
      covered: listed,
      texts: [],
      unreadable: 0,
      skipped: 0,
      deferred: 0,
      retry: false,
      blocked: false,
    };
  }

  const plan = planMailReads(stored, listing);
  const queue = [...plan.owed, ...plan.fresh];
  let lastText = -1;
  queue.forEach((uid, index) => {
    if (isText(bodies.get(uid))) lastText = index;
  });
  const witnessed = (index: number): boolean => index < lastText;

  const nextOwed: Record<string, number> = {};
  let owedAfter = same ? stored.owedAfter : 0n;
  const settled = new Map<number, MailText | null>();
  let unreadable = 0;
  let skipped = 0;
  let deferred = 0;
  const settle = (uid: number, body: MailBody): void => {
    if (isText(body)) settled.set(uid, body);
    else {
      settled.set(uid, null);
      unreadable += 1;
    }
  };

  plan.owed.forEach((uid, index) => {
    const key = String(uid);
    const count = prior[key] ?? 0;
    const body = bodies.get(uid);
    if (body === undefined) {
      nextOwed[key] = count;
      return;
    }
    owedAfter = BigInt(uid);
    if (body === 'failed') {
      if (witnessed(index) && count >= MAIL_STALL_LIMIT) {
        settled.set(uid, null);
        skipped += 1;
      } else nextOwed[key] = count + (witnessed(index) ? 1 : 0);
    } else settle(uid, body);
  });

  const freshAll = listed.filter((uid) => !(String(uid) in prior));
  let lastUid = same
    ? stored.lastUid
    : freshAll.length > 0
      ? BigInt(freshAll[0]! - 1)
      : listing.lastUid;
  let stopped = false;
  let blocked = false;
  for (const [j, uid] of freshAll.entries()) {
    const body = j < plan.fresh.length ? bodies.get(uid) : undefined;
    if (body === undefined) {
      stopped = true;
      break;
    }
    if (body === 'failed') {
      if (Object.keys(nextOwed).length >= MAIL_MAX_OWED) {
        stopped = true;
        blocked = true;
        break;
      }
      nextOwed[String(uid)] = witnessed(plan.owed.length + j) ? 1 : 0;
      deferred += 1;
    } else settle(uid, body);
    lastUid = BigInt(uid);
  }
  if (!stopped) lastUid = listing.lastUid;

  const covered = [...settled.keys()].sort((a, b) => a - b);
  const texts = covered.map((uid) => settled.get(uid)).filter((body): body is MailText => body !== null && body !== undefined);
  const retry = lastText < 0 && (stopped || Object.values(nextOwed).some((count) => count === 0));
  return {
    next: { uidValidity: listing.uidValidity, lastUid, failedUids: nextOwed, owedAfter },
    covered,
    texts,
    unreadable,
    skipped,
    deferred,
    retry,
    blocked,
  };
}
