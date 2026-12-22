import { describe, expect, it } from 'vitest';
import { formatResult } from '../../src/cli/importMembers';
import { importMembers, parseImportEntries } from '../../src/import/members';
import type { ChatMessageRecord } from '../../src/store/types';
import { MemoryStore } from '../helpers/memoryStore';

const GROUP_ONE = -1001000000501;
const GROUP_TWO = -1001000000502;
const EXCLUDED = -1001000000503;
const NOW = new Date('2026-12-18T10:00:00.000Z');

function message(chatId: number, messageId: number, chatTitle: string, date: string): ChatMessageRecord {
  return {
    chatId,
    conversationId: null,
    threadId: null,
    messageId,
    senderId: 1,
    senderName: 'Sender',
    chatTitle,
    date: new Date(date),
    text: 'text',
  };
}

async function seededStore(): Promise<MemoryStore> {
  const store = new MemoryStore();
  await store.recordChatMessage(message(GROUP_ONE, 1, 'Old One', '2026-11-01T10:00:00.000Z'));
  await store.recordChatMessage(message(GROUP_ONE, 2, 'Group One', '2026-11-10T10:00:00.000Z'));
  await store.recordChatMessage(message(GROUP_TWO, 1, 'Group Two', '2026-11-10T10:00:00.000Z'));
  await store.recordChatMessage(message(EXCLUDED, 1, 'Excluded Group', '2026-11-10T10:00:00.000Z'));
  return store;
}

const ENTRIES = [
  { id: 9101, name: 'Rowan Fields', username: '@rowan_f', groups: ['Group One', 'Group Two'] },
  { id: 9102, name: 'Tessa Vale', username: null, groups: ['Group One'] },
  { id: 9103, name: 'Milo Harrow', username: 'milo_h', groups: ['Old Group'] },
  { id: 9104, name: 'Nora Pine', username: 'nora_p', groups: ['Excluded Group'] },
];

const options = (store: MemoryStore, dryRun: boolean, now = NOW) => ({
  store,
  entries: ENTRIES,
  knownChats: [GROUP_ONE, GROUP_TWO, EXCLUDED],
  execChats: [GROUP_ONE, GROUP_TWO],
  excluded: [EXCLUDED],
  now,
  dryRun,
});

describe('importMembers', () => {
  it('is a dry run by default: counts only, nothing written', async () => {
    const store = await seededStore();

    const result = await importMembers(options(store, true));

    expect(result).toEqual({
      dryRun: true,
      entries: 4,
      people: 4,
      newPeople: 2,
      updatedPeople: 0,
      attachedPeople: 0,
      mappedEntries: 2,
      memberships: 3,
      newMemberships: 3,
      updatedMemberships: 0,
      unmappedTitles: ['Excluded Group', 'Old Group'],
    });
    expect(await store.listGroupMemberships()).toEqual([]);
    expect(await store.findRegisterPeople({ limit: 20 })).toEqual([]);
  });

  it('maps titles to known groups, writes import memberships and upserts people', async () => {
    const store = await seededStore();

    const result = await importMembers(options(store, false));

    expect(result.dryRun).toBe(false);
    expect(result.memberships).toBe(3);
    expect(result.newMemberships).toBe(3);
    expect(result.unmappedTitles).toEqual(['Excluded Group', 'Old Group']);
    const rows = await store.listGroupMemberships();
    expect(rows.map((row) => [row.chatId, row.telegramId, row.status, row.source])).toEqual([
      [GROUP_TWO, 9101, 'member', 'import'],
      [GROUP_ONE, 9101, 'member', 'import'],
      [GROUP_ONE, 9102, 'member', 'import'],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ firstSeenAt: NOW, lastSeenAt: NOW, leftAt: null });
    }
    const people = await store.findRegisterPeople({ limit: 20 });
    expect(people.map((p) => [p.telegramId, p.name, p.telegramUsername, p.source])).toEqual([
      [9101, 'Rowan Fields', 'rowan_f', 'telegram'],
      [9102, 'Tessa Vale', null, 'telegram'],
    ]);
    expect(await store.findRegisterPersonByContact({ telegramId: 9103 })).toBeNull();
    expect(await store.findRegisterPersonByContact({ telegramId: 9104 })).toBeNull();
  });

  it('is idempotent when applied again', async () => {
    const store = await seededStore();
    await importMembers(options(store, false));
    const before = await store.listGroupMemberships();
    const peopleBefore = await store.findRegisterPeople({ limit: 20 });

    const later = new Date('2026-12-19T10:00:00.000Z');
    const second = await importMembers(options(store, false, later));

    expect(second).toMatchObject({ memberships: 3, newMemberships: 0, updatedMemberships: 3 });
    const after = await store.listGroupMemberships();
    expect(after).toHaveLength(3);
    expect(after.map((row) => [row.chatId, row.telegramId, row.status, row.source, row.firstSeenAt])).toEqual(
      before.map((row) => [row.chatId, row.telegramId, row.status, row.source, row.firstSeenAt]),
    );
    expect((await store.findRegisterPeople({ limit: 20 })).map((p) => p.id)).toEqual(peopleBefore.map((p) => p.id));
  });

  it('creates membership rows but no register person for a members group', async () => {
    const store = await seededStore();
    const entries = [{ id: 9201, name: 'Member Person', username: 'member_p', groups: ['Group Two'] }];

    const result = await importMembers({ ...options(store, false), entries, execChats: [GROUP_ONE] });

    expect(result).toMatchObject({ newPeople: 0, updatedPeople: 0, attachedPeople: 0, memberships: 1, newMemberships: 1 });
    expect((await store.listGroupMemberships()).map((row) => [row.chatId, row.telegramId, row.status, row.source])).toEqual([
      [GROUP_TWO, 9201, 'member', 'import'],
    ]);
    expect(await store.findRegisterPersonByContact({ telegramId: 9201 })).toBeNull();
    expect(await store.findRegisterPeople({ limit: 10 })).toEqual([]);
  });

  it('treats two chats with the same exact title as ambiguous', async () => {
    const store = new MemoryStore();
    await store.recordChatMessage(message(GROUP_ONE, 1, 'Twin Group', '2026-11-10T10:00:00.000Z'));
    await store.recordChatMessage(message(GROUP_TWO, 1, 'Twin Group', '2026-11-10T10:00:00.000Z'));
    const entries = [{ id: 9202, name: 'Ambiguous Person', username: null, groups: ['Twin Group'] }];

    const result = await importMembers({ ...options(store, false), entries, knownChats: [GROUP_ONE, GROUP_TWO] });

    expect(result).toMatchObject({ memberships: 0, newMemberships: 0, unmappedTitles: ['Twin Group'] });
    expect(await store.listGroupMemberships()).toEqual([]);
    expect(await store.findRegisterPeople({ limit: 10 })).toEqual([]);
  });

  it('never turns a left row back to member and never moves last_seen_at backwards', async () => {
    const store = await seededStore();
    const leftAt = new Date('2026-11-01T10:00:00.000Z');
    await store.recordGroupMembership({
      chatId: GROUP_ONE,
      telegramId: 9101,
      status: 'left',
      source: 'leave',
      at: leftAt,
      allowNewPerson: false,
    });
    await store.recordGroupMembership({
      chatId: GROUP_ONE,
      telegramId: 9102,
      status: 'member',
      source: 'message',
      at: new Date('2027-01-05T10:00:00.000Z'),
      allowNewPerson: false,
    });
    const entries = [
      { id: 9101, name: 'Rowan Fields', username: '@rowan_f', groups: ['Group One'] },
      { id: 9102, name: 'Tessa Vale', username: null, groups: ['Group One'] },
    ];

    await importMembers({ ...options(store, false), entries });

    const rows = await store.listGroupMemberships(GROUP_ONE);
    expect(rows.find((row) => row.telegramId === 9101)).toMatchObject({
      status: 'left',
      source: 'leave',
      lastSeenAt: leftAt,
      leftAt,
    });
    expect(rows.find((row) => row.telegramId === 9102)).toMatchObject({
      status: 'member',
      source: 'message',
      lastSeenAt: new Date('2027-01-05T10:00:00.000Z'),
    });
  });

  it('prints only the count of unmapped titles', () => {
    const output = formatResult({
      dryRun: true,
      entries: 4,
      people: 4,
      newPeople: 2,
      updatedPeople: 0,
      attachedPeople: 0,
      mappedEntries: 2,
      memberships: 3,
      newMemberships: 3,
      updatedMemberships: 0,
      unmappedTitles: ['Secret Group Title', 'Other Secret Title'],
    });

    expect(output).toContain('unmapped titles: 2');
    expect(output).not.toContain('Secret Group Title');
    expect(output).not.toContain('Other Secret Title');
  });

  it('validates the file shape without echoing values', () => {
    expect(() => parseImportEntries([{ id: 'secret-name', name: 'x', groups: [] }])).toThrow(/import file: 0\.id/);
    expect(parseImportEntries([{ id: 1, name: 'A', groups: ['G'] }])).toHaveLength(1);
  });

  it('compares names trimmed and lowercased like the store, so a spaced holder blocks a create', async () => {
    const store = await seededStore();
    await store.insertRegisterPerson({ name: '  ROWAN FIELDS ', source: 'card', now: NOW });
    const entries = [{ id: 9401, name: 'rowan fields', username: null, groups: ['Group One'] }];

    const preview = await importMembers({ ...options(store, true), entries });
    expect(preview).toMatchObject({ newPeople: 0, updatedPeople: 0, attachedPeople: 0 });
    expect(await store.findRegisterPeople({ limit: 10 })).toHaveLength(1);
  });

  it('counts no update for a renamed profile whose Telegram entry has an email', async () => {
    const store = await seededStore();
    await store.insertRegisterPerson({ name: 'Rowan Before', telegramId: 9101, telegramUsername: 'rowan_f', email: 'rowan@example.org', source: 'telegram', now: NOW });

    const preview = await importMembers(options(store, true));
    await importMembers(options(store, false));

    expect(preview.updatedPeople).toBe(0);
    expect((await store.findRegisterPersonByContact({ telegramId: 9101 }))!.name).toBe('Rowan Before');
  });

  it('simulates earlier rows of the same run: two rows for one person and name count as one new and one update', async () => {
    const store = await seededStore();
    const entries = [
      { id: 9402, name: 'Same Name', username: null, groups: ['Group One'] },
      { id: 9402, name: 'Same Name', username: 'same_h', groups: ['Group Two'] },
    ];

    const preview = await importMembers({ ...options(store, true), entries });

    expect(preview).toMatchObject({ newPeople: 1, updatedPeople: 1, attachedPeople: 0 });
    expect(await store.findRegisterPeople({ limit: 10 })).toEqual([]);
    const applied = await importMembers({ ...options(store, false), entries });
    expect(applied).toMatchObject({ newPeople: 1, updatedPeople: 1, attachedPeople: 0 });
    expect((await store.findRegisterPeople({ limit: 10 })).map((p) => [p.name, p.telegramId, p.telegramUsername])).toEqual([
      ['Same Name', 9402, 'same_h'],
    ]);
  });

  it('counts an attach to a curated username holder in the preview and the apply', async () => {
    const store = await seededStore();
    const holder = (await store.insertRegisterPerson({ name: 'Curated Holder', telegramUsername: 'curated_h', source: 'card', now: NOW }))!;
    const entries = [{ id: 9403, name: 'Different Name', username: 'Curated_H', groups: ['Group One'] }];

    const preview = await importMembers({ ...options(store, true), entries });

    expect(preview).toMatchObject({ newPeople: 0, updatedPeople: 0, attachedPeople: 1 });
    expect((await store.findRegisterPersonByContact({ telegramId: 9403 }))).toBeNull();
    const applied = await importMembers({ ...options(store, false), entries });
    expect(applied).toMatchObject({ newPeople: 0, updatedPeople: 0, attachedPeople: 1 });
    expect((await store.getRegisterPerson(holder.id))!.telegramId).toBe(9403);
  });
});
