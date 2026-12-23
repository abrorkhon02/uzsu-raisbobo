import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { Access } from '../../src/access';
import { parseAccessRegister } from '../../src/accessRegister';
import { createLogger, type Logger } from '../../src/logger';
import { mayOpenPage, newDecision, originsJudge } from '../../src/pages/pageAccess';
import { People } from '../../src/people';

const EXEC_GROUP = -1001000000001;
const MEMBERS_GROUP = -1001000000003;
const OTHER_GROUP = -1001000000009;
const SECOND_EXEC_GROUP = -1001000000002;
const EXEC = 7001;
const EXEC_TWO = 7002;
const OFFICER = 7005;
const MEMBER = 7006;
const MEMBER_TWO = 7007;

const people = new People([
  { name: 'Amina', telegramId: EXEC, linearEmail: 'amina@uzsu.example' },
  { name: 'Bobur', telegramId: EXEC_TWO, linearEmail: 'bobur@uzsu.example' },
]);
const register = parseAccessRegister(
  JSON.stringify({
    groups: [
      { key: 'superheroes', chatId: EXEC_GROUP, country: 'DE', kind: 'exec' },
      { key: 'uk-superheroes', chatId: SECOND_EXEC_GROUP, country: 'UK', kind: 'exec' },
      { key: 'de-members', chatId: MEMBERS_GROUP, country: 'DE', kind: 'members' },
    ],
    exec: [EXEC, EXEC_TWO],
    owner: EXEC,
    members: { dailyRequests: 10 },
  }),
  { people, groupChatId: EXEC_GROUP },
);

/** Telegram answers getChatMember from a table keyed "chat:user"; a missing key is "left". */
function accessWith(statuses: Record<string, string | Error>, logger: Logger = createLogger('silent')): Access {
  const api = {
    getChatMember: (chatId: number, userId: number) => {
      const answer = statuses[`${chatId}:${userId}`] ?? 'left';
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve({ status: answer });
    },
  } as unknown as Api;
  return new Access({ api, people, register, clock: () => new Date(Date.UTC(2026, 11, 21)), logger });
}

describe('who may open an answer page', () => {
  it('opens a private-chat page for the asker only', async () => {
    const access = accessWith({ [`${MEMBERS_GROUP}:${MEMBER}`]: 'member', [`${MEMBERS_GROUP}:${OFFICER}`]: 'member' });
    const page = { chatId: MEMBER, askerId: MEMBER, requiredTier: 'member' as const, posted: false };
    expect(await mayOpenPage(access, MEMBER, page)).toBe(true);
    expect(await mayOpenPage(access, OFFICER, page)).toBe(false);
  });

  it('opens a posted private-chat page for its asker and keeps it closed to another exec', async () => {
    const access = accessWith({ [`${EXEC_GROUP}:${EXEC}`]: 'member', [`${EXEC_GROUP}:${EXEC_TWO}`]: 'member' });
    const page = { chatId: EXEC, askerId: EXEC, requiredTier: 'exec' as const, posted: true };
    expect(await mayOpenPage(access, EXEC, page)).toBe(true);
    expect(await mayOpenPage(access, EXEC_TWO, page)).toBe(false);
  });

  it('refuses the asker their own private exec page once they are only a member', async () => {
    const access = accessWith({ [`${EXEC_GROUP}:${EXEC}`]: 'left', [`${MEMBERS_GROUP}:${EXEC}`]: 'member' });
    expect(await mayOpenPage(access, EXEC, { chatId: EXEC, askerId: EXEC, requiredTier: 'exec', posted: false })).toBe(false);
  });

  it('opens an exec page in the exec group for an exec who is in it', async () => {
    const access = accessWith({ [`${EXEC_GROUP}:${EXEC}`]: 'member' });
    expect(await mayOpenPage(access, EXEC, { chatId: EXEC_GROUP, askerId: EXEC, requiredTier: 'exec', posted: false })).toBe(true);
  });

  it('keeps an exec page closed to an officer in the same group', async () => {
    const access = accessWith({ [`${EXEC_GROUP}:${OFFICER}`]: 'member' });
    expect(await mayOpenPage(access, OFFICER, { chatId: EXEC_GROUP, askerId: EXEC, requiredTier: 'exec', posted: false })).toBe(false);
  });

  it('keeps a group page closed to another exec in the same group', async () => {
    const access = accessWith({ [`${EXEC_GROUP}:${EXEC}`]: 'member', [`${EXEC_GROUP}:${EXEC_TWO}`]: 'member' });
    expect(await mayOpenPage(access, EXEC_TWO, { chatId: EXEC_GROUP, askerId: EXEC, requiredTier: 'exec', posted: false })).toBe(false);
  });

  it('opens a posted exec page for another exec in the group', async () => {
    const access = accessWith({ [`${EXEC_GROUP}:${EXEC}`]: 'member', [`${EXEC_GROUP}:${EXEC_TWO}`]: 'member' });
    expect(await mayOpenPage(access, EXEC_TWO, { chatId: EXEC_GROUP, askerId: EXEC, requiredTier: 'exec', posted: true })).toBe(true);
  });

  it('keeps a posted exec page closed to an officer in the group', async () => {
    const access = accessWith({ [`${EXEC_GROUP}:${OFFICER}`]: 'administrator' });
    expect(await mayOpenPage(access, OFFICER, { chatId: EXEC_GROUP, askerId: EXEC, requiredTier: 'exec', posted: true })).toBe(false);
  });

  it('keeps a posted page closed to an exec of another exec group who is not in the target group', async () => {
    const access = accessWith({ [`${EXEC_GROUP}:${EXEC}`]: 'member', [`${SECOND_EXEC_GROUP}:${EXEC_TWO}`]: 'member' });
    expect(await mayOpenPage(access, EXEC_TWO, { chatId: EXEC_GROUP, askerId: EXEC, requiredTier: 'exec', posted: true })).toBe(false);
  });

  it('keeps a member page closed to another member of the same members group', async () => {
    const access = accessWith({ [`${MEMBERS_GROUP}:${MEMBER}`]: 'member', [`${MEMBERS_GROUP}:${MEMBER_TWO}`]: 'member' });
    expect(await mayOpenPage(access, MEMBER_TWO, { chatId: MEMBERS_GROUP, askerId: MEMBER, requiredTier: 'member', posted: false })).toBe(false);
  });

  it('opens an officer page for that officer', async () => {
    const access = accessWith({ [`${EXEC_GROUP}:${OFFICER}`]: 'administrator' });
    expect(await mayOpenPage(access, OFFICER, { chatId: EXEC_GROUP, askerId: OFFICER, requiredTier: 'officer', posted: false })).toBe(true);
  });

  it('opens a member page in a members group for a member of it', async () => {
    const access = accessWith({ [`${MEMBERS_GROUP}:${MEMBER}`]: 'member' });
    expect(await mayOpenPage(access, MEMBER, { chatId: MEMBERS_GROUP, askerId: MEMBER, requiredTier: 'member', posted: false })).toBe(true);
  });

  it('refuses someone who has left the group', async () => {
    const access = accessWith({ [`${MEMBERS_GROUP}:${MEMBER}`]: 'left' });
    expect(await mayOpenPage(access, MEMBER, { chatId: MEMBERS_GROUP, askerId: MEMBER, requiredTier: 'member', posted: false })).toBe(false);
  });

  it('refuses a group the register does not list, even for a member of it', async () => {
    const access = accessWith({ [`${OTHER_GROUP}:${MEMBER}`]: 'member' });
    expect(await mayOpenPage(access, MEMBER, { chatId: OTHER_GROUP, askerId: MEMBER, requiredTier: 'member', posted: false })).toBe(false);
  });

  it('refuses when Telegram cannot answer', async () => {
    const access = accessWith({ [`${EXEC_GROUP}:${EXEC}`]: new Error('network down') });
    expect(await mayOpenPage(access, EXEC, { chatId: EXEC_GROUP, askerId: EXEC, requiredTier: 'exec', posted: false })).toBe(false);
  });
});

describe('an answer whose check of its chats throws', () => {
  it('is not proven open, and is logged once per decision, by count and without an id', async () => {
    const lines: string[] = [];
    const access = accessWith({}, createLogger('info', { write: (line: string) => void lines.push(line) }));
    const throws = () => Promise.reject(new TypeError('chat -1001000000003 of 7001'));
    const memory = { readsOn: () => ({ readsAll: throws, summarisesAll: throws }) };
    const judgeOnce = async () => {
      const judge = originsJudge(() => newDecision({ access, memory }), EXEC);
      return [await judge({ rank: 'exec', sourceChatIds: [MEMBERS_GROUP] }), await judge({ rank: 'exec', sourceChatIds: [MEMBERS_GROUP, SECOND_EXEC_GROUP] })];
    };

    expect(await judgeOnce()).toEqual(['unknown', 'unknown']);

    const logged = () =>
      lines.map((line) => {
        const { time: _time, ...rest } = JSON.parse(line) as Record<string, unknown>;
        return rest;
      });
    const line = { level: 50, msg: 'answer_authorize_failed', err: { name: 'TypeError' }, chats: 1 };
    expect(logged()).toEqual([line]);

    await judgeOnce();

    expect(logged()).toEqual([line, line]);
  });
});
