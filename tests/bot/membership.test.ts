import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { allowedUpdates } from '../../src/app';
import { chatMemberUpdate, groupText, leftMemberMessage, newMembersMessage, user, bot } from '../helpers/telegram';
import { createHarness as createDoor, join as doorJoin, leave as doorLeave } from '../helpers/doorHarness';
import { createHarness, GROUP_ID, HOUR, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const EXCLUDED = -1001000000999;
const UNKNOWN = -1001000000123;
const MEMBERS = -1001000000400;

const registerWithExcluded = (): AccessRegister => ({
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'excluded', chatId: EXCLUDED, country: 'DE', kind: 'exec' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: null,
  memory: { exclude: [EXCLUDED] },
});

const registerWithMembers = (): AccessRegister => ({
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: null,
});

const rowsIn = (h: Harness, chatId = GROUP_ID) => h.rawStore.listGroupMemberships(chatId);
const personOf = (h: Harness, telegramId: number) => h.rawStore.findRegisterPersonByContact({ telegramId });

describe('group membership recording', () => {
  it('asks Telegram for chat_member updates always', () => {
    expect(allowedUpdates()).toContain('chat_member');
    expect(allowedUpdates()).toContain('chat_member');
  });

  it('records a join from a chat_member update and upserts the person without touching other fields', async () => {
    const h = await createHarness();
    await h.rawStore.insertRegisterPerson({
      name: 'Old Member',
      telegramId: TG.member.id,
      email: 'member@uzsu.example',
      linearId: 'lin-1',
      country: 'DE',
      team: 'InfoCom',
      role: 'Coordinator',
      source: 'card',
      now: new Date('2026-11-01T10:00:00.000Z'),
    });

    await h.send(chatMemberUpdate(GROUP_ID, TG.member, 'left', 'member'));

    expect(await rowsIn(h)).toEqual([
      {
        chatId: GROUP_ID,
        telegramId: TG.member.id,
        status: 'member',
        firstSeenAt: h.now.value,
        lastSeenAt: h.now.value,
        leftAt: null,
        source: 'join',
      },
    ]);
    const person = await personOf(h, TG.member.id);
    expect(person).toMatchObject({
      name: 'Old Member',
      telegramUsername: 'plain_member',
      email: 'member@uzsu.example',
      linearId: 'lin-1',
      country: 'DE',
      team: 'InfoCom',
      role: 'Coordinator',
    });
    expect((await h.rawStore.findRegisterPeople({ limit: 10 })).length).toBe(1);
  });

  it('creates a register person for a new member with source telegram', async () => {
    const h = await createHarness();
    await h.send(chatMemberUpdate(GROUP_ID, TG.stranger, 'left', 'member'));

    expect(await personOf(h, TG.stranger.id)).toMatchObject({
      name: 'Stranger',
      telegramUsername: 'some_stranger',
      source: 'telegram',
      email: null,
      linearId: null,
      country: null,
      team: null,
      role: null,
    });
  });

  it('records leaves, kicks and restricted-but-member transitions', async () => {
    const h = await createHarness();
    const joined = user(9101, 'Nora', 'nora_x');
    await h.send(chatMemberUpdate(GROUP_ID, joined, 'left', 'restricted-in'));
    expect((await rowsIn(h))[0]).toMatchObject({ status: 'member', source: 'join', leftAt: null });

    h.now.value = new Date(h.now.value.getTime() + MINUTE);
    await h.send(chatMemberUpdate(GROUP_ID, joined, 'restricted-in', 'restricted-out'));
    expect((await rowsIn(h))[0]).toMatchObject({ status: 'left', source: 'leave', leftAt: h.now.value });

    const kicked = user(9102, 'Omar', 'omar_x');
    await h.send(chatMemberUpdate(GROUP_ID, kicked, 'left', 'member'));
    h.now.value = new Date(h.now.value.getTime() + MINUTE);
    await h.send(chatMemberUpdate(GROUP_ID, kicked, 'member', 'kicked'));
    expect((await rowsIn(h)).find((row) => row.telegramId === kicked.id)).toMatchObject({
      status: 'left',
      source: 'leave',
      leftAt: h.now.value,
    });
  });

  it('records joins and leaves from service messages too', async () => {
    const h = await createHarness();
    const first = user(9201, 'Pia', 'pia_x');
    const second = user(9202, 'Quinn', 'quinn_x');
    await h.send(newMembersMessage(GROUP_ID, [first, second]));
    expect((await rowsIn(h)).map((row) => [row.telegramId, row.status, row.source])).toEqual([
      [first.id, 'member', 'join'],
      [second.id, 'member', 'join'],
    ]);

    h.now.value = new Date(h.now.value.getTime() + MINUTE);
    await h.send(leftMemberMessage(GROUP_ID, first));
    expect((await rowsIn(h)).find((row) => row.telegramId === first.id)).toMatchObject({
      status: 'left',
      source: 'leave',
      leftAt: h.now.value,
    });
  });

  it('refreshes membership and profile from messages at most once an hour', async () => {
    const h = await createHarness();
    const first = user(9301, 'Rita', 'rita_one');
    await h.send(groupText(first, GROUP_ID, 'hello there'));
    expect(await rowsIn(h)).toEqual([
      { chatId: GROUP_ID, telegramId: first.id, status: 'member', firstSeenAt: h.now.value, lastSeenAt: h.now.value, leftAt: null, source: 'message' },
    ]);
    expect(await personOf(h, first.id)).toMatchObject({ name: 'Rita', telegramUsername: 'rita_one', source: 'telegram' });
    expect(h.storeCalls.filter((name) => name === 'recordGroupMembership')).toHaveLength(1);

    h.now.value = new Date(h.now.value.getTime() + 30 * MINUTE);
    const renamed = user(9301, 'Rita Renamed', 'rita_two');
    await h.send(groupText(renamed, GROUP_ID, 'another message'));
    expect((await rowsIn(h))[0]!.lastSeenAt).toEqual(new Date('2026-11-08T12:00:00.000Z'));
    expect(await personOf(h, first.id)).toMatchObject({ name: 'Rita', telegramUsername: 'rita_one' });
    expect(h.storeCalls.filter((name) => name === 'recordGroupMembership')).toHaveLength(1);

    h.now.value = new Date(h.now.value.getTime() + HOUR);
    await h.send(groupText(renamed, GROUP_ID, 'after an hour'));
    expect((await rowsIn(h))[0]!.lastSeenAt).toEqual(h.now.value);
    expect((await rowsIn(h))[0]!.firstSeenAt).toEqual(new Date('2026-11-08T12:00:00.000Z'));
    expect(await personOf(h, first.id)).toMatchObject({ name: 'Rita Renamed', telegramUsername: 'rita_two' });
    expect(h.storeCalls.filter((name) => name === 'recordGroupMembership')).toHaveLength(2);
  });

  it('records a message in a members group but never creates a register person there, only refreshes an existing one', async () => {
    const h = await createHarness({ register: registerWithMembers() });
    const unknown = user(9601, 'Newcomer', 'newcomer_x');
    await h.send(groupText(unknown, MEMBERS, 'hello from the members chat'));

    expect(await rowsIn(h, MEMBERS)).toEqual([
      { chatId: MEMBERS, telegramId: unknown.id, status: 'member', firstSeenAt: h.now.value, lastSeenAt: h.now.value, leftAt: null, source: 'message' },
    ]);
    expect(await personOf(h, unknown.id)).toBeNull();

    await h.rawStore.insertRegisterPerson({
      name: 'Old Name',
      telegramId: TG.member.id,
      email: 'member@uzsu.example',
      country: 'DE',
      team: 'InfoCom',
      source: 'card',
      now: new Date('2026-11-01T10:00:00.000Z'),
    });
    await h.send(groupText(TG.member, MEMBERS, 'hello again'));

    expect(await personOf(h, TG.member.id)).toMatchObject({
      name: 'Old Name',
      telegramUsername: 'plain_member',
      email: 'member@uzsu.example',
      country: 'DE',
      team: 'InfoCom',
      source: 'card',
    });
    expect((await h.rawStore.findRegisterPeople({ limit: 10 })).length).toBe(1);
  });

  it('creates a register person from a message in an exec group', async () => {
    const h = await createHarness({ register: registerWithMembers() });
    const sender = user(9602, 'Team Sender', 'team_sender');
    await h.send(groupText(sender, GROUP_ID, 'hello from the team chat'));

    expect(await rowsIn(h)).toEqual([
      { chatId: GROUP_ID, telegramId: sender.id, status: 'member', firstSeenAt: h.now.value, lastSeenAt: h.now.value, leftAt: null, source: 'message' },
    ]);
    expect(await personOf(h, sender.id)).toMatchObject({
      name: 'Team Sender',
      telegramUsername: 'team_sender',
      source: 'telegram',
    });
  });

  it('ignores unknown and excluded chats', async () => {
    const h = await createHarness({ register: registerWithExcluded() });
    h.tg.setStatus(EXCLUDED, TG.member.id, 'member');

    await h.send(groupText(TG.member, UNKNOWN, 'unknown chat'));
    await h.send(chatMemberUpdate(UNKNOWN, TG.member, 'left', 'member'));
    await h.send(groupText(TG.member, EXCLUDED, 'excluded chat'));
    await h.send(chatMemberUpdate(EXCLUDED, TG.member, 'left', 'member'));
    await h.send(newMembersMessage(EXCLUDED, [TG.stranger]));

    expect(await h.rawStore.listGroupMemberships()).toEqual([]);
    expect(await h.rawStore.findRegisterPeople({ limit: 10 })).toEqual([]);
  });

  it('never stores bots or the bot itself', async () => {
    const h = await createHarness();
    const helper = bot(9401, 'Helper');
    const self = { ...bot(4242, 'RaisBobo'), username: 'raisbobo_test_bot' };
    await h.send(groupText(helper, GROUP_ID, 'from a bot'));
    await h.send(chatMemberUpdate(GROUP_ID, helper, 'left', 'member'));
    await h.send(newMembersMessage(GROUP_ID, [helper, self]));
    await h.send(newMembersMessage(GROUP_ID, [TG.stranger]));
    await h.send(leftMemberMessage(GROUP_ID, helper));

    const rows = await rowsIn(h);
    expect(rows.map((row) => row.telegramId)).toEqual([TG.stranger.id]);
    expect(await personOf(h, helper.id)).toBeNull();
    expect(await personOf(h, 4242)).toBeNull();
  });

  it('clears a username from its old holder when it moves to another person', async () => {
    const h = await createHarness();
    const oldHolder = (await h.rawStore.insertRegisterPerson({
      name: 'First Holder',
      telegramId: 9501,
      telegramUsername: 'travel_handle',
      source: 'card',
      now: new Date('2026-11-01T10:00:00.000Z'),
    }))!;
    const newHolder = user(9502, 'Second Holder', 'Travel_Handle');

    await h.send(chatMemberUpdate(GROUP_ID, newHolder, 'left', 'member'));

    expect((await h.rawStore.getRegisterPerson(oldHolder.id))!.telegramUsername).toBeNull();
    expect(await personOf(h, newHolder.id)).toMatchObject({ name: 'Second Holder', telegramUsername: 'travel_handle' });
  });

  it('attaches a team chat message to a card entry holding its username and no Telegram id', async () => {
    const h = await createHarness();
    const card = (await h.rawStore.insertRegisterPerson({
      name: 'Curated Name',
      telegramUsername: 'curated_handle',
      team: 'InfoCom',
      role: 'Head of InfoCom',
      source: 'card',
      now: new Date('2026-11-01T10:00:00.000Z'),
    }))!;
    const sender = user(9701, 'Different Display', 'Curated_Handle');

    await h.send(groupText(sender, GROUP_ID, 'hello from the team chat'));

    const people = await h.rawStore.findRegisterPeople({ limit: 10 });
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({
      id: card.id,
      name: 'Curated Name',
      telegramId: sender.id,
      telegramUsername: 'curated_handle',
      team: 'InfoCom',
      role: 'Head of InfoCom',
      source: 'card',
    });
  });

  it('keeps a username from attaching a Telegram id to a card entry that holds a Structure role', async () => {
    const h = await createHarness();
    const card = (await h.rawStore.insertRegisterPerson({
      name: 'Role Holder',
      telegramUsername: 'role_handle',
      source: 'card',
      now: new Date('2026-11-01T10:00:00.000Z'),
    }))!;
    await h.rawStore.replaceStructureRoles(
      'DE',
      [{ name: 'Role Holder', branch: 'DE', team: 'leadership', role: 'Chairperson', level: 'chairperson', toConfirm: false }],
      new Date('2026-11-01T10:00:00.000Z'),
      new Date('2026-11-01T10:00:00.000Z'),
    );
    const claimant = user(9711, 'Someone Else', 'Role_Handle');

    await h.send(groupText(claimant, GROUP_ID, 'hello from the team chat'));

    expect((await h.rawStore.getRegisterPerson(card.id))!.telegramId).toBeNull();
  });

  it('gives no Structure role to a card entry whose Telegram id came from a username claim', async () => {
    const h = await createHarness();
    const card = (await h.rawStore.insertRegisterPerson({
      name: 'Later Chair',
      telegramUsername: 'later_handle',
      source: 'card',
      now: new Date('2026-11-01T10:00:00.000Z'),
    }))!;
    const claimant = user(9712, 'Someone Else', 'Later_Handle');
    await h.send(groupText(claimant, GROUP_ID, 'hello from the team chat'));
    expect((await h.rawStore.getRegisterPerson(card.id))!.telegramId).toBe(claimant.id);

    const roles = await h.rawStore.replaceStructureRoles(
      'DE',
      [{ name: 'Later Chair', branch: 'DE', team: 'leadership', role: 'Chairperson', level: 'chairperson', toConfirm: false }],
      new Date('2026-11-02T10:00:00.000Z'),
      new Date('2026-11-02T10:00:00.000Z'),
    );

    expect(roles.map((role) => role.registerPersonId)).toEqual([null]);
  });

  it('never links Linear to a card entry whose Telegram id came from a username claim', async () => {
    const h = await createHarness();
    const card = (await h.rawStore.insertRegisterPerson({
      name: 'Linked Later',
      email: 'linked.later@example.org',
      telegramUsername: 'linked_handle',
      source: 'card',
      now: new Date('2026-11-01T10:00:00.000Z'),
    }))!;
    const claimant = user(9713, 'Someone Else', 'Linked_Handle');
    await h.send(groupText(claimant, GROUP_ID, 'hello from the team chat'));
    expect((await h.rawStore.getRegisterPerson(card.id))!.telegramId).toBe(claimant.id);

    await h.rawStore.fillRegisterPerson(card.id, { linearId: 'lin-linked-later', expectEmail: 'linked.later@example.org' }, new Date('2026-11-02T10:00:00.000Z'));

    expect((await h.rawStore.getRegisterPerson(card.id))!.linearId).toBeNull();
  });

  it('attaches an exact display name match to the card entry holding its username', async () => {
    const h = await createHarness();
    const card = (await h.rawStore.insertRegisterPerson({
      name: 'Matched Name',
      telegramUsername: 'matched_handle',
      team: 'Operations',
      role: 'Officer',
      source: 'card',
      now: new Date('2026-11-01T10:00:00.000Z'),
    }))!;
    const sender = user(9702, 'Matched Name', 'matched_handle');

    await h.send(chatMemberUpdate(GROUP_ID, sender, 'left', 'member'));

    const people = await h.rawStore.findRegisterPeople({ limit: 10 });
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({
      id: card.id,
      name: 'Matched Name',
      telegramId: sender.id,
      telegramUsername: 'matched_handle',
      team: 'Operations',
      role: 'Officer',
      source: 'card',
    });
  });

  it('leaves a username holder with no Telegram id alone when the Telegram person differs', async () => {
    const h = await createHarness();
    const holder = (await h.rawStore.insertRegisterPerson({
      name: 'Curated Holder',
      telegramUsername: 'shared_handle',
      source: 'card',
      now: new Date('2026-11-01T10:00:00.000Z'),
    }))!;
    const existing = (await h.rawStore.insertRegisterPerson({
      name: 'Telegram Person',
      telegramId: 9703,
      source: 'telegram',
      now: new Date('2026-11-01T10:00:00.000Z'),
    }))!;

    await h.send(groupText(user(9703, 'Telegram Person', 'shared_handle'), GROUP_ID, 'hello'));

    expect((await h.rawStore.getRegisterPerson(holder.id))!.telegramUsername).toBe('shared_handle');
    expect((await h.rawStore.getRegisterPerson(existing.id))).toMatchObject({ telegramUsername: null });
    expect(await h.rawStore.findRegisterPeople({ limit: 10 })).toHaveLength(2);
  });

  it('clears an old username from a Telegram entry when a curated entry holds the new one, counting only', async () => {
    const h = await createHarness();
    const holder = (await h.rawStore.insertRegisterPerson({
      name: 'Curated Holder',
      telegramUsername: 'shared_handle',
      source: 'card',
      now: new Date('2026-11-01T10:00:00.000Z'),
    }))!;
    const existing = (await h.rawStore.insertRegisterPerson({
      name: 'Telegram Person',
      telegramId: 9703,
      telegramUsername: 'old_handle',
      source: 'telegram',
      now: new Date('2026-11-01T10:00:00.000Z'),
    }))!;

    await h.send(groupText(user(9703, 'Telegram Person', 'shared_handle'), GROUP_ID, 'hello'));

    expect((await h.rawStore.getRegisterPerson(holder.id))!.telegramUsername).toBe('shared_handle');
    expect((await h.rawStore.getRegisterPerson(existing.id))!.telegramUsername).toBeNull();
    expect(await h.rawStore.findRegisterPeople({ limit: 10 })).toHaveLength(2);
    const log = h.logs.join('');
    expect(log).toContain('"event":"register_username_duplicate"');
    expect(log).toContain('"count":1');
    expect(log).not.toContain('shared_handle');
    expect(log).not.toContain('old_handle');
    expect(log).not.toContain('Curated Holder');
    expect(log).not.toContain('Telegram Person');
  });

  it('never creates a register person when an unknown person leaves the team chat', async () => {
    const h = await createHarness();
    const leaver = user(9704, 'Leaver', 'leaver_x');
    await h.send(chatMemberUpdate(GROUP_ID, leaver, 'member', 'left'));
    expect(await personOf(h, leaver.id)).toBeNull();
    expect((await rowsIn(h)).find((row) => row.telegramId === leaver.id)).toMatchObject({ status: 'left', source: 'leave' });

    const serviceLeaver = user(9705, 'Service Leaver', 'service_leaver');
    await h.send(leftMemberMessage(GROUP_ID, serviceLeaver));
    expect(await personOf(h, serviceLeaver.id)).toBeNull();
    expect((await rowsIn(h)).find((row) => row.telegramId === serviceLeaver.id)).toMatchObject({ status: 'left', source: 'leave' });
  });

  it('still runs the door handler for joins and leaves in the member chat', async () => {
    const h = await createDoor();

    const welcome = await doorJoin(h, TG.stranger);
    expect(welcome.chatId).toBe(-1001000000300);
    expect(await h.rawStore.listGroupMemberships(-1001000000300)).toEqual([
      {
        chatId: -1001000000300,
        telegramId: TG.stranger.id,
        status: 'member',
        firstSeenAt: h.now.value,
        lastSeenAt: h.now.value,
        leftAt: null,
        source: 'join',
      },
    ]);

    h.now.value = new Date(h.now.value.getTime() + MINUTE);
    await doorLeave(h, TG.stranger);
    expect((await h.rawStore.listGroupMemberships(-1001000000300))[0]).toMatchObject({
      status: 'left',
      source: 'leave',
      leftAt: h.now.value,
    });
    expect(await personOf(h, TG.stranger.id)).toBeNull();
  });
});
