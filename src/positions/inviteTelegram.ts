import type { MiddlewareFn } from 'grammy';
import type { Message } from 'grammy/types';
import type { BotContext } from '../bot/context';
import { logError, type Logger } from '../logger';
import { HTML_OPTIONS } from '../text';
import type { InviteService } from './inviteService';

/** `/start` with something as long as a code, cut or whole; every other `/start` is not about an invite. */
const START = /^\/start(?:@(\w+))?\s+([A-Za-z0-9_-]{16,64})\s*$/;
/** A whole code after `/start` anywhere in a text, or in a link to the bot or to the form, also a link written inside the address of the share sheet. What follows does not count: a mark of the text, as "_", may stand right behind it. */
const CODES = /(\/start(?:@\w+)?\s+|(?:[?&]|%3f|%26)start(?:=|%3d)|(?:[#&?]|%23|%26|%3f)invite(?:=|%3d))([A-Za-z0-9_-]{43})/gi;

/** Covers every code in the texts and links of a message, from Telegram or from the app, at its length, so that the marks of the text still fit. */
export function coverCodes<T>(value: T): T {
  if (typeof value === 'string') return value.replace(CODES, (_all, before: string, code: string) => before + '\u2022'.repeat(code.length)) as T;
  if (typeof value === 'object' && value !== null) {
    const fields = value as Record<string, unknown>;
    for (const [key, held] of Object.entries(fields)) fields[key] = coverCodes(held);
  }
  return value;
}

/**
 * Answers `/start` with the code of an invite in a private chat, for anybody. It stands before everything that keeps or
 * reads a message, and nothing after it sees a code, also not one shared into a group or quoted in a reply.
 */
export function invitesComposer({ invites, background, logger }: { invites: Pick<InviteService, 'greeting'>; background: (work: () => Promise<void>) => void; logger: Logger }): MiddlewareFn<BotContext> {
  return async (ctx, next) => {
    const start = codeOf(ctx.message, ctx.me.username);
    for (const message of [ctx.message, ctx.editedMessage, ctx.channelPost, ctx.editedChannelPost]) coverCodes(message);
    if (start === null) return next();
    // Outside the update loop, so a slow lookup holds up nobody else.
    background(async () => {
      try {
        const answer = await invites.greeting(start.userId, start.code);
        if (answer !== null) await ctx.reply(answer.text, { ...HTML_OPTIONS, ...(answer.keys === undefined ? {} : { reply_markup: answer.keys }) });
      } catch (error) {
        logError(logger, error, 'invite_greeting_failed');
      }
    });
  };
}

function codeOf(message: Message | undefined, me: string): { userId: number; code: string } | null {
  if (message?.text === undefined || message.from === undefined || message.chat.type !== 'private' || message.chat.id !== message.from.id || message.forward_origin !== undefined) return null;
  const [, bot, code] = START.exec(message.text) ?? [];
  if (code === undefined || (bot !== undefined && bot.toLowerCase() !== me.toLowerCase())) return null;
  return { userId: message.from.id, code };
}
