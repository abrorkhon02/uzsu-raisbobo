import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { Access } from '../../src/access';
import type { AccessRegister } from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { MemoryAccess } from '../../src/memory/memoryAccess';
import { parsePeople } from '../../src/people';

// Characterization written before the people-sync tables: recording group
// memberships and Structure roles must never change who may read or do what.
// For the same inputs, the tiers and the readable chat scopes stay exactly as
// they are.

const EXEC_GROUP = -1001000000777;
const MEMBERS_GROUP = -1001000000400;
const DOOR_CHAT = -1001000000300;
const EXCLUDED_GROUP = -1001000000999;

const AMINA = 7001;
const BEK = 7002;
const CARA = 7003;
const DANI = 7004;

const people = parsePeople(
  JSON.stringify([
    { name: 'Amina', telegramId: AMINA, linearEmail: 'amina@uzsu.example' },
    { name: 'Bek', telegramId: BEK, linearEmail: 'bek@uzsu.example' },
  ]),
);

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: EXEC_GROUP, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS_GROUP, country: 'DE', kind: 'members' },
    { key: 'excluded', chatId: EXCLUDED_GROUP, country: 'DE', kind: 'exec' },
  ],
  exec: [AMINA, BEK],
  brief: [],
  mail: new Map(),
  owner: AMINA,
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
  memory: { exclude: [EXCLUDED_GROUP] },
};

/** Who is in which chat right now. */
const STATUSES: Record<string, string> = {
  [`${EXEC_GROUP}:${AMINA}`]: 'member',
  [`${MEMBERS_GROUP}:${AMINA}`]: 'member',
  [`${EXCLUDED_GROUP}:${AMINA}`]: 'member',
  [`${DOOR_CHAT}:${AMINA}`]: 'member',
  [`${EXEC_GROUP}:${BEK}`]: 'administrator',
  [`${MEMBERS_GROUP}:${CARA}`]: 'member',
  [`${DOOR_CHAT}:${CARA}`]: 'member',
  [`${EXCLUDED_GROUP}:${DANI}`]: 'member',
};

const api = {
  getChatMember: (chatId: number, userId: number) => Promise.resolve({ status: STATUSES[`${chatId}:${userId}`] ?? 'left' }),
} as unknown as Api;

const clock = () => new Date('2026-12-17T12:00:00.000Z');
const logger = createLogger('silent');
const access = new Access({ api, people, register, clock, logger });
const memory = new MemoryAccess({ access, doorChatId: DOOR_CHAT });

const asExec = (id: number) => ({ id, tier: 'exec' as const });
const asMember = (id: number) => ({ id, tier: 'member' as const });

describe('tiers are unchanged by people sync', () => {
  it('gives the exec, officer, member and none tiers exactly as before', async () => {
    const chain = (tier: Awaited<ReturnType<Access['tier']>>) =>
      tier.kind === 'exec' ? { kind: 'exec', name: tier.person.name } : { kind: tier.kind };

    expect(chain(await access.tier(AMINA))).toEqual({ kind: 'exec', name: 'Amina' });
    expect(chain(await access.tier(BEK))).toEqual({ kind: 'exec', name: 'Bek' });
    expect(chain(await access.tier(CARA))).toEqual({ kind: 'member' });
    expect(chain(await access.tier(DANI))).toEqual({ kind: 'officer' });

    expect(chain(await access.tier(AMINA, { chatId: EXEC_GROUP }))).toEqual({ kind: 'exec', name: 'Amina' });
    expect(chain(await access.tier(AMINA, { chatId: MEMBERS_GROUP }))).toEqual({ kind: 'member' });
    expect(chain(await access.tier(CARA, { chatId: EXEC_GROUP }))).toEqual({ kind: 'officer' });
    expect(chain(await access.tier(CARA, { chatId: MEMBERS_GROUP }))).toEqual({ kind: 'member' });
    expect(chain(await access.tier(DANI, { chatId: EXCLUDED_GROUP }))).toEqual({ kind: 'officer' });
    expect(chain(await access.tier(CARA, { chatId: -1001000000555 }))).toEqual({ kind: 'none' });
  });
});

describe('readable chats are unchanged by people sync', () => {
  it('keeps the exec scope in a private chat, excluding excluded chats', async () => {
    expect(await memory.readableChats(asExec(AMINA), AMINA, { fresh: true })).toEqual([AMINA, EXEC_GROUP, MEMBERS_GROUP, DOOR_CHAT]);
    expect(await memory.scope(asExec(AMINA), AMINA, { fresh: true })).toEqual({
      chats: [AMINA, EXEC_GROUP, MEMBERS_GROUP, DOOR_CHAT],
      execRows: true,
    });
  });

  it('keeps the member scope in a private chat and in a group', async () => {
    expect(await memory.readableChats(asMember(CARA), CARA, { fresh: true })).toEqual([CARA, MEMBERS_GROUP, DOOR_CHAT]);
    expect(await memory.scope(asMember(CARA), CARA, { fresh: true })).toEqual({ chats: [CARA, MEMBERS_GROUP, DOOR_CHAT], execRows: false });
    expect(await memory.readableChats(asMember(CARA), MEMBERS_GROUP, { fresh: true })).toEqual([MEMBERS_GROUP]);
    expect(await memory.readableChats(asExec(AMINA), EXEC_GROUP, { fresh: true })).toEqual([EXEC_GROUP]);
    expect(await memory.readableChats(asExec(AMINA), MEMBERS_GROUP, { fresh: true })).toEqual([MEMBERS_GROUP]);
    expect(await memory.readableChats(asExec(AMINA), EXCLUDED_GROUP, { fresh: true })).toEqual([]);
    expect(await memory.readableChats(asMember(DANI), DANI, { fresh: true })).toEqual([DANI]);
  });
});
