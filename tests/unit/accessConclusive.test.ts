import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { Access } from '../../src/access';
import type { AccessRegister } from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { parsePeople } from '../../src/people';

const EXEC_CHAT = -1001000000001;
const MEMBERS_CHAT = -1001000000002;
const people = parsePeople(JSON.stringify([{ name: 'Amina', telegramId: 7001, linearEmail: 'amina@uzsu.example' }]));
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'de-exec', chatId: EXEC_CHAT, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS_CHAT, country: 'DE', kind: 'members' },
  ],
  exec: [7001],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 5, maxAnswerTokens: 400 },
};

/** Telegram answers for the members group and fails every lookup of the exec group. */
function accessWithExecLookupDown(): Access {
  const api = {
    getChatMember: (chatId: number) => (chatId === EXEC_CHAT ? Promise.reject(new Error('network down')) : Promise.resolve({ status: 'member' })),
  } as unknown as Api;
  return new Access({ api, people, register, clock: () => new Date(Date.UTC(2026, 11, 15, 12)), logger: createLogger('silent') });
}

describe('an exec whose exec-group lookup fails', () => {
  it('falls back to member for a read', async () => {
    expect(await accessWithExecLookupDown().tier(7001, { fresh: true })).toEqual({ kind: 'member' });
  });

  it('has no tier for a conclusive decision such as a post', async () => {
    expect(await accessWithExecLookupDown().tier(7001, { fresh: true, conclusive: true })).toEqual({ kind: 'none' });
  });
});

describe('whether a user may use Rais', () => {
  /** Telegram says who is where; a lookup that is not listed fails. */
  const accessWith = (answers: Record<number, 'member' | 'left'>, membersOn = true): Access => {
    const api = {
      getChatMember: (chatId: number) => (answers[chatId] === undefined ? Promise.reject(new Error('network down')) : Promise.resolve({ status: answers[chatId] })),
    } as unknown as Api;
    return new Access({ api, people, register: { ...register, members: membersOn ? register.members : null }, clock: () => new Date(Date.UTC(2026, 11, 15, 12)), logger: createLogger('silent') });
  };

  it('allows someone in an exec group who is not on the exec list, and refuses them while the member tier is off', async () => {
    const answers = { [EXEC_CHAT]: 'member', [MEMBERS_CHAT]: 'left' } as const;
    expect(await accessWith(answers).useStatus(7002)).toBe('allowed');
    expect(await accessWith(answers, false).useStatus(7002)).toBe('denied');
  });

  it('refuses someone who is in no group', async () => {
    expect(await accessWith({ [EXEC_CHAT]: 'left', [MEMBERS_CHAT]: 'left' }).useStatus(7002)).toBe('denied');
  });

  it('does not know when a lookup failed and no other group has the user', async () => {
    expect(await accessWith({ [MEMBERS_CHAT]: 'left' }).useStatus(7002)).toBe('unknown');
  });
});
