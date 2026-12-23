import { PrismaClient } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { ChatAnswerOf, ConversationId, ConversationSummary } from '../../src/store/types';
import { testPrisma, truncateAll } from '../helpers/harness';

// What the database guarantees of the running summary: it never outlives a message it covers, and one call writes it.

const prisma = testPrisma();
const store = new PrismaStore(prisma);
const AMINA = 7001;
const GROUP = -1001000000400;
const TRIP = '11111111-1111-4111-8111-111111111111';
const THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = new Date('2026-12-15T12:00:00.000Z');
const day = (days: number): Date => new Date(NOW.getTime() + days * 86_400_000);
const claimAt = (at: Date) => ({ at, staleBefore: new Date(at.getTime() - 60_000), discard: false });

const put = (conversationId: ConversationId, messageId: number, date: Date, answer?: Partial<ChatAnswerOf>) =>
  store.recordChatMessage({
    chatId: AMINA, conversationId, threadId: null, messageId, senderId: answer ? null : AMINA, senderName: answer ? 'RaisBobo' : 'Amina', chatTitle: null, date, text: `row ${messageId}`,
    ...(answer ? { answer: { replyTo: messageId, askerId: AMINA, tier: 'exec', card: false, rank: 'member', ...answer } } : {}),
  });
const place = (messageId: number, date: Date) => ({ messageId, date });
const SUMMARY: ConversationSummary = { text: 'Friday was settled.', rank: 'officer', view: 'exec', to: place(3, day(3)) };

/** Messages 1 to 4, a day apart; the history starts at 3 and the summary covers 1 and 2. */
async function summarised(conversationId: ConversationId): Promise<void> {
  if (conversationId !== null) await store.createConversation({ id: TRIP, userId: AMINA, kind: 'chat', title: 'Harbour trip', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: NOW }, { chatId: AMINA, conversationId, threadId: null, messageId: 1, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: day(1), text: 'row 1' });
  else await put(null, 1, day(1));
  for (const id of [2, 3, 4]) await put(conversationId, id, day(id));
  await store.setHistoryStart(AMINA, conversationId, place(3, day(3)), NOW);
  const claim = await store.claimSummary(AMINA, conversationId, claimAt(NOW));
  await store.settleSummary(AMINA, conversationId, claim!.epoch, SUMMARY);
}
const summaryRows = () => store.chatContext({ chatId: AMINA, conversationId: null, threadId: null, since: NOW, excludeMessageId: null, limit: 5, includeExecRows: true, forSummary: true });
const summary = (conversationId: ConversationId = null) => store.conversationSummary(AMINA, conversationId);

beforeEach(() => truncateAll(prisma));
afterAll(() => prisma.$disconnect());

describe('the running summary in the database', () => {
  it('is read back as it was stored, for its own conversation only', async () => {
    await summarised(TRIP);
    expect(await summary(TRIP)).toEqual({ text: 'Friday was settled.', rank: 'officer', view: 'exec', to: { messageId: 3, date: day(3) } });
    expect(await summary(null)).toBeNull();
  });

  it.each([[null], [TRIP]])('goes when a message before the start is deleted, and stays when a later one is (%s)', async (conversationId) => {
    await summarised(conversationId);
    await store.deleteChatMessage(AMINA, conversationId, 3);
    expect((await summary(conversationId))?.text).toBe('Friday was settled.');
    await store.deleteChatMessage(AMINA, conversationId, 2);
    expect(await summary(conversationId)).toBeNull();
  });

  it('goes when a question it covers is removed with its answer', async () => {
    await summarised(TRIP);
    expect(await store.removeChatMessage(AMINA, TRIP, 2, NOW)).toEqual([2]);
    expect(await summary(TRIP)).toBeNull();
  });

  it('goes when a message it covers is changed, and stays when one gets a reaction', async () => {
    await summarised(null);
    await store.setChatReaction(AMINA, null, 1, '👍');
    expect((await summary())?.text).toBe('Friday was settled.');
    await store.editChatMessage(AMINA, null, 1, 'other words');
    expect(await summary()).toBeNull();
  });

  it('goes with the purge that deletes a message it covers, and stays through one that deletes none', async () => {
    await summarised(null);
    expect(await store.purgeChatMessages(day(1))).toBe(0);
    expect((await summary())?.text).toBe('Friday was settled.');
    expect(await store.purgeChatMessages(day(2))).toBe(1);
    expect(await summary()).toBeNull();
    expect(await store.historyStart(AMINA, null)).toEqual({ messageId: 3, date: day(3) });
  });

  it('is forgotten once by a purge of 5,000 messages it covers, not once for each of them', async () => {
    await summarised(null);
    await prisma.$executeRaw`
      INSERT INTO "chat_messages" ("chat_id", "message_id", "sender_id", "sender_name", "sent_at", "text")
      SELECT ${AMINA}, 100 + n, ${AMINA}, 'Amina', ${day(1)}::timestamptz, 'row ' || n FROM generate_series(1, 5000) n`;
    expect(await store.purgeChatMessages(day(2))).toBe(5001);
    // The claim that wrote the summary was the first, forgetting it is the second change and this claim the third.
    expect(await store.claimSummary(AMINA, null, claimAt(NOW))).toMatchObject({ epoch: 3, summary: null });
  });

  it('goes for good with its conversation', async () => {
    await summarised(TRIP);
    await store.purgeConversations({ deletedUpTo: NOW, idleUpTo: day(9), now: day(9) });
    expect(await prisma.$queryRaw`SELECT count(*)::int AS "rows" FROM "conversation_memory"`).toEqual([{ rows: 0 }]);
  });

  it('stays when the deletion of its message is rolled back', async () => {
    await summarised(null);
    const undone = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM "chat_messages" WHERE "message_id" = 1`;
      expect(await tx.$queryRaw`SELECT "summary" FROM "conversation_memory"`).toEqual([{ summary: null }]);
      throw new Error('rolled back');
    });
    await expect(undone).rejects.toThrow('rolled back');
    expect((await summary())?.text).toBe('Friday was settled.');
  });

  it('is not stored when a message before the start went after the claim', async () => {
    await summarised(null);
    const claim = await store.claimSummary(AMINA, null, claimAt(NOW));
    await store.deleteChatMessage(AMINA, null, 1);
    expect(await store.settleSummary(AMINA, null, claim!.epoch, SUMMARY)).toBe(false);
    expect(await summary()).toBeNull();
  });

  it('is not stored for the first time when a message before the start went after the claim', async () => {
    await put(null, 1, day(1));
    await store.setHistoryStart(AMINA, null, place(3, day(3)), NOW);
    const claim = await store.claimSummary(AMINA, null, claimAt(NOW));
    await store.deleteChatMessage(AMINA, null, 1);
    expect(await store.settleSummary(AMINA, null, claim!.epoch, SUMMARY)).toBe(false);
    expect(await summary()).toBeNull();
  });

  it('lets two removals at once end when the later question quotes the answer of the earlier one', async () => {
    const other = new PrismaClient({ datasourceUrl: process.env.TEST_DATABASE_URL!, log: [] });
    try {
      for (let round = 0; round < 20; round += 1) {
        await truncateAll(prisma);
        await summarised(null);
        await put(null, 11, day(1));
        await put(null, 12, day(1), { replyTo: 11 });
        await store.recordChatMessage({ chatId: AMINA, conversationId: null, threadId: null, messageId: 13, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: day(1), text: 'row 13', reply: { messageId: 12, quote: 'row 12' }, quoteRank: 'member' });
        const gone = await Promise.all([store.removeChatMessage(AMINA, null, 11, NOW), new PrismaStore(other).removeChatMessage(AMINA, null, 13, NOW)]);
        expect(gone.map((ids) => ids?.sort((a, b) => a - b))).toEqual([[11, 12], [13]]);
      }
    } finally {
      await other.$disconnect();
    }
  });

  it('is claimed only after a deletion still open in the chat has ended', async () => {
    await summarised(null);
    const order: string[] = [];
    let claiming: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(async (tx) => {
      // Message 4 is after the start, so its deletion touches no row of the summary, only the lock.
      await tx.$executeRaw`DELETE FROM "chat_messages" WHERE "message_id" = 4`;
      claiming = store.claimSummary(AMINA, null, claimAt(NOW)).then(() => order.push('claimed'));
      for (let waits = 0; waits === 0; ) {
        const [row] = await prisma.$queryRaw<{ waits: number }[]>`SELECT count(*)::int AS "waits" FROM pg_locks WHERE "locktype" = 'advisory' AND NOT "granted"`;
        waits = order.length > 0 ? 1 : row!.waits;
      }
      order.push('deleted');
    });
    await claiming;
    expect(order).toEqual(['deleted', 'claimed']);
  });

  it('is claimed by one of two calls at once, and again once that one gave the claim back or never returned', async () => {
    await summarised(null);
    const both = await Promise.all([store.claimSummary(AMINA, null, claimAt(NOW)), store.claimSummary(AMINA, null, claimAt(NOW))]);
    const held = both.filter((claim) => claim !== null);
    expect(held).toHaveLength(1);
    expect(await store.settleSummary(AMINA, null, held[0]!.epoch, null)).toBe(true);
    const next = await store.claimSummary(AMINA, null, claimAt(NOW));
    expect(next?.summary?.text).toBe('Friday was settled.');
    expect(await store.claimSummary(AMINA, null, claimAt(new Date(NOW.getTime() + 59_999)))).toBeNull();
    expect((await store.claimSummary(AMINA, null, claimAt(new Date(NOW.getTime() + 60_000))))?.epoch).toBe(next!.epoch + 1);
  });

  it('is thrown away by a claim that discards it', async () => {
    await summarised(null);
    expect((await store.claimSummary(AMINA, null, { ...claimAt(NOW), discard: true }))?.summary).toBeNull();
    expect(await summary()).toBeNull();
  });

  it('keeps the start it reaches when a slower turn sets an earlier one', async () => {
    await summarised(null);
    await store.setHistoryStart(AMINA, null, place(2, day(2)), NOW);
    expect(await store.historyStart(AMINA, null)).toEqual({ messageId: 3, date: day(3) });
  });

  it('is never claimed for a thread', async () => {
    await summarised(TRIP);
    await store.createConversation({ id: THREAD, userId: AMINA, kind: 'thread', title: 'Thread', originPageId: null, originMessageId: 2, parentConversationId: TRIP, createdAt: NOW }, { chatId: AMINA, conversationId: THREAD, threadId: null, messageId: 9, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: NOW, text: 'and?' });
    await store.setHistoryStart(AMINA, THREAD, place(9, NOW), NOW);
    expect(await store.claimSummary(AMINA, THREAD, claimAt(NOW))).toBeNull();
  });

  it('reads its rows oldest first', async () => {
    for (const id of [3, 1, 2]) await put(null, id, day(id));
    expect((await summaryRows()).map((row) => row.messageId)).toEqual([1, 2, 3]);
  });

  const OWN_PAGE = 'own'.padEnd(22, 'x');
  it.each<[string, boolean, object, Partial<ChatAnswerOf>]>([
    ['on a page of the private chat is not bound', false, {}, { pageId: OWN_PAGE }],
    ['without a page is not bound', false, {}, {}],
    ['drawn from the files of a group, without a page, is bound', true, {}, { sourceChatIds: [GROUP] }],
    ['drawn from a page of a group is bound', true, {}, { originChatId: GROUP }],
    ['whose page is gone is bound', true, {}, { pageId: 'gone'.padEnd(22, 'x') }],
    ['on a page of a summary is bound', true, { kind: 'summary', sourceChatIds: [GROUP] }, { pageId: OWN_PAGE }],
    ['on a page drawn from a page of a group is bound', true, { originChatId: GROUP }, { pageId: OWN_PAGE }],
    ['on a page of a group is bound', true, { chatId: GROUP }, { pageId: OWN_PAGE }],
    ['on a page that read a file of a group is bound', true, { sourceChatIds: [GROUP] }, { pageId: OWN_PAGE }],
  ])('tells that an answer %s to a group', async (_, bound, page, answer) => {
    await store.createAnswerPage({ id: OWN_PAGE, chatId: AMINA, askerId: AMINA, threadId: null, requiredTier: 'member', posted: false, question: 'q', markdown: 'm', createdAt: NOW, ...page });
    await put(null, 1, day(1), answer);
    expect((await summaryRows()).map((row) => row.groupBound === true)).toEqual([bound]);
  });
});
