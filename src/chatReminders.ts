import { GrammyError, type Api } from 'grammy';
import { addBerlinDays, type Clock } from './clock';
import { filterLinks, unaskedPolicy, type TelegramTargets } from './format/links';
import { sendHtmlText } from './htmlSend';
import { logError, type Logger } from './logger';
import { REMINDER_CLAIM_LEASE_MS, type ChatReminder, type ReminderRepeat, type Store } from './store/types';
import { escapeHtml } from './text';

export const CHAT_REMINDER_TICK_MS = 60 * 1000;
/** A reminder this long past due (the bot was down) is not sent. */
export const REMINDER_OVERDUE_MS = 6 * 60 * 60 * 1000;
/** Sends tried for one due time before the reminder counts as missed. */
export const REMINDER_MAX_ATTEMPTS = 3;
const BATCH = 20;

const STEP_DAYS: Record<Exclude<ReminderRepeat, 'none'>, number> = { daily: 1, weekly: 7 };

/**
 * The first occurrence of a repeat after `now`, counted from the original due time so the Berlin wall-clock time
 * holds across daylight-saving changes. Null for a reminder that does not repeat.
 */
export function nextReminderDue(dueAt: Date, repeat: ReminderRepeat, now: Date): Date | null {
  if (repeat === 'none') return null;
  const step = STEP_DAYS[repeat];
  let k = 1;
  let next = addBerlinDays(dueAt, step);
  while (next <= now) {
    k += 1;
    next = addBerlinDays(dueAt, step * k);
  }
  return next;
}

/**
 * Telegram says the chat is gone or the bot may no longer write there: sending will never work. A group that moved to a
 * new id is not one of these: its reminder is retried like any failed send, so a repeating one lives on.
 */
export function chatUnreachable(error: unknown): boolean {
  return error instanceof GrammyError && (error.error_code === 403 || (error.error_code === 400 && /chat not found|message thread not found/i.test(error.description)));
}

export interface ChatReminderDeps {
  store: Store;
  api: Pick<Api, 'sendMessage'>;
  logger: Logger;
  clock: Clock;
  /** Our own Telegram chats: t.me links to them stay clickable in a reminder. */
  linkTargets?: TelegramTargets;
}

export interface ChatReminderTickResult {
  sent: number;
  missed: number;
  canceled: number;
  retried: number;
}

/**
 * One tick: claims the due reminders and posts each as `⏰ text` in its chat and topic. Logs carry ids and the
 * outcome, never the text. Every claim completion is fenced with the claim time this tick holds.
 */
export async function runChatReminderTick(deps: ChatReminderDeps): Promise<ChatReminderTickResult> {
  const { store, logger, clock } = deps;
  const result: ChatReminderTickResult = { sent: 0, missed: 0, canceled: 0, retried: 0 };
  const claimed = await store.claimDueChatReminders(clock(), BATCH);
  for (const reminder of claimed) {
    try {
      await deliver(deps, reminder, result);
    } catch (error) {
      logError(logger, error, 'chat_reminder_failed');
      if (reminder.claimedAt) {
        await store
          .releaseChatReminder(reminder.id, reminder.claimedAt)
          .catch((releaseError: unknown) => logError(logger, releaseError, 'chat_reminder_release_failed'));
      }
    }
  }
  return result;
}

async function deliver(deps: ChatReminderDeps, reminder: ChatReminder, result: ChatReminderTickResult): Promise<void> {
  const { store, api, logger, clock } = deps;
  const log = (outcome: string): void => logger.info({ event: 'chat_reminder', id: reminder.id, outcome, attempts: reminder.attempts }, 'chat reminder');
  const claimedAt = reminder.claimedAt;
  if (claimedAt === null) return;
  let now = clock();
  if (now.getTime() - claimedAt.getTime() >= REMINDER_CLAIM_LEASE_MS) {
    log('lease_expired');
    return;
  }
  if (now.getTime() - reminder.dueAt.getTime() > REMINDER_OVERDUE_MS) {
    const next = nextReminderDue(reminder.dueAt, reminder.repeat, now);
    if (next === null) {
      await store.markChatReminderMissed(reminder.id, claimedAt);
      result.missed += 1;
      log('missed_overdue');
    } else {
      await store.rescheduleChatReminder(reminder.id, claimedAt, next);
      result.missed += 1;
      log('skipped_overdue');
    }
    return;
  }
  try {
    // The text was written by the model: only trusted links stay clickable and no @handle pings.
    await sendHtmlText(api, logger, reminder.chatId, reminder.threadId ?? undefined, filterLinks(`⏰ ${escapeHtml(reminder.text)}`, unaskedPolicy(deps.linkTargets)));
  } catch (error) {
    now = clock();
    if (chatUnreachable(error)) {
      await store.cancelChatReminder(reminder.id, null);
      result.canceled += 1;
      log('canceled_chat_unreachable');
      return;
    }
    if (reminder.attempts >= REMINDER_MAX_ATTEMPTS) {
      const next = nextReminderDue(reminder.dueAt, reminder.repeat, now);
      if (next === null) {
        await store.markChatReminderMissed(reminder.id, claimedAt);
        log('missed_send_failed');
      } else {
        await store.rescheduleChatReminder(reminder.id, claimedAt, next);
        log('skipped_send_failed');
      }
      result.missed += 1;
      return;
    }
    await store.releaseChatReminder(reminder.id, claimedAt);
    result.retried += 1;
    log('retry');
    return;
  }
  // The message is out: from here the claim is never released, so a failed bookkeeping write cannot cause a resend
  // before the lease runs out.
  result.sent += 1;
  now = clock();
  try {
    await store.markChatReminderSent(reminder.id, claimedAt, now, nextReminderDue(reminder.dueAt, reminder.repeat, now));
    log('sent');
  } catch (error) {
    logError(logger, error, 'chat_reminder_mark_sent_failed');
  }
}
