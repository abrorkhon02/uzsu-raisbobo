import { describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { MemoryAccess } from '../../src/memory/memoryAccess';
import { createHarness } from '../helpers/harness';
import { chatMemberUpdate, groupText, leftMemberMessage, newMembersMessage, user } from '../helpers/telegram';

// Characterization written before the people-sync tables: recording group
// memberships and Structure roles must never change who may read or do what.
// For the same inputs, the tiers and the readable chat scopes stay exactly as
// they are. Joins, leaves and messages go through the bot, tracker included,
// before the checks.

const EXEC_GROUP = -1001000000777;
const MEMBERS_GROUP = -1001000000400;
const DOOR_CHAT = -1001000000300;
const EXCLUDED_GROUP = -1001000000999;

const AMINA = 7001;
const BEK = 7002;
const CARA = 7003;
const DANI = 7004;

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

const asExec = (id: number) => ({ id, tier: 'exec' as const });
const asMember = (id: number) => ({ id, tier: 'member' as const });

/** Sends joins, leaves and messages through the bot and its membership tracker before any check. */
async function botAfterPeopleSync() {
  const h = await createHarness({ register });
  h.tg.setStatus(MEMBERS_GROUP, AMINA, 'member');
  h.tg.setStatus(MEMBERS_GROUP, CARA, 'member');
  h.tg.setStatus(EXCLUDED_GROUP, AMINA, 'member');
  h.tg.setStatus(EXCLUDED_GROUP, DANI, 'member');
  h.tg.setStatus(DOOR_CHAT, AMINA, 'member');
  h.tg.setStatus(DOOR_CHAT, CARA, 'member');
  const amina = user(AMINA, 'Amina', 'amina_x');
  const bek = user(BEK, 'Bek', 'bek_x');
  const cara = user(CARA, 'Cara', 'cara_x');
  const dani = user(DANI, 'Dani', 'dani_x');
  await h.send(chatMemberUpdate(EXEC_GROUP, amina, 'left', 'member'));
  await h.send(chatMemberUpdate(EXEC_GROUP, bek, 'left', 'member'));
  await h.send(groupText(amina, EXEC_GROUP, 'hello team'));
  await h.send(groupText(cara, MEMBERS_GROUP, 'hello members'));
  await h.send(newMembersMessage(EXEC_GROUP, [dani]));
  await h.send(leftMemberMessage(EXEC_GROUP, bek));
  await h.send(chatMemberUpdate(MEMBERS_GROUP, cara, 'member', 'left'));
  expect((await h.rawStore.listGroupMemberships()).length).toBeGreaterThan(0);
  expect(await h.rawStore.findRegisterPersonByContact({ telegramId: AMINA })).not.toBeNull();
  const memory = new MemoryAccess({ access: h.app.access, doorChatId: DOOR_CHAT });
  return { h, memory };
}

describe('tiers are unchanged by people sync', () => {
  it('gives the exec, officer, member and none tiers exactly as before', async () => {
    const { h } = await botAfterPeopleSync();
    const access = h.app.access;
    const chain = (tier: Awaited<ReturnType<typeof access.tier>>) =>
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
    const { memory } = await botAfterPeopleSync();
    expect(await memory.readableChats(asExec(AMINA), AMINA, { fresh: true })).toEqual([AMINA, EXEC_GROUP, MEMBERS_GROUP, DOOR_CHAT]);
    expect(await memory.scope(asExec(AMINA), AMINA, { fresh: true })).toEqual({
      chats: [AMINA, EXEC_GROUP, MEMBERS_GROUP, DOOR_CHAT],
      execRows: true,
      officerRows: true,
    });
  });

  it('keeps the member scope in a private chat and in a group', async () => {
    const { memory } = await botAfterPeopleSync();
    expect(await memory.readableChats(asMember(CARA), CARA, { fresh: true })).toEqual([CARA, MEMBERS_GROUP, DOOR_CHAT]);
    expect(await memory.scope(asMember(CARA), CARA, { fresh: true })).toEqual({ chats: [CARA, MEMBERS_GROUP, DOOR_CHAT], execRows: false, officerRows: false });
    expect(await memory.readableChats(asMember(CARA), MEMBERS_GROUP, { fresh: true })).toEqual([MEMBERS_GROUP]);
    expect(await memory.readableChats(asExec(AMINA), EXEC_GROUP, { fresh: true })).toEqual([EXEC_GROUP]);
    expect(await memory.readableChats(asExec(AMINA), MEMBERS_GROUP, { fresh: true })).toEqual([MEMBERS_GROUP]);
    expect(await memory.readableChats(asExec(AMINA), EXCLUDED_GROUP, { fresh: true })).toEqual([]);
    expect(await memory.readableChats(asMember(DANI), DANI, { fresh: true })).toEqual([DANI]);
  });
});
