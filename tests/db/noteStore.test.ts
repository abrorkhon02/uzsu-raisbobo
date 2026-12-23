import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { ConversationId } from '../../src/store/types';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const store = new PrismaStore(prisma);
const { notes } = store;
const AMINA = 7001;
const BEK = 7002;
const TRIP = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-15T12:00:00.000Z');
const LATER = new Date('2026-12-15T12:05:00.000Z');

const remember = (text: string, over: { replaces?: string; conversationId?: ConversationId; now?: Date } = {}) => notes.remember(AMINA, { text, conversationId: null, now: NOW, ...over });

/** Keeps a note; gives its id and the id of the change. */
async function kept(text: string, over: Parameters<typeof remember>[1] = {}): Promise<{ note: string; change: string }> {
  const result = await remember(text, over);
  if (result.state !== 'done') throw new Error(`the note was not kept: ${result.state}`);
  return { note: (await notes.list(AMINA)).notes.find((note) => note.text === text)!.id, change: result.change.id };
}

const texts = async (userId = AMINA): Promise<string[]> => (await notes.list(userId)).notes.map((note) => note.text);

beforeEach(async () => {
  await truncateAll(prisma);
  await store.createConversation({ id: TRIP, userId: AMINA, kind: 'chat', title: 'Harbour trip', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: NOW });
  // A chat without a message is not restored.
  await store.recordChatMessage({ chatId: AMINA, conversationId: TRIP, threadId: null, messageId: 1, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: NOW, text: 'when?' });
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe('the notes of another person', () => {
  it('are not changed by an edit or a forget with their id', async () => {
    const { note } = await kept('No calls before 10');

    expect(await notes.edit(BEK, note, 1, 'Calls any time', LATER)).toBe('gone');
    expect(await notes.forget(BEK, [note], LATER)).toEqual([]);

    expect(await texts()).toEqual(['No calls before 10']);
  });

  it('are not brought back by an undo or a restore, nor listed beside a change, with their id', async () => {
    const { note } = await kept('No calls before 10');
    const [forgot] = await notes.forget(AMINA, [note], NOW);

    expect(await notes.undo(BEK, forgot!.id, LATER)).toEqual({ state: 'gone' });
    expect(await notes.restore(BEK, note, LATER)).toEqual({ state: 'gone' });
    expect(await texts(BEK)).toEqual([]);

    // A message number counts inside one chat, so both people have changes under message 5.
    await notes.placeChanges(AMINA, [forgot!.id], 5);
    const his = await notes.remember(BEK, { text: 'Prefers trains', conversationId: null, now: NOW });
    if (his.state !== 'done') throw new Error(`the note was not kept: ${his.state}`);
    await notes.placeChanges(BEK, [his.change.id], 5);
    expect(await notes.besideChange(BEK, forgot!.id, LATER)).toEqual([]);

    expect(await notes.undo(AMINA, forgot!.id, LATER)).toEqual({ state: 'undone', verb: 'forgot', text: 'No calls before 10', noteId: note });
    expect(await texts()).toEqual(['No calls before 10']);
  });
});

describe('a replaced note', () => {
  it('stands in the place of the old one until the undo puts that one back', async () => {
    const { note } = await kept('No calls before 10');
    const { change } = await kept('No calls before 11', { replaces: note, now: LATER });
    expect(await texts()).toEqual(['No calls before 11']);

    expect(await notes.undo(AMINA, change, LATER)).toEqual({ state: 'undone', verb: 'updated', text: 'No calls before 10', noteId: note });
    expect((await notes.list(AMINA)).notes).toEqual([{ id: note, text: 'No calls before 10', version: 3, at: NOW, source: { conversation: null, title: null } }]);
  });
});

describe('the chat a note came from', () => {
  it('hides its notes when it is deleted and shows them when it is restored', async () => {
    await kept('Plans the harbour trip', { conversationId: TRIP });
    await kept('No calls before 10');

    await store.deleteConversation(AMINA, TRIP, NOW);
    expect(await texts()).toEqual(['No calls before 10']);

    await store.restoreConversation(AMINA, TRIP, new Date(NOW.getTime() - 1));
    expect((await texts()).sort()).toEqual(['No calls before 10', 'Plans the harbour trip']);
  });

  it('takes its notes along when it is purged after a delete', async () => {
    await kept('Plans the harbour trip', { conversationId: TRIP });
    await store.deleteConversation(AMINA, TRIP, NOW);

    expect(await store.purgeConversations({ deletedUpTo: LATER, now: LATER })).toMatchObject({ conversations: 1 });

    expect(await prisma.memoryNote.count()).toBe(0);
    expect(await prisma.memoryChange.count()).toBe(0);
  });

  it('leaves its notes, without a source, when it is purged for its age', async () => {
    const { note } = await kept('Plans the harbour trip', { conversationId: TRIP });

    expect(await store.purgeConversations({ deletedUpTo: NOW, idleUpTo: LATER, now: LATER })).toMatchObject({ conversations: 1 });

    expect((await notes.list(AMINA)).notes).toEqual([{ id: note, text: 'Plans the harbour trip', version: 1, at: NOW }]);
  });
});

/** Keeps `count` numbered notes. */
async function fill(count: number): Promise<void> {
  for (let i = 1; i <= count; i += 1) await kept(`Note ${i}`);
}

describe('the limit of 50 notes', () => {
  it('takes the 50th and refuses the 51st', async () => {
    await fill(49);

    expect(await remember('The fiftieth')).toMatchObject({ state: 'done' });
    expect(await remember('One more')).toEqual({ state: 'full' });
    expect(await prisma.memoryNote.count()).toBe(50);
  });

  it('holds when two notes arrive at the same time', async () => {
    await fill(49);

    const states = (await Promise.all([remember('First of two'), remember('Second of two')])).map((result) => result.state);

    expect(states.sort()).toEqual(['done', 'full']);
    expect(await prisma.memoryNote.count()).toBe(50);
  });
});

it('an undo of several forgotten notes brings back none when not all of them fit', async () => {
  const first = await kept('A plan');
  const second = await kept('B plan');
  const forgot = await notes.forget(AMINA, [first.note, second.note], NOW);
  await fill(49);

  expect(await notes.undoForgotten(AMINA, forgot.map(({ id }) => id), LATER)).toEqual({ state: 'full' });
  expect(await prisma.memoryNote.count()).toBe(49);
});

it('no note is made while the person has the notes switched off', async () => {
  await notes.setEnabled(AMINA, false);

  expect(await remember('No calls before 10')).toEqual({ state: 'off' });
  expect(await prisma.memoryNote.count()).toBe(0);
});
