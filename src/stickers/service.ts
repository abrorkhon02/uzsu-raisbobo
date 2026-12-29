import { GrammyError, type Api } from 'grammy';
import type { Clock } from '../clock';
import type { LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import { berlinDate } from '../reminders/dates';
import type { Store } from '../store/types';
import type { StickerConfig, StickerMoment } from './config';
import { WeekTasks } from './week';

export interface StickerOptions {
  config: StickerConfig | null;
  store: Pick<Store, 'stickers' | 'claimJobRun' | 'finishJobRun'>;
  api: Pick<Api, 'sendSticker'>;
  logger: Logger;
  clock: Clock;
}

export interface StickerTarget {
  /** Who caused it: their switch counts, and their one sticker a day. */
  userId: number;
  chatId: number;
  threadId?: number | undefined;
}

/** Why Telegram left a sticker out. */
function causeOf(error: unknown): 'blocked' | 'forbidden' | 'unknown_file' | 'failed' {
  if (!(error instanceof GrammyError)) return 'failed';
  if (error.error_code === 403) return 'blocked';
  if (/not enough rights|STICKERS_FORBIDDEN/i.test(error.description)) return 'forbidden';
  return /file identifier|file_id|remote file/i.test(error.description) ? 'unknown_file' : 'failed';
}

/**
 * The stickers Rais sends on his own, at fixed moments: silently, after the words, at most one a Berlin day in a chat
 * and for a person. Nothing here throws or is tried again, so a sticker never gets in the way of an answer.
 */
export class Stickers {
  readonly week: WeekTasks;

  constructor(private readonly options: StickerOptions) {
    this.week = new WeekTasks(options.clock);
  }

  /** Whether any sticker can ever be sent. */
  get configured(): boolean {
    return Object.keys(this.options.config?.stickers ?? {}).length > 0;
  }

  /**
   * Notes a task its assignee finished and names the sticker it earns, to be sent once the result has arrived: `done`
   * for the last open task of the week, `tea` for the third of the day. A task that was overdue earns none.
   */
  async finished(userId: number, issue: LinearIssue): Promise<StickerMoment | null> {
    if (!this.configured) return null;
    const { store, clock, logger } = this.options;
    const today = berlinDate(clock());
    try {
      const last = issue.assigneeEmail != null && this.week.finish(issue.assigneeEmail, issue.id, today);
      const count = await store.stickers.finished(userId, today, issue.id);
      if (this.overdue(issue)) return null;
      return last ? 'done' : count === 3 ? 'tea' : null;
    } catch (error) {
      logError(logger, error, 'sticker_count_failed');
      return null;
    }
  }

  overdue({ dueDate }: LinearIssue): boolean {
    return dueDate !== null && dueDate < berlinDate(this.options.clock());
  }

  /** The first private greeting of a newly confirmed person, once for good. */
  async peek(userId: number): Promise<void> {
    await this.send('peek', { userId, chatId: userId }, `sticker-peek:${userId}`);
  }

  async send(moment: StickerMoment, { userId, chatId, threadId }: StickerTarget, onceKey?: string): Promise<void> {
    const file = this.options.config?.stickers[moment];
    if (file === undefined) return;
    const { store, api, logger, clock } = this.options;
    try {
      if (await store.stickers.isOff(userId)) return;
      if (onceKey !== undefined) {
        if (!(await store.claimJobRun(onceKey, clock()))) return;
        await store.finishJobRun(onceKey, clock());
      }
      if (!(await store.stickers.claim(berlinDate(clock()), chatId, userId))) return;
    } catch (error) {
      logError(logger, error, 'sticker_claim_failed');
      return;
    }
    try {
      await api.sendSticker(chatId, file, { disable_notification: true, ...(threadId === undefined ? {} : { message_thread_id: threadId }) });
    } catch (error) {
      logError(logger, error, 'sticker_left_out', { reason: causeOf(error) });
    }
  }
}
