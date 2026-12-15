import { Composer } from 'grammy';
import type { Access } from '../access';
import { expandableQuote } from '../format/html';
import { logError, type Logger } from '../logger';
import { sendHtmlText } from '../htmlSend';
import { introDetails, type GuideConfig } from '../model/guide';
import type { BotContext } from './context';

const EXEC_LEAD =
  "👴 Assalomu alaykum, leadership. I'm RaisBobo, the grandpa of UzSU. I read your Notion, keep an eye on your Linear, and touch nothing until you press the button. Everything I can do is below; it's a long list, I've lived a long time.";
const MEMBER_LEAD =
  "👴 Assalomu alaykum. I'm RaisBobo, the grandpa of UzSU. Ask me anything about UzSU and I'll answer briefly, which at my age is a miracle. Everything I can do is below.";
const HOW_TO_ASK = "In here, mention me or reply to one of my messages, otherwise I assume you're talking to someone younger.";

/** The fixed introduction posted when the bot is added to a group. */
export function introMessage(tier: 'exec' | 'member', config: GuideConfig): string {
  return `${tier === 'exec' ? EXEC_LEAD : MEMBER_LEAD}\n\n${HOW_TO_ASK}\n\n${expandableQuote(introDetails(tier, config))}`;
}

/**
 * One introduction when the bot goes from out (left, kicked) to in (member,
 * administrator) in a group of the access register or the door member chat.
 * A promotion from member to administrator is not an arrival. Unknown chats
 * never reach it: the group guard has already left them.
 */
export function introComposer(options: { access: Access; logger: Logger; memberChatId?: number; guide: GuideConfig }): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.on('my_chat_member', async (ctx, next) => {
    const chat = ctx.chat;
    const { old_chat_member: before, new_chat_member: after } = ctx.myChatMember;
    const wasOut = before.status === 'left' || before.status === 'kicked';
    const isIn = after.status === 'member' || after.status === 'administrator';
    const group = options.access.group(chat.id);
    const known = group !== undefined || chat.id === options.memberChatId;
    if (chat.type === 'private' || !known || !wasOut || !isIn) return next();
    const tier = group?.kind === 'exec' ? 'exec' : 'member';
    try {
      await sendHtmlText(ctx.api, options.logger, chat.id, undefined, introMessage(tier, options.guide));
    } catch (error) {
      logError(options.logger, error, 'intro_failed');
    }
    return next();
  });
  return composer;
}
