import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

const NOW = new Date('2026-12-17T10:00:00.000Z');
const CHAT = -1001234567890;
const OTHER_CHAT = -1001234567891;

describe('forum topics', () => {
  it('stores a topic name and updates it in place for the same chat and thread', async () => {
    await store.saveForumTopic({ chatId: CHAT, threadId: 5, name: 'Operations', now: NOW });
    await store.saveForumTopic({ chatId: CHAT, threadId: 1, name: 'General', now: NOW });
    await store.saveForumTopic({ chatId: OTHER_CHAT, threadId: 5, name: 'Other chat', now: NOW });

    expect((await store.listForumTopics(CHAT)).map((topic) => [topic.threadId, topic.name])).toEqual([
      [1, 'General'],
      [5, 'Operations'],
    ]);

    await store.saveForumTopic({ chatId: CHAT, threadId: 5, name: 'Operations Team', now: new Date('2026-12-17T11:00:00.000Z') });
    expect((await store.listForumTopics(CHAT)).map((topic) => [topic.threadId, topic.name])).toEqual([
      [1, 'General'],
      [5, 'Operations Team'],
    ]);
    expect((await store.listForumTopics(OTHER_CHAT)).map((topic) => topic.name)).toEqual(['Other chat']);
  });

  it('keeps an existing name when asked to, and inserts when none exists', async () => {
    await store.saveForumTopic({ chatId: CHAT, threadId: 5, name: 'Edited', now: NOW, keepExisting: true });
    await store.saveForumTopic({ chatId: CHAT, threadId: 5, name: 'Original', now: NOW, keepExisting: true });
    expect((await store.listForumTopics(CHAT)).map((topic) => [topic.threadId, topic.name])).toEqual([[5, 'Edited']]);
  });
});

describe('status asks', () => {
  it('stores an ask unanswered and finds it by its message id in the chat', async () => {
    const ask = await store.createStatusAsk({
      chatId: CHAT,
      messageId: 5001,
      threadId: 5,
      personTelegramId: 7001,
      issueIdentifiers: ['OPS-12', 'OPS-13'],
      askedByTelegramId: 7002,
      askedAt: NOW,
    });

    expect(ask).toEqual({
      chatId: CHAT,
      messageId: 5001,
      threadId: 5,
      personTelegramId: 7001,
      issueIdentifiers: ['OPS-12', 'OPS-13'],
      askedByTelegramId: 7002,
      askedAt: NOW,
      answeredAt: null,
    });
    expect(await store.findStatusAskByMessage(CHAT, 5001)).toEqual(ask);
    expect(await store.findStatusAskByMessage(CHAT, 9999)).toBeNull();
    expect(await store.findStatusAskByMessage(OTHER_CHAT, 5001)).toBeNull();
  });

  it('lists the asks of one thread newest message first and the asks since a date oldest first', async () => {
    await store.createStatusAsk({ chatId: CHAT, messageId: 10, threadId: 5, personTelegramId: 7001, issueIdentifiers: ['OPS-12'], askedByTelegramId: 7002, askedAt: new Date('2026-12-10T10:00:00.000Z') });
    await store.createStatusAsk({ chatId: CHAT, messageId: 20, threadId: 5, personTelegramId: 7003, issueIdentifiers: ['OPS-13'], askedByTelegramId: 7002, askedAt: new Date('2026-12-12T10:00:00.000Z') });
    await store.createStatusAsk({ chatId: CHAT, messageId: 30, threadId: 8, personTelegramId: 7001, issueIdentifiers: ['IT-7'], askedByTelegramId: 7002, askedAt: new Date('2026-12-15T10:00:00.000Z') });

    expect((await store.listStatusAsksInThread(CHAT, 5)).map((ask) => ask.messageId)).toEqual([20, 10]);
    expect((await store.listStatusAsksSince(CHAT, new Date('2026-12-11T00:00:00.000Z'))).map((ask) => ask.messageId)).toEqual([20, 30]);
    expect((await store.listStatusAsksSince(OTHER_CHAT, new Date('2026-12-01T00:00:00.000Z'))).map((ask) => ask.messageId)).toEqual([]);
  });

  it('marks an ask answered only for the asked person and only once', async () => {
    await store.createStatusAsk({ chatId: CHAT, messageId: 5001, threadId: 5, personTelegramId: 7001, issueIdentifiers: ['OPS-12'], askedByTelegramId: 7002, askedAt: NOW });
    const answeredAt = new Date('2026-12-17T12:00:00.000Z');

    expect(await store.markStatusAskAnswered(CHAT, 5001, 7003, answeredAt)).toBe(false);
    expect((await store.findStatusAskByMessage(CHAT, 5001))?.answeredAt).toBeNull();

    expect(await store.markStatusAskAnswered(CHAT, 5001, 7001, answeredAt)).toBe(true);
    expect((await store.findStatusAskByMessage(CHAT, 5001))?.answeredAt).toEqual(answeredAt);

    expect(await store.markStatusAskAnswered(CHAT, 5001, 7001, new Date('2026-12-17T13:00:00.000Z'))).toBe(false);
    expect((await store.findStatusAskByMessage(CHAT, 5001))?.answeredAt).toEqual(answeredAt);
  });
});

describe('status ask retention', () => {
  it('deletes only the asks asked before the cut-off and keeps forum topics', async () => {
    const cut = new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000);
    const ask = (messageId: number, askedAt: Date) => ({
      chatId: CHAT,
      messageId,
      threadId: 5,
      personTelegramId: 7001,
      issueIdentifiers: ['OPS-12'],
      askedByTelegramId: 7002,
      askedAt,
    });
    await store.saveForumTopic({ chatId: CHAT, threadId: 5, name: 'Operations', now: NOW });
    await store.createStatusAsk(ask(1, new Date(cut.getTime() - 1)));
    await store.createStatusAsk(ask(2, cut));
    await store.createStatusAsk(ask(3, NOW));

    expect(await store.purgeStatusAsks(cut)).toBe(1);
    expect((await store.listStatusAsksSince(CHAT, new Date(0))).map((row) => row.messageId)).toEqual([2, 3]);
    expect((await store.listForumTopics(CHAT)).map((topic) => topic.name)).toEqual(['Operations']);
  });
});
