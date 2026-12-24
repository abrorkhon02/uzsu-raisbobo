import type { Api } from 'grammy';
import { isInChat, userNotInChat } from '../access';
import type { FeedbackConfig, MembersOf } from './circles';

/** Questions to Telegram at the same time. */
const AT_ONCE = 10;

export class MembersUnknownError extends Error {
  constructor(readonly missing: number) {
    super('the known members do not add up to the member count of the group');
    this.name = 'MembersUnknownError';
  }
}

/** Every person the settings name. */
export function peopleOf(config: FeedbackConfig): number[] {
  const { global, aboutGlobal, globalOnlyAbout, countries } = config;
  const confidential = [countries.DE.confidential, countries.UK.confidential].flatMap((readers) => (Array.isArray(readers) ? readers : []));
  return [...new Set([...global, ...Object.values(aboutGlobal).flat(), ...globalOnlyAbout, ...confidential])];
}

/**
 * The members of a group. A bot cannot list them, so Telegram is asked about each person Rais knows and the answers are
 * held against its own count. Rejects when they do not add up: then somebody is in the group whom Rais cannot name.
 */
export function membersFrom({ api, selfId, config, registered }: { api: Pick<Api, 'getChatMember' | 'getChatMemberCount'>; selfId: () => number; config: FeedbackConfig; registered: () => Promise<readonly number[]> }): MembersOf {
  /** Asked first, since most of them are still there. */
  const before = new Map<number, readonly number[]>();

  async function isIn(chatId: number, person: number): Promise<boolean> {
    try {
      return isInChat(await api.getChatMember(chatId, person));
    } catch (error) {
      // Also a person Telegram does not know; a member among them shows in the count.
      if (userNotInChat(error)) return false;
      throw error;
    }
  }

  async function among(chatId: number, people: readonly number[], signal: AbortSignal, enough = Infinity): Promise<number[]> {
    const found: number[] = [];
    for (let at = 0; at < people.length && found.length < enough; at += AT_ONCE) {
      signal.throwIfAborted();
      const asked = people.slice(at, at + AT_ONCE);
      const answers = await Promise.all(asked.map((person) => isIn(chatId, person)));
      found.push(...asked.filter((_, index) => answers[index]));
    }
    return found;
  }

  return async (chatId, signal) => {
    const bots = new Set([...config.bots, selfId()]);
    const people = [...new Set([...(before.get(chatId) ?? []), ...peopleOf(config), ...(await registered())])].filter((person) => !bots.has(person));
    const [count, there] = await Promise.all([api.getChatMemberCount(chatId), among(chatId, [...bots], signal)]);
    const expected = count - there.length;
    const members = await among(chatId, people, signal, expected);
    if (members.length !== expected) throw new MembersUnknownError(expected - members.length);
    before.set(chatId, members);
    return members;
  };
}
