import { berlinDate, berlinHour, type Clock } from '../clock';
import { errorSummary, logError, type Logger } from '../logger';
import type { ModelClient } from '../model/client';
import { usageCost } from '../model/cost';
import { maxRequestCostMicroUsd, type SpendLedger } from '../model/spend';
import type { Store } from '../store/types';
import type { Mailbox } from './config';
import type { MailAccess } from './access';
import type { TelegramTargets } from '../format/links';
import { budgetSummary, summariseMail, summaryItems, summaryMessage, summaryRequest, type SummaryResult } from './summarise';
import { decideMailRun, planMailReads } from './cursor';
import { MAX_WATCH_MESSAGES, type MailBodies, type MailBody, type MailClient, type MailText } from './types';

// The twice-a-day mail watch: read what arrived since the stored cursor,
// summarise it with one model call, send the summary to the readers (and to
// the Superheroes topic of a non-confidential mailbox), then move the cursor.
// Only the cursor and the per-mailbox run claim are stored; the log line
// carries counts and the mailbox label, never a subject or a piece of mail
// text.

/** How often the job checks whether a slot is due. */
export const MAIL_WATCH_INTERVAL_MS = 5 * 60 * 1000;
/** The default Berlin hours of the two runs. */
export const DEFAULT_MAIL_WATCH_HOURS: readonly number[] = [7, 18];

const DAY_MS = 24 * 60 * 60 * 1000;
/** Slot rows older than this are no longer claimed by any run and are pruned, as those of the alerts are. */
const MAIL_JOB_TTL_MS = 30 * DAY_MS;
const MAIL_JOB_PREFIX = 'mail:';

export interface MailWatchOptions {
  mailboxes: readonly Mailbox[];
  store: Store;
  model: ModelClient;
  defaultModel: string;
  /** The process's spend guard; summaries draw from its exec pool. */
  spend: SpendLedger;
  clock: Clock;
  logger: Logger;
  /** The Superheroes group chat id, for a non-confidential mailbox's topic. */
  groupChatId: number;
  clientFor: (mailbox: Mailbox) => MailClient;
  /** The one mail access rule; a reader gets a summary only while it lets them read this mailbox. */
  access: Pick<MailAccess, 'mailboxesFor' | 'readerStatus'>;
  send: (chatId: number, threadId: number | undefined, text: string) => Promise<void>;
  /** Our own Telegram chats for the link rule of the summaries. */
  linkTargets: TelegramTargets;
  /** The Berlin hours the watch runs at; defaults to 7 and 18. */
  hours?: readonly number[];
}

/** `YYYY-MM-DD@HH`: one run slot of one Berlin day. */
export function mailWatchSlot(date: string, hour: number): string {
  return `${date}@${String(hour).padStart(2, '0')}`;
}

/** The claim key of one mailbox in one slot. */
export function mailJobKey(date: string, hour: number, label: string): string {
  return `${MAIL_JOB_PREFIX}${mailWatchSlot(date, hour)}:${label}`;
}

/**
 * One tick of the scheduled job. Each mailbox of each slot whose hour has
 * arrived runs once: its own row is the guarantee. An absent key is claimed;
 * inside the slot's own hour a `failed` key is retried; a `running` or
 * `finished` key is never touched. Once the hour has passed, a `failed` key
 * blocks the slot: there is no catch-up of a failed run. An absent key whose
 * hour has passed is still claimed once, which is the catch-up after a
 * restart.
 */
export async function runMailWatchTick(options: MailWatchOptions): Promise<boolean> {
  const now = options.clock();
  const date = berlinDate(now);
  const hour = berlinHour(now);
  await options.store
    .pruneJobRuns(MAIL_JOB_PREFIX, new Date(now.getTime() - MAIL_JOB_TTL_MS))
    .catch((error: unknown) => logError(options.logger, error, 'mail_watch_prune_failed'));
  const hours = [...new Set(options.hours ?? DEFAULT_MAIL_WATCH_HOURS)].sort((a, b) => a - b);
  let ran = false;
  for (const slotHour of hours) {
    if (slotHour > hour) continue;
    // A failure in this same hour may be retried; after the hour a failed
    // row stays and blocks the slot.
    const retryable = slotHour === hour;
    // A mailbox with alerts is served by the 15-minute alert pipeline instead.
    for (const mailbox of options.mailboxes.filter((candidate) => candidate.alerts === undefined)) {
      const key = mailJobKey(date, slotHour, mailbox.label);
      try {
        const claimed = (await options.store.claimJobRun(key, now)) || (retryable && (await options.store.retryJobRun(key, now)));
        if (!claimed) continue;
        ran = true;
        let done = false;
        try {
          await watchMailbox(options, mailbox, now);
          done = true;
          await options.store.finishJobRun(key, now);
        } catch (error) {
          if (error instanceof MailWatchDeferred) {
            // Not a failure of the mailbox: nothing was sent and the cursor
            // stays, so failing the claim only lets the same hour retry it.
            await options.store
              .failJobRun(key)
              .catch((failError: unknown) => logError(options.logger, failError, 'mail_watch_failed'));
            options.logger.info(
              { event: 'mail_watch_deferred', label: mailbox.label, reason: error.reason, covered: error.covered },
              'mail watch batch deferred',
            );
            continue;
          }
          if (done) {
            // The summary already went out: the claim stays running, so no
            // tick repeats it; startup recovery clears it.
            logError(options.logger, error, 'mail_watch_finish_failed');
            continue;
          }
          // failed, so the same hour retries it and a later slot leaves it.
          await options.store
            .failJobRun(key)
            .catch((failError: unknown) => logError(options.logger, failError, 'mail_watch_failed'));
          options.logger.error(
            { event: 'mail_watch_mailbox_failed', label: mailbox.label, err: errorSummary(error) },
            'mailbox watch failed',
          );
        }
      } catch (error) {
        logError(options.logger, error, 'mail_watch_failed');
      }
    }
  }
  return ran;
}

async function watchMailbox(options: MailWatchOptions, mailbox: Mailbox, now: Date): Promise<void> {
  // A membership lookup that failed is not a refusal: fail this mailbox for
  // this attempt, before any fetch and any cursor move, so the same hour
  // retries it rather than skipping a reader who may still be allowed.
  for (const reader of mailbox.readers) {
    if ((await options.access.readerStatus(reader)) === 'unknown') {
      throw new Error('mail_reader_access_unknown');
    }
  }
  // Who may receive this run decides whether a body is read at all. A
  // private-by-default mailbox with no reader left and no group topic is
  // skipped: envelopes only, the cursor moves, no mail text and no model call.
  const destinations = await eligibleDestinations(options, mailbox);
  const client = options.clientFor(mailbox);
  const stored = await options.store.getMailCursor(mailbox.label);
  const since =
    stored === null
      ? ({ kind: 'date', date: new Date(now.getTime() - DAY_MS) } as const)
      : ({ kind: 'cursor', uidValidity: stored.uidValidity, lastUid: stored.lastUid } as const);
  const listing = await client.listSince(since, MAX_WATCH_MESSAGES);

  const wanted = destinations.readers.length > 0 || destinations.topic;
  const reads = planMailReads(stored, listing);
  const fetched: MailBodies | null = !wanted
    ? null
    : reads.owed.length + reads.fresh.length === 0
      ? new Map<number, MailBody>()
      : await client.fetchTexts(reads, listing.uidValidity);
  if (fetched === 'reset') {
    // The mailbox was renumbered between the listing and a body read: the
    // whole batch is void, nothing is delivered and the cursor stays.
    options.logger.warn(
      { event: 'mail_watch_uidvalidity_reset', label: mailbox.label, listed: listing.messages.length },
      'mail uidvalidity changed during the read',
    );
    throw new Error('mail_uidvalidity_changed');
  }
  const plan = decideMailRun(stored, listing, fetched);

  let delivery: Delivery | null = null;
  let summarised = 0;
  if (fetched !== null && plan.covered.length > 0) {
    const summary = plan.texts.length === 0 ? null : await summaryFor(options, plan.covered.length, plan.texts);
    summarised = plan.texts.length;
    delivery = await deliver(
      options,
      mailbox,
      summaryMessage(mailbox.label, plan.covered.length, plan.unreadable + plan.skipped, summary, options.linkTargets),
    );
  }
  // The one cursor write of the run.
  await options.store.setMailCursor(mailbox.label, plan.next);
  if (fetched === null) {
    if (plan.covered.length > 0) {
      options.logger.info(
        { event: 'mail_watch_skipped', label: mailbox.label, covered: plan.covered.length },
        'mail watch skipped: no eligible destination',
      );
    }
    return;
  }
  const owed = Object.keys(plan.next.failedUids).length;
  if (delivery !== null) {
    options.logger.info(
      {
        event: 'mail_watch',
        label: mailbox.label,
        covered: plan.covered.length,
        summarised,
        unreadable: plan.unreadable,
        skipped: plan.skipped,
        deferred: plan.deferred,
        owed,
        delivered: delivery.delivered,
        undelivered: delivery.undelivered,
        failed: delivery.failed,
      },
      'mail watch sent',
    );
  }
  if (plan.retry) {
    options.logger.warn(
      { event: 'mail_watch_stalled', label: mailbox.label, listed: listing.messages.length, owed, blocked: plan.blocked },
      'mail watch read no text',
    );
    throw new Error('mail_body_read_failed');
  }
}

interface Destinations {
  /** Readers allowed by the access rule right now. */
  readers: number[];
  /** True when a non-confidential mailbox posts to its group topic. */
  topic: boolean;
}

/** The destinations of one run, resolved before a body is read. */
async function eligibleDestinations(options: MailWatchOptions, mailbox: Mailbox): Promise<Destinations> {
  const readers: number[] = [];
  for (const reader of mailbox.readers) {
    const allowed = await options.access.mailboxesFor(reader, { id: reader, type: 'private' });
    if (allowed.some((candidate) => candidate.label === mailbox.label)) readers.push(reader);
  }
  const topic = !mailbox.confidential && mailbox.groupTopicId !== undefined && mailbox.groupTopicId > 1;
  return { readers, topic };
}

/** Why a batch was left for a later run rather than summarised now. */
type MailDeferral = 'budget_held' | 'usage_unrecorded';

/**
 * A batch left for a later run: nothing is sent, the cursor stays, and the
 * claim is failed so a later tick of the same hour retries it; once the hour
 * has passed, the next slot covers the batch. It is not a mailbox failure.
 */
class MailWatchDeferred extends Error {
  constructor(
    readonly reason: MailDeferral,
    readonly covered: number,
  ) {
    super(`mail_watch_deferred_${reason}`);
  }
}

/**
 * The summary text or a fixed line in its place. A spent pool gives the
 * budget line. Exec usage that could not be stored, or a pool held only by
 * other calls in flight, defers the batch (MailWatchDeferred), so it is
 * summarised once the store takes the usage or those calls finish, rather
 * than sent without a summary.
 */
async function summaryFor(options: MailWatchOptions, count: number, texts: readonly MailText[]): Promise<string> {
  if (!(await options.spend.flush('exec'))) throw new MailWatchDeferred('usage_unrecorded', count);
  const items = summaryItems(texts);
  const reservation = await options.spend.reserve('exec', maxRequestCostMicroUsd(summaryRequest(options.defaultModel, items)));
  if (reservation === 'held') throw new MailWatchDeferred('budget_held', count);
  if (reservation === 'spent') return budgetSummary();
  let result: SummaryResult;
  try {
    result = await summariseMail(options.model, options.defaultModel, items);
    const { counts, costMicroUsd } = usageCost(options.defaultModel, result.usage);
    // A usage row the store refused stays in the ledger and counts against
    // the pool; the paid summary still goes out rather than being made again.
    // It is booked at the instant the reservation was admitted, so it lands
    // in the month the pool was checked against, even when the call ends in
    // the next one.
    await options.spend.record({
      at: reservation.at,
      pool: 'exec',
      telegramUserId: 0,
      model: options.defaultModel,
      ...counts,
      costMicroUsd,
    });
  } finally {
    reservation.release();
  }
  return result.text.length === 0 ? failedSummary(count) : result.text;
}

function failedSummary(count: number): string {
  return `${count} new messages, summary failed`;
}

interface Delivery {
  delivered: number;
  undelivered: number;
  failed: number;
}

/**
 * The summary to each reader in a private chat, and, for a non-confidential
 * mailbox with a topic, to the Superheroes group. The access rule runs again
 * per reader: one who left the group meanwhile is only counted. A reader who
 * never started the bot (403) is only counted; any other failure is logged by
 * label only and never repeats the summary.
 */
async function deliver(options: MailWatchOptions, mailbox: Mailbox, text: string): Promise<Delivery> {
  const delivery: Delivery = { delivered: 0, undelivered: 0, failed: 0 };
  const send = async (chatId: number, threadId: number | undefined): Promise<void> => {
    try {
      await options.send(chatId, threadId, text);
      delivery.delivered += 1;
    } catch (error) {
      if (isForbidden(error)) delivery.undelivered += 1;
      else {
        delivery.failed += 1;
        options.logger.error(
          { event: 'mail_watch_delivery_failed', label: mailbox.label, err: errorSummary(error) },
          'mail summary delivery failed',
        );
      }
    }
  };
  // Every reader is checked before anything is sent: a lookup that could not
  // be answered fails the attempt with nothing sent, so the cursor stays and
  // the same hour retries. Each reader is checked once more right before
  // their own send, since earlier sends can wait out rate limits; from then
  // on anything but `allowed` skips that reader, because failing the attempt
  // would resend to the readers already served.
  const statuses = await Promise.all(mailbox.readers.map((reader) => options.access.readerStatus(reader)));
  if (statuses.includes('unknown')) throw new Error('mail_reader_access_unknown');
  for (const reader of mailbox.readers) {
    if ((await options.access.readerStatus(reader)) !== 'allowed') {
      delivery.undelivered += 1;
      continue;
    }
    await send(reader, undefined);
  }
  if (!mailbox.confidential && mailbox.groupTopicId !== undefined && mailbox.groupTopicId > 1) {
    await send(options.groupChatId, mailbox.groupTopicId);
  }
  return delivery;
}

/** A 403 from the Bot API: the person never started the bot. */
function isForbidden(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { error_code?: unknown; status?: unknown; code?: unknown };
  return record.error_code === 403 || record.status === 403 || record.code === 403;
}
