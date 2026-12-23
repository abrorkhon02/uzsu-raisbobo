import { randomUUID } from 'node:crypto';
import type { Api } from 'grammy';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Access } from '../../src/access';
import type { AccessRegister } from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { ChatMemory, OLDER_MESSAGES, RECENT_MESSAGES, type WindowKey } from '../../src/memory/chatMemory';
import type { MemoryAsker } from '../../src/memory/memoryAccess';
import { People } from '../../src/people';
import type { ActionFactSave, AnswerPage, ChatContextQuery, ChatMessageQuery, ChatMessageRecord, ConversationId, NewConversation, Store } from '../../src/store/types';
import { makeStore, testPrisma, usingPrisma } from '../helpers/harness';

// Which rows of a person's private chat each read and write reaches: those of the conversation it is asked in and no
// other, but for a recall, which reads all of them unless it is asked in a thread. Every read is made from the main chat, from two conversations of one person, and with another person's
// conversation.

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const logger = createLogger('silent');
const GROUP = -1001000000777;
const AMINA = 7001;
const BEK = 7002;
const NOW = new Date('2026-12-15T12:00:00.000Z');
const MINUTE = 60 * 1000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE);

const TRIP = '11111111-1111-4111-8111-111111111111';
const HALL = '22222222-2222-4222-8222-222222222222';
const BEKS = '33333333-3333-4333-8333-333333333333';

const REGISTER: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP, country: 'DE', kind: 'exec' }],
  exec: [AMINA, BEK],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
  memory: { exclude: [] },
};

const exec = (id: number) => ({ id, tier: 'exec' as const });

let store: Store;
let memory: ChatMemory;

const started = (id: string, userId: number, over: Partial<NewConversation> = {}): NewConversation => ({
  id,
  userId,
  kind: 'chat',
  title: 'Harbour trip',
  originPageId: null,
  originMessageId: null,
  parentConversationId: null,
  createdAt: ago(600),
  ...over,
});

const said = (chatId: number, conversationId: ConversationId, messageId: number, text: string, over: Partial<ChatMessageRecord> = {}): ChatMessageRecord => ({
  chatId,
  conversationId,
  threadId: null,
  messageId,
  senderId: chatId > 0 ? chatId : BEK,
  senderName: 'Someone',
  chatTitle: null,
  date: ago(500 - messageId),
  text,
  ...over,
});

const answered = (chatId: number, conversationId: ConversationId, messageId: number, replyTo: number, text: string): ChatMessageRecord =>
  said(chatId, conversationId, messageId, text, {
    senderId: null,
    senderName: 'RaisBobo',
    answer: { replyTo, askerId: chatId, tier: 'exec', rank: 'exec', card: false },
  });

/** Where Amina's reads are made from, and the only two private rows each may reach. */
const SCOPES: [string, ConversationId, string[]][] = [
  ['the main chat', null, ['budget main question', 'budget main answer']],
  ['one conversation', TRIP, ['budget trip question', 'budget trip answer']],
  ['another conversation', HALL, ['budget hall question', 'budget hall answer']],
  ["another person's conversation", BEKS, []],
];

beforeEach(async () => {
  store = await makeStore();
  const people = new People([
    { name: 'Amina', telegramId: AMINA, linearEmail: 'amina@uzsu.example' },
    { name: 'Bek', telegramId: BEK, linearEmail: 'bek@uzsu.example' },
  ]);
  const api = { getChatMember: () => Promise.resolve({ status: 'member' }) } as unknown as Api;
  const clock = () => NOW;
  memory = new ChatMemory({ store, access: new Access({ api, people, register: REGISTER, clock, logger }), clock, logger, people });
  await store.createConversation(started(TRIP, AMINA));
  await store.createConversation(started(HALL, AMINA));
  await store.createConversation(started(BEKS, BEK));
  for (const row of [
    said(AMINA, null, 1, 'budget main question'),
    answered(AMINA, null, 2, 1, 'budget main answer'),
    said(AMINA, TRIP, 3, 'budget trip question'),
    answered(AMINA, TRIP, 4, 3, 'budget trip answer'),
    said(AMINA, HALL, 5, 'budget hall question'),
    answered(AMINA, HALL, 6, 5, 'budget hall answer'),
    said(BEK, BEKS, 7, 'budget of Bek question'),
    answered(BEK, BEKS, 8, 7, 'budget of Bek answer'),
  ]) {
    await store.recordChatMessage(row);
  }
});

const windowOf = (conversationId: ConversationId): WindowKey => ({ chatId: AMINA, conversationId, threadId: null, askerId: AMINA, tier: 'exec', messageId: 999 });

/** Every place that hands back texts of a private chat, oldest first. */
const READS: [string, (conversationId: ConversationId) => Promise<string[]>][] = [
  ['the page history', async (id) => (await memory.dmHistory(AMINA, id, 'exec')).map((row) => row.text)],
  ['the catch-up of an open page', async (id) => (await memory.dmHistoryFrom(AMINA, id, 'exec', { date: ago(600), messageId: 0 })).rows.map((row) => row.text)],
  ['the recent messages of a turn', async (id) => (await memory.context(windowOf(id))).recent.map((line) => line.text)],
  ['the history of a turn', async (id) => (await memory.conversation(windowOf(id)))!.history.map((line) => line.text)],
  ['the short range of ask_chat_history', async (id) => (await memory.history(windowOf(id), 'recent', 'budget')).map((line) => line.text)],
  ['the deep range of ask_chat_history', async (id) => (await memory.history(windowOf(id), 'deep', 'budget')).map((line) => line.text)],
  [
    'a store search',
    async (id) => {
      const query: ChatMessageQuery = { chatIds: [AMINA], privateRows: { only: id }, terms: ['budget'], match: 'all', since: ago(600), limit: 50, includeExecRows: true };
      return (await store.searchChatMessages(query)).map((row) => row.text).reverse();
    },
  ],
  [
    'a store context read',
    async (id) => {
      const query: ChatContextQuery = { chatId: AMINA, conversationId: id, threadId: null, since: ago(600), excludeMessageId: null, limit: 50, includeExecRows: true };
      return (await store.chatContext(query)).map((row) => row.text).reverse();
    },
  ],
];

describe.each(READS)('%s', (_name, read) => {
  it.each(SCOPES)('from %s holds the rows of that conversation only', async (_from, conversationId, texts) => {
    expect(await read(conversationId)).toEqual(texts);
  });
});

describe('the start of the history', () => {
  it('is read and set for its own conversation only', async () => {
    await store.setHistoryStart(AMINA, TRIP, { date: ago(496), messageId: 4 }, NOW);
    const texts = async (id: ConversationId) => (await memory.conversation(windowOf(id)))!.history.map((line) => line.text);
    expect(await texts(TRIP)).toEqual(['budget trip answer']);
    expect(await texts(null)).toEqual(['budget main question', 'budget main answer']);
    expect(await store.historyStart(AMINA, HALL)).toBeNull();
    expect(await texts(HALL)).toEqual(['budget hall question', 'budget hall answer']);
    // A first start: where the rows were read from, 30 days back, before every message id of that moment.
    expect(await store.historyStart(AMINA, HALL)).toEqual({ date: ago(30 * 24 * 60), messageId: -2147483648 });
    expect(await store.historyStart(AMINA, TRIP)).toEqual({ date: ago(496), messageId: 4 });
  });

  it('keeps its first message past 30 days while the clock moves on during the read', async () => {
    let time = NOW.getTime();
    const clock = () => new Date((time += 1));
    const people = new People([{ name: 'Amina', telegramId: AMINA, linearEmail: 'amina@uzsu.example' }]);
    const api = { getChatMember: () => Promise.resolve({ status: 'member' }) } as unknown as Api;
    const moving = new ChatMemory({ store, access: new Access({ api, people, register: REGISTER, clock, logger }), clock, logger, people });
    const old = ago(40 * 24 * 60);
    await store.recordChatMessage(said(AMINA, HALL, 50, 'the plan of autumn', { date: old }));
    await store.setHistoryStart(AMINA, HALL, { date: old, messageId: 50 }, NOW);
    expect((await moving.conversation(windowOf(HALL)))!.history.map((line) => line.text)).toEqual(['the plan of autumn', 'budget hall question', 'budget hall answer']);
  });
});

describe('a recall that names a person', () => {
  it.each([
    ['the main chat', null, ['budget hall question', 'budget trip question', 'budget main question']],
    ["another person's conversation", BEKS, []],
  ] as [string, ConversationId, string[]][])('from %s finds their own messages only', async (_from, conversationId, texts) => {
    expect((await memory.recall(exec(AMINA), AMINA, conversationId, { query: 'Amina' })).map((hit) => hit.text)).toEqual(texts);
  });
});

describe('the older part of a turn, which is summarised', () => {
  it('counts and holds the rows of its own conversation only', async () => {
    // One message more than the recent part holds, in each of two conversations, interleaved in time.
    for (let index = 0; index < RECENT_MESSAGES - 1; index += 1) {
      await store.recordChatMessage(said(AMINA, null, 100 + index * 2, `main ${index}`));
      await store.recordChatMessage(said(AMINA, TRIP, 101 + index * 2, `trip ${index}`));
    }
    expect(OLDER_MESSAGES).toBeGreaterThan(1);
    expect((await memory.context(windowOf(null))).older.map((line) => line.text)).toEqual(['budget main question']);
    expect((await memory.context(windowOf(TRIP))).older.map((line) => line.text)).toEqual(['budget trip question']);
  });
});

describe('a recall across the private chat and the groups', () => {
  const UNDER = '66666666-6666-4666-8666-666666666666';
  const from = async (conversationId: ConversationId, asker: MemoryAsker = exec(AMINA), askedIn = AMINA) =>
    (await memory.recall(asker, askedIn, conversationId, { query: 'budget' })).map((hit) => [hit.elsewhere ?? 'here', hit.text]);

  beforeEach(async () => {
    await store.recordChatMessage(said(GROUP, null, 9, 'budget in the group'));
    await store.createConversation(started(UNDER, AMINA, { kind: 'thread', title: 'Boat price', originMessageId: 4, parentConversationId: TRIP }));
    await store.recordChatMessage(said(AMINA, UNDER, 10, 'budget thread question'));
  });

  it('from the main chat finds every conversation of the person, each other one named by its title', async () => {
    expect(await from(null)).toEqual([
      ['your thread "Boat price"', 'budget thread question'],
      ['here', 'budget in the group'],
      ['your chat "Harbour trip"', 'budget hall answer'],
      ['your chat "Harbour trip"', 'budget hall question'],
      ['your chat "Harbour trip"', 'budget trip answer'],
      ['your chat "Harbour trip"', 'budget trip question'],
      ['here', 'budget main answer'],
      ['here', 'budget main question'],
    ]);
  });

  it('from a separate chat finds the main chat and the other chats, its own messages unnamed', async () => {
    expect(await from(TRIP)).toEqual([
      ['your thread "Boat price"', 'budget thread question'],
      ['here', 'budget in the group'],
      ['your chat "Harbour trip"', 'budget hall answer'],
      ['your chat "Harbour trip"', 'budget hall question'],
      ['here', 'budget trip answer'],
      ['here', 'budget trip question'],
      ['your main chat', 'budget main answer'],
      ['your main chat', 'budget main question'],
    ]);
  });

  it('from a thread finds that thread and the groups only', async () => {
    expect(await from(UNDER)).toEqual([
      ['here', 'budget thread question'],
      ['here', 'budget in the group'],
    ]);
  });

  it('finds an answer drawn from another chat in its own conversation only', async () => {
    const bound = answered(AMINA, TRIP, 11, 3, 'budget of the group');
    await store.recordChatMessage({ ...bound, answer: { ...bound.answer!, sourceChatIds: [GROUP] } });
    const texts = async (conversationId: ConversationId) => (await from(conversationId)).map(([, text]) => text).filter((text) => text === 'budget of the group');
    expect(await texts(TRIP)).toEqual(['budget of the group']);
    expect(await texts(HALL)).toEqual([]);
  });

  it('from a group finds no private message', async () => {
    expect(await from(null, exec(AMINA), GROUP)).toEqual([['here', 'budget in the group']]);
  });

  it('finds nothing of a deleted conversation and of the thread deleted with it', async () => {
    await store.deleteConversation(AMINA, TRIP, NOW);
    expect(await from(null)).toEqual([
      ['here', 'budget in the group'],
      ['your chat "Harbour trip"', 'budget hall answer'],
      ['your chat "Harbour trip"', 'budget hall question'],
      ['here', 'budget main answer'],
      ['here', 'budget main question'],
    ]);
  });

  it('leaves the exec answers of another chat out for a person who is no longer an exec', async () => {
    expect(await from(HALL, { id: AMINA, tier: 'member' })).toEqual([
      ['your thread "Boat price"', 'budget thread question'],
      ['here', 'budget hall question'],
      ['your chat "Harbour trip"', 'budget trip question'],
      ['your main chat', 'budget main question'],
    ]);
  });
});

describe('the sync mark of an open page', () => {
  const marks = async () => ({ main: await memory.dmMark(AMINA, null, 'exec'), trip: await memory.dmMark(AMINA, TRIP, 'exec'), hall: await memory.dmMark(AMINA, HALL, 'exec') });

  it('changes for a new row of its own conversation and for no other', async () => {
    const before = await marks();
    await store.recordChatMessage(said(AMINA, TRIP, 20, 'a trip row'));
    const afterTrip = await marks();
    expect([afterTrip.main === before.main, afterTrip.trip === before.trip, afterTrip.hall === before.hall]).toEqual([true, false, true]);
    await store.recordChatMessage(said(AMINA, null, 21, 'a main row'));
    const afterMain = await marks();
    expect([afterMain.main === afterTrip.main, afterMain.trip === afterTrip.trip, afterMain.hall === afterTrip.hall]).toEqual([false, true, true]);
  });

  it("does not change for another person's conversation, even when asked with its id", async () => {
    const before = await memory.dmMark(AMINA, BEKS, 'exec');
    await store.recordChatMessage(said(BEK, BEKS, 22, 'a row of Bek'));
    expect(await memory.dmMark(AMINA, BEKS, 'exec')).toBe(before);
  });
});

/** Amina's trip question is row 3: each place it is named from, and whether that place reaches it. */
const NAMED_FROM: [string, ConversationId, boolean][] = [
  ['its own conversation', TRIP, true],
  ['the main chat', null, false],
  ['another conversation', HALL, false],
];

const textOf = async (chatId: number, conversationId: ConversationId, messageId: number) => (await store.getChatMessage(chatId, conversationId, messageId))?.text ?? null;

describe('one message named by its id', () => {
  it('is not found while its conversation is deleted and is back after the undo', async () => {
    await store.deleteConversation(AMINA, TRIP, NOW);
    expect(await textOf(AMINA, TRIP, 3)).toBeNull();
    await store.restoreConversation(AMINA, TRIP, ago(1));
    expect(await textOf(AMINA, TRIP, 3)).toBe('budget trip question');
  });

  it.each(NAMED_FROM)('from %s: read = %s', async (_from, conversationId, reached) => {
    expect((await memory.readable(exec(AMINA), AMINA, conversationId, AMINA, 3))?.text ?? null).toBe(reached ? 'budget trip question' : null);
  });

  it.each(NAMED_FROM)('from %s: forget = %s', async (_from, conversationId, reached) => {
    expect(await memory.forget(exec(AMINA), AMINA, conversationId, AMINA, 3)).toBe(reached ? 'forgotten' : 'not_found');
    expect(await textOf(AMINA, TRIP, 3)).toBe(reached ? null : 'budget trip question');
  });

  it.each(NAMED_FROM)('from %s: offered for forgetting = %s', async (_from, conversationId, reached) => {
    expect((await memory.forgettable(exec(AMINA), AMINA, conversationId, AMINA, 3))?.messageId ?? null).toBe(reached ? 3 : null);
  });

  it.each(NAMED_FROM)('from %s: delete = %s', async (_from, conversationId, reached) => {
    expect(await store.deleteChatMessage(AMINA, conversationId, 3)).toBe(reached);
    expect(await textOf(AMINA, TRIP, 3)).toBe(reached ? null : 'budget trip question');
  });

  it.each(NAMED_FROM)('from %s: edit = %s', async (_from, conversationId, reached) => {
    await memory.recordEdit(AMINA, conversationId, 3, 'changed words');
    expect(await textOf(AMINA, TRIP, 3)).toBe(reached ? 'changed words' : 'budget trip question');
  });

  it.each(NAMED_FROM)('from %s: reaction = %s', async (_from, conversationId, reached) => {
    expect(await store.setChatReaction(AMINA, conversationId, 3, '👍')).toBe(reached);
    expect((await memory.dmHistory(AMINA, TRIP, 'exec')).map((row) => row.reaction ?? null)).toEqual([reached ? '👍' : null, null]);
  });

  it('a main row is out of reach of a conversation in every one of these', async () => {
    expect(await memory.readable(exec(AMINA), AMINA, TRIP, AMINA, 1)).toBeNull();
    expect(await memory.forget(exec(AMINA), AMINA, TRIP, AMINA, 1)).toBe('not_found');
    expect(await store.deleteChatMessage(AMINA, TRIP, 1)).toBe(false);
    expect(await store.setChatReaction(AMINA, TRIP, 1, '👍')).toBe(false);
    expect(await store.editChatMessage(AMINA, TRIP, 1, 'changed words')).toBe(false);
    expect(await textOf(AMINA, null, 1)).toBe('budget main question');
  });

  it("another person's row is out of reach, with its conversation id or without", async () => {
    for (const conversationId of [BEKS, null]) {
      expect(await memory.readable(exec(AMINA), AMINA, conversationId, BEK, 7)).toBeNull();
      expect(await memory.forget(exec(AMINA), AMINA, conversationId, BEK, 7)).toBe('not_found');
      expect(await textOf(AMINA, conversationId, 7)).toBeNull();
    }
    expect(await textOf(BEK, BEKS, 7)).toBe('budget of Bek question');
  });

  it('a group message is reached from any conversation, since a group row carries none', async () => {
    await store.recordChatMessage(said(GROUP, null, 9, 'budget in the group'));
    expect((await memory.readable(exec(AMINA), AMINA, TRIP, GROUP, 9))?.text).toBe('budget in the group');
    expect(await memory.forget(exec(AMINA), AMINA, TRIP, GROUP, 9)).toBe('forgotten');
  });
});

describe('a quote', () => {
  it('is read back with its question in its own conversation and nowhere else', async () => {
    await store.recordChatMessage(said(AMINA, TRIP, 30, 'what about this', { reply: { messageId: 4, quote: 'quoted trip words' }, quoteRank: 'exec' }));
    const quotes = async (conversationId: ConversationId) => (await memory.dmHistory(AMINA, conversationId, 'exec')).flatMap((row) => row.reply?.quote ?? []);
    expect(await quotes(TRIP)).toEqual(['quoted trip words']);
    expect(await quotes(null)).toEqual([]);
    expect(await quotes(HALL)).toEqual([]);
  });
});

describe('an answer', () => {
  const answer = (conversationId: ConversationId) =>
    memory.recordAnswer({ chatId: AMINA, conversationId, threadId: null, messageId: 40, chatTitle: null, text: 'the new answer', replyTo: 3, askerId: AMINA, tier: 'exec', rank: 'exec' });

  it('is stored in the conversation it is given in', async () => {
    await answer(TRIP);
    expect(await textOf(AMINA, TRIP, 40)).toBe('the new answer');
    expect(await textOf(AMINA, null, 40)).toBeNull();
  });

  it("is not stored in another person's conversation", async () => {
    await answer(BEKS);
    for (const conversationId of [null, TRIP, HALL, BEKS]) expect(await textOf(AMINA, conversationId, 40)).toBeNull();
  });
});

describe('storing a message', () => {
  it("rejects another person's conversation, an unknown one, and any conversation on a group row", async () => {
    await expect(store.recordChatMessage(said(AMINA, BEKS, 50, 'stray'))).rejects.toThrow('chat_messages_conversation_id_chat_id_fkey');
    await expect(store.recordChatMessage(said(AMINA, randomUUID(), 51, 'stray'))).rejects.toThrow('chat_messages_conversation_id_chat_id_fkey');
    await expect(store.recordChatMessage(said(GROUP, TRIP, 52, 'stray'))).rejects.toThrow('chat_messages_conversation_id_chat_id_fkey');
  });
});

describe('message ids', () => {
  it('stay one counter per person, so the same id is never given to two conversations', async () => {
    const ids: number[] = [];
    for (const conversationId of [null, TRIP, HALL, null, TRIP]) {
      const id = await store.allocateChatMessageId(AMINA);
      ids.push(id);
      await store.recordChatMessage(said(AMINA, conversationId, id, 'allocated', { date: NOW }));
    }
    expect(ids).toEqual([-2147483647, -2147483646, -2147483645, -2147483644, -2147483643]);
    // An id taken in one conversation is taken in all of them.
    expect(await store.recordChatMessage(said(AMINA, null, ids[1]!, 'a second row', { date: NOW }))).toBe(false);
  });
});

describe('saving a fact from a source message', () => {
  const ACTION = '44444444-4444-4444-8444-444444444444';
  const save = (sourceConversationId: ConversationId): ActionFactSave => ({
    actionId: ACTION,
    fact: { text: 'The trip costs 900', savedBy: AMINA, sourceChatId: AMINA, sourceMessageId: 3, sourceChatTitle: null, sourceDate: ago(497), savedAt: NOW, visibility: 'exec' },
    sourceConversationId,
    sourceRevision: 0,
    sourceSince: ago(600),
    now: NOW,
  });

  it.each([
    ['the conversation of the source', TRIP, 'saved'],
    ['the main chat', null, 'source_gone'],
    ['another conversation', HALL, 'source_gone'],
  ] as [string, ConversationId, string][])('from %s ends as %s', async (_from, conversationId, outcome) => {
    await store.createPending({ id: ACTION, telegramUserId: AMINA, chatId: AMINA, kind: 'save_fact', payload: {}, createdAt: NOW, expiresAt: new Date(NOW.getTime() + MINUTE) });
    await store.claimPending(ACTION, NOW);
    expect(await store.saveFactForAction(save(conversationId))).toBe(outcome);
  });
});

/** The page of the trip's answer. */
const tripPage = (over: Partial<AnswerPage> = {}): AnswerPage =>
  ({ id: 'AbCdEfGhIjKlMnOpQrStUv', chatId: AMINA, askerId: AMINA, threadId: null, requiredTier: 'exec', posted: false, question: 'budget trip question', markdown: 'budget trip answer', conversationId: TRIP, createdAt: ago(496), ...over }) as AnswerPage;

describe('the page of an answer in a conversation', () => {
  const read = async (): Promise<string | undefined> => (await store.getAnswerPage('AbCdEfGhIjKlMnOpQrStUv', AMINA))?.markdown;

  it('is missing while that conversation is deleted and back after the undo', async () => {
    await store.createAnswerPage(tripPage());
    await store.deleteConversation(AMINA, TRIP, NOW);
    expect(await read()).toBeUndefined();
    await store.restoreConversation(AMINA, TRIP, ago(1));
    expect(await read()).toBe('budget trip answer');
  });

  it('is kept by no thread once that conversation is purged', async () => {
    await store.createAnswerPage(tripPage());
    // A thread of a reader who is not the person whose conversation it is.
    expect(await store.createConversation(started(randomUUID(), BEK, { kind: 'thread', originPageId: 'AbCdEfGhIjKlMnOpQrStUv' }))).toBe(true);
    await store.deleteConversation(AMINA, TRIP, NOW);
    expect(await store.purgeConversations({ deletedUpTo: NOW, now: NOW })).toEqual({ conversations: 1, messages: 2, pages: 1 });
    expect(await store.getAnswerPageTombstone('AbCdEfGhIjKlMnOpQrStUv')).toMatchObject({ askerId: AMINA });
  });

  it('keeps the group it is bound to, which is that of the answer’s row as well', async () => {
    await store.createAnswerPage(tripPage({ originChatId: GROUP }));
    const row = answered(AMINA, TRIP, 9, 3, 'bound answer');
    await store.recordChatMessage({ ...row, answer: { ...row.answer!, originChatId: GROUP } });
    expect((await store.getAnswerPage('AbCdEfGhIjKlMnOpQrStUv'))?.originChatId).toBe(-1001000000777);
    expect((await store.getChatMessage(AMINA, TRIP, 9))?.answerOriginChatId).toBe(-1001000000777);
    expect(await store.getChatMessage(AMINA, TRIP, 4)).not.toHaveProperty('answerOriginChatId');
  });
});

describe('a thread', () => {
  const PAGE = 'AbCdEfGhIjKlMnOpQrStUv';
  const begin = (over: Partial<NewConversation>): Promise<boolean> => store.createConversation(started(randomUUID(), AMINA, { kind: 'thread', ...over }));

  it.each([
    ['whose page is in a deleted conversation', { originPageId: PAGE }],
    ['whose answer is in a deleted conversation', { originMessageId: 4 }],
    ['whose parent is a deleted conversation', { originMessageId: 2, parentConversationId: TRIP }],
  ] as [string, Partial<NewConversation>][])('%s is not started, and is once the delete is undone', async (_name, over) => {
    await store.createAnswerPage(tripPage());
    await store.deleteConversation(AMINA, TRIP, NOW);
    expect(await begin(over)).toBe(false);
    expect(await store.listConversations(AMINA, 5)).toHaveLength(1);
    await store.restoreConversation(AMINA, TRIP, ago(1));
    expect(await begin(over)).toBe(true);
  });

  it.each([
    ['whose page is gone', { originPageId: 'Gone_fGhIjKlMnOpQrStUv' }],
    ['whose answer is gone', { originMessageId: 404 }],
    ['whose answer is one of another person', { originMessageId: 8 }],
    ['whose parent is gone', { originMessageId: 4, parentConversationId: '99999999-9999-4999-8999-999999999999' }],
  ] as [string, Partial<NewConversation>][])('%s is not started', async (_name, over) => {
    expect(await begin(over)).toBe(false);
    expect(await store.listConversations(AMINA, 5)).toHaveLength(2);
  });

  describe('from a page in a chat it names', () => {
    const UNDER = '44444444-4444-4444-8444-444444444444';
    const NESTED = '55555555-5555-4555-8555-555555555555';
    /** The page as the answer of this person in this conversation; `UNDER` is a thread of `above` and `NESTED` one under it. */
    const pageOf = async (madeIn: ConversationId, person = AMINA, above = TRIP): Promise<void> => {
      const originMessageId = person === BEK ? 8 : 4;
      await store.createConversation(started(UNDER, person, { kind: 'thread', originMessageId, parentConversationId: above }));
      await store.createConversation(started(NESTED, person, { kind: 'thread', originMessageId, parentConversationId: UNDER }));
      await store.createAnswerPage(tripPage({ chatId: person, askerId: person, conversationId: madeIn ?? undefined }));
      const row = answered(person, madeIn, 21, 20, 'keeper');
      await store.recordChatMessage({ ...row, answer: { ...row.answer!, pageId: PAGE } });
    };

    it.each([
      ['made in that chat', TRIP, TRIP],
      ['made in a thread of it', UNDER, TRIP],
      ['made in a thread under a thread of it', NESTED, TRIP],
      ['made in the thread it names', UNDER, UNDER],
    ])('%s is started', async (_name, madeIn, parentConversationId) => {
      await pageOf(madeIn);
      expect(await begin({ originPageId: PAGE, parentConversationId })).toBe(true);
    });

    it.each([
      ['made in the main chat', null, AMINA, TRIP],
      ['made in another chat', HALL, AMINA, TRIP],
      ['made in a thread of another chat', UNDER, AMINA, HALL],
      ['made in the chat of another person', BEKS, BEK, BEKS],
      ['made in a thread of another person that names it', UNDER, BEK, TRIP],
    ])('%s is not started', async (_name, madeIn, person, above) => {
      await pageOf(madeIn, person, above);
      const before = await store.listConversations(AMINA, 9);
      expect(await begin({ originPageId: PAGE, parentConversationId: TRIP })).toBe(false);
      expect(await store.listConversations(AMINA, 9)).toEqual(before);
    });

    it('made in a thread that is deleted is not started, and is once the delete is undone', async () => {
      await pageOf(UNDER);
      await store.deleteConversation(AMINA, UNDER, NOW);
      expect(await begin({ originPageId: PAGE, parentConversationId: TRIP })).toBe(false);
      await store.restoreConversation(AMINA, UNDER, ago(1));
      expect(await begin({ originPageId: PAGE, parentConversationId: TRIP })).toBe(true);
    });
  });
});

describe('the quote of a reply', () => {
  const stored = async (conversationId: ConversationId, messageId: number, quoted: number): Promise<unknown> => {
    await store.recordChatMessage(said(AMINA, conversationId, messageId, 'sure?', { reply: { messageId: quoted, quote: 'budget' }, quoteRank: 'exec' }));
    return (await memory.dmHistory(AMINA, conversationId, 'exec')).find((row) => row.messageId === messageId)?.reply;
  };

  it.each([
    ['is stored while the answer stands in its conversation', TRIP, 4, { messageId: 4, quote: 'budget' }],
    ['is stored while the answer stands in the main chat', null, 2, { messageId: 2, quote: 'budget' }],
    ['is left out when the answer is gone', TRIP, 404, { messageId: 404 }],
    ['is left out when the answer is in another conversation', TRIP, 6, { messageId: 6 }],
    ['is left out when the answer is in the main chat', TRIP, 2, { messageId: 2 }],
    ['is left out of the main chat when the answer is in a conversation', null, 4, { messageId: 4 }],
  ] as [string, ConversationId, number, object][])('%s', async (_name, conversationId, quoted, reply) => {
    expect(await stored(conversationId, 9, quoted)).toEqual(reply);
  });

  it('is left out when the answer is only in the main chat of another person', async () => {
    await store.recordChatMessage(said(BEK, null, 30, 'budget of Bek main'));
    expect(await stored(null, 9, 30)).toEqual({ messageId: 30 });
  });

  it('that starts a thread is of the conversation it was asked from', async () => {
    const id = randomUUID();
    const first = (messageId: number, quoted: number) => said(AMINA, id, messageId, 'sure?', { reply: { messageId: quoted, quote: 'budget' }, quoteRank: 'exec' });
    await store.createConversation(started(id, AMINA, { kind: 'thread', originMessageId: 4, parentConversationId: TRIP }), first(9, 4));
    await store.createConversation(started(id, AMINA, { kind: 'thread', originMessageId: 4, parentConversationId: TRIP }), first(10, 6));
    expect((await memory.dmHistory(AMINA, id, 'exec')).map((row) => row.reply)).toEqual([{ messageId: 4, quote: 'budget' }, { messageId: 6 }]);
  });
});

describe('a conversation', () => {
  it('is read back as it was created, by its own person only', async () => {
    const id = randomUUID();
    await store.createAnswerPage(tripPage());
    const thread = started(id, AMINA, { kind: 'thread', title: 'Boat prices', originPageId: 'AbCdEfGhIjKlMnOpQrStUv', originMessageId: 4, parentConversationId: TRIP });
    const stored = {
      id,
      userId: AMINA,
      kind: 'thread',
      title: 'Boat prices',
      originPageId: 'AbCdEfGhIjKlMnOpQrStUv',
      originMessageId: 4,
      parentConversationId: TRIP,
      createdAt: ago(600),
      lastMessageAt: ago(600),
      seenAt: null,
    };
    expect(await store.createConversation(thread)).toBe(true);
    expect(await store.getConversation(AMINA, id)).toEqual(stored);
    expect(await store.getConversation(BEK, id)).toBeNull();
    expect(await store.getConversation(AMINA, randomUUID())).toBeNull();
  });

  it('moves its last message date forward, never back, and never for another person', async () => {
    const last = async () => (await store.getConversation(AMINA, TRIP))?.lastMessageAt;
    expect(await store.touchConversation(AMINA, TRIP, ago(10))).toBe(true);
    expect(await last()).toEqual(ago(10));
    expect(await store.touchConversation(AMINA, TRIP, ago(20))).toBe(true);
    expect(await last()).toEqual(ago(10));
    expect(await store.touchConversation(BEK, TRIP, ago(5))).toBe(false);
    expect(await last()).toEqual(ago(10));
  });
});
