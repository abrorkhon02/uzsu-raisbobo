import { formsOf, shownAccount, type ShownPerson } from '../details/people';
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

/** The titles of the current group and of the groups the asker is stored as a member of, by chat id. */
async function ownTitles(context: NamedChatContext, store: Pick<Store, 'listGroupMemberships' | 'chatTitles'>): Promise<Map<number, string>> {
  const own = (await store.listGroupMemberships()).filter((row) => row.telegramId === context.askerTelegramId && row.status === 'member').map((row) => row.chatId);
  return store.chatTitles([...new Set([...(context.privateChat ? [] : [context.chatId]), ...own])]);
}

/** A stored row can be stale: another chat counts only while Telegram says the asker is in it now. */
async function inChatNow(chatId: number, context: NamedChatContext): Promise<'allowed' | 'denied' | 'unknown'> {
  if (!context.privateChat && chatId === context.chatId) return 'allowed';
  return context.memberNow === undefined ? 'unknown' : context.memberNow(chatId);
}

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
  const wanted = telling(chat);
  if (wanted.length === 0) return { ok: false, reason: 'not-in-chat' };
  const titles = await ownTitles(context, store);
  const chats = [...titles].map(([id, title]) => ({ id, words: telling(title) }));
  const exact = chats.filter(({ words }) => words.join(' ') === wanted.join(' '));
  const found = exact.length > 0 || !options.partial ? exact : chats.filter(({ words }) => wanted.every((word) => words.includes(word)));
  if (found.length !== 1) return { ok: false, reason: found.length === 0 ? 'not-in-chat' : 'several' };
  const chatId = found[0]!.id;
  const named = { ok: true as const, chatId, title: titles.get(chatId) ?? null };
  const status = await inChatNow(chatId, context);
  if (status === 'allowed') return named;
  return { ok: false, reason: status === 'denied' ? 'not-in-chat' : 'unchecked' };
}

/** Asks about membership in English, German, Russian or Uzbek; needed before a one-word title counts as naming a group. */
const ASKS_WHO = /(?<!\p{L})(who|whos|member|members|wer|mitglied|mitglieder|кто|участники|состав|kim|kimlar|azolari|a['’ʻ‘]zolari)(?!\p{L})/iu;

/**
 * The asker's groups a message names by all the telling words of their title in a row. A one-word title ("UzSU
 * Germany") is an ordinary word, so it counts only in a question about who is somewhere. A title inside a longer named one is left out.
 */
export async function groupsNamedIn(
  text: string,
  context: NamedChatContext,
  store: Pick<Store, 'listGroupMemberships' | 'chatTitles'>,
): Promise<{ chatId: number; title: string }[]> {
  const said = ` ${telling(text).join(' ')} `;
  const asksWho = ASKS_WHO.test(text);
  const named = [...(await ownTitles(context, store))]
    .map(([chatId, title]) => ({ chatId, title, words: telling(title) }))
    .filter(({ words }) => words.length > (asksWho ? 0 : 1) && said.includes(` ${words.join(' ')} `));
  const whole = named.filter(({ words }) => !named.some((other) => other.words.length > words.length && ` ${other.words.join(' ')} `.includes(` ${words.join(' ')} `)));
  const now = await Promise.all(whole.map(({ chatId }) => inChatNow(chatId, context)));
  return whole.filter((_, index) => now[index] === 'allowed').map(({ chatId, title }) => ({ chatId, title }));
}

/** The current members of a chat, by their details form and their entry in the given register; members with neither are only counted. */
export async function chatRoster(
  chatId: number,
  register: readonly RegisterPerson[],
  store: Pick<Store, 'listGroupMemberships' | 'listMemberDetails'>,
): Promise<{ known: number; people: ShownPerson[]; notInRegister: number }> {
  const members = new Set((await store.listGroupMemberships(chatId)).filter((row) => row.status === 'member').map((row) => row.telegramId));
  const forms = await formsOf(store, [...members]);
  const entries = register.filter((person) => person.telegramId !== null && members.has(person.telegramId));
  const withEntry = new Set(entries.map((person) => person.telegramId));
  const people = [
    ...entries.map((person) => shownAccount(person, forms.get(person.telegramId!))!),
    ...[...members].filter((id) => !withEntry.has(id)).flatMap((id) => shownAccount(null, forms.get(id)) ?? []),
  ];
  return { known: members.size, people, notInRegister: members.size - people.length };
}
