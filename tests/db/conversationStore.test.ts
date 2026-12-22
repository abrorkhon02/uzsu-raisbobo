import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { ConversationId, NewConversation } from '../../src/store/types';
import { testPrisma, truncateAll } from '../helpers/harness';

// What only the database can show of conversations: rows of code that does not know the column, the rules of the
// tables, and a soft delete, which has no store call yet.

const prisma = testPrisma();
const store = new PrismaStore(prisma);
const AMINA = 7001;
const TRIP = '11111111-1111-4111-8111-111111111111';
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
      await vi.waitFor(async () => expect(await prisma.$queryRaw`SELECT 1 FROM pg_stat_activity WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'`).toHaveLength(1));
    });
    expect(await written).toBe(false);
    expect(await texts(TRIP)).toEqual([]);
  });
});

describe('the table rules', () => {
  const other = '22222222-2222-4222-8222-222222222222';
  it.each([
    ['a thread without the answer it started from', { kind: 'thread' }, 'conversations_origin_of_thread'],
    ['a chat with an answer it started from', { originMessageId: 4 }, 'conversations_origin_of_thread'],
    ['a chat with a parent', { parentConversationId: TRIP }, 'conversations_parent_of_thread'],
    ['a conversation of a group', { userId: -1001000000777 }, 'conversations_user_id_person'],
  ] as [string, Partial<NewConversation>, string][])('refuse %s', async (_name, over, rule) => {
    await expect(store.createConversation({ ...conversation, id: other, ...over })).rejects.toThrow(rule);
  });
});
