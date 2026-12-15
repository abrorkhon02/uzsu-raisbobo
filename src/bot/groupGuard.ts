import { Composer } from 'grammy';
import { logError, type Logger } from '../logger';
import type { BotContext } from './context';

/** The member chat of the door features and the line posted in a group that is neither chat. */
export interface DoorGuard {
  memberChatId: number;
  wrongDoor: string;
}

/**
 * The bot works in private chats and in the groups of the access register
 * (the Superheroes group alone without it), and, when the door features are
 * on, in the member chat. Any update from another
 * group, supergroup or channel, including the update that says the bot was
 * added there, makes it leave the chat at once, without handling the update.
 * It is silent, except that with the door on a group or supergroup the bot
 * was just added to gets one wrong-door line first. Channels get nothing.
 */
export function groupGuard(logger: Logger, allowedChatIds: readonly number[], door?: DoorGuard): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.use(async (ctx, next) => {
    const chat = ctx.chat;
    if (!chat || chat.type === 'private') return next();
    if (allowedChatIds.includes(chat.id) || chat.id === door?.memberChatId) return next();
    const status = ctx.myChatMember?.new_chat_member.status;
    if (status === 'left' || status === 'kicked') return;
    const added = status === 'member' || status === 'administrator';
    if (door && added && (chat.type === 'group' || chat.type === 'supergroup')) {
      try {
        await ctx.api.sendMessage(chat.id, door.wrongDoor);
      } catch (error) {
        logError(logger, error, 'wrong_door_failed');
      }
    }
    try {
      await ctx.api.leaveChat(chat.id);
      logger.info({ event: 'left_unknown_chat' }, 'left unknown chat');
    } catch (error) {
      logError(logger, error, 'leave_unknown_chat_failed');
    }
  });
  return composer;
}
