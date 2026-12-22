import type { Message } from 'grammy/types';
import type { Access } from '../access';
import type { Clock } from '../clock';
import { stranger } from '../copy';
import { logError, type Logger } from '../logger';
import type { BotContext } from './context';

/** One greeting per person in this long. */
export const STRANGER_REPEAT_MS = 24 * 60 * 60 * 1000;
/** People remembered as greeted; the one greeted longest ago is dropped first. */
export const MAX_REMEMBERED_STRANGERS = 1000;

/** What a person can write or send; a service message has none of these. */
const CONTENT = [
  'text', 'photo', 'document', 'voice', 'audio', 'video', 'video_note', 'animation', 'sticker', 'contact', 'location', 'venue', 'poll', 'dice', 'game', 'story', 'paid_media', 'checklist',
] as const satisfies readonly (keyof Message)[];

/**
 * The one rule for people Rais does not know: in a private chat, while the
 * member tier is on, a person whom fresh lookups prove to have no access gets
 * one fixed greeting a day. Nothing is stored but the time, in memory.
 */
export class Strangers {
  private readonly greeted = new Map<number, number>();

  constructor(private readonly deps: { access: Access; clock: Clock; logger: Logger }) {}

  /**
   * True when the sender has no access and the message needs nothing further.
   * The claim comes before any lookup, so messages arriving together give one
   * greeting; it is given back unless a greeting was attempted. `hasAccess` is
   * the ordinary gate, which spares a known person the fresh lookups.
   */
  async answer(ctx: BotContext, hasAccess: () => Promise<boolean>): Promise<boolean> {
    const message = ctx.message;
    const { access, clock, logger } = this.deps;
    if (message === undefined || message.from === undefined || message.chat.type !== 'private') return false;
    if (access.register.members === null || !CONTENT.some((key) => message[key] !== undefined)) return false;
    const userId = message.from.id;
    const now = clock().getTime();
    const last = this.greeted.get(userId);
    if (last !== undefined && now - last < STRANGER_REPEAT_MS) return false;
    this.greeted.delete(userId);
    this.greeted.set(userId, now);
    if (await hasAccess()) {
      this.greeted.delete(userId);
      return false;
    }
    // Null means Telegram could not be asked: silence, and the next message is checked again.
    if ((await access.provenTier(userId, { fresh: true }))?.kind !== 'none') {
      this.greeted.delete(userId);
      return true;
    }
    for (const oldest of this.greeted.keys()) {
      if (this.greeted.size <= MAX_REMEMBERED_STRANGERS) break;
      this.greeted.delete(oldest);
    }
    try {
      await ctx.reply(stranger.text, { reply_markup: { inline_keyboard: [[stranger.button]] } });
      logger.info({ event: 'stranger_answered' }, 'stranger answered');
    } catch (error) {
      logError(logger, error, 'stranger_answer_failed');
    }
    return true;
  }
}
