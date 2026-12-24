import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { changeNotes, takeBackNotes } from '../../src/notes/noteTools';
import { purgeNotesOf } from '../../src/notes/prismaNoteStore';
import { PrismaStore } from '../../src/store/prismaStore';
import type { ConversationId } from '../../src/store/types';
import type { ToolContext } from '../../src/tools/runner';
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

describe('the take-back of what a turn noted', () => {
  const WORDS = 'The regatta meeting ran over';

  it.each<[string, boolean]>([
    ['the person edited after the turn began', true],
    ['was made elsewhere after the turn began', false],
  ])('leaves a note that %s as it was before the turn wrote over it twice', async (_what, existed) => {
    const context = { tier: 'member', askerId: AMINA, conversationId: null, turn: { messageId: 1, date: NOW, chatTitle: null, askerText: WORDS } } as unknown as ToolContext;
    const noted = (text: string, replaces?: string) => changeNotes(store, { name: 'remember', input: { text, said: WORDS, ...(replaces === undefined ? {} : { replaces: replaces.slice(0, 8) }) } }, context, LATER);
    const before = existed ? (await kept('No calls before 10')).note : null;

    await noted('Was at the regatta meeting');
    let id: string;
    if (before === null) {
      id = (await kept('No calls before 12')).note;
    } else {
      id = before;
      await notes.edit(AMINA, id, 1, 'No calls before 12', LATER);
    }
    await noted('Talked about the regatta', id);
    await noted('Disliked the regatta', id);
    await takeBackNotes(store, context);

    expect(await texts()).toEqual(['No calls before 12']);
  });

  it('keeps no word of the turn when the person then forgot the note it wrote over', async () => {
    const { note } = await kept('No calls before 10');
    const before = (await notes.list(AMINA)).notes;
    const { change } = await kept('Was at the regatta meeting', { replaces: note, now: LATER });
    await notes.forget(AMINA, [note], LATER);

    await notes.revert(AMINA, [change], before);

    expect((await prisma.memoryChange.findMany()).map((row) => [row.text, row.previous])).toEqual([[null, null]]);
    expect(await prisma.memoryNote.count()).toBe(0);
  });

  it('keeps no word of a note the turn made and the person then forgot', async () => {
    const { note, change } = await kept('Was at the regatta meeting');
    await notes.forget(AMINA, [note], LATER);

    await notes.revert(AMINA, [change], []);

    expect(await prisma.memoryChange.findMany()).toEqual([]);
    expect(await prisma.memoryNote.count()).toBe(0);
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

  it('takes along, when it is deleted, what an answer elsewhere shows and offers of its notes', async () => {
    const trip = await kept('Plans the harbour trip', { conversationId: TRIP });
    const calls = await kept('No calls before 10', { conversationId: TRIP });
    const [forgot] = await notes.forget(AMINA, [trip.note], NOW);
    const { change } = await kept('No calls before 11', { replaces: calls.note });
    await notes.placeChanges(AMINA, [forgot!.id, change], 5);
    const updated = { id: change, verb: 'updated', text: 'No calls before 11' };
    const lines = async () => (await notes.changesOf(AMINA, [5], LATER)).get(5)!.sort((a, b) => a.verb.localeCompare(b.verb));
    expect(await lines()).toEqual([{ id: forgot!.id, verb: 'forgot', text: 'Plans the harbour trip', undoable: true }, { ...updated, undoable: true }]);

    await store.deleteConversation(AMINA, TRIP, NOW);

    expect(await lines()).toEqual([{ ...updated, undoable: false }]);
  });

  it('takes its notes along when it is purged after a delete', async () => {
    await kept('Plans the harbour trip', { conversationId: TRIP });
    await store.deleteConversation(AMINA, TRIP, NOW);

    expect(await store.purgeConversations({ deletedUpTo: LATER, now: LATER })).toMatchObject({ conversations: 1 });

    expect(await prisma.memoryNote.count()).toBe(0);
    expect(await prisma.memoryChange.count()).toBe(0);
  });

  it('keeps the text it gave away from an undo that waits while it is purged', async () => {
    const { note } = await kept('No calls before 10', { conversationId: TRIP });
    const { change } = await kept('No calls before 11', { replaces: note });
    await store.deleteConversation(AMINA, TRIP, NOW);

    let undone: ReturnType<typeof notes.undo> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "conversations" WHERE "id" = ${TRIP}::uuid FOR UPDATE`;
      undone = notes.undo(AMINA, change, LATER);
      await expect.poll(async () => (await prisma.$queryRaw<unknown[]>`SELECT 1 FROM pg_stat_activity WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'`).length, { timeout: 4000 }).toBe(1);
      await purgeNotesOf(tx, [TRIP], [TRIP]);
      await tx.chatMessage.deleteMany({ where: { conversationId: TRIP } });
      await tx.conversation.delete({ where: { id: TRIP } });
    });

    expect(await undone).toEqual({ state: 'gone' });
    expect(await texts()).toEqual(['No calls before 11']);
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

  it('counts the notes hidden with a deleted chat, for a new note and for an undo', async () => {
    await kept('Plans the harbour trip', { conversationId: TRIP });
    await fill(49);
    await store.deleteConversation(AMINA, TRIP, NOW);
    expect(await remember('One more')).toEqual({ state: 'full' });

    const last = (await notes.list(AMINA)).notes.find((note) => note.text === 'Note 49')!;
    const [forgot] = await notes.forget(AMINA, [last.id], NOW);
    await kept('In its place');

    expect(await notes.undo(AMINA, forgot!.id, LATER)).toEqual({ state: 'full' });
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

describe('a forgotten note', () => {
  const JUST_BEFORE = new Date('2026-12-15T12:09:59.999Z');
  const TEN_MINUTES = new Date('2026-12-15T12:10:00.000Z');

  it.each([
    ['comes back one millisecond before ten minutes', JUST_BEFORE, 'undone', ['No calls before 10']],
    ['stays away from ten minutes on', TEN_MINUTES, 'gone', []],
  ])('%s', async (_what, at, state, left) => {
    const { note } = await kept('No calls before 10');
    await notes.forget(AMINA, [note], NOW);

    expect(await notes.restore(AMINA, note, at)).toMatchObject({ state });
    expect(await texts()).toEqual(left);
  });

  it('loses its text to the sweep once it can not come back', async () => {
    const { note } = await kept('No calls before 10');
    await notes.forget(AMINA, [note], NOW);
    const held = async () => (await prisma.memoryChange.findMany({ where: { verb: 'forgot' } })).map(({ text, previous }) => [text, (previous as { text: string } | null)?.text]);

    await notes.sweep(JUST_BEFORE);
    expect(await held()).toEqual([['No calls before 10', 'No calls before 10']]);

    await notes.sweep(TEN_MINUTES);
    expect(await held()).toEqual([[null, undefined]]);
  });
});

it('"Delete all" takes the notes hidden with a deleted chat too', async () => {
  await kept('Plans the harbour trip', { conversationId: TRIP });
  await kept('No calls before 10');
  await store.deleteConversation(AMINA, TRIP, NOW);

  expect(await notes.clear(AMINA)).toBe(2);

  expect(await prisma.memoryNote.count()).toBe(0);
  expect(await prisma.memoryChange.count()).toBe(0);
});

it('no note is made while the person has the notes switched off', async () => {
  await notes.setEnabled(AMINA, false);

  expect(await remember('No calls before 10')).toEqual({ state: 'off' });
  expect(await prisma.memoryNote.count()).toBe(0);
});
