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
