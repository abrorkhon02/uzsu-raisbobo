import { Composer } from 'grammy';
import type { ChatMember, Message, Update, User } from 'grammy/types';
import type { Access } from '../access';
import type { BotContext } from '../bot/context';
import { systemClock, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { MemoryAccess } from '../memory/memoryAccess';
import type { GroupMembershipEvent, MembershipProfile, Store } from '../store/types';

// Records who is in which known UzSU group from joins, leaves, service messages
// and the messages people send. Only known groups (the access register groups
// and the door chat) that are not excluded memory chats are recorded; bots and
// the bot itself are never stored. A message refresh is throttled to at most
// one write per person and chat per hour, in memory. Only team (exec) group
// events may add a new register person; other groups only refresh an existing
// one. Recording is best effort and never blocks or changes what a handler
// does with the update.

/** How often a message refreshes a person's membership and profile in one chat. */
export const MESSAGE_REFRESH_MS = 60 * 60 * 1000;

export interface MembershipTrackerOptions {
  store: Store;
  access: Access;
  /** The door's member chat, recorded like a configured group. */
  doorChatId?: number;
  clock?: Clock;
  logger: Logger;
  /** Told of every join and leave of a person in a known group, after it is recorded. */
  joins?: { join(chatId: number, telegramId: number, firstName: string): void; leave(chatId: number, telegramId: number): void };
}

/** Whether the Telegram member status counts as being inside the group. */
function isInside(member: ChatMember): boolean {
  if (member.status === 'restricted') return member.is_member;
  return member.status === 'creator' || member.status === 'administrator' || member.status === 'member';
}

function profileOf(user: User): MembershipProfile {
  return { firstName: user.first_name, lastName: user.last_name, username: user.username };
}

/**
 * Middleware that records group membership changes and message presence before
 * the door and the other handlers run, and always calls next.
 */
export function membershipTracker(options: MembershipTrackerOptions): Composer<BotContext> {
  const { store, access, logger } = options;
  const clock = options.clock ?? systemClock;
  const memory = new MemoryAccess({ access, ...(options.doorChatId === undefined ? {} : { doorChatId: options.doorChatId }) });
  const knownGroups = new Set(memory.knownGroups());
  const lastMessageRefresh = new Map<string, number>();
  const composer = new Composer<BotContext>();

  const isKnownGroup = (chat: { id: number; type: string }): boolean =>
    (chat.type === 'group' || chat.type === 'supergroup') && knownGroups.has(chat.id) && !memory.excluded(chat.id);
  const isBot = (ctx: BotContext, user: { id: number; is_bot: boolean }): boolean => user.is_bot || user.id === ctx.me.id;
  /** Writes one event; returns false when the store failed, so the caller can skip the throttle. */
  const record = async (event: GroupMembershipEvent): Promise<boolean> => {
    try {
      const result = await store.recordGroupMembership(event);
      if (result.duplicateUsernames > 0) {
        logger.warn({ event: 'register_username_duplicate', count: result.duplicateUsernames }, 'Telegram username already held by a curated entry');
      }
      return true;
    } catch (error) {
      logError(logger, error, 'membership_record_failed');
      return false;
    }
  };

  const handleChatMember = async (ctx: BotContext, update: NonNullable<Update['chat_member']>, now: Date): Promise<void> => {
    const chat = update.chat;
    if (!isKnownGroup(chat)) return;
    const user = update.new_chat_member.user;
    if (isBot(ctx, user)) return;
    const allowNewPerson = memory.isExecGroup(chat.id);
    const wasInside = isInside(update.old_chat_member);
    const nowInside = isInside(update.new_chat_member);
    const key = `${chat.id}:${user.id}`;
    if (!wasInside && nowInside) {
      lastMessageRefresh.delete(key);
      await record({ chatId: chat.id, telegramId: user.id, status: 'member', source: 'join', at: now, profile: profileOf(user), allowNewPerson });
      options.joins?.join(chat.id, user.id, user.first_name);
    } else if (wasInside && !nowInside) {
      lastMessageRefresh.delete(key);
      await record({ chatId: chat.id, telegramId: user.id, status: 'left', source: 'leave', at: now, profile: profileOf(user), allowNewPerson: false });
      options.joins?.leave(chat.id, user.id);
    }
  };

  const handleMessage = async (ctx: BotContext, message: Message, now: Date): Promise<void> => {
    const chat = message.chat;
    if (!isKnownGroup(chat)) return;
    // Team (exec) group messages may add a new register person; members groups and the door only refresh one.
    const allowNewPerson = memory.isExecGroup(chat.id);
    if (message.new_chat_members !== undefined) {
      for (const user of message.new_chat_members) {
        if (isBot(ctx, user)) continue;
        lastMessageRefresh.delete(`${chat.id}:${user.id}`);
        await record({ chatId: chat.id, telegramId: user.id, status: 'member', source: 'join', at: now, profile: profileOf(user), allowNewPerson });
        options.joins?.join(chat.id, user.id, user.first_name);
      }
      return;
    }
    if (message.left_chat_member !== undefined) {
      const user = message.left_chat_member;
      if (isBot(ctx, user)) return;
      lastMessageRefresh.delete(`${chat.id}:${user.id}`);
      await record({ chatId: chat.id, telegramId: user.id, status: 'left', source: 'leave', at: now, profile: profileOf(user), allowNewPerson: false });
      options.joins?.leave(chat.id, user.id);
      return;
    }
    const from = message.from;
    if (from === undefined || from.is_bot || from.id === ctx.me.id || message.sender_chat !== undefined) return;
    const key = `${chat.id}:${from.id}`;
    const nowMs = now.getTime();
    const last = lastMessageRefresh.get(key);
    if (last !== undefined && nowMs - last < MESSAGE_REFRESH_MS) return;
    if (await record({ chatId: chat.id, telegramId: from.id, status: 'member', source: 'message', at: now, profile: profileOf(from), allowNewPerson })) {
      lastMessageRefresh.set(key, nowMs);
    }
  };

  composer.use(async (ctx, next) => {
    const now = clock();
    try {
      if (ctx.chatMember !== undefined) await handleChatMember(ctx, ctx.chatMember, now);
      else if (ctx.message !== undefined) await handleMessage(ctx, ctx.message, now);
    } catch (error) {
      logError(logger, error, 'membership_record_failed');
    }
    return next();
  });
  return composer;
}
