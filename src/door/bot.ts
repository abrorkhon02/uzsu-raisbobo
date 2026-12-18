import { Composer, type Api } from 'grammy';
import type { ChatMember } from 'grammy/types';
import type { BotContext } from '../bot/context';
import type { GroupAnswers } from '../bot/answers';
import { carriesFile, isForwarded } from '../bot/attachments';
import { carriesVoice } from '../bot/voice';
import { isIgnoredMessage, mentionsBot, passUnaddressed, repliedBotMessage, whatsNewArgument } from '../bot/messages';
import { logError, type Logger } from '../logger';
import { parseCallbackData } from '../services/actions';
import type { Store } from '../store/types';
import { visibleLength, type Pick } from '../text';
import * as copy from './copy';
import { HTML_OPTIONS } from './html';
import { DONE_PREFIX, type DoorService } from './service';

export interface DoorBotOptions {
  service: DoorService;
  store: Store;
  logger: Logger;
  /** The member chat: the only group where the door works. */
  memberChatId: number;
  pick: Pick;
  /**
   * True when the member chat is also a registered `members` group: text
   * addressed to RaisBobo there goes on to member Q&A.
   */
  memberQuestions: boolean;
  /** RaisBobo's own answers in group chats: a reply to one of them is a question, a reply to a door message is not. */
  answers: GroupAnswers;
}

/** Keeps the /pending answer well below Telegram's 4096 characters. */
const PENDING_BUDGET = 3500;

const joinDate = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** Whether the person is in the group: a member, an administrator, the owner, or restricted but still inside. */
function isInside(member: ChatMember): boolean {
  if (member.status === 'restricted') return member.is_member;
  return member.status === 'creator' || member.status === 'administrator' || member.status === 'member';
}

/** Whether the person currently owns or administers the member chat, asked of Telegram each time. */
async function isGroupAdmin(api: Api, logger: Logger, chatId: number, userId: number): Promise<boolean> {
  try {
    const member = await api.getChatMember(chatId, userId);
    return member.status === 'creator' || member.status === 'administrator';
  } catch (error) {
    logError(logger, error, 'admin_check_failed');
    return false;
  }
}

/**
 * The door work of the member chat. Everything that happens in that chat is
 * handled here and goes no further, except a question to RaisBobo (a
 * mention, or a reply to one of its answers) when `memberQuestions` is on:
 * that goes on to member Q&A. With it off, RaisBobo answers no question there. The
 * `chat_member` update is the main source of joins and leaves (it also covers
 * people approved through a join request); the service messages are the
 * fallback, and repeats are absorbed by the service. Outside the member chat
 * only the private /pending command is handled; every other update goes on.
 */
export function doorComposer(options: DoorBotOptions): Composer<BotContext> {
  const { service, store, logger, memberChatId, pick, memberQuestions, answers } = options;
  const composer = new Composer<BotContext>();

  // The Done button. A press on a message RaisBobo can no longer read has no chat and is stale.
  composer.callbackQuery(new RegExp(`^${DONE_PREFIX}(\\d{1,15})$`), async (ctx, next) => {
    if (ctx.chat !== undefined && ctx.chat.id !== memberChatId) return next();
    const userId = Number(ctx.match[1]);
    const result = await service.press(ctx.from.id, userId, ctx.callbackQuery.message?.message_id);
    switch (result) {
      case 'done':
        await ctx.answerCallbackQuery();
        break;
      case 'not_new_member':
        await ctx.answerCallbackQuery({ text: pick(copy.toast.notNewMember), show_alert: true });
        break;
      case 'already_done':
        await ctx.answerCallbackQuery({ text: pick(copy.toast.alreadyDone) });
        break;
      case 'stale':
        await ctx.answerCallbackQuery({ text: copy.toast.stale });
        break;
    }
  });

  composer.chatType('private').command('pending', async (ctx) => {
    if (!(await isGroupAdmin(ctx.api, logger, memberChatId, ctx.from.id))) {
      await ctx.reply(pick(copy.pending.notAdmin), HTML_OPTIONS);
      return;
    }
    const members = (await store.listPendingMembers()).filter((member) => !service.isObserver(member.userId));
    if (members.length === 0) {
      await ctx.reply(pick(copy.pending.none), HTML_OPTIONS);
      return;
    }
    const lines: string[] = [];
    let used = visibleLength(copy.pending.header(members.length));
    for (const member of members) {
      const line = `${lines.length + 1}. ${copy.mention(member)} · ${joinDate.format(member.joinedAt)}`;
      if (used + visibleLength(line) > PENDING_BUDGET) break;
      used += visibleLength(line) + 1;
      lines.push(line);
    }
    const hidden = members.length - lines.length;
    await ctx.reply(
      [copy.pending.header(members.length), ...lines, ...(hidden > 0 ? [copy.pending.more(hidden)] : [])].join('\n'),
      HTML_OPTIONS,
    );
  });

  const inMemberChat = new Composer<BotContext>();

  inMemberChat.on('chat_member', async (ctx) => {
    const { old_chat_member: before, new_chat_member: after } = ctx.chatMember;
    if (!isInside(before) && isInside(after)) await service.join(after.user);
    // Voluntary only when the person is the one who made the change.
    else if (isInside(before) && !isInside(after)) await service.leave(after.user, ctx.chatMember.from.id === after.user.id);
  });

  inMemberChat.on('message:new_chat_members', async (ctx) => {
    for (const user of ctx.message.new_chat_members) await service.join(user);
  });

  inMemberChat.on('message:left_chat_member', async (ctx) => {
    await service.leave(ctx.message.left_chat_member, ctx.message.from?.id === ctx.message.left_chat_member.id);
  });

  // A confirmation card press goes on to the action service while the chat is a registered members group, where
  // Rais posts meeting cards. Any other button press in the member chat, for example one on a very old message, is stale.
  inMemberChat.on('callback_query', async (ctx, next) => {
    const data = ctx.callbackQuery.data;
    if (memberQuestions && data !== undefined && parseCallbackData(data) !== null) return next();
    await ctx.answerCallbackQuery({ text: copy.toast.stale });
  });

  // Anything else said in the member chat is not RaisBobo's business, except
  // a question while the chat is a registered members group: a mention of
  // RaisBobo, or a reply to one of its answers. A reply to the welcome, the
  // welcome back or a reminder is talk with the newcomer, not a question.
  inMemberChat.use(async (ctx, next) => {
    // Only a confirmation card press passed on by the handler above reaches this point as a button press.
    if (ctx.callbackQuery !== undefined) return next();
    const message = ctx.message;
    if (message === undefined || isIgnoredMessage(message)) return;
    if (typeof message.text === 'string' && whatsNewArgument(message.text, ctx.me) !== null) return next();
    if (!memberQuestions || (message.text === undefined && !carriesFile(message) && !carriesVoice(message))) return;
    const replied = repliedBotMessage(message, ctx.me);
    const repliesToAnswer = replied !== undefined && !isForwarded(message) && answers.has(memberChatId, replied.message_id);
    if (mentionsBot(message, ctx.me) || repliesToAnswer) return next();
    // Every file part of an album, and every forward, file or recording that could join a burst of its sender, goes on; unaddressed on its own it is not answered.
    if ((message.media_group_id !== undefined && carriesFile(message)) || isForwarded(message) || carriesFile(message) || carriesVoice(message)) {
      passUnaddressed(ctx);
      await next();
    }
  });

  composer.filter((ctx) => ctx.chat?.id === memberChatId, inMemberChat);
  return composer;
}
