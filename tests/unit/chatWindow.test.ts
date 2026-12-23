import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { Access } from '../../src/access';
import type { AccessRegister } from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { ChatMemory, DEEP_MAX_CHARS, OLDER_MESSAGES, RECENT_MAX_CHARS, RECENT_MESSAGES, transcript, WINDOW_DAYS, WINDOW_MAX_CHARS, type WindowKey } from '../../src/memory/chatMemory';
import { People } from '../../src/people';
import { MEMORY_TOOLS } from '../../src/tools/definitions';
import type { Store } from '../../src/store/types';
import { MemoryStore } from '../helpers/memoryStore';

const logger = createLogger('silent');
const GROUP = -1001000000777;
const EXCLUDED = -1001000000999;
const MEMBERS = -1001000000400;
const MEMBER = 8001;
const AMINA = 7001;
const BEK = 7002;
const BOT_FIRST_ID = 1000;
const NOW = new Date('2026-12-15T12:00:00.000Z');
const MINUTE = 60 * 1000;

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP, country: 'DE', kind: 'exec' },
    { key: 'excluded', chatId: EXCLUDED, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [AMINA, BEK],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
  memory: { exclude: [EXCLUDED] },
};

function setup(storeOverride?: (store: MemoryStore) => Store) {
  const people = new People([
    { name: 'Amina', telegramId: AMINA, linearEmail: 'amina@uzsu.example' },
    { name: 'Bek', telegramId: BEK, linearEmail: 'bek@uzsu.example' },
  ]);
  const api = { getChatMember: () => Promise.resolve({ status: 'member' }) } as unknown as Api;
  const clock = () => NOW;
  const access = new Access({ api, people, register: REGISTER, clock, logger });
  const memoryStore = new MemoryStore();
  const store = storeOverride ? storeOverride(memoryStore) : memoryStore;
  return { store: memoryStore, memory: new ChatMemory({ store, access, clock, logger, people }) };
}

let nextId = 1;
const key = (over: Partial<WindowKey> = {}): WindowKey => ({ chatId: GROUP, conversationId: null, threadId: null, askerId: AMINA, tier: 'exec', messageId: 999_999, ...over });

interface Exchange {
  chatId?: number;
  threadId?: number | null;
  askerId?: number;
  tier?: 'exec' | 'member';
  /** Minutes before NOW the question was sent. */
  agoMinutes?: number;
  question?: string;
  /** The bot's lines, in sending order. */
  answers?: { text: string; card?: boolean }[];
}

/** Stores one exchange the way the recorder and the send hooks do, and returns the question's message id. */
async function exchange(store: MemoryStore, spec: Exchange = {}): Promise<number> {
  const chatId = spec.chatId ?? GROUP;
  const threadId = spec.threadId ?? null;
  const askerId = spec.askerId ?? AMINA;
  const asked = new Date(NOW.getTime() - (spec.agoMinutes ?? 60) * MINUTE);
  const questionId = nextId++;
  await store.recordChatMessage({
    chatId,
    conversationId: null,
    threadId,
    messageId: questionId,
    senderId: askerId,
    senderName: 'Asker',
    chatTitle: null,
    date: asked,
    text: spec.question ?? `question ${questionId}`,
  });
  for (const line of spec.answers ?? [{ text: `answer to ${questionId}` }]) {
    await store.recordChatMessage({
      chatId,
      conversationId: null,
      threadId,
      messageId: BOT_FIRST_ID + nextId++,
      senderId: null,
      senderName: 'RaisBobo',
      chatTitle: null,
      date: new Date(asked.getTime() + MINUTE),
      text: line.text,
      answer: { replyTo: questionId, askerId, tier: spec.tier ?? 'exec', rank: spec.tier ?? 'exec', card: line.card ?? false },
    });
  }
  return questionId;
}

/** Stores one message of a person, `agoMinutes` before NOW, and returns its message id. */
async function say(store: MemoryStore, spec: { chatId?: number; threadId?: number | null; senderId?: number; name?: string; agoMinutes?: number; text: string }): Promise<number> {
  const id = nextId++;
  await store.recordChatMessage({
    chatId: spec.chatId ?? GROUP,
    conversationId: null,
    threadId: spec.threadId ?? null,
    messageId: id,
    senderId: spec.senderId ?? BEK,
    senderName: spec.name ?? 'Bek',
    chatTitle: null,
    date: new Date(NOW.getTime() - (spec.agoMinutes ?? 30) * MINUTE),
    text: spec.text,
  });
  return id;
}

const texts = (lines: { text: string }[]): string[] => lines.map((line) => line.text);


describe('the shared short-term window', () => {
  it('holds the messages of every participant and the bot, oldest first', async () => {
    const { store, memory } = setup();
    await say(store, { agoMinutes: 180, name: 'Amina', senderId: AMINA, text: 'please organize a call with the vendor' });
    await exchange(store, { agoMinutes: 120, askerId: BEK, question: 'who is the vendor?', answers: [{ text: 'Not stored yet.' }] });
    await say(store, { agoMinutes: 30, name: 'Bek', senderId: BEK, text: 'here is the email' });

    const { recent, older } = await memory.context(key({ askerId: BEK }));

    expect(texts(recent)).toEqual(['please organize a call with the vendor', 'who is the vendor?', 'Not stored yet.', 'here is the email']);
    expect(older).toEqual([]);
    expect(recent.map((line) => line.bot)).toEqual([false, false, true, false]);
  });

  it("shows another person's request to an asker who was not there (the email example)", async () => {
    const { store, memory } = setup();
    await exchange(store, { agoMinutes: 90, askerId: AMINA, question: 'RaisBobo, organize a call with Dilshod next week', answers: [{ text: 'Which email should I use for Dilshod?' }] });

    const { recent } = await memory.context(key({ askerId: BEK }));

    expect(texts(recent)).toEqual(['RaisBobo, organize a call with Dilshod next week', 'Which email should I use for Dilshod?']);
  });

  it('formats each line as [Berlin time sender] text and marks cards', async () => {
    const { store, memory } = setup();
    await exchange(store, {
      agoMinutes: 60,
      question: 'move it',
      answers: [{ text: 'Move due date', card: true }, { text: 'Card is up.' }],
    });

    const { recent } = await memory.context(key());

    expect(transcript(recent)).toBe(
      ['[2026-12-15 12:00 Amina, Telegram name "Asker"] move it', '[2026-12-15 12:01 RaisBobo (bot)] [card, closed] Move due date', '[2026-12-15 12:01 RaisBobo (bot)] Card is up.'].join('\n'),
    );
  });

  it('labels every sender by provenance: bot flag, register name, or the quoted display name', async () => {
    const { store, memory } = setup();
    await exchange(store, { agoMinutes: 100, question: 'hello', answers: [{ text: 'bot answer' }] });
    await say(store, { agoMinutes: 90, name: 'amina', senderId: AMINA, text: 'registered same name' });
    await say(store, { agoMinutes: 80, name: 'Р', senderId: AMINA, text: 'registered differing name' });
    await say(store, { agoMinutes: 70, name: 'Amina', senderId: 9_001, text: 'unregistered plain' });
    await say(store, { agoMinutes: 60, name: 'Amina (Р)', senderId: 9_002, text: 'unregistered full label' });
    await say(store, { agoMinutes: 50, name: 'RaisBobo (bot)', senderId: 9_003, text: 'unregistered bot label' });
    await say(store, { agoMinutes: 40, name: 'Amina", Telegram name "x', senderId: 9_004, text: 'unregistered quote' });
    await say(store, { agoMinutes: 30, name: 'not registered', senderId: AMINA, text: 'registered claims' });
    await say(store, { agoMinutes: 20, name: '', senderId: 9_005, text: 'empty name' });

    const lines = transcript((await memory.context(key())).recent).split('\n');

    expect(lines.map((line) => line.replace(/^\[\S+ \S+ /u, '[').replace(/\].*$/u, ']')).slice(2)).toEqual([
      '[Amina]',
      '[Amina, Telegram name "Р"]',
      '[unregistered "Amina"]',
      '[unregistered "Amina (Р)"]',
      '[unregistered "RaisBobo (bot)"]',
      '[unregistered "Amina\\", Telegram name \\"x"]',
      '[Amina, Telegram name "not registered"]',
      '[unregistered ""]',
    ]);
    expect(lines[1]).toMatch(/^\[\S+ \S+ RaisBobo \(bot\)\] bot answer$/u);
  });

  it('labels a stored bot row by its flag alone, whatever the name', () => {
    const at = new Date('2026-12-15T11:00:00.000Z');
    const line = (senderName: string, bot: boolean) => ({ messageId: 1, date: at, senderId: null, senderName, text: 'meeting moved', bot, card: false });

    expect(transcript([line('RaisBobo', false), line('Anyone', true)])).toBe(
      ['[2026-12-15 12:00 unregistered "RaisBobo"] meeting moved', '[2026-12-15 12:00 RaisBobo (bot)] meeting moved'].join('\n'),
    );
  });

  it('keeps a message from 29 days ago and leaves out one from 31 days ago', async () => {
    const { store, memory } = setup();
    await say(store, { agoMinutes: (WINDOW_DAYS + 1) * 24 * 60, text: 'thirty-one days old' });
    await say(store, { agoMinutes: (WINDOW_DAYS - 1) * 24 * 60, text: 'twenty-nine days old' });

    expect(texts((await memory.context(key())).recent)).toEqual(['twenty-nine days old']);
  });

  it('puts the window boundary at exactly 30 days', async () => {
    const { store, memory } = setup();
    await say(store, { agoMinutes: WINDOW_DAYS * 24 * 60 + 1, text: 'one minute too old' });
    await say(store, { agoMinutes: WINDOW_DAYS * 24 * 60 - 1, text: 'one minute inside' });

    expect(texts((await memory.context(key())).recent)).toEqual(['one minute inside']);
  });

  it('hands the newest 100 messages as recent and the 100 before them as older, each oldest first, and nothing further back', async () => {
    const { store, memory } = setup();
    for (let i = 1; i <= 210; i += 1) await say(store, { agoMinutes: 3000 - i * 10, text: `m${i}` });

    const { recent, older } = await memory.context(key());

    expect(RECENT_MESSAGES).toBe(100);
    expect(OLDER_MESSAGES).toBe(100);
    expect(texts(recent)).toEqual(Array.from({ length: 100 }, (_, index) => `m${index + 111}`));
    expect(texts(older)).toEqual(Array.from({ length: 100 }, (_, index) => `m${index + 11}`));
    expect([...texts(recent), ...texts(older)]).not.toContain('m10');
    expect([...texts(recent), ...texts(older)]).not.toContain('m1');
  });

  it('keeps the newest of the recent messages within RECENT_MAX_CHARS when they are long', async () => {
    const { store, memory } = setup();
    const big = 'y'.repeat(10_000);
    for (let i = 1; i <= 9; i += 1) await say(store, { agoMinutes: 1000 - i * 10, text: `${i}${big}` });

    const { recent } = await memory.context(key());

    expect(RECENT_MAX_CHARS).toBe(60_000);
    expect(recent.map((line) => line.text[0])).toEqual(['5', '6', '7', '8', '9']);
    expect(transcript(recent).length).toBeLessThanOrEqual(RECENT_MAX_CHARS);
  });

  it('has an older part of one message at 101 messages and none at 100 or fewer', async () => {
    const { store, memory } = setup();
    for (let i = 1; i <= 100; i += 1) await say(store, { agoMinutes: 3000 - i * 10, text: `m${i}` });
    expect((await memory.context(key())).older).toEqual([]);

    await say(store, { agoMinutes: 3000 - 101 * 10, text: 'm101' });
    const { recent, older } = await memory.context(key());

    expect(recent).toHaveLength(100);
    expect(texts(older)).toEqual(['m1']);
  });

  it('drops the oldest of the older part first when its characters pass the cap', async () => {
    const { store, memory } = setup();
    const big = 'x'.repeat(30_000);
    for (let i = 0; i < 5; i += 1) await say(store, { agoMinutes: 6000 - i * 10, text: `${i}${big}` });
    for (let i = 0; i < 100; i += 1) await say(store, { agoMinutes: 500 - i, text: `recent ${i}` });

    const { recent, older } = await memory.context(key());

    expect(recent).toHaveLength(100);
    expect(older.map((line) => line.text[0])).toEqual(['2', '3', '4']);
    expect(transcript(older).length).toBeLessThanOrEqual(WINDOW_MAX_CHARS);
  });

  it('keeps only the messages of the same chat and thread', async () => {
    const { store, memory } = setup();
    await say(store, { text: 'in the chat' });
    await say(store, { text: 'in a thread', threadId: 7 });
    await say(store, { text: 'in another chat', chatId: AMINA, senderId: AMINA });

    expect(texts((await memory.context(key())).recent)).toEqual(['in the chat']);
    expect(texts((await memory.context(key({ threadId: 7 }))).recent)).toEqual(['in a thread']);
    expect(texts((await memory.context(key({ chatId: AMINA }))).recent)).toEqual(['in another chat']);
  });

  it('leaves out the message being answered', async () => {
    const { store, memory } = setup();
    const current = await say(store, { text: 'being answered' });
    await say(store, { text: 'earlier', agoMinutes: 60 });

    expect(texts((await memory.context(key({ messageId: current }))).recent)).toEqual(['earlier']);
  });

  it('leaves out stored messages whose text was edited away', async () => {
    const { store, memory } = setup();
    const gone = await say(store, { text: 'to be removed' });
    await say(store, { text: 'kept', agoMinutes: 60 });
    await memory.recordEdit(GROUP, null, gone, '');

    expect(texts((await memory.context(key())).recent)).toEqual(['kept']);
  });

  it('shows a card at the text it was last edited to', async () => {
    const { store, memory } = setup();
    await exchange(store, { question: 'move it', answers: [{ text: 'Move due date', card: true }] });
    const cardId = [...store.chatAnswers.keys()][0]!.split(':')[1]!;
    await memory.recordEdit(GROUP, null, Number(cardId), 'Move due date\n\n✅ Done');

    const { recent } = await memory.context(key());

    expect(recent.map((line) => ({ text: line.text, card: line.card }))).toEqual([
      { text: 'move it', card: false },
      { text: 'Move due date\n\n✅ Done', card: true },
    ]);
  });

  it('drops the answers to a question that was forgotten and keeps the rest', async () => {
    const { store, memory } = setup();
    const forgotten = await exchange(store, { question: 'secret', agoMinutes: 120, answers: [{ text: 'secret answer' }] });
    await exchange(store, { question: 'kept', agoMinutes: 60, answers: [{ text: 'kept answer' }] });
    await memory.forget({ id: AMINA, tier: 'exec' }, GROUP, null, GROUP, forgotten);

    expect(texts((await memory.context(key())).recent)).toEqual(['kept', 'kept answer']);
  });

  it('drops a deleted answer line but keeps the rest of the exchange', async () => {
    const { store, memory } = setup();
    await exchange(store, { question: 'two lines', answers: [{ text: 'first line' }, { text: 'second line' }] });
    const [firstLine] = [...store.chatAnswers.keys()];
    await store.deleteChatMessage(GROUP, null, Number(firstLine!.split(':')[1]));

    expect(texts((await memory.context(key())).recent)).toEqual(['two lines', 'second line']);
  });

  it('drops a bot row whose question is gone', async () => {
    const { store, memory } = setup();
    const questionId = await exchange(store, { question: 'asked' });
    await store.deleteChatMessage(GROUP, null, questionId);

    expect((await memory.context(key())).recent).toEqual([]);
  });

  it('gives an empty context when the store cannot be read', async () => {
    const { memory } = setup((store) => Object.assign(Object.create(store) as Store, { chatContext: () => Promise.reject(new Error('store unavailable')) }));

    expect(await memory.context(key())).toEqual({ recent: [], older: [] });
  });
});

describe('who may read the shared window', () => {
  it('gives the member tier nothing in an exec group, over human lines and rows stored there', async () => {
    const { store, memory } = setup();
    await say(store, { text: 'exec only plan' });
    await exchange(store, { question: 'as member in an exec group', tier: 'member' });
    await exchange(store, { question: 'as exec in an exec group', tier: 'exec' });

    expect(await memory.context(key({ tier: 'member', askerId: MEMBER }))).toEqual({ recent: [], older: [] });
    expect(await memory.context(key({ tier: 'member' }))).toEqual({ recent: [], older: [] });
    expect(texts((await memory.context(key({ tier: 'exec' }))).recent)).toContain('exec only plan');
  });

  it('gives nothing in a chat listed in memory.exclude, to an exec too', async () => {
    const { store, memory } = setup();
    await say(store, { chatId: EXCLUDED, text: 'in an excluded chat' });

    expect(await memory.context(key({ chatId: EXCLUDED }))).toEqual({ recent: [], older: [] });
    expect(await memory.history(key({ chatId: EXCLUDED }), 'deep', 'excluded')).toEqual([]);
  });

  it('shares the human lines of a members group with a member but never the bot rows stored under the exec tier', async () => {
    const { store, memory } = setup();
    await say(store, { chatId: MEMBERS, senderId: MEMBER, name: 'Member', agoMinutes: 50, text: 'when is the next event?' });
    await exchange(store, { chatId: MEMBERS, askerId: AMINA, tier: 'exec', agoMinutes: 40, question: 'exec question in members', answers: [{ text: 'exec answer secret' }] });
    await exchange(store, { chatId: MEMBERS, askerId: MEMBER, tier: 'member', agoMinutes: 30, question: 'member question', answers: [{ text: 'member answer' }] });

    const asMember = await memory.context(key({ chatId: MEMBERS, askerId: MEMBER, tier: 'member' }));
    const asExec = await memory.context(key({ chatId: MEMBERS, askerId: AMINA, tier: 'exec' }));

    expect(texts(asMember.recent)).toEqual(['when is the next event?', 'exec question in members', 'member question', 'member answer']);
    expect(texts(asExec.recent)).toEqual(['when is the next event?', 'exec question in members', 'exec answer secret', 'member question', 'member answer']);
  });

  it('never hands the exec-tier bot rows to a member through history, recent or deep', async () => {
    const { store, memory } = setup();
    await exchange(store, { chatId: MEMBERS, askerId: AMINA, tier: 'exec', agoMinutes: 40, question: 'exec question', answers: [{ text: 'exec answer secret' }] });
    await exchange(store, { chatId: MEMBERS, askerId: AMINA, tier: 'exec', agoMinutes: 40 * 24 * 60, question: 'old exec question', answers: [{ text: 'old exec answer secret' }] });
    const member = key({ chatId: MEMBERS, askerId: MEMBER, tier: 'member' });

    expect(texts(await memory.history(member, 'recent', 'secret'))).toEqual(['exec question']);
    expect(texts(await memory.history(member, 'deep', 'secret'))).toEqual(['old exec question', 'exec question']);
  });

  it('shows a person who is no longer an exec only the human lines of their private chat, never the exec-tier answers', async () => {
    const people = new People([{ name: 'Amina', telegramId: AMINA, linearEmail: 'amina@uzsu.example' }]);
    const statuses = new Map<number, string>([[GROUP, 'left'], [MEMBERS, 'member']]);
    const api = { getChatMember: (chatId: number) => Promise.resolve({ status: statuses.get(chatId) ?? 'left' }) } as unknown as Api;
    const clock = () => NOW;
    const access = new Access({ api, people, register: REGISTER, clock, logger });
    const store = new MemoryStore();
    const memory = new ChatMemory({ store, access, clock, logger, people });
    await exchange(store, { chatId: AMINA, question: 'the exec contract', tier: 'exec', answers: [{ text: 'exec contract answer secret' }] });

    expect((await memory.context(key({ chatId: AMINA, tier: 'exec' }))).recent.map((line) => ({ text: line.text, bot: line.bot }))).toEqual([
      { text: 'the exec contract', bot: false },
    ]);
    expect(await memory.history(key({ chatId: AMINA, tier: 'exec' }), 'deep', 'contract')).toHaveLength(1);
  });

  it('keeps the tiers apart in a private chat: the member tier never sees exec-tier answers', async () => {
    const { store, memory } = setup();
    await exchange(store, { chatId: AMINA, question: 'as exec', tier: 'exec', agoMinutes: 90, answers: [{ text: 'exec answer' }] });
    await exchange(store, { chatId: AMINA, question: 'as member', tier: 'member', agoMinutes: 60, answers: [{ text: 'member answer' }] });

    expect(texts((await memory.context(key({ chatId: AMINA, tier: 'exec' }))).recent)).toEqual(['as exec', 'exec answer', 'as member', 'member answer']);
    expect(texts((await memory.context(key({ chatId: AMINA, tier: 'member' }))).recent)).toEqual(['as exec', 'as member', 'member answer']);
  });
});

describe('the history reads of ask_chat_history', () => {
  it('reads the last 30 days for recent and the whole kept memory of 180 days for deep, oldest first', async () => {
    const { store, memory } = setup();
    await say(store, { agoMinutes: 60 * 24 * 60, text: 'sixty days ago' });
    await say(store, { agoMinutes: 20 * 24 * 60, text: 'twenty days ago' });
    await say(store, { agoMinutes: 24 * 60, text: 'yesterday' });
    await say(store, { agoMinutes: 100 * 24 * 60, text: 'a hundred days ago' });
    await say(store, { agoMinutes: 200 * 24 * 60, text: 'two hundred days ago' });

    expect(texts(await memory.history(key(), 'recent', 'anything'))).toEqual(['twenty days ago', 'yesterday']);
    expect(texts(await memory.history(key(), 'deep', 'anything'))).toEqual(['a hundred days ago', 'sixty days ago', 'twenty days ago', 'yesterday']);
  });

  it('reads every message of the 30-day window for recent, beyond the 200 of the answer context', async () => {
    const { store, memory } = setup();
    for (let i = 1; i <= 250; i += 1) await say(store, { agoMinutes: 3000 - i * 10, text: `m${i}` });

    const lines = await memory.history(key(), 'recent', 'anything');

    expect(texts(lines)).toEqual(Array.from({ length: 250 }, (_, index) => `m${index + 1}`));
  });

  it('keeps a deep read within DEEP_MAX_CHARS and picks the messages a recall of the question finds first', async () => {
    const { store, memory } = setup();
    const big = 'filler '.repeat(8_000);
    for (let i = 0; i < 10; i += 1) await say(store, { agoMinutes: 60 * 24 * 40 - i, text: `${big}${i}` });
    await say(store, { agoMinutes: 60 * 24 * 41, text: 'the vendor email is dilshod@example.org' });

    const lines = await memory.history(key(), 'deep', 'vendor email');

    expect(transcript(lines).length).toBeLessThanOrEqual(DEEP_MAX_CHARS);
    expect(texts(lines)).toContain('the vendor email is dilshod@example.org');
    expect(lines.length).toBeLessThan(11);

    // In a private chat the recall finds messages of the person's other chats too, and each says where it is from.
    const TRIP = '11111111-1111-4111-8111-111111111111';
    const date = new Date(NOW.getTime() - 60 * 24 * 41 * MINUTE);
    await store.createConversation({ id: TRIP, userId: AMINA, kind: 'chat', title: 'Harbour trip', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: date });
    await store.recordChatMessage({ chatId: AMINA, conversationId: TRIP, threadId: null, messageId: nextId++, senderId: AMINA, senderName: 'Amina', chatTitle: null, date, text: 'the vendor email is bek@example.org' });
    for (let i = 0; i < 10; i += 1) await say(store, { chatId: AMINA, agoMinutes: 60 * 24 * 40 - i, text: `${big}${i}` });
    expect(transcript(await memory.history(key({ chatId: AMINA }), 'deep', 'vendor email')).split('\n')[0]).toBe('[2026-11-04 13:00 Amina, in your chat "Harbour trip"] the vendor email is bek@example.org');
  });
});

describe('the day counts the models are told', () => {
  it('names 180 days of kept memory and a 30-day window in the memory tool descriptions', () => {
    const search = MEMORY_TOOLS.find((tool) => tool.name === 'search_chat_memory')!;
    const history = MEMORY_TOOLS.find((tool) => tool.name === 'ask_chat_history')!;
    const properties = (tool: typeof search): Record<string, { description?: string }> => (tool.input_schema as { properties: Record<string, { description?: string }> }).properties;

    expect(search.description).toContain('at most 180 days back');
    expect(properties(search).from!.description).toBe('YYYY-MM-DD: earliest day to search. Leave out for 180 days back.');
    expect(history.description).toContain('range "recent" reads the last 30 days, "deep" everything kept for 180 days.');
    expect(properties(history).range!.description).toBe('recent (default): the last 30 days. deep: the last 180 days.');
  });
});
