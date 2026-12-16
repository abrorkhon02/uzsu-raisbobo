import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { Access } from '../../src/access';
import type { AccessRegister } from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { CARD_PREFIX, ChatMemory, WINDOW_DAYS, WINDOW_MAX_CHARS, type WindowKey } from '../../src/memory/chatMemory';
import { People } from '../../src/people';
import type { Store } from '../../src/store/types';
import { MemoryStore } from '../helpers/memoryStore';

const logger = createLogger('silent');
const GROUP = -1001000000777;
const EXCLUDED = -1001000000999;
const AMINA = 7001;
const BEK = 7002;
const BOT_FIRST_ID = 1000;
const NOW = new Date('2026-12-15T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP, country: 'DE', kind: 'exec' },
    { key: 'excluded', chatId: EXCLUDED, country: 'DE', kind: 'exec' },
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
  return { store: memoryStore, memory: new ChatMemory({ store, access, clock, logger }) };
}

let nextId = 1;
const key = (over: Partial<WindowKey> = {}): WindowKey => ({ chatId: GROUP, threadId: null, askerId: AMINA, tier: 'exec', messageId: 999_999, ...over });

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
      threadId,
      messageId: BOT_FIRST_ID + nextId++,
      senderId: null,
      senderName: 'RaisBobo',
      chatTitle: null,
      date: new Date(asked.getTime() + MINUTE),
      text: line.text,
      answer: { replyTo: questionId, askerId, tier: spec.tier ?? 'exec', card: line.card ?? false },
    });
  }
  return questionId;
}

describe('the short-term window', () => {
  it('holds the asker exchanges of the last seven days, oldest first', async () => {
    const { store, memory } = setup();
    await exchange(store, { agoMinutes: 3 * 60, question: 'first', answers: [{ text: 'one' }] });
    await exchange(store, { agoMinutes: 60, question: 'second', answers: [{ text: 'two' }] });

    expect(await memory.window(key())).toEqual([
      { question: 'first', answer: 'one' },
      { question: 'second', answer: 'two' },
    ]);
  });

  it('leaves out an exchange from eight days ago and keeps one from six days ago', async () => {
    const { store, memory } = setup();
    await exchange(store, { agoMinutes: (WINDOW_DAYS + 1) * 24 * 60, question: 'eight days old' });
    await exchange(store, { agoMinutes: (WINDOW_DAYS - 1) * 24 * 60, question: 'six days old' });

    expect((await memory.window(key())).map((entry) => entry.question)).toEqual(['six days old']);
  });

  it('leaves out an exchange whose question is older than the window even when the answer is inside it', async () => {
    const { store, memory } = setup();
    const questionId = await exchange(store, { agoMinutes: 60, question: 'old question' });
    const old = store.chatMessages.get(`${GROUP}:${questionId}`)!;
    old.date = new Date(NOW.getTime() - (WINDOW_DAYS * DAY + MINUTE));

    expect(await memory.window(key())).toEqual([]);
  });

  it('drops the oldest exchanges first when the characters pass the cap', async () => {
    const { store, memory } = setup();
    const big = 'x'.repeat(30_000);
    for (let i = 0; i < 5; i += 1) await exchange(store, { agoMinutes: 600 - i * 10, question: `q${i}`, answers: [{ text: big }] });

    const window = await memory.window(key());
    expect(window.map((entry) => entry.question)).toEqual(['q2', 'q3', 'q4']);
    expect(window.reduce((sum, entry) => sum + entry.question.length + entry.answer.length, 0)).toBeLessThanOrEqual(WINDOW_MAX_CHARS);
  });

  it('keeps only the asker exchanges in the same chat and thread', async () => {
    const { store, memory } = setup();
    await exchange(store, { question: 'mine' });
    await exchange(store, { question: 'another person', askerId: BEK });
    await exchange(store, { question: 'another thread', threadId: 7 });
    await exchange(store, { question: 'another chat', chatId: AMINA });

    expect((await memory.window(key())).map((entry) => entry.question)).toEqual(['mine']);
    expect((await memory.window(key({ threadId: 7 }))).map((entry) => entry.question)).toEqual(['another thread']);
    expect((await memory.window(key({ chatId: AMINA }))).map((entry) => entry.question)).toEqual(['another chat']);
  });

  it('keeps the tiers apart: a member exchange never reaches the exec window and the reverse', async () => {
    const { store, memory } = setup();
    await exchange(store, { chatId: AMINA, question: 'as exec', tier: 'exec' });
    await exchange(store, { chatId: AMINA, question: 'as member', tier: 'member' });

    expect((await memory.window(key({ chatId: AMINA, tier: 'exec' }))).map((entry) => entry.question)).toEqual(['as exec']);
    expect((await memory.window(key({ chatId: AMINA, tier: 'member' }))).map((entry) => entry.question)).toEqual(['as member']);
  });

  it('gives the member tier no window in an exec group, even over rows stored there', async () => {
    const { store, memory } = setup();
    await exchange(store, { question: 'as member in an exec group', tier: 'member' });
    await exchange(store, { question: 'as exec in an exec group', tier: 'exec' });

    expect(await memory.window(key({ tier: 'member' }))).toEqual([]);
    expect((await memory.window(key({ tier: 'exec' }))).map((entry) => entry.question)).toEqual(['as exec in an exec group']);
  });

  it('leaves out the message being answered', async () => {
    const { store, memory } = setup();
    const current = await exchange(store, { question: 'being answered' });
    await exchange(store, { question: 'earlier' });

    expect((await memory.window(key({ messageId: current }))).map((entry) => entry.question)).toEqual(['earlier']);
  });

  it('joins every line the bot sent for a question in sending order and marks the cards', async () => {
    const { store, memory } = setup();
    await exchange(store, {
      question: 'move it',
      answers: [{ text: 'Move due date', card: true }, { text: 'Card is up.' }],
    });

    expect(await memory.window(key())).toEqual([{ question: 'move it', answer: `${CARD_PREFIX}Move due date\nCard is up.` }]);
  });

  it('shows a card at the text it was last edited to', async () => {
    const { store, memory } = setup();
    await exchange(store, { question: 'move it', answers: [{ text: 'Move due date', card: true }] });
    const cardId = [...store.chatAnswers.keys()][0]!.split(':')[1]!;
    await memory.recordEdit(GROUP, Number(cardId), 'Move due date\n\n✅ Done');

    expect(await memory.window(key())).toEqual([{ question: 'move it', answer: `${CARD_PREFIX}Move due date\n\n✅ Done` }]);
  });

  it('drops the whole exchange when its question was forgotten, and keeps the others', async () => {
    const { store, memory } = setup();
    const forgotten = await exchange(store, { question: 'secret' });
    await exchange(store, { question: 'kept' });
    await memory.forget({ id: AMINA, tier: 'exec' }, GROUP, GROUP, forgotten);

    expect((await memory.window(key())).map((entry) => entry.question)).toEqual(['kept']);
  });

  it('drops a forgotten answer line but keeps the rest of the exchange', async () => {
    const { store, memory } = setup();
    await exchange(store, { question: 'two lines', answers: [{ text: 'first line' }, { text: 'second line' }] });
    const [firstLine] = [...store.chatAnswers.keys()];
    await store.deleteChatMessage(GROUP, Number(firstLine!.split(':')[1]));

    expect(await memory.window(key())).toEqual([{ question: 'two lines', answer: 'second line' }]);
  });

  it('has no window in a chat listed in memory.exclude', async () => {
    const { store, memory } = setup();
    await exchange(store, { chatId: EXCLUDED, question: 'in an excluded chat' });

    expect(await memory.window(key({ chatId: EXCLUDED }))).toEqual([]);
  });

  it('gives an empty window and logs when the store cannot be read', async () => {
    const { memory } = setup((store) => Object.assign(Object.create(store) as Store, { chatWindow: () => Promise.reject(new Error('store unavailable')) }));

    expect(await memory.window(key())).toEqual([]);
  });

  it('never starts with the bot: an answer without its question is not part of the window', async () => {
    const { store, memory } = setup();
    const questionId = await exchange(store, { question: 'asked' });
    await store.deleteChatMessage(GROUP, questionId);

    expect(await memory.window(key())).toEqual([]);
  });
});

describe('the window of a person who is no longer an exec', () => {
  const MEMBERS = -1001000000400;

  it('is empty in their private chat, over an exchange stored under the exec tier', async () => {
    const people = new People([{ name: 'Amina', telegramId: AMINA, linearEmail: 'amina@uzsu.example' }]);
    const register: AccessRegister = {
      ...REGISTER,
      groups: [...REGISTER.groups, { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' }],
    };
    const statuses = new Map<number, string>([[GROUP, 'left'], [MEMBERS, 'member']]);
    const api = { getChatMember: (chatId: number) => Promise.resolve({ status: statuses.get(chatId) ?? 'left' }) } as unknown as Api;
    const clock = () => NOW;
    const access = new Access({ api, people, register, clock, logger });
    const store = new MemoryStore();
    const memory = new ChatMemory({ store, access, clock, logger });
    await exchange(store, { chatId: AMINA, question: 'the exec contract', tier: 'exec' });

    expect(await memory.window(key({ chatId: AMINA, tier: 'exec' }))).toEqual([]);
  });
});
