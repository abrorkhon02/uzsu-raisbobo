import { berlinDate, berlinMonthStart, TIME_ZONE, type Clock } from '../clock';
import { errorSummary, logError, type Logger } from '../logger';
import type { ModelClient } from '../model/client';
import { costMicroUsd, tokenCounts } from '../model/cost';
import type { Store } from '../store/types';
import type { Mailbox } from './config';
import type { MailAccess } from './access';
import { budgetSummary, summariseMail, summaryItems, summaryMessage } from './summarise';
import { MAX_WATCH_MESSAGES, type MailClient, type MailText } from './types';

// The twice-a-day mail watch: read what arrived since the stored cursor,
// summarise it with one model call, send the summary to the readers (and to
// the Superheroes topic of a non-confidential mailbox), then move the cursor.
// Only the cursor and the slot claim are stored; the log line carries counts
// and the mailbox label, never a subject or a piece of mail text.

/** How often the job checks whether a slot is due. */
export const MAIL_WATCH_INTERVAL_MS = 5 * 60 * 1000;
/** The default Berlin hours of the two runs. */
export const DEFAULT_MAIL_WATCH_HOURS: readonly number[] = [7, 18];

const DAY_MS = 24 * 60 * 60 * 1000;

const hourFormat = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', hourCycle: 'h23' });

/** The Berlin wall-clock hour of an instant, 0 to 23. */
function berlinHour(instant: Date): number {
  return Number(hourFormat.format(instant));
}

export interface MailWatchOptions {
  mailboxes: readonly Mailbox[];
  store: Store;
  model: ModelClient;
  defaultModel: string;
  monthlyBudgetUsd: number;
  clock: Clock;
  logger: Logger;
  /** The Superheroes group chat id, for a non-confidential mailbox's topic. */
  groupChatId: number;
  clientFor: (mailbox: Mailbox) => MailClient;
  /** The one mail access rule; a reader gets a summary only while it lets them read this mailbox. */
  access: Pick<MailAccess, 'mailboxesFor'>;
  send: (chatId: number, threadId: number | undefined, text: string) => Promise<void>;
  /** The Berlin hours the watch runs at; defaults to 7 and 18. */
  hours?: readonly number[];
}

/** `YYYY-MM-DD@HH`: one run slot of one Berlin day. */
export function mailWatchSlot(date: string, hour: number): string {
  return `${date}@${String(hour).padStart(2, '0')}`;
}

/**
 * One tick of the scheduled job. Every slot whose hour has arrived and whose
 * day-slot is not yet claimed runs once. A run with a failed mailbox releases
 * its claim, so a later tick of the same hour tries again.
 */
export async function runMailWatchTick(options: MailWatchOptions): Promise<boolean> {
  const now = options.clock();
  const date = berlinDate(now);
  const hour = berlinHour(now);
  const hours = [...new Set(options.hours ?? DEFAULT_MAIL_WATCH_HOURS)].sort((a, b) => a - b);
  let ran = false;
  for (const slotHour of hours) {
    if (slotHour > hour) continue;
    const slot = mailWatchSlot(date, slotHour);
    let claimed = false;
    try {
      claimed = await options.store.claimMailWatchRun(slot);
      if (!claimed) continue;
      ran = true;
      const failed = await runMailboxes(options, now);
      if (failed > 0) await options.store.releaseMailWatchRun(slot);
    } catch (error) {
      if (claimed) {
        await options.store
          .releaseMailWatchRun(slot)
          .catch((releaseError: unknown) => logError(options.logger, releaseError, 'mail_watch_release_failed'));
      }
      logError(options.logger, error, 'mail_watch_failed');
    }
  }
  return ran;
}

/** Every mailbox in turn; a failure in one does not stop the others. Returns the failed count. */
async function runMailboxes(options: MailWatchOptions, now: Date): Promise<number> {
  let failed = 0;
  for (const mailbox of options.mailboxes) {
    try {
      await watchMailbox(options, mailbox, now);
    } catch (error) {
      failed += 1;
      options.logger.error(
        { event: 'mail_watch_mailbox_failed', label: mailbox.label, err: errorSummary(error) },
        'mailbox watch failed',
      );
    }
  }
  return failed;
}

async function watchMailbox(options: MailWatchOptions, mailbox: Mailbox, now: Date): Promise<void> {
  const client = options.clientFor(mailbox);
  const stored = await options.store.getMailCursor(mailbox.label);
  const since =
    stored === null
      ? ({ kind: 'date', date: new Date(now.getTime() - DAY_MS) } as const)
      : ({ kind: 'cursor', uidValidity: stored.uidValidity, lastUid: stored.lastUid } as const);
  const result = await client.listSince(since, MAX_WATCH_MESSAGES);
  const cursor = { uidValidity: result.uidValidity, lastUid: result.lastUid };
  if (result.messages.length === 0) {
    await options.store.setMailCursor(mailbox.label, cursor);
    return;
  }

  const texts: MailText[] = [];
  let unreadable = 0;
  for (const envelope of result.messages) {
    try {
      const text = await client.fetchText(envelope.uid);
      if (text === null) unreadable += 1;
      else texts.push(text);
    } catch {
      unreadable += 1;
    }
  }

  const message = summaryMessage(
    mailbox.label,
    result.messages.length,
    await summaryFor(options, now, result.messages.length, texts),
  );

  const delivery = await deliver(options, mailbox, message);
  await options.store.setMailCursor(mailbox.label, cursor);
  options.logger.info(
    {
      event: 'mail_watch',
      label: mailbox.label,
      messages: result.messages.length,
      delivered: delivery.delivered,
      undelivered: delivery.undelivered,
      failed: delivery.failed,
      unreadable,
    },
    'mail watch sent',
  );
}

async function summaryFor(
  options: MailWatchOptions,
  now: Date,
  count: number,
  texts: readonly MailText[],
): Promise<string> {
  if (texts.length === 0) return `${count} new messages, summary failed`;
  const budget = Math.round(options.monthlyBudgetUsd * 1_000_000);
  if ((await options.store.costSince(berlinMonthStart(now))) >= budget) return budgetSummary(count);
  const result = await summariseMail(options.model, options.defaultModel, summaryItems(texts));
  const counts = tokenCounts(result.usage);
  await options.store.recordUsage({
    at: now,
    telegramUserId: 0,
    model: options.defaultModel,
    ...counts,
    costMicroUsd: costMicroUsd(options.defaultModel, counts),
  });
  return result.text.length === 0 ? `${count} new messages, summary failed` : result.text;
}

interface Delivery {
  delivered: number;
  undelivered: number;
  failed: number;
}

/**
 * The summary to each reader in a private chat, and, for a non-confidential
 * mailbox with a topic, to the Superheroes group. A reader who never started
 * the bot (403) is only counted; any other failure is logged by label only
 * and never repeats the summary.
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
  for (const reader of mailbox.readers) {
    // A private chat's id is the person's id; a reader who no longer passes
    // the access rule (left Superheroes, removed from people.json) is skipped.
    const allowed = await options.access.mailboxesFor(reader, { id: reader, type: 'private' });
    if (!allowed.some((candidate) => candidate.label === mailbox.label)) {
      delivery.undelivered += 1;
      continue;
    }
    await send(reader, undefined);
  }
  if (!mailbox.confidential && mailbox.groupTopicId !== undefined) await send(options.groupChatId, mailbox.groupTopicId);
  return delivery;
}

/** A 403 from the Bot API: the person never started the bot. */
function isForbidden(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { error_code?: unknown; status?: unknown; code?: unknown };
  return record.error_code === 403 || record.status === 403 || record.code === 403;
}
