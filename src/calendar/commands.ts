import type { MiddlewareFn } from 'grammy';
import type { Message } from 'grammy/types';
import type { BotContext } from '../bot/context';
import { logError, type Logger } from '../logger';
import * as copy from './copy';
import type { CalendarService } from './service';

export interface CalendarCommandOptions {
  /** The one Telegram user who may use /calendar. */
  adminTelegramId: number;
  logger: Logger;
  service: CalendarService;
}

/**
 * `/calendar` with `connect`, `disconnect` or `status`, in a private chat with
 * the admin only. Everyone else, and every group, passes on to the normal
 * path as if the command did not exist. Installed only while the calendar is on.
 */
export function calendarComposer(options: CalendarCommandOptions): MiddlewareFn<BotContext> {
  // One plain middleware, so every other update passes with a single extra step.
  return (ctx, next) => {
    const message = ctx.message;
    const text = message?.text;
    if (message === undefined || text === undefined || !CALENDAR_COMMAND.test(text)) return next();
    const handle = text.match(CALENDAR_COMMAND)?.[1];
    if (handle !== undefined && handle.toLowerCase() !== ctx.me.username.toLowerCase()) return next();
    const from = message.from;
    if (from === undefined || from.is_bot || from.id !== options.adminTelegramId || message.chat.type !== 'private') return next();
    return answer(ctx, text.replace(CALENDAR_COMMAND, '').trim().toLowerCase(), options);
  };
}

/** `/calendar`, optionally `/calendar@thisbot`, followed by nothing or whitespace. */
const CALENDAR_COMMAND = /^\/calendar(?:@(\w+))?(?=\s|$)/i;

async function answer(ctx: BotContext, action: string, options: CalendarCommandOptions): Promise<void> {
  const { service } = options;
  const message = ctx.message as Message;
  try {
    if (action === 'connect') {
      const url = await service.createLink(message.from!.id);
      await ctx.reply(copy.connectPrompt, { reply_markup: { inline_keyboard: [[{ text: copy.connectButton, url }]] } });
    } else if (action === 'disconnect') {
      const result = await service.disconnect();
      await ctx.reply(result === 'disconnected' ? copy.disconnected : result === 'revoke_failed' ? copy.disconnectedRevokeFailed : copy.notConnected);
    } else if (action === 'status') {
      const status = await service.status();
      await ctx.reply(status.connected ? copy.statusConnected(status.email, status.scopes, status.since) : copy.notConnected);
    } else {
      await ctx.reply(copy.help);
    }
  } catch (error) {
    logError(options.logger, error, 'calendar_command_failed');
    await ctx.reply(copy.failed);
  }
}
