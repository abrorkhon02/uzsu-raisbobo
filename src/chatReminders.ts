import { GrammyError, type Api } from 'grammy';
import { addBerlinDays, type Clock } from './clock';
import { sendHtmlText } from './htmlSend';
import { logError, type Logger } from './logger';
import type { ChatReminder, ReminderRepeat, Store } from './store/types';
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

/** Telegram says the chat is gone or the bot may no longer write there: sending will never work. */
function chatUnreachable(error: unknown): boolean {
  return error instanceof GrammyError && (error.error_code === 403 || (error.error_code === 400 && /chat not found/i.test(error.description)));
}

export interface ChatReminderDeps {
  store: Store;
  api: Pick<Api, 'sendMessage'>;
  logger: Logger;
  clock: Clock;
}

export interface ChatReminderTickResult {
  sent: number;
  missed: number;
  canceled: number;
  retried: number;
}

/**
 * One tick: claims the due reminders and posts each as `⏰ text` in its chat and topic. Logs carry ids and the
 * outcome, never the text.
 */
export async function runChatReminderTick(deps: ChatReminderDeps): Promise<ChatReminderTickResult> {
  const { store, logger, clock } = deps;
  const result: ChatReminderTickResult = { sent: 0, missed: 0, canceled: 0, retried: 0 };
  const now = clock();
  const claimed = await store.claimDueChatReminders(now, BATCH);
  for (const reminder of claimed) {
    try {
      await deliver(deps, reminder, now, result);
    } catch (error) {
      logError(logger, error, 'chat_reminder_failed');
      await store.releaseChatReminder(reminder.id).catch((releaseError: unknown) => logError(logger, releaseError, 'chat_reminder_release_failed'));
    }
  }
  return result;
}

async function deliver(deps: ChatReminderDeps, reminder: ChatReminder, now: Date, result: ChatReminderTickResult): Promise<void> {
  const { store, api, logger } = deps;
  const log = (outcome: string): void => logger.info({ event: 'chat_reminder', id: reminder.id, outcome, attempts: reminder.attempts }, 'chat reminder');
  if (now.getTime() - reminder.dueAt.getTime() > REMINDER_OVERDUE_MS) {
    const next = nextReminderDue(reminder.dueAt, reminder.repeat, now);
    if (next === null) {
      await store.markChatReminderMissed(reminder.id);
      result.missed += 1;
      log('missed_overdue');
    } else {
      await store.rescheduleChatReminder(reminder.id, next);
      result.missed += 1;
      log('skipped_overdue');
    }
    return;
  }
  try {
    await sendHtmlText(api, logger, reminder.chatId, reminder.threadId ?? undefined, `⏰ ${escapeHtml(reminder.text)}`);
  } catch (error) {
    if (chatUnreachable(error)) {
      await store.cancelChatReminder(reminder.id, null);
      result.canceled += 1;
      log('canceled_chat_unreachable');
      return;
    }
    if (reminder.attempts >= REMINDER_MAX_ATTEMPTS) {
      await store.markChatReminderMissed(reminder.id);
      result.missed += 1;
      log('missed_send_failed');
      return;
    }
    await store.releaseChatReminder(reminder.id);
    result.retried += 1;
    log('retry');
    return;
  }
  await store.markChatReminderSent(reminder.id, now, nextReminderDue(reminder.dueAt, reminder.repeat, now));
  result.sent += 1;
  log('sent');
}
