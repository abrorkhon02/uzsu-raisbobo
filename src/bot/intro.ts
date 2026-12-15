import { Composer } from 'grammy';
import type { Access } from '../access';
import { intro } from '../copy';
import { expandableQuote } from '../format/html';
import { logError, type Logger } from '../logger';
import { sendHtmlText } from '../htmlSend';
import { introDetails, type GuideConfig } from '../model/guide';
import type { BotContext } from './context';
import type { GroupAnswers } from './answers';

/** Which introduction a group gets: the exec one, the member one, or the door-only one. */
export type IntroKind = 'exec' | 'member' | 'door';

/** The fixed introduction posted when the bot is added to a group. */
export function introMessage(kind: IntroKind, config: Pick<GuideConfig, 'notion'>): string {
  if (kind === 'door') return intro.doorOnlyLead;
  const lead = kind === 'exec' ? intro.execLead(config.notion) : intro.memberLead;
  return `${lead}\n\n${intro.howToAsk}\n\n${expandableQuote(introDetails(kind, config))}`;
}

/**
 * One introduction when the bot goes from out (left, kicked) to in (member,
 * administrator) in a group of the access register or the door member chat.
 * The door member chat always gets the member introduction, or the door-only
 * one while it answers no questions. A promotion from member to administrator
 * is not an arrival. Unknown chats never reach it: the group guard has already
 * left them.
 */
export function introComposer(options: {
  access: Access;
  logger: Logger;
  memberChatId?: number;
  memberQuestions: boolean;
  guide: Pick<GuideConfig, 'notion'>;
  answers: GroupAnswers;
}): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.on('my_chat_member', async (ctx, next) => {
    const chat = ctx.chat;
    const { old_chat_member: before, new_chat_member: after } = ctx.myChatMember;
    const wasOut = before.status === 'left' || before.status === 'kicked';
    const isIn = after.status === 'member' || after.status === 'administrator';
    const group = options.access.group(chat.id);
    const isDoorChat = chat.id === options.memberChatId;
    const known = group !== undefined || isDoorChat;
    if ((chat.type !== 'group' && chat.type !== 'supergroup') || !known || !wasOut || !isIn) return next();
    const kind: IntroKind = isDoorChat ? (options.memberQuestions ? 'member' : 'door') : group?.kind === 'exec' ? 'exec' : 'member';
    try {
      await sendHtmlText(ctx.api, options.logger, chat.id, undefined, introMessage(kind, options.guide), undefined, (messageId) =>
        options.answers.add(chat.id, messageId),
      );
    } catch (error) {
      logError(options.logger, error, 'intro_failed');
    }
    return next();
  });
  return composer;
}
