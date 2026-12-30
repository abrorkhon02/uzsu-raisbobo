import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { ConversationId, NewConversation } from '../../src/store/types';
import { testPrisma, truncateAll } from '../helpers/harness';

// What only the database can show of conversations: rows of code that does not know the column, the rules of the
// tables, and calls that meet on the same rows.

const prisma = testPrisma();
const store = new PrismaStore(prisma);
const AMINA = 7001;
const TRIP = '11111111-1111-4111-8111-111111111111';
const THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = new Date('2026-12-15T12:00:00.000Z');

const conversation: NewConversation = {
  id: TRIP,
  userId: AMINA,
  kind: 'chat',
  title: 'Harbour trip',
  originPageId: null,
  originMessageId: null,
  parentConversationId: null,
  createdAt: NOW,
};

const put = (conversationId: ConversationId, messageId: number, text: string) =>
  store.recordChatMessage({ chatId: AMINA, conversationId, threadId: null, messageId, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: NOW, text });

const answer = (conversationId: ConversationId, messageId: number, replyTo: number, text: string, pageId?: string) =>
  store.recordChatMessage({
    chatId: AMINA,
    conversationId,
    threadId: null,
    messageId,
    senderId: null,
    senderName: 'RaisBobo',
    chatTitle: null,
    date: NOW,
    text,
    answer: { replyTo, askerId: AMINA, tier: 'exec', rank: 'exec', card: false, ...(pageId === undefined ? {} : { pageId }) },
  });

const PAGE = 'AbCdEfGhIjKlMnOpQrStUv';
const page = (conversationId: ConversationId) =>
  store.createAnswerPage({ id: PAGE, chatId: AMINA, askerId: AMINA, threadId: null, requiredTier: 'exec', posted: false, question: 'when?', markdown: 'At noon.', createdAt: NOW, ...(conversationId === null ? {} : { conversationId }) });

const thread = (over: Partial<NewConversation>): NewConversation => ({ ...conversation, id: THREAD, kind: 'thread', ...over });

/** Until `count` statements of this database wait for a lock. A busy machine takes longer than the second a wait has of itself. */
const waiting = (count: number) =>
  vi.waitFor(async () => expect(await prisma.$queryRaw`SELECT 1 FROM pg_stat_activity WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'`).toHaveLength(count), { timeout: 15_000, interval: 10 });

const texts = async (conversationId: ConversationId) =>
  (await store.chatContext({ chatId: AMINA, conversationId, threadId: null, since: new Date(0), excludeMessageId: null, limit: 50, includeExecRows: true })).map((row) => row.text);

beforeEach(async () => {
  await truncateAll(prisma);
  await store.createConversation(conversation);
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe('rows written without naming a conversation', () => {
  it('are in the main chat', async () => {
    await prisma.$executeRaw`
      INSERT INTO "chat_messages" ("chat_id", "message_id", "sender_name", "sent_at", "text") VALUES (${BigInt(AMINA)}, 1, 'Amina', ${NOW}, 'from before')`;
    expect(await texts(null)).toEqual(['from before']);
    expect(await texts(TRIP)).toEqual([]);
  });
});

describe('a page of an answer in a conversation', () => {
  it('is stored in that conversation and comes back with its sources', async () => {
    const sources = [{ title: 'Guide', url: 'https://uzsu.notion.site/guide', pageId: 'page-open' }, { title: 'Forecast', url: 'https://www.yr.no/en' }];
    await store.createAnswerPage({ id: PAGE, chatId: AMINA, askerId: AMINA, conversationId: TRIP, threadId: null, requiredTier: 'exec', posted: false, question: 'when?', markdown: 'At noon.', sources, createdAt: NOW });

    // Reads leave the conversation out, so its column is read here.
    expect(await prisma.$queryRaw`SELECT "conversation_id" FROM "answer_pages"`).toEqual([{ conversation_id: '11111111-1111-4111-8111-111111111111' }]);
    expect((await store.getAnswerPage(PAGE))?.sources).toEqual([
      { title: 'Guide', url: 'https://uzsu.notion.site/guide', pageId: 'page-open' },
      { title: 'Forecast', url: 'https://www.yr.no/en' },
    ]);
  });
});

describe('a conversation that still holds messages', () => {
  it('cannot be deleted, so its messages never fall back to the main chat', async () => {
    await put(TRIP, 1, 'trip row');
    await expect(prisma.conversation.delete({ where: { id: TRIP } })).rejects.toThrow('chat_messages_conversation_id_chat_id_fkey');
    expect(await texts(TRIP)).toEqual(['trip row']);
    expect(await texts(null)).toEqual([]);
  });
});

describe('a deleted conversation', () => {
  it('is not returned and takes no new last message date', async () => {
    await prisma.conversation.update({ where: { id: TRIP }, data: { deletedAt: NOW } });
    expect(await store.getConversation(AMINA, TRIP)).toBeNull();
    expect(await store.touchConversation(AMINA, TRIP, new Date(NOW.getTime() + 60_000))).toBe(false);
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: TRIP } })).lastMessageAt).toEqual(NOW);
  });

  it('takes no message that was on its way during the delete', async () => {
    let written: Promise<boolean> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.conversation.update({ where: { id: TRIP }, data: { deletedAt: NOW } });
      written = put(TRIP, 1, 'late row');
      await waiting(1);
    });
    expect(await written).toBe(false);
    expect(await texts(TRIP)).toEqual([]);
  });

  it.each([
    ['an answer in it', { originMessageId: 2, parentConversationId: TRIP }],
    ['an answer in it, asked for in the main chat', { originMessageId: 2 }],
    ['the page of an answer in it', { originPageId: PAGE }],
  ] as [string, Partial<NewConversation>][])('starts no thread from %s that was on its way during the delete', async (_name, over) => {
    await put(TRIP, 1, 'when?');
    await answer(TRIP, 2, 1, 'At noon.', PAGE);
    await page(TRIP);
    let started: Promise<boolean> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.conversation.update({ where: { id: TRIP }, data: { deletedAt: NOW } });
      started = store.createConversation(thread(over));
      await Promise.race([started, waiting(1)]);
    });
    expect(await started).toBe(false);
    expect(await store.getConversation(AMINA, THREAD)).toBeNull();
  });

  it('takes a thread with it that was being started before the delete', async () => {
    await put(TRIP, 1, 'when?');
    await answer(TRIP, 2, 1, 'At noon.', PAGE);
    await page(TRIP);
    let started: Promise<boolean> | undefined;
    let deleted: Promise<boolean> | undefined;
    await prisma.$transaction(async (tx) => {
      // The start holds the conversation and then stops at the page.
      await tx.$queryRaw`SELECT 1 FROM "answer_pages" WHERE "id" = ${PAGE} FOR UPDATE`;
      started = store.createConversation(thread({ originPageId: PAGE, originMessageId: 2, parentConversationId: TRIP }));
      await waiting(1);
      deleted = store.deleteConversation(AMINA, TRIP, NOW);
      await Promise.race([deleted, waiting(2)]);
    });
    expect([await started, await deleted]).toEqual([true, true]);
    expect(await store.getConversation(AMINA, THREAD)).toBeNull();
  });
});

describe('the undo of a delete', () => {
  it('brings no conversation back whose only question is being withdrawn', async () => {
    await put(TRIP, -1, 'when?');
    await store.deleteConversation(AMINA, TRIP, NOW);
    let withdrawn: Promise<boolean> | undefined;
    let restored: Promise<boolean> | undefined;
    await prisma.$transaction(async (tx) => {
      // The withdrawal holds the conversation and then stops at the question.
      await tx.$queryRaw`SELECT 1 FROM "chat_messages" WHERE "message_id" = -1 FOR UPDATE`;
      withdrawn = store.deleteChatMessage(AMINA, TRIP, -1);
      await waiting(1);
      restored = store.restoreConversation(AMINA, TRIP, new Date(0));
      await Promise.race([restored, waiting(2)]);
    });
    expect([await withdrawn, await restored]).toEqual([true, false]);
    expect(await store.getConversation(AMINA, TRIP)).toBeNull();
  });
});

describe('the undo of a thread’s delete', () => {
  it('locks the thread before the one under it, as a removal from above does', async () => {
    const nested = '22222222-2222-4222-8222-222222222222';
    await put(null, 1, 'when?');
    await answer(null, 2, 1, 'At noon.');
    await store.createConversation(thread({ originMessageId: 2 }));
    await put(THREAD, 3, 'sure?');
    await answer(THREAD, 4, 3, 'Yes.');
    await store.createConversation(thread({ id: nested, originMessageId: 4, parentConversationId: THREAD }));
    await put(nested, 5, 'really?');
    await store.deleteConversation(AMINA, THREAD, NOW);
    let restored: Promise<boolean> | undefined;
    await prisma.$transaction(async (tx) => {
      // A removal holds the thread and goes on to the nested one, whose id sorts first.
      await tx.$queryRaw`SELECT 1 FROM "conversations" WHERE "id" = ${THREAD}::uuid FOR UPDATE`;
      restored = store.restoreConversation(AMINA, THREAD, new Date(0));
      await waiting(1);
      await tx.$queryRaw`SELECT 1 FROM "conversations" WHERE "id" = ${nested}::uuid FOR UPDATE NOWAIT`;
    });
    expect(await restored).toBe(true);
    expect((await store.listConversations(AMINA, 5)).map((row) => row.id).sort()).toEqual([TRIP, nested, THREAD]);
  });

  it('brings nothing back while the chat it started in is being deleted', async () => {
    await put(TRIP, 1, 'when?');
    await answer(TRIP, 2, 1, 'At noon.');
    expect(await store.createConversation(thread({ originMessageId: 2, parentConversationId: TRIP }))).toBe(true);
    await put(THREAD, 3, 'sure?');
    await store.deleteConversation(AMINA, THREAD, NOW);
    let restored: Promise<boolean> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.conversation.update({ where: { id: TRIP }, data: { deletedAt: NOW } });
      restored = store.restoreConversation(AMINA, THREAD, new Date(0));
      await Promise.race([restored, waiting(1)]);
    });
    expect(await restored).toBe(false);
    expect(await store.getConversation(AMINA, THREAD)).toBeNull();
  });
});

describe('two calls that lock the same conversations', () => {
  const LOW = '00000000-0000-4000-8000-000000000001';
  const HIGH = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const FOLLOW = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  /** Runs both calls against each other: the first, then the second, waits while the conversation is held. */
  const race = async (held: string, first: () => Promise<boolean>, second: () => Promise<boolean>): Promise<boolean[]> => {
    const calls: Promise<boolean>[] = [];
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "conversations" WHERE "id" = ${held}::uuid FOR UPDATE`;
      calls.push(first());
      await waiting(1);
      calls.push(second());
      await waiting(2);
    });
    // Both ended, also when one failed: none runs on into the next test.
    await Promise.allSettled(calls);
    return Promise.all(calls);
  };

  /** A thread of this id in the chat, with one answer on a page; the follow-up from that page names the chat. */
  const threadWithPage = async (id: string, parentConversationId = TRIP): Promise<NewConversation> => {
    await put(parentConversationId, 1, 'when?');
    await answer(parentConversationId, 2, 1, 'At noon.');
    await store.createConversation(thread({ id, originMessageId: 2, parentConversationId }));
    await put(id, 3, 'sure?');
    await answer(id, 4, 3, 'Yes.', PAGE);
    await page(id);
    return thread({ id: FOLLOW, originPageId: PAGE, originMessageId: 4, parentConversationId: TRIP });
  };
  const stored = () => prisma.conversation.findMany({ where: { id: FOLLOW }, select: { deletedWith: true } });

  describe.each([['before', LOW], ['after', HIGH]])('with the id of the thread sorting %s that of its chat', (_name, id) => {
    it('refuse a follow-up from a page of the thread when the delete of the chat came first', async () => {
      const follow = await threadWithPage(id);
      expect(await race(TRIP, () => store.deleteConversation(AMINA, TRIP, NOW), () => store.createConversation(follow))).toEqual([true, false]);
      expect(await stored()).toEqual([]);
    });

    it('store a follow-up from a page of the thread that came first, and the delete of the chat takes it', async () => {
      const follow = await threadWithPage(id);
      expect(await race(TRIP, () => store.createConversation(follow), () => store.deleteConversation(AMINA, TRIP, NOW))).toEqual([true, true]);
      expect(await stored()).toEqual([{ deletedWith: TRIP }]);
    });

    it('refuse the undo of the follow-up when the delete of the chat came first', async () => {
      await store.createConversation(await threadWithPage(id));
      await put(FOLLOW, 5, 'really?');
      await store.deleteConversation(AMINA, FOLLOW, NOW);
      expect(await race(TRIP, () => store.deleteConversation(AMINA, TRIP, NOW), () => store.restoreConversation(AMINA, FOLLOW, new Date(0)))).toEqual([true, false]);
      expect(await stored()).toEqual([{ deletedWith: FOLLOW }]);
    });
  });

  it('refuse a thread that names a thread for a page of the chat above it, while that chat is being deleted', async () => {
    await put(TRIP, 1, 'when?');
    await answer(TRIP, 2, 1, 'At noon.', PAGE);
    await page(TRIP);
    await store.createConversation(thread({ originMessageId: 2, parentConversationId: TRIP }));
    const follow = thread({ id: FOLLOW, originPageId: PAGE, parentConversationId: THREAD });
    expect(await race(TRIP, () => store.deleteConversation(AMINA, TRIP, NOW), () => store.createConversation(follow))).toEqual([true, false]);
    expect(await stored()).toEqual([]);
  });

  it.each([['before', LOW], ['after', HIGH]])('delete the chat and a thread two levels down, whose follow-up has an id sorting %s all others', async (_name, id) => {
    await put(TRIP, 11, 'where?');
    await answer(TRIP, 12, 11, 'In the harbour.');
    await store.createConversation(thread({ originMessageId: 12, parentConversationId: TRIP }));
    const deep = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const follow = await threadWithPage(deep, THREAD);
    expect(await store.createConversation({ ...follow, id })).toBe(true);
    // The delete of the chat holds the lower thread by now, so the delete of that one finds it gone.
    expect(await race(id, () => store.deleteConversation(AMINA, TRIP, NOW), () => store.deleteConversation(AMINA, deep, NOW))).toEqual([true, false]);
    expect(await prisma.conversation.count({ where: { deletedWith: TRIP } })).toBe(4);
  });
});

describe('a question of the main chat that is being removed', () => {
  it('takes no answer that was on its way', async () => {
    await put(null, -1, 'when?');
    await answer(null, -2, -1, 'At noon.');
    await store.createConversation({ ...conversation, id: THREAD, kind: 'thread', originMessageId: -2 });
    let removed: Promise<number[] | null> | undefined;
    let late: Promise<boolean> | undefined;
    await prisma.$transaction(async (tx) => {
      // The removal takes its question first and then stops at the thread of its first answer.
      await tx.$queryRaw`SELECT 1 FROM "conversations" WHERE "id" = ${THREAD}::uuid FOR UPDATE`;
      removed = store.removeChatMessage(AMINA, null, -1, NOW);
      await waiting(1);
      late = answer(null, -3, -1, 'At one.');
      await Promise.race([late, waiting(2)]);
    });
    expect((await removed)?.sort()).toEqual([-1, -2]);
    expect(await late).toBe(false);
    expect(await texts(null)).toEqual([]);
  });

  /** Runs `meanwhile` while the removal of a question holds its rows and stops at the page of its answer; what the removal took. */
  async function removing(meanwhile: () => Promise<unknown>): Promise<number[] | undefined> {
    await put(null, -1, 'when?');
    await answer(null, -2, -1, 'At noon.', PAGE);
    await page(null);
    let removed: Promise<number[] | null> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "answer_pages" WHERE "id" = ${PAGE} FOR UPDATE`;
      removed = store.removeChatMessage(AMINA, null, -1, NOW);
      await waiting(1);
      await Promise.race([meanwhile(), waiting(2)]);
    });
    return (await removed)?.sort();
  }

  it.each([
    ['its answer', { originMessageId: -2 }],
    ['the page of its answer', { originPageId: PAGE }],
  ] as [string, Partial<NewConversation>][])('starts no thread from %s', async (_name, over) => {
    let started: Promise<boolean> | undefined;
    expect(await removing(() => (started = store.createConversation(thread(over))))).toEqual([-1, -2]);
    expect(await started).toBe(false);
    expect(await store.getConversation(AMINA, THREAD)).toBeNull();
  });

  it('leaves no quote of its answer in a reply that was on its way', async () => {
    let replied: Promise<boolean> | undefined;
    const reply = { chatId: AMINA, conversationId: null, threadId: null, messageId: -3, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: NOW, text: 'sure?', reply: { messageId: -2, quote: 'At noon.' }, quoteRank: 'exec' as const };
    expect(await removing(() => (replied = store.recordChatMessage(reply)))).toEqual([-1, -2]);
    expect(await replied).toBe(true);
    expect(await prisma.$queryRaw`SELECT "message_id", "quote_text", "quote_rank" FROM "chat_messages"`).toEqual([{ message_id: -3, quote_text: null, quote_rank: null }]);
  });

  it('leaves no quote in a reply that arrives after the removal has cleared the quotes and before it ends', async () => {
    await put(null, -1, 'when?');
    await answer(null, -2, -1, 'At noon.', PAGE);
    await page(null);
    const reply = { chatId: AMINA, conversationId: null, threadId: null, messageId: -3, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: NOW, text: 'sure?', reply: { messageId: -2, quote: 'At noon.' }, quoteRank: 'exec' as const };
    let removed: Promise<number[] | null> | undefined;
    let replied: Promise<boolean> | undefined;
    await prisma.$transaction(async (tx) => {
      // The removal has deleted the answer and cleared its quotes, and stops at the note it leaves of the page.
      await tx.$executeRaw`LOCK TABLE "answer_page_tombstones" IN EXCLUSIVE MODE`;
      removed = store.removeChatMessage(AMINA, null, -1, NOW);
      await waiting(1);
      replied = store.recordChatMessage(reply);
      await Promise.race([replied, waiting(2)]);
    });
    expect((await removed)?.sort()).toEqual([-1, -2]);
    expect(await replied).toBe(true);
    expect(await prisma.$queryRaw`SELECT "message_id", "quote_text", "quote_rank" FROM "chat_messages"`).toEqual([{ message_id: -3, quote_text: null, quote_rank: null }]);
  });
});

describe('a call for another person', () => {
  const BEK = 7002;
  it.each([
    ['renameConversation', () => store.renameConversation(BEK, TRIP, 'Kites'), false],
    ['deleteConversation', () => store.deleteConversation(BEK, TRIP, NOW), false],
    ['removeChatMessage', () => store.removeChatMessage(BEK, TRIP, -1, NOW), null],
    ['listConversations', () => store.listConversations(BEK, 5), []],
  ] as [string, () => Promise<unknown>, unknown][])('finds nothing in %s and changes nothing', async (_name, run, nothing) => {
    await put(TRIP, -1, 'when?');
    expect(await run()).toEqual(nothing);
    expect(await store.listConversations(AMINA, 5)).toMatchObject([{ id: TRIP, title: 'Harbour trip' }]);
    expect(await texts(TRIP)).toEqual(['when?']);
  });

  it('brings back nothing in restoreConversation', async () => {
    await store.deleteConversation(AMINA, TRIP, NOW);
    expect(await store.restoreConversation(BEK, TRIP, new Date(0))).toBe(false);
    expect(await store.getConversation(AMINA, TRIP)).toBeNull();
  });
});

describe('the purge of old conversations', () => {
  it('leaves one that a message is being stored in to its next run', async () => {
    const purge = () => store.purgeConversations({ deletedUpTo: NOW, idleUpTo: NOW, now: NOW });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "conversations" WHERE "id" = ${TRIP}::uuid FOR UPDATE`;
      expect(await purge()).toEqual({ conversations: 0, messages: 0, pages: 0 });
    });
    expect(await store.getConversation(AMINA, TRIP)).toMatchObject({ title: 'Harbour trip' });
    expect(await purge()).toEqual({ conversations: 1, messages: 0, pages: 0 });
  });

  it('takes the page of a deleted one while a thread from that page is held', async () => {
    await put(TRIP, 1, 'when?');
    await answer(TRIP, 2, 1, 'At noon.', PAGE);
    await page(TRIP);
    await store.createConversation(thread({ originPageId: PAGE }));
    await store.deleteConversation(AMINA, TRIP, NOW);
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "conversations" WHERE "id" = ${THREAD}::uuid FOR UPDATE`;
      expect(await store.purgeConversations({ deletedUpTo: NOW, now: NOW })).toEqual({ conversations: 1, messages: 2, pages: 1 });
    });
    expect(await prisma.answerPage.count()).toBe(0);
  });

  it('leaves an unused one while a thread in it is held', async () => {
    await put(TRIP, 1, 'when?');
    await answer(TRIP, 2, 1, 'At noon.');
    await store.createConversation(thread({ originMessageId: 2, parentConversationId: TRIP }));
    const later = new Date(NOW.getTime() + 60_000);
    const purge = () => store.purgeConversations({ deletedUpTo: later, idleUpTo: later, now: later });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "conversations" WHERE "id" = ${THREAD}::uuid FOR UPDATE`;
      expect(await purge()).toEqual({ conversations: 0, messages: 0, pages: 0 });
    });
    expect(await purge()).toEqual({ conversations: 2, messages: 2, pages: 0 });
  });
});

describe('the purge of old pages', () => {
  it('keeps a page a thread is being started on', async () => {
    await put(null, 1, 'when?');
    await answer(null, 2, 1, 'At noon.', PAGE);
    await page(null);
    let started: Promise<boolean> | undefined;
    let purged: Promise<unknown> | undefined;
    const undone = new Error('undone');
    await prisma
      .$transaction(async (tx) => {
        // The start holds the page and then stops at the id of its conversation.
        await tx.conversation.create({ data: { id: THREAD, userId: BigInt(AMINA), kind: 'chat', title: 'Other', createdAt: NOW, lastMessageAt: NOW } });
        started = store.createConversation(thread({ originPageId: PAGE, originMessageId: 2 }));
        await waiting(1);
        purged = store.purgeAnswerPages(new Date(NOW.getTime() + 60_000), new Date(0), NOW);
        await Promise.race([purged, waiting(2)]);
        throw undone;
      })
      .catch((error: unknown) => expect(error).toBe(undone));
    expect([await started, await purged]).toEqual([true, { pages: 0, tombstones: 0 }]);
    expect((await store.getAnswerPage(PAGE, AMINA))?.markdown).toBe('At noon.');
  });
});

describe('the table rules', () => {
  it('refuse a standing conversation with a delete to undo', async () => {
    await expect(prisma.conversation.update({ where: { id: TRIP }, data: { deletedWith: TRIP } })).rejects.toThrow('conversations_deleted_with_of_deleted');
  });

  const other = '22222222-2222-4222-8222-222222222222';
  it.each([
    ['a thread without the answer it started from', { kind: 'thread' }, 'conversations_origin_of_thread'],
    ['a chat with an answer it started from', { originMessageId: 4 }, 'conversations_origin_of_thread'],
    ['a chat with a parent', { parentConversationId: TRIP }, 'conversations_parent_of_thread'],
    ['a conversation of a group', { userId: -1001000000777 }, 'conversations_user_id_person'],
  ] as [string, Partial<NewConversation>, string][])('refuse %s', async (_name, over, rule) => {
    await put(null, 4, 'when?');
    await expect(store.createConversation({ ...conversation, id: other, ...over })).rejects.toThrow(rule);
  });
});

describe('the quotes of a page in the threads that started from it', () => {
  const BEK = 7002;
  const LATER = new Date(NOW.getTime() + 60_000);
  /** A question that quotes the page its thread started from, and names no message. */
  const quote = (chatId: number, conversationId: string, messageId: number) =>
    store.recordChatMessage({ chatId, conversationId, threadId: null, messageId, senderId: chatId, senderName: 'Asker', chatTitle: null, date: NOW, text: 'sure?', reply: { quote: 'At noon.' }, quoteRank: 'exec' });
  const quotes = () => prisma.$queryRaw`SELECT "message_id", "quote_text", "quote_rank" FROM "chat_messages" WHERE "message_id" < -2 ORDER BY "message_id" DESC`;
  const purge = () => store.purgeAnswerPages(LATER, new Date(0), LATER);
  const CLEARED = { quote_text: null, quote_rank: null };
  const KEPT = { quote_text: 'At noon.', quote_rank: 'exec' };
  const BEKS = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const SHORT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  /** An answer of Amina's main chat on a summary page, quoted in her thread (-3), in Bek's (-4) and, of a short answer, in a third (-5). */
  beforeEach(async () => {
    await put(null, -1, 'when?');
    await answer(null, -2, -1, 'At noon.', PAGE);
    await store.createAnswerPage({ id: PAGE, chatId: AMINA, askerId: AMINA, threadId: null, requiredTier: 'exec', posted: false, question: 'when?', markdown: 'At noon.', createdAt: NOW, sourceChatIds: [-1001] });
    await store.createConversation(thread({ originPageId: PAGE, originMessageId: -2 }));
    await store.createConversation(thread({ id: BEKS, userId: BEK, originPageId: PAGE }));
    await store.createConversation({ ...conversation, id: SHORT });
    expect([await quote(AMINA, THREAD, -3), await quote(BEK, BEKS, -4), await quote(AMINA, SHORT, -5)]).toEqual([true, true, true]);
    expect(await quotes()).toEqual([{ message_id: -3, ...KEPT }, { message_id: -4, ...KEPT }, { message_id: -5, ...KEPT }]);
  });

  it.each([
    ['the purge of old pages', purge],
    ['the delete of the page', () => store.deleteAnswerPage(PAGE)],
    ['the removal of the question it answered', () => store.removeChatMessage(AMINA, null, -1, NOW)],
  ] as [string, () => Promise<unknown>][])('go with it on %s, those of other people too, and a quote of another answer stays', async (_name, run) => {
    await run();

    expect(await prisma.answerPage.count()).toBe(0);
    expect(await quotes()).toEqual([{ message_id: -3, ...CLEARED }, { message_id: -4, ...CLEARED }, { message_id: -5, ...KEPT }]);
  });

  it('are gone after a purge and a removal at the same time, which both end', async () => {
    let removed: Promise<number[] | null> | undefined;
    let purged: Promise<unknown> | undefined;
    await prisma.$transaction(async (tx) => {
      // The removal holds the page and stops at the thread, before it clears the quotes.
      await tx.$queryRaw`SELECT 1 FROM "conversations" WHERE "id" = ${THREAD}::uuid FOR UPDATE`;
      removed = store.removeChatMessage(AMINA, null, -1, NOW);
      await waiting(1);
      purged = purge();
      await Promise.race([purged, waiting(2)]);
    });

    expect(await Promise.allSettled([removed, purged])).toEqual([
      { status: 'fulfilled', value: expect.arrayContaining([-1, -2]) as unknown },
      { status: 'fulfilled', value: { pages: 0, tombstones: 0 } },
    ]);
    expect(await quotes()).toEqual([{ message_id: -3, ...CLEARED }, { message_id: -4, ...CLEARED }, { message_id: -5, ...KEPT }]);
  });

  it('keep the page for the next purge while the page itself is held, which the purge does not wait for', async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "answer_pages" WHERE "id" = ${PAGE} FOR UPDATE`;
      const purged = purge();
      expect(await Promise.race([purged, waiting(1).then(() => 'waits')])).toEqual({ pages: 0, tombstones: 0 });
    });

    expect(await purge()).toEqual({ pages: 1, tombstones: 0 });
  });

  it('keep the page for the next purge while one of them is held', async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "chat_messages" WHERE "message_id" = -4 FOR UPDATE`;
      const purged = purge();
      expect(await Promise.race([purged, waiting(1).then(() => 'waits')])).toEqual({ pages: 0, tombstones: 0 });
    });
    expect(await quotes()).toEqual([{ message_id: -3, ...KEPT }, { message_id: -4, ...KEPT }, { message_id: -5, ...KEPT }]);

    expect(await purge()).toEqual({ pages: 1, tombstones: 0 });
    expect(await quotes()).toEqual([{ message_id: -3, ...CLEARED }, { message_id: -4, ...CLEARED }, { message_id: -5, ...KEPT }]);
  });

  it('take no new one from a question on its way during the removal, and both end', async () => {
    let removed: Promise<number[] | null> | undefined;
    let asked: Promise<boolean> | undefined;
    await prisma.$transaction(async (tx) => {
      // The question gets the thread first, while the removal holds the page and waits for that thread.
      await tx.$queryRaw`SELECT 1 FROM "conversations" WHERE "id" = ${THREAD}::uuid FOR UPDATE`;
      asked = quote(AMINA, THREAD, -6);
      await waiting(1);
      removed = store.removeChatMessage(AMINA, null, -1, NOW);
      await waiting(2);
    });

    expect(await Promise.allSettled([asked, removed])).toEqual([
      { status: 'fulfilled', value: true },
      { status: 'fulfilled', value: expect.arrayContaining([-1, -2]) as unknown },
    ]);
    expect(await quotes()).toEqual([{ message_id: -3, ...CLEARED }, { message_id: -4, ...CLEARED }, { message_id: -5, ...KEPT }, { message_id: -6, ...CLEARED }]);
  });
});

describe('the quotes of an answer inside a thread, which has a page', () => {
  const LATER = new Date(NOW.getTime() + 60_000);
  const quote = (messageId: number) =>
    store.recordChatMessage({ chatId: AMINA, conversationId: THREAD, threadId: null, messageId, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: NOW, text: 'sure?', reply: { messageId: -2, quote: 'At noon.' }, quoteRank: 'exec' });
  const quotes = () => prisma.$queryRaw`SELECT "message_id", "quoted_message_id", "quote_text", "quote_rank" FROM "chat_messages" WHERE "message_id" < -2 ORDER BY "message_id" DESC`;
  const purge = () => store.purgeAnswerPages(LATER, new Date(0), LATER);
  const CLEARED = { quoted_message_id: -2, quote_text: null, quote_rank: null };
  const KEPT = { quoted_message_id: -2, quote_text: 'At noon.', quote_rank: 'exec' };

  /** The answer -2 of the thread, whose row says less than its page, quoted by the question -3. */
  beforeEach(async () => {
    await put(null, 9, 'From where?');
    await store.createConversation(thread({ originMessageId: 9 }));
    await put(THREAD, -1, 'when?');
    await page(THREAD);
    await answer(THREAD, -2, -1, 'Soon.', PAGE);
    await quote(-3);
    expect(await quotes()).toEqual([{ message_id: -3, ...KEPT }]);
  });

  it('keep the page for the next purge while one of them is held, which the purge does not wait for', async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "chat_messages" WHERE "message_id" = -3 FOR UPDATE`;
      const purged = purge();
      expect(await Promise.race([purged, waiting(1).then(() => 'waits')])).toEqual({ pages: 0, tombstones: 0 });
    });
    expect(await quotes()).toEqual([{ message_id: -3, ...KEPT }]);

    expect(await purge()).toEqual({ pages: 1, tombstones: 0 });
    expect(await quotes()).toEqual([{ message_id: -3, ...CLEARED }]);
  });

  it('take no new one while the page is held by its delete, which the question does not wait for', async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "answer_pages" WHERE "id" = ${PAGE} FOR UPDATE`;
      const asked = quote(-4);
      expect(await Promise.race([asked, waiting(1).then(() => 'waits')])).toBe(true);
    });

    expect(await quotes()).toEqual([{ message_id: -3, ...KEPT }, { message_id: -4, ...CLEARED }]);
  });
});

describe('the start of the history', () => {
  const at = (messageId: number, date = NOW) => ({ date, messageId });

  it('is one place for the main chat and one for each conversation, and the last one set holds', async () => {
    await store.createConversation(conversation, { chatId: AMINA, conversationId: TRIP, threadId: null, messageId: 1, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: NOW, text: 'when?' });
    expect(await store.historyStart(AMINA, null)).toBeNull();
    await store.setHistoryStart(AMINA, null, at(5), NOW);
    await store.setHistoryStart(AMINA, TRIP, at(-7), NOW);
    await store.setHistoryStart(AMINA, null, at(6), NOW);
    await store.setHistoryStart(AMINA, TRIP, at(-6), NOW);

    expect(await store.historyStart(AMINA, null)).toEqual({ date: NOW, messageId: 6 });
    expect(await store.historyStart(AMINA, TRIP)).toEqual({ date: NOW, messageId: -6 });
    expect(await prisma.$queryRaw`SELECT count(*)::int AS "rows" FROM "conversation_memory"`).toEqual([{ rows: 2 }]);
  });

  it('goes with its conversation, and that of the main chat stays', async () => {
    await store.createConversation(conversation, { chatId: AMINA, conversationId: TRIP, threadId: null, messageId: 1, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: NOW, text: 'when?' });
    await store.setHistoryStart(AMINA, null, at(5), NOW);
    await store.setHistoryStart(AMINA, TRIP, at(1), NOW);
    expect((await store.purgeConversations({ deletedUpTo: NOW, idleUpTo: NOW, now: NOW })).conversations).toBe(1);

    expect(await store.historyStart(AMINA, TRIP)).toBeNull();
    expect(await store.historyStart(AMINA, null)).toEqual({ date: NOW, messageId: 5 });
  });

  it('is set by two first turns at once, for the main chat and for a conversation', async () => {
    for (const id of [null, TRIP]) await Promise.all(Array.from({ length: 8 }, () => store.setHistoryStart(AMINA, id, at(5), NOW)));

    expect(await prisma.$queryRaw`SELECT "conversation_id"::text AS "id", "from_message_id" AS "message" FROM "conversation_memory" ORDER BY 1`).toEqual([
      { id: TRIP, message: 5 },
      { id: null, message: 5 },
    ]);
  });

  it('of the main chat goes with the purge once it is older than what is kept', async () => {
    await put(null, 5, 'still kept');
    await store.setHistoryStart(AMINA, null, at(5, new Date(NOW.getTime() - 1)), NOW);
    await store.purgeChatMessages(NOW);
    expect(await store.historyStart(AMINA, null)).toBeNull();
  });

  it('of the main chat stays through the purge at the first moment that is kept', async () => {
    await put(null, 5, 'still kept');
    await store.setHistoryStart(AMINA, null, at(5), NOW);
    await store.purgeChatMessages(NOW);
    expect(await store.historyStart(AMINA, null)).toEqual({ date: NOW, messageId: 5 });
  });

  it('of the main chat goes with the purge when no message of that chat is left, whatever a conversation still holds', async () => {
    await put(TRIP, 6, 'in the conversation');
    await store.setHistoryStart(AMINA, null, at(5), NOW);
    await store.setHistoryStart(AMINA, TRIP, at(6), NOW);
    await store.purgeChatMessages(NOW);

    expect(await store.historyStart(AMINA, null)).toBeNull();
    expect(await store.historyStart(AMINA, TRIP)).toEqual({ date: NOW, messageId: 6 });
  });
});
