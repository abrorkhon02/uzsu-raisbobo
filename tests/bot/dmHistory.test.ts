import type { Api } from 'grammy';
import { afterAll, describe, expect, it } from 'vitest';
import { Access } from '../../src/access';
import type { AccessRegister } from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { ChatMemory } from '../../src/memory/chatMemory';
import { People } from '../../src/people';
import type { ChatContextRow, ChatMessageRecord, Store } from '../../src/store/types';
import { makeStore, testPrisma, usingPrisma } from '../helpers/harness';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

// The private chat history the web chat reads: ids for messages that do not come through Telegram, the order of
// a question and its answer stored in the same millisecond, who sees which rows, paging and the answer page link.

const logger = createLogger('silent');
const EXEC_GROUP = -1001000000777;
const MEMBERS = -1001000000400;
const AMINA = 7001;
const BEK = 7002;
const MEMBER = 8001;
const NOW = new Date('2026-12-15T12:00:00.000Z');
const MINUTE = 60 * 1000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE);

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: EXEC_GROUP, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [AMINA, BEK],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
  memory: { exclude: [] },
};

async function setup(): Promise<{ store: Store; memory: ChatMemory }> {
  const store = await makeStore();
  const people = new People([
    { name: 'Amina', telegramId: AMINA, linearEmail: 'amina@uzsu.example' },
    { name: 'Bek', telegramId: BEK, linearEmail: 'bek@uzsu.example' },
  ]);
  const api = { getChatMember: () => Promise.resolve({ status: 'member' }) } as unknown as Api;
  const clock = () => NOW;
  const access = new Access({ api, people, register: REGISTER, clock, logger });
  return { store, memory: new ChatMemory({ store, access, clock, logger, people }) };
}

/** A person's message in a chat, as the recorder stores it. */
function said(chatId: number, messageId: number, senderId: number, date: Date, text: string): ChatMessageRecord {
  return { chatId, conversationId: null, threadId: null, messageId, senderId, senderName: senderId === MEMBER ? 'Member' : 'Amina', chatTitle: null, date, text };
}

/** One of the bot's answers, as the send hooks store it. */
function answered(chatId: number, messageId: number, replyTo: number, askerId: number, tier: 'exec' | 'member', date: Date, text: string): ChatMessageRecord {
  return { chatId, conversationId: null, threadId: null, messageId, senderId: null, senderName: 'RaisBobo', chatTitle: null, date, text, answer: { replyTo, askerId, tier, rank: tier, card: false } };
}

const brief = (rows: ChatContextRow[]) => rows.map((row) => ({ messageId: row.messageId, text: row.text, bot: row.bot }));

describe('the chat id counter', () => {
  it('gives two concurrent allocations of one chat distinct ids, counting up from -2147483647', async () => {
    const { store } = await setup();
    const both = await Promise.all([store.allocateChatMessageId(AMINA), store.allocateChatMessageId(AMINA)]);
    const third = await store.allocateChatMessageId(AMINA);

    expect([...both].sort((a, b) => a - b)).toEqual([-2147483647, -2147483646]);
    expect(third).toBe(-2147483645);
  });

  it('returns a web question and its answer stored in the same millisecond question first', async () => {
    const { store, memory } = await setup();
    const question = await store.allocateChatMessageId(AMINA);
    await memory.record(said(AMINA, question, AMINA, NOW, 'When is the board meeting?'));
    const answer = await store.allocateChatMessageId(AMINA);
    await memory.recordAnswer({ chatId: AMINA, conversationId: null, threadId: null, messageId: answer, chatTitle: null, text: 'Friday at 18:00.', replyTo: question, askerId: AMINA, tier: 'exec', rank: 'exec' });

    expect(brief(await memory.dmHistory(AMINA, null, 'exec'))).toEqual([
      { messageId: -2147483647, text: 'When is the board meeting?', bot: false },
      { messageId: -2147483646, text: 'Friday at 18:00.', bot: true },
    ]);
  });
});

describe('dmHistory', () => {
  it("returns the user's Telegram and web chat rows of their private chat oldest first, and no other chat's rows", async () => {
    const { store, memory } = await setup();
    await store.recordChatMessage(said(AMINA, 101, AMINA, ago(120), 'Telegram question'));
    await store.recordChatMessage(answered(AMINA, 102, 101, AMINA, 'exec', ago(119), 'Telegram answer'));
    await store.recordChatMessage(said(BEK, 103, BEK, ago(90), "Bek's private question"));
    await store.recordChatMessage(said(EXEC_GROUP, 104, AMINA, ago(80), 'Amina in the exec group'));
    const question = await store.allocateChatMessageId(AMINA);
    await memory.record(said(AMINA, question, AMINA, NOW, 'Web question'));
    const answer = await store.allocateChatMessageId(AMINA);
    await memory.recordAnswer({ chatId: AMINA, conversationId: null, threadId: null, messageId: answer, chatTitle: null, text: 'Web answer', replyTo: question, askerId: AMINA, tier: 'exec', rank: 'exec' });

    expect(brief(await memory.dmHistory(AMINA, null, 'exec'))).toEqual([
      { messageId: 101, text: 'Telegram question', bot: false },
      { messageId: 102, text: 'Telegram answer', bot: true },
      { messageId: -2147483647, text: 'Web question', bot: false },
      { messageId: -2147483646, text: 'Web answer', bot: true },
    ]);
  });

  it('never returns the answers stored under the exec tier to a member, whatever tier the caller passes', async () => {
    const { store, memory } = await setup();
    await store.recordChatMessage(said(MEMBER, 201, MEMBER, ago(60), 'asked while an exec'));
    await store.recordChatMessage(answered(MEMBER, 202, 201, MEMBER, 'exec', ago(59), 'exec-tier answer'));
    await store.recordChatMessage(said(MEMBER, 203, MEMBER, ago(30), 'asked as a member'));
    await store.recordChatMessage(answered(MEMBER, 204, 203, MEMBER, 'member', ago(29), 'member-tier answer'));

    const expected = [
      { messageId: 201, text: 'asked while an exec', bot: false },
      { messageId: 203, text: 'asked as a member', bot: false },
      { messageId: 204, text: 'member-tier answer', bot: true },
    ];
    expect(brief(await memory.dmHistory(MEMBER, null, 'member'))).toEqual(expected);
    expect(brief(await memory.dmHistory(MEMBER, null, 'exec'))).toEqual(expected);
  });

  it('pages back through the history from the oldest row of each page without gaps or repeats', async () => {
    const { store, memory } = await setup();
    const times = [ago(50), ago(40), ago(40), ago(40), ago(30), ago(30), ago(20)];
    for (const [index, date] of times.entries()) await store.recordChatMessage(said(AMINA, index + 1, AMINA, date, `message ${index + 1}`));

    const pages: number[][] = [];
    let before: { date: Date; messageId: number } | undefined;
    for (let read = 0; read < 10; read++) {
      const page = await memory.dmHistory(AMINA, null, 'exec', before, 3);
      pages.push(page.map((row) => row.messageId));
      const oldest = page[0];
      if (!oldest) break;
      before = { date: oldest.date, messageId: oldest.messageId };
    }

    expect(pages).toEqual([[5, 6, 7], [2, 3, 4], [1], []]);
  });

  it('keeps the answer page an answer was shown on, and no page on an answer without one', async () => {
    const { store, memory } = await setup();
    const question = await store.allocateChatMessageId(AMINA);
    await memory.record(said(AMINA, question, AMINA, NOW, 'Summarise the budget'));
    const paged = await store.allocateChatMessageId(AMINA);
    await memory.recordAnswer({ chatId: AMINA, conversationId: null, threadId: null, messageId: paged, chatTitle: null, text: 'The budget, in short', replyTo: question, askerId: AMINA, tier: 'exec', rank: 'exec', pageId: 'Xb3kQ9mZ2pLr7vT0aYc1Wd' });
    const plain = await store.allocateChatMessageId(AMINA);
    await memory.recordAnswer({ chatId: AMINA, conversationId: null, threadId: null, messageId: plain, chatTitle: null, text: 'Anything else?', replyTo: question, askerId: AMINA, tier: 'exec', rank: 'exec' });

    const rows = await memory.dmHistory(AMINA, null, 'exec');
    expect(rows.map((row) => ({ text: row.text, hasPage: 'pageId' in row, pageId: row.pageId }))).toEqual([
      { text: 'Summarise the budget', hasPage: false, pageId: undefined },
      { text: 'The budget, in short', hasPage: true, pageId: 'Xb3kQ9mZ2pLr7vT0aYc1Wd' },
      { text: 'Anything else?', hasPage: false, pageId: undefined },
    ]);
  });
});
