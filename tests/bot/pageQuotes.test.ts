import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AnswerPage, ChatReplyRef, Store } from '../../src/store/types';
import { makeStore, testPrisma, usingPrisma } from '../helpers/harness';

// What is stored of an answer page beside the page itself: the quotes of the threads that started from it.

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const PAGE = 'AAAAAAAAAAAAAAAAAAAAAA';
const OTHER = 'BBBBBBBBBBBBBBBBBBBBBB';
const AMINA = 700_001;
const BEK = 700_002;
const THREADS = { amina: '11111111-1111-4111-8111-111111111111', bek: '22222222-2222-4222-8222-222222222222', other: '33333333-3333-4333-8333-333333333333', short: '44444444-4444-4444-8444-444444444444' };
const START = new Date('2026-03-01T10:00:00.000Z');
const day = (n: number): Date => new Date(START.getTime() + n * 24 * 60 * 60 * 1000);

let store: Store;

const question = (userId: number, conversationId: string | null, messageId: number, reply?: ChatReplyRef) =>
  store.recordChatMessage({ chatId: userId, conversationId, threadId: null, messageId, senderId: userId, senderName: '', chatTitle: null, date: START, text: 'Until when?', ...(reply === undefined ? {} : { reply, ...(reply.quote === undefined ? {} : { quoteRank: 'member' as const }) }) });
const replies = async (userId: number, conversationId: string): Promise<(ChatReplyRef | undefined)[]> =>
  (await store.chatContext({ chatId: userId, conversationId, threadId: null, since: new Date(0), excludeMessageId: null, limit: 20, includeExecRows: true })).map((row) => row.reply);
const thread = (userId: number, id: string, originPageId: string | null, originMessageId: number | null = null) =>
  store.createConversation({ id, userId, kind: 'thread', title: 'Hall', originPageId, originMessageId, parentConversationId: null, createdAt: START });

/** Amina's page, posted in a group, with a quoting question in a thread of hers and in one of Bek's, and one more page with its own. */
beforeEach(async () => {
  store = await makeStore();
  const page: AnswerPage = { id: PAGE, chatId: AMINA, askerId: AMINA, threadId: null, requiredTier: 'member', posted: false, question: 'Who has the hall?', markdown: 'Nilufar at night', createdAt: START };
  await store.createAnswerPage(page);
  await store.createAnswerPage({ ...page, id: OTHER, createdAt: day(20) });
  await question(AMINA, null, 10);
  await store.recordChatMessage({ chatId: AMINA, conversationId: null, threadId: null, messageId: 11, senderId: null, senderName: 'RaisBobo', chatTitle: null, date: START, text: 'Nilufar', answer: { replyTo: 10, askerId: AMINA, tier: 'member', rank: 'member', card: false, pageId: PAGE } });
  await thread(AMINA, THREADS.amina, PAGE);
  await thread(BEK, THREADS.bek, PAGE);
  await thread(AMINA, THREADS.other, OTHER);
  await question(AMINA, THREADS.amina, -101, { quote: 'Nilufar at night' });
  await question(AMINA, THREADS.amina, -102, { messageId: -101, quote: 'Until when?' });
  await question(BEK, THREADS.bek, -201, { quote: 'Nilufar at night' });
  await question(AMINA, THREADS.other, -103, { quote: 'Nilufar at night' });
});

describe('a stored quote of an answer page', () => {
  it('goes with the page when that is deleted, and the quotes of a message and of another page stay', async () => {
    await store.deleteAnswerPage(PAGE);

    expect(await replies(AMINA, THREADS.amina)).toEqual([undefined, { messageId: -101, quote: 'Until when?' }]);
    expect(await replies(BEK, THREADS.bek)).toEqual([undefined]);
    expect(await replies(AMINA, THREADS.other)).toEqual([{ quote: 'Nilufar at night' }]);
  });

  it('goes with the page when a later question is asked after that', async () => {
    await store.deleteAnswerPage(PAGE);

    await question(BEK, THREADS.bek, -202, { quote: 'Nilufar at night' });

    expect(await replies(BEK, THREADS.bek)).toEqual([undefined, undefined]);
  });

  it('goes with a page of a chat that the 30 days purge takes from under its threads', async () => {
    const drawn = 'CCCCCCCCCCCCCCCCCCCCCC';
    await store.createAnswerPage({ id: drawn, chatId: AMINA, askerId: AMINA, threadId: null, requiredTier: 'member', posted: false, question: 'Who has the hall?', markdown: 'Nilufar at night', createdAt: START, sourceChatIds: [-1001000000701] });
    await thread(AMINA, THREADS.short, drawn);
    await question(AMINA, THREADS.short, -105, { quote: 'Nilufar at night' });

    expect(await store.purgeAnswerPages(day(1), day(-150), day(31))).toEqual({ pages: 1, tombstones: 0 });

    expect(await replies(AMINA, THREADS.short)).toEqual([undefined]);
    expect(await replies(BEK, THREADS.bek)).toEqual([{ quote: 'Nilufar at night' }]);
  });

  it('leaves the threads of other people when the person who asked for the page removes it', async () => {
    expect(await replies(BEK, THREADS.bek)).toEqual([{ quote: 'Nilufar at night' }]);

    expect(await store.removeChatMessage(AMINA, null, 10, day(1))).toEqual([10, 11]);

    expect(await store.getAnswerPage(PAGE)).toBeNull();
    expect(await replies(BEK, THREADS.bek)).toEqual([undefined]);
  });

  it('of a short answer without a page stays', async () => {
    await thread(AMINA, THREADS.short, null, 11);

    await question(AMINA, THREADS.short, -104, { quote: 'Nilufar' });

    expect(await replies(AMINA, THREADS.short)).toEqual([{ quote: 'Nilufar' }]);
  });
});
