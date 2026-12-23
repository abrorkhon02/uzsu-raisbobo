import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Api } from 'grammy';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Access } from '../../src/access';
import type { AccessRegister } from '../../src/accessRegister';
import { keepAnswer, type KeepInput } from '../../src/bot/keepAnswer';
import { unaskedPolicy } from '../../src/format/links';
import { createLogger } from '../../src/logger';
import { ChatMemory, type WindowKey } from '../../src/memory/chatMemory';
import { People } from '../../src/people';
import { PrismaStore } from '../../src/store/prismaStore';
import { collectSummaryMaterial } from '../../src/summaries/chatSummaries';
import { testPrisma, truncateAll } from '../helpers/harness';

// An answer drawn from other chats: its text is given to its reader only while they may read those chats. The bot's rows are
// written by `keepAnswer` and read back through the memory, on the real database.

const prisma = testPrisma();
const store = new PrismaStore(prisma);
const logger = createLogger('silent');
const AMINA = 7001;
const BOARD = -1001000000777;
const CREW = -1001000000400;
const HARBOUR = -1001000000500;
const PAGE = 'AbCdEfGhIjKlMnOpQrStUv';
const CLOSED = 'Answer drawn from a group chat';
const NOW = new Date('2026-12-15T12:00:00.000Z');
const PEOPLE = new People([{ name: 'Amina', telegramId: AMINA, linearEmail: 'amina@uzsu.example' }]);
const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'board', chatId: BOARD, country: 'DE', kind: 'exec' },
    { key: 'crew', chatId: CREW, country: 'DE', kind: 'members' },
    { key: 'harbour', chatId: HARBOUR, country: 'DE', kind: 'members' },
  ],
  exec: [AMINA],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
};
const KEY: WindowKey = { chatId: AMINA, conversationId: null, threadId: null, messageId: 9999, askerId: AMINA, tier: 'exec' };
const asker = { id: AMINA, tier: 'exec' as const };

/** Amina is in the board, the crew and the harbour group until a test says otherwise. */
function setup(register: AccessRegister = REGISTER) {
  const now = { value: NOW };
  const outside = new Set<number>();
  const failing = new Set<number>();
  const asked: number[] = [];
  const api = {
    getChatMember: (chatId: number) => {
      asked.push(chatId);
      return failing.has(chatId) ? Promise.reject(new Error('network')) : Promise.resolve({ status: outside.has(chatId) ? 'left' : 'member' });
    },
  } as unknown as Api;
  const clock = () => now.value;
  const memory = new ChatMemory({ store, access: new Access({ api, people: PEOPLE, register, clock, logger }), clock, logger, people: PEOPLE });
  /** Stores the question `id` and the messages of its answer after it, a minute apart. */
  const answer = async (id: number, texts: readonly string[], over: Partial<KeepInput> = {}): Promise<void> => {
    now.value = new Date(now.value.getTime() + 60_000);
    await store.recordChatMessage({ chatId: AMINA, conversationId: null, threadId: null, messageId: id, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: now.value, text: `question ${id}` });
    const kept = await keepAnswer({ store, memory, logger, clock }, { tier: 'exec', rank: 'exec', page: null, row: { chatId: AMINA, conversationId: null, threadId: null, chatTitle: null, replyTo: id, askerId: AMINA }, ...over });
    for (const [index, text] of texts.entries()) {
      now.value = new Date(now.value.getTime() + 60_000);
      await kept.record(id + 1 + index, text, { page: index === texts.length - 1, sources: false });
    }
  };
  /** What the model reads of the conversation, oldest first. */
  const heard = async (): Promise<string[]> => (await memory.context(KEY)).recent.map(({ text }) => text);
  const found = async (query: string): Promise<string[]> => (await memory.recall(asker, AMINA, null, { query })).map(({ text }) => text);
  return { memory, answer, heard, found, outside, failing, asked, now };
}

beforeEach(() => truncateAll(prisma));
afterAll(() => prisma.$disconnect());

describe('an answer drawn from the files of a chat', () => {
  it('without a page gives every one of its messages to the model while its asker reads that chat, and a neutral line in their place after', async () => {
    const { answer, heard, outside } = setup();
    await answer(1, ['The lamp budget is 40.', 'The rope budget is 9.'], { sourceChatIds: [CREW] });
    expect(await heard()).toEqual(['question 1', 'The lamp budget is 40.', 'The rope budget is 9.']);

    outside.add(CREW);

    expect(await heard()).toEqual(['question 1', CLOSED, CLOSED]);
  });

  it('is closed in the whole history of a private conversation too', async () => {
    const { memory, answer, outside } = setup();
    await answer(1, ['The lamp budget is 40.'], { sourceChatIds: [CREW] });
    outside.add(CREW);

    expect((await memory.conversation(KEY))!.history.map(({ text }) => text)).toEqual(['question 1', CLOSED]);
    expect((await memory.history(KEY, 'deep', 'lamp')).map(({ text }) => text)).toEqual(['question 1', CLOSED]);
  });

  it('with a page is closed on its row as well', async () => {
    const { answer, heard, outside } = setup();
    const markdown = `The lamp budget is 40.\n---DETAILS---\n${'All about lamps. '.repeat(200)}`;
    await answer(1, ['The lamp budget is 40.'], { sourceChatIds: [CREW], page: { markdown, links: unaskedPolicy(), chatId: AMINA, askerId: AMINA, threadId: null, posted: false, question: 'lamps?' } });
    outside.add(CREW);

    expect(await heard()).toEqual(['question 1', CLOSED]);
  });

  it('needs every chat it was drawn from', async () => {
    const { answer, heard, outside } = setup();
    await answer(1, ['The lamp budget is 40.'], { sourceChatIds: [CREW, HARBOUR] });
    outside.add(HARBOUR);

    expect(await heard()).toEqual(['question 1', CLOSED]);
  });

  it('is not given out while Telegram does not answer, and is back once it does', async () => {
    const { answer, heard, found, failing } = setup();
    await answer(1, ['The lamp budget is 40.'], { sourceChatIds: [CREW] });
    failing.add(CREW);
    expect(await heard()).toEqual(['question 1', CLOSED]);
    expect(await found('lamp')).toEqual([]);

    failing.clear();

    expect(await heard()).toEqual(['question 1', 'The lamp budget is 40.']);
    expect(await found('lamp')).toEqual(['The lamp budget is 40.']);
  });

  it('is judged as a member’s when its row is from before ranks: one drawn from an exec group stays closed', async () => {
    const { answer, heard } = setup();
    await answer(1, ['The lamp budget is 40.'], { sourceChatIds: [CREW] });
    await answer(3, ['The board meets in May.'], { sourceChatIds: [BOARD] });
    await prisma.$executeRaw`UPDATE "chat_messages" SET "answer_rank" = NULL`;

    expect(await heard()).toEqual(['question 1', 'The lamp budget is 40.', 'question 3', CLOSED]);
  });

  it('is not found by a search once closed, and takes no place of what is', async () => {
    const { answer, found, outside } = setup();
    await answer(1, ['The lamp stands on the pier.']);
    // More closed answers than one search gives back, all newer.
    for (let id = 100; id < 125; id += 1) await answer(id * 10, [`The lamp budget is ${id}.`], { sourceChatIds: [CREW] });
    expect(await found('lamp')).toHaveLength(20);

    outside.add(CREW);

    expect(await found('lamp')).toEqual(['The lamp stands on the pier.']);
  });

  it('can not be read by itself once closed, and can still be forgotten, without its text', async () => {
    const { memory, answer, outside } = setup();
    await answer(1, ['The lamp budget is 40.'], { sourceChatIds: [CREW] });
    expect((await memory.readable(asker, AMINA, null, AMINA, 2))?.text).toBe('The lamp budget is 40.');

    outside.add(CREW);

    expect(await memory.readable(asker, AMINA, null, AMINA, 2)).toBeNull();
    expect((await memory.forgettable(asker, AMINA, null, AMINA, 2))?.text).toBe(CLOSED);
    expect(await memory.forget(asker, AMINA, null, AMINA, 2)).toBe('forgotten');
    expect(await store.getChatMessage(AMINA, null, 2)).toBeNull();
  });

  it('asks Telegram once for all the answers of a read, and never for answers drawn from nowhere', async () => {
    const { answer, heard, asked } = setup();
    await answer(1, ['The pier is long.']);
    await answer(3, ['The sea is cold.']);
    await heard();
    asked.length = 0;
    await heard();
    const plain = [...asked];
    for (const id of [5, 7, 9]) await answer(id, ['The lamp budget is 40.', 'The rope budget is 9.'], { sourceChatIds: [CREW] });
    asked.length = 0;

    await heard();

    expect(plain).toEqual([]);
    expect(asked.filter((chatId) => chatId === CREW)).toHaveLength(1);
  });

  it('never goes into the running summary, open or not', async () => {
    const { memory, answer, now } = setup();
    await answer(1, ['The pier is long.']);
    await answer(3, ['The lamp budget is 40.'], { sourceChatIds: [CREW] });
    await store.setHistoryStart(AMINA, null, { date: new Date(now.value.getTime() + 60_000), messageId: 50 }, now.value);
    const written: string[] = [];

    await memory.summaries.fill(KEY, (_earlier, lines) => {
      written.push(...lines.map(({ text }) => text));
      return Promise.resolve({ text: 'So far.', sent: true });
    });

    expect(written).toEqual(['question 1', 'The pier is long.', 'question 3']);
  });
});

describe('an answer drawn from the page of a group', () => {
  it('closes with that group everywhere the memory gives it out', async () => {
    const { memory, answer, heard, found, outside } = setup();
    await answer(1, ['The lamp budget is 40.'], { originChatId: CREW });
    expect(await heard()).toEqual(['question 1', 'The lamp budget is 40.']);
    expect(await found('lamp')).toEqual(['The lamp budget is 40.']);

    outside.add(CREW);

    expect(await heard()).toEqual(['question 1', CLOSED]);
    expect(await found('lamp')).toEqual([]);
    expect(await memory.readable(asker, AMINA, null, AMINA, 2)).toBeNull();
  });
});

describe('the line that stands for a chat summary', () => {
  const LINE = 'Summary: Crew, 12 Dec 2026';
  const summary = { summary: { line: LINE, sourceChatIds: [CREW] }, page: { markdown: 'Bek paints.', links: unaskedPolicy(), chatId: AMINA, askerId: AMINA, threadId: null, posted: false, question: 'news?' } };

  it('stays with someone who may summarise the chat without being in it', async () => {
    const { answer, heard, outside } = setup({ ...REGISTER, globalRoles: [{ telegramId: AMINA, level: 'chairperson', team: 'leadership' }] });
    await answer(1, ['Bek paints.'], summary);
    outside.add(CREW);

    expect(await heard()).toEqual(['question 1', LINE]);
  });

  it('closes to someone who may not summarise the chat', async () => {
    const { answer, heard } = setup();
    await answer(1, ['Bek paints.'], summary);

    expect(await heard()).toEqual(['question 1', CLOSED]);
  });
});

describe('a summary of a group', () => {
  it('leaves out the answers in it that were drawn from another chat, and keeps those drawn from itself', async () => {
    const row = { chatId: CREW, conversationId: null, threadId: null, chatTitle: 'Crew', senderName: 'x', senderId: null };
    await store.recordChatMessage({ ...row, messageId: 1, senderId: AMINA, date: new Date(NOW.getTime() - 60_000), text: 'What is new?' });
    const said = [
      ['The crew paints on Friday.', {}],
      ['The crew list has nine names.', { sourceChatIds: [CREW] }],
      ['The harbour closes in May.', { sourceChatIds: [CREW, HARBOUR] }],
      ['The board met on Monday.', { originChatId: BOARD }],
    ] as const;
    for (const [index, [text, from]] of said.entries()) {
      await store.recordChatMessage({ ...row, messageId: index + 2, date: new Date(NOW.getTime() - 50_000 + index), text, answer: { replyTo: 1, askerId: AMINA, tier: 'member', rank: 'member', card: false, ...from, ...('sourceChatIds' in from ? { sourceChatIds: [...from.sourceChatIds] } : {}) } });
    }

    const material = await collectSummaryMaterial(store, { chatId: CREW, title: 'crew' }, { exec: true, officer: true }, NOW, { people: PEOPLE, logger });

    expect(material.messages).toBe(3);
    expect(material.text).toContain('The crew paints on Friday.');
    expect(material.text).toContain('The crew list has nine names.');
    expect(material.text).not.toContain('The harbour closes in May.');
    expect(material.text).not.toContain('The board met on Monday.');
  });
});

describe('the migration of earlier answers', () => {
  it('gives a row the chats of its page, and leaves the others without any', async () => {
    const { answer, heard, outside } = setup();
    await store.createAnswerPage({ id: PAGE, chatId: AMINA, askerId: AMINA, threadId: null, requiredTier: 'exec', posted: false, question: 'lamps?', markdown: 'All about lamps.', createdAt: NOW, sourceChatIds: [CREW] });
    await answer(1, ['The lamp budget is 40.']);
    await answer(3, ['The pier is long.']);
    await prisma.$executeRaw`UPDATE "chat_messages" SET "page_id" = ${PAGE} WHERE "message_id" = 2`;
    outside.add(CREW);
    expect(await heard()).toEqual(['question 1', 'The lamp budget is 40.', 'question 3', 'The pier is long.']);

    const sql = readFileSync(join(__dirname, '../../prisma/migrations/20261224100000_answer_source_chats/migration.sql'), 'utf8');
    await prisma.$executeRawUnsafe(sql.slice(sql.indexOf('UPDATE ')));

    expect(await heard()).toEqual(['question 1', CLOSED, 'question 3', 'The pier is long.']);
  });
});

describe('the script for the answers an older build stored after the migration', () => {
  it('marks an unmarked row by its page, leaves the mark another has, and changes nothing the second time', async () => {
    const { answer } = setup();
    await store.createAnswerPage({ id: PAGE, chatId: AMINA, askerId: AMINA, threadId: null, requiredTier: 'exec', posted: false, question: 'lamps?', markdown: 'All about lamps.', createdAt: NOW, sourceChatIds: [CREW] });
    await answer(1, ['The lamp budget is 40.']);
    await answer(3, ['The pier is long.'], { sourceChatIds: [HARBOUR] });
    await answer(5, ['The ropes are new.']);
    await prisma.$executeRaw`UPDATE "chat_messages" SET "page_id" = ${PAGE} WHERE "message_id" IN (2, 4)`;
    const sql = readFileSync(join(__dirname, '../../scripts/mark-answer-sources.sql'), 'utf8');

    const changed = [await prisma.$executeRawUnsafe(sql), await prisma.$executeRawUnsafe(sql)];

    expect(changed).toEqual([1, 0]);
    const rows = await prisma.$queryRaw<{ id: number; chats: bigint[] }[]>`SELECT "message_id" AS "id", "source_chat_ids" AS "chats" FROM "chat_messages" WHERE "message_id" IN (2, 4, 6) ORDER BY "message_id"`;
    expect(rows.map(({ id, chats }) => [id, chats.map(Number)])).toEqual([[2, [CREW]], [4, [HARBOUR]], [6, []]]);
  });
});

describe('the quote of an answer drawn from the files of a chat', () => {
  it.each([
    ['purged', () => store.purgeChatMessages(new Date(NOW.getTime() + 30 * 60_000))],
    ['forgotten', () => store.deleteChatMessage(AMINA, null, 2)],
  ])('goes for good when the answer is %s', async (_how, remove) => {
    const { answer, now } = setup();
    await answer(1, ['The lamp budget is 40.'], { sourceChatIds: [CREW] });
    now.value = new Date(NOW.getTime() + 60 * 60_000);
    await store.recordChatMessage({
      chatId: AMINA, conversationId: null, threadId: null, messageId: 10, senderId: AMINA, senderName: 'Amina', chatTitle: null,
      date: now.value, text: 'is that enough?', reply: { messageId: 2, quote: 'The lamp budget is 40.' }, quoteRank: 'exec',
    });
    const stored = () => prisma.$queryRaw`SELECT "quoted_message_id" AS "answer", "quote_text" AS "quote", "quote_rank" AS "rank" FROM "chat_messages" WHERE "message_id" = 10`;
    expect(await stored()).toEqual([{ answer: 2, quote: 'The lamp budget is 40.', rank: 'exec' }]);

    await remove();

    expect(await stored()).toEqual([{ answer: 2, quote: null, rank: null }]);
    expect(await store.getChatMessage(AMINA, null, 2)).toBeNull();
  });
});
