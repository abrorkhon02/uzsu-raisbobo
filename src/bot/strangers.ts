import type { Message } from 'grammy/types';
import type { Access } from '../access';
import type { Clock } from '../clock';
import { stranger } from '../copy';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import type { BotContext } from './context';
import { withoutRetry } from './rateLimitRetry';

/** One greeting per person in this long. */
export const STRANGER_REPEAT_MS = 24 * 60 * 60 * 1000;
/** A person who was checked and not greeted is not checked again for this long. */
export const STRANGER_CHECK_MS = 60 * 1000;
/** People remembered as checked or greeted; the one checked longest ago is dropped first. */
export const MAX_REMEMBERED_STRANGERS = 1000;

/** What a person can write or send; a service message has none of these. */
const CONTENT = [
  'text', 'photo', 'document', 'voice', 'audio', 'video', 'video_note', 'animation', 'sticker', 'contact', 'location', 'venue', 'poll', 'dice', 'game', 'story', 'paid_media', 'checklist',
] as const satisfies readonly (keyof Message)[];

/**
 * The one rule for people Rais does not know: while the member tier is on, a
 * person who is on no record and whom fresh lookups prove to have no access
 * gets one fixed greeting a day. Nothing is stored but a time, in memory.
 */
export class Strangers {
  /** Until when each person is left alone. */
  private readonly quiet = new Map<number, number>();

  constructor(private readonly deps: { access: Access; people: People; store: Store; clock: Clock; logger: Logger }) {}

  /**
   * For a private message of a sender the ordinary gate gave no tier. The claim
   * comes before the first await, so messages arriving together give one
   * greeting; it lasts a minute unless a greeting is attempted.
   */
  async greet(ctx: BotContext): Promise<void> {
    const message = ctx.message;
    const { access, clock, logger } = this.deps;
    if (message === undefined || message.from === undefined) return;
    if (access.register.members === null || !CONTENT.some((key) => message[key] !== undefined)) return;
    const userId = message.from.id;
    const now = clock().getTime();
    if ((this.quiet.get(userId) ?? 0) > now) return;
    this.leaveAlone(userId, now + STRANGER_CHECK_MS);
    try {
      if (await this.onRecord(userId)) return;
    } catch (error) {
      // Somebody who may be on record is not greeted.
      logError(logger, error, 'stranger_record_failed');
      return;
    }
    // Null means Telegram could not be asked: silence.
    if ((await access.provenTier(userId, { fresh: true, retry: false }))?.kind !== 'none') return;
    this.leaveAlone(userId, now + STRANGER_REPEAT_MS);
    try {
      const signal = withoutRetry(new AbortController().signal) as unknown as Parameters<BotContext['reply']>[2];
      await ctx.reply(stranger.text, { reply_markup: { inline_keyboard: [[stranger.button]] } }, signal);
      logger.info({ event: 'stranger_answered' }, 'stranger answered');
    } catch (error) {
      logError(logger, error, 'stranger_answer_failed');
    }
  }

  private leaveAlone(userId: number, until: number): void {
    this.quiet.delete(userId);
    this.quiet.set(userId, until);
    for (const oldest of this.quiet.keys()) {
      if (this.quiet.size <= MAX_REMEMBERED_STRANGERS) break;
      this.quiet.delete(oldest);
    }
  }

  /**
   * Whether Rais knows of this person, whatever Telegram says now: listed in
   * people.json or as an exec, in the register of people by Telegram id, or
   * last seen as a member of a registered group.
   */
  private async onRecord(userId: number): Promise<boolean> {
    const { access, people, store } = this.deps;
    if (people.byTelegramId(userId) !== undefined || access.register.exec.includes(userId)) return true;
    if ((await store.findRegisterPersonByContact({ telegramId: userId })) !== null) return true;
    const registered = new Set(access.register.groups.map((group) => group.chatId));
    return (await store.listGroupMemberships()).some((row) => row.telegramId === userId && row.status !== 'left' && registered.has(row.chatId));
  }
}
