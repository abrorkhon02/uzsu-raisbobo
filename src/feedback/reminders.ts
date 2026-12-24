import type { Api } from 'grammy';
import { berlinHour, type Clock } from '../clock';
import type { Logger } from '../logger';
import { HTML_OPTIONS } from '../text';
import { caseLines } from './copy';
import { codeOf, meaningOf } from './errorCode';
import type { CaseStore, Reminder } from './types';

/** Berlin hours: from the first, before the second. */
const FROM_HOUR = 9;
const UNTIL_HOUR = 20;
/** How long to wait when a card may not have its reminder now; each look asks Telegram who is in the groups. */
const RETRY_MS = 10 * 60 * 1000;

export interface FeedbackRemindersOptions {
  api: Pick<Api, 'sendMessage'>;
  cases: Pick<CaseStore, 'waitingCards' | 'takeReminder' | 'returnReminder'>;
  clock: Clock;
  logger: Logger;
}

/** Tells the readers of a case, under its card, that nobody has touched it for days. */
export class FeedbackReminders {
  private retryAt = 0;

  constructor(private readonly options: FeedbackRemindersOptions) {}

  /** Never rejects. */
  async tick(): Promise<void> {
    const { cases, clock, logger } = this.options;
    const now = clock();
    const hour = berlinHour(now);
    if (hour < FROM_HOUR || hour >= UNTIL_HOUR || now.getTime() < this.retryAt) return;
    const count = { sent: 0, lost: 0, later: 0 };
    let left = false;
    try {
      for (const id of await cases.waitingCards()) {
        const reminder = await cases.takeReminder(id);
        const outcome = reminder === null ? null : await this.send(reminder);
        if (outcome !== null) count[outcome] += 1;
        left ||= outcome === null || outcome === 'later';
      }
    } catch (error) {
      left = true;
      logger.error({ event: 'feedback_reminder_failed', code: codeOf(error) }, 'feedback reminders failed');
    }
    if (left) this.retryAt = now.getTime() + RETRY_MS;
    if (count.sent + count.lost + count.later > 0) logger.info({ event: 'feedback_reminded', ...count }, 'feedback reminders sent');
  }

  /** One that Telegram refused, as when the card is gone, or that may have arrived is not sent again. */
  private async send({ copy: { id, chatId, threadId, messageId }, reference, days }: Reminder): Promise<'sent' | 'lost' | 'later'> {
    try {
      await this.options.api.sendMessage(chatId, caseLines.waiting(reference, days), {
        ...HTML_OPTIONS,
        disable_notification: true,
        // Without its card it is not sent at all.
        reply_parameters: { message_id: messageId! },
        ...(threadId === null ? {} : { message_thread_id: threadId }),
      });
      return 'sent';
    } catch (error) {
      if (meaningOf(error) !== 'later') return 'lost';
      await this.options.cases.returnReminder(id);
      return 'later';
    }
  }
}
