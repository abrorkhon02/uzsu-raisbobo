import { Composer } from 'grammy';
import type { AccessGroup } from '../accessRegister';
import type { Clock } from '../clock';
import { groupIdChanged } from '../copy';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import type { BotContext } from './context';

/**
 * A basic group that becomes a supergroup gets a new id, which Telegram says in
 * a service message in the old chat and another in the new one. Nothing is
 * moved: the owner is told once per change to put the new id into the access
 * register. Until the next start the new chat is left alone, neither handled
 * nor left. Only the service fields of a new message count, never text or a
 * replied-to message.
 *
 * Runs ahead of the group guard, which would leave the new chat.
 */
export function chatMovedComposer(options: {
  groups: readonly AccessGroup[];
  store: Pick<Store, 'claimJobRun' | 'retryJobRun' | 'finishJobRun' | 'failJobRun'>;
  logger: Logger;
  clock: Clock;
  /** The owner's private chat; null when there is no owner, and the warning is all there is. */
  ownerId: number | null;
}): Composer<BotContext> {
  const { groups, store, logger, clock, ownerId } = options;
  const registered = (chatId: number): AccessGroup | undefined => groups.find((group) => group.chatId === chatId);
  const awaitingRegister = new Set<number>();
  const composer = new Composer<BotContext>();
  composer.use(async (ctx, next) => {
    const chat = ctx.chat;
    if (!chat) return next();
    const to = ctx.message?.migrate_to_chat_id;
    const from = ctx.message?.migrate_from_chat_id;
    const oldId = to === undefined ? from : chat.id;
    const newId = to ?? chat.id;
    const group = oldId === undefined ? undefined : registered(oldId);
    if (group === undefined) {
      if (awaitingRegister.has(chat.id)) return;
      return next();
    }
    if (registered(newId) === undefined) awaitingRegister.add(newId);
    const key = `group_moved:${group.chatId}:${newId}`;
    try {
      const first = await store.claimJobRun(key, clock());
      if (first) logger.warn({ event: 'group_id_changed', group: group.key }, 'group id changed, the access register needs the new one');
      else if (!(await store.retryJobRun(key, clock()))) return;
      try {
        if (ownerId !== null) await ctx.api.sendMessage(ownerId, groupIdChanged(chat.title ?? group.key, group.key, group.chatId, newId));
      } catch (error) {
        await store.failJobRun(key);
        throw error;
      }
      await store.finishJobRun(key, clock());
    } catch (error) {
      logError(logger, error, 'group_id_change_notice_failed');
    }
  });
  return composer;
}
