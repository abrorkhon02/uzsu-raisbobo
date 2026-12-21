import type { Store } from '../store/types';
import { nameWords } from '../text';

/** Who asks about a chat, and from where. */
export interface NamedChatContext {
  askerTelegramId: number;
  /** The chat the request came from; a private chat has the asker's id. */
  chatId: number;
  privateChat: boolean;
  /**
   * Whether the asker is in another chat right now, by a fresh Telegram check; `unknown` is a failed lookup. Absent,
   * no chat but the current one can be named.
   */
  memberNow?: (chatId: number) => Promise<'allowed' | 'denied' | 'unknown'>;
}

export type NamedChatProblem = 'this-in-private' | 'not-in-chat' | 'several' | 'unchecked';

/** The end of a sentence that starts with the chat as it was named. */
export const NAMED_CHAT_PROBLEMS: Record<NamedChatProblem, string> = {
  'this-in-private': ' works only in a group chat.',
  'not-in-chat': ' is not a chat this person is in.',
  several: ' names several chats.',
  unchecked: ': whether this person is in that chat could not be checked just now.',
};

/**
 * The chat a person names: "this", or a title among the chats they are in. A title with exactly the given words wins;
 * otherwise the one title holding all of them does, so "Star Chamber" finds "The Star Chamber".
 */
export async function resolveNamedChat(
  chat: string,
  context: NamedChatContext,
  store: Pick<Store, 'listGroupMemberships' | 'chatTitles'>,
): Promise<{ ok: true; chatId: number } | { ok: false; reason: NamedChatProblem }> {
  if (chat.trim().toLowerCase() === 'this') return context.privateChat ? { ok: false, reason: 'this-in-private' } : { ok: true, chatId: context.chatId };
  const own = (await store.listGroupMemberships()).filter((row) => row.telegramId === context.askerTelegramId && row.status === 'member').map((row) => row.chatId);
  const reachable = [...new Set([...(context.privateChat ? [] : [context.chatId]), ...own])];
  const titles = await store.chatTitles(reachable);
  const wanted = nameWords(chat);
  if (wanted.length === 0) return { ok: false, reason: 'not-in-chat' };
  const words = reachable.map((id) => ({ id, title: nameWords(titles.get(id) ?? '') }));
  const exact = words.filter(({ title }) => title.join(' ') === wanted.join(' '));
  const found = exact.length > 0 ? exact : words.filter(({ title }) => wanted.every((word) => title.includes(word)));
  if (found.length !== 1) return { ok: false, reason: found.length === 0 ? 'not-in-chat' : 'several' };
  const chatId = found[0]!.id;
  if (!context.privateChat && chatId === context.chatId) return { ok: true, chatId };
  // A stored row can be stale; another chat is named only while Telegram says the asker is in it now.
  const status = context.memberNow === undefined ? 'unknown' : await context.memberNow(chatId);
  if (status === 'allowed') return { ok: true, chatId };
  return { ok: false, reason: status === 'denied' ? 'not-in-chat' : 'unchecked' };
}
