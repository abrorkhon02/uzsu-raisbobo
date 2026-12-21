import type { RegisterPerson, Store } from '../store/types';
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

/** Words that do not tell one group from another: "Star Chamber" and "Superheroes" name "The Star Chamber" and "Superheroes of UzSU". */
const FILLER = new Set(['the', 'of', 'uzsu', 'group', 'chat']);

const telling = (name: string): string[] => nameWords(name).filter((word) => !FILLER.has(word));

/**
 * The chat a person names: "this", or a title among the chats they are in, compared by its telling words. With
 * `partial`, for a read that shows the title it found, the only title holding all the words asked for also counts.
 */
export async function resolveNamedChat(
  chat: string,
  context: NamedChatContext,
  store: Pick<Store, 'listGroupMemberships' | 'chatTitles'>,
  options: { partial: boolean } = { partial: false },
): Promise<{ ok: true; chatId: number; title: string | null } | { ok: false; reason: NamedChatProblem }> {
  if (chat.trim().toLowerCase() === 'this') {
    if (context.privateChat) return { ok: false, reason: 'this-in-private' };
    return { ok: true, chatId: context.chatId, title: (await store.chatTitles([context.chatId])).get(context.chatId) ?? null };
  }
  const own = (await store.listGroupMemberships()).filter((row) => row.telegramId === context.askerTelegramId && row.status === 'member').map((row) => row.chatId);
  const titles = await store.chatTitles([...new Set([...(context.privateChat ? [] : [context.chatId]), ...own])]);
  const wanted = telling(chat);
  if (wanted.length === 0) return { ok: false, reason: 'not-in-chat' };
  const chats = [...titles].map(([id, title]) => ({ id, words: telling(title) }));
  const exact = chats.filter(({ words }) => words.join(' ') === wanted.join(' '));
  const found = exact.length > 0 || !options.partial ? exact : chats.filter(({ words }) => wanted.every((word) => words.includes(word)));
  if (found.length !== 1) return { ok: false, reason: found.length === 0 ? 'not-in-chat' : 'several' };
  const chatId = found[0]!.id;
  const named = { ok: true as const, chatId, title: titles.get(chatId) ?? null };
  if (!context.privateChat && chatId === context.chatId) return named;
  // A stored row can be stale; another chat is named only while Telegram says the asker is in it now.
  const status = context.memberNow === undefined ? 'unknown' : await context.memberNow(chatId);
  if (status === 'allowed') return named;
  return { ok: false, reason: status === 'denied' ? 'not-in-chat' : 'unchecked' };
}

/** The titles of the asker's groups a message names by all their telling words in a row, longest first. */
export async function groupsNamedIn(text: string, askerTelegramId: number, store: Pick<Store, 'listGroupMemberships' | 'chatTitles'>): Promise<string[]> {
  const said = ` ${telling(text).join(' ')} `;
  if (said.trim() === '') return [];
  const own = (await store.listGroupMemberships()).filter((row) => row.telegramId === askerTelegramId && row.status === 'member').map((row) => row.chatId);
  const titles = new Set((await store.chatTitles(own)).values());
  return [...titles]
    .filter((title) => telling(title).length > 0 && said.includes(` ${telling(title).join(' ')} `))
    .sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/** The current members of a chat, as entries of the given register; members without an entry are only counted. */
export async function chatRoster(
  chatId: number,
  register: readonly RegisterPerson[],
  store: Pick<Store, 'listGroupMemberships'>,
): Promise<{ known: number; people: RegisterPerson[]; notInRegister: number }> {
  const members = new Set((await store.listGroupMemberships(chatId)).filter((row) => row.status === 'member').map((row) => row.telegramId));
  const people = register.filter((person) => person.telegramId !== null && members.has(person.telegramId));
  return { known: members.size, people, notInRegister: members.size - people.length };
}
