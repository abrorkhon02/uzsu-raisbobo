import type { Api } from 'grammy';
import type { FeedbackConfig, MembersOf } from './circles';

/** Telegram's answers for a person who is not in the chat, or whom it does not know. A member among them shows in the count. */
const NOT_IN_CHAT = /user not found|USER_NOT_PARTICIPANT|PARTICIPANT_ID_INVALID|member not found/i;
const IN_CHAT = new Set(['creator', 'administrator', 'member']);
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
      const member = await api.getChatMember(chatId, person);
      return IN_CHAT.has(member.status) || (member.status === 'restricted' && member.is_member);
    } catch (error) {
      const { error_code: code, description } = error as { error_code?: unknown; description?: unknown };
      if (code === 400 && typeof description === 'string' && NOT_IN_CHAT.test(description)) return false;
      throw error;
    }
  }

  async function among(chatId: number, people: readonly number[], enough = Infinity): Promise<number[]> {
    const found: number[] = [];
    for (let at = 0; at < people.length && found.length < enough; at += AT_ONCE) {
      const asked = people.slice(at, at + AT_ONCE);
      const answers = await Promise.all(asked.map((person) => isIn(chatId, person)));
      found.push(...asked.filter((_, index) => answers[index]));
    }
    return found;
  }

  return async (chatId) => {
    const bots = new Set([...config.bots, selfId()]);
    const people = [...new Set([...(before.get(chatId) ?? []), ...peopleOf(config), ...(await registered())])].filter((person) => !bots.has(person));
    const [count, there] = await Promise.all([api.getChatMemberCount(chatId), among(chatId, [...bots])]);
    const expected = count - there.length;
    const members = await among(chatId, people, expected);
    if (members.length !== expected) throw new MembersUnknownError(expected - members.length);
    before.set(chatId, members);
    return members;
  };
}
