import { Composer, GrammyError } from 'grammy';
import type { AccessGroup } from '../accessRegister';
import type { Clock } from '../clock';
import { groupIdChanged } from '../copy';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import type { BotContext } from './context';

/** Ids of supergroups and channels lie at or below this number, ids of basic groups above it. */
const FIRST_SUPERGROUP_ID = -1_000_000_000_000;

/** Where a registered basic group went, from the refusal of a call to it; null for a group that is still there. A failure that is no answer is thrown on. */
const movedTo = (error: unknown): number | null => {
  if (!(error instanceof GrammyError) || error.error_code === 429 || error.error_code >= 500) throw error;
  return error.parameters.migrate_to_chat_id ?? null;
};

/**
 * A basic group that becomes a supergroup gets a new id, which Telegram says in
 * a service message in the old chat and another in the new one. Nothing is
 * moved: the owner is told once per change to put the new id into the access
 * register. Until the next start the new chat is left alone, neither handled
 * nor left. Only the service fields of a new message count, never text or a
 * replied-to message.
 *
 * The news that the bot is in the new chat can arrive before either service
 * message, so an unknown supergroup is first compared with where Telegram says
 * the registered basic groups went.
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
  /** The member chat: known without the register, so its messages never wait for a lookup. */
  memberChatId?: number;
}): Composer<BotContext> {
  const { groups, store, logger, clock, ownerId, memberChatId } = options;
  const registered = (chatId: number): AccessGroup | undefined => groups.find((group) => group.chatId === chatId);
  const awaitingRegister = new Set<number>();
  /** What each unknown supergroup turned out to be, looked up once: the bot may stay in a chat outside the register. */
  const compared = new Map<number, Promise<number | undefined>>();
  /** The registered basic group that became this unknown supergroup; undefined when none did. */
  const movedHere = (ctx: BotContext): Promise<number | undefined> | undefined => {
    const { chat, api } = ctx;
    if (chat?.type !== 'supergroup' || chat.id === memberChatId || registered(chat.id) !== undefined) return undefined;
    const known = compared.get(chat.id);
    if (known !== undefined) return known;
    const basic = groups.filter((group) => group.chatId > FIRST_SUPERGROUP_ID);
    const answer = Promise.all(basic.map(({ chatId }) => api.getChatMemberCount(chatId).then(() => null, movedTo))).then(
      (moved) => basic.find((_, index) => moved[index] === chat.id)?.chatId,
    );
    compared.set(chat.id, answer);
    answer.catch(() => compared.delete(chat.id));
    return answer;
  };
  const composer = new Composer<BotContext>();
  composer.use(async (ctx, next) => {
    const chat = ctx.chat;
    if (!chat) return next();
    const to = ctx.message?.migrate_to_chat_id;
    const from = ctx.message?.migrate_from_chat_id;
    let oldId = to === undefined ? from : chat.id;
    if (oldId === undefined && !awaitingRegister.has(chat.id)) {
      try {
        oldId = await movedHere(ctx);
      } catch (error) {
        // Unknown for now, so the chat is neither handled nor left; its next update asks again.
        logError(logger, error, 'moved_group_lookup_failed');
        return;
      }
    }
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
