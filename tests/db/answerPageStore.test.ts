import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { AnswerPage, NewConversation } from '../../src/store/types';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

const GONE_ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const KEPT_ID = 'BBBBBBBBBBBBBBBBBBBBBB';

function page(id: string, over: Partial<AnswerPage> = {}): AnswerPage {
  return {
    id,
    chatId: -1001000000777,
    askerId: 5_123_456_789,
    threadId: null,
    requiredTier: 'member',
    posted: false,
    question: 'Where is the ladder?',
    markdown: 'Summary.\n\n- The cellar',
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    ...over,
    // The database refuses pages the type already rules out.
  } as AnswerPage;
}

describe('deleteAnswerPage', () => {
  it('removes the page and leaves no tombstone behind', async () => {
    await store.createAnswerPage(page(GONE_ID));
    await store.createAnswerPage(page(KEPT_ID));

    await store.deleteAnswerPage(GONE_ID);

    expect(await store.getAnswerPage(GONE_ID)).toBeNull();
    expect(await store.getAnswerPageTombstone(GONE_ID)).toBeNull();
    expect((await store.getAnswerPage(KEPT_ID))?.markdown).toBe('Summary.\n\n- The cellar');
  });
});

describe('posted pages', () => {
  it('keeps posted true when a page is stored and read back', async () => {
    await store.createAnswerPage(page(GONE_ID, { posted: true }));
    await store.createAnswerPage(page(KEPT_ID));

    expect((await store.getAnswerPage(GONE_ID))?.posted).toBe(true);
    expect((await store.getAnswerPage(KEPT_ID))?.posted).toBe(false);
  });

  it('keeps the sources of a posted page, and none for a page without them', async () => {
    const sources = [{ title: 'Guide', url: 'https://uzsu.notion.site/guide', pageId: 'page-open' }, { title: 'Forecast', url: 'https://www.yr.no/en' }];
    await store.createAnswerPage(page(GONE_ID, { posted: true, sources }));
    await store.createAnswerPage(page(KEPT_ID, { posted: true }));

    expect((await store.getAnswerPage(GONE_ID))?.sources).toEqual(sources);
    expect(await store.getAnswerPage(KEPT_ID)).not.toHaveProperty('sources');
  });

  it('keeps posted true on the tombstone the purge leaves', async () => {
    await store.createAnswerPage(page(GONE_ID, { posted: true }));
    await store.createAnswerPage(page(KEPT_ID));
    const now = new Date('2026-12-21T10:00:00.000Z');

    await store.purgeAnswerPages(new Date('2026-12-02T00:00:00.000Z'), new Date('2026-01-01T00:00:00.000Z'), now);

    expect((await store.getAnswerPageTombstone(GONE_ID))?.posted).toBe(true);
    expect((await store.getAnswerPageTombstone(KEPT_ID))?.posted).toBe(false);
  });
});

describe('the chats a page was drawn from', () => {
  it('come back with the page, and a page stored without any names none', async () => {
    await store.createAnswerPage(page(GONE_ID, { sourceChatIds: [-1001000000777, -1009876543210] }));
    await store.createAnswerPage(page(KEPT_ID));

    expect((await store.getAnswerPage(GONE_ID))?.sourceChatIds).toEqual([-1001000000777, -1009876543210]);
    expect(await store.getAnswerPage(KEPT_ID)).toEqual(page(KEPT_ID));
  });

  it('are empty in the column for a page of code from before it', async () => {
    await prisma.$executeRaw`
      INSERT INTO "answer_pages" ("id", "chat_id", "asker_id", "required_tier", "question", "markdown")
      VALUES (${KEPT_ID}, 7001, 7001, 'exec', 'Where is the ladder?', 'The cellar')`;

    const old = await store.getAnswerPage(KEPT_ID);
    expect(old?.markdown).toBe('The cellar');
    expect(old?.sourceChatIds).toBeUndefined();
  });
});

describe('a summary page', () => {
  it('comes back as a summary with the chats it names', async () => {
    await store.createAnswerPage(page(GONE_ID, { kind: 'summary', sourceChatIds: [-1001000000777] }));

    expect(await store.getAnswerPage(GONE_ID)).toMatchObject({ kind: 'summary', sourceChatIds: [-1001000000777] });
  });

  it('cannot be stored without a chat it summarises', async () => {
    await expect(store.createAnswerPage(page(GONE_ID, { kind: 'summary' }))).rejects.toThrow('answer_pages_summary_sources');
    await expect(store.createAnswerPage(page(GONE_ID, { kind: 'summary', sourceChatIds: [] }))).rejects.toThrow('answer_pages_summary_sources');

    expect(await store.getAnswerPage(GONE_ID)).toBeNull();
  });

  it('cannot be stored as posted into a group', async () => {
    await expect(store.createAnswerPage(page(GONE_ID, { kind: 'summary', sourceChatIds: [-1001000000777], posted: true }))).rejects.toThrow('answer_pages_summary_sources');

    expect(await store.getAnswerPage(GONE_ID)).toBeNull();
  });
});

describe('listSummaryPages', () => {
  it('gives the summary pages among the ids, without ordinary pages, summaries not asked for and unknown ids', async () => {
    await store.createAnswerPage(page(GONE_ID, { kind: 'summary', sourceChatIds: [-1001000000777, -1001000000778], markdown: 'Bek paints.' }));
    await store.createAnswerPage(page(KEPT_ID, { sourceChatIds: [-1001000000777] }));
    await store.createAnswerPage(page('CCCCCCCCCCCCCCCCCCCCCC', { kind: 'summary', sourceChatIds: [-1001000000777] }));

    const found = await store.listSummaryPages([GONE_ID, KEPT_ID, 'DDDDDDDDDDDDDDDDDDDDDD']);

    expect(found).toEqual([
      {
        id: 'AAAAAAAAAAAAAAAAAAAAAA',
        chatId: -1001000000777,
        askerId: 5_123_456_789,
        threadId: null,
        requiredTier: 'member',
        posted: false,
        question: 'Where is the ladder?',
        markdown: 'Bek paints.',
        kind: 'summary',
        sourceChatIds: [-1001000000777, -1001000000778],
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
      },
    ]);
  });
});

describe('listAnswerPages', () => {
  const READER = 5_123_456_789;
  const LAST = 'CCCCCCCCCCCCCCCCCCCCCC';
  const at = (hour: number): Date => new Date(Date.UTC(2026, 11, 2, hour));
  const conversation = async (id: string, over: Partial<NewConversation> = {}): Promise<void> => {
    const stored = await store.createConversation({ id, userId: READER, kind: 'thread', title: 'Ladder', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: at(8), ...over });
    expect(stored).toBe(true);
  };
  const listed = async (ids: string[], reader?: number) => (await store.listAnswerPages(ids, reader)).map(({ id, markdown, threadAt }) => [id, markdown, threadAt]).sort();

  it('gives pages of every kind among the ids once each, and nothing for an unknown one', async () => {
    await store.createAnswerPage(page(GONE_ID, { kind: 'summary', sourceChatIds: [-1001000000777], markdown: 'Bek paints.' }));
    await store.createAnswerPage(page(KEPT_ID, { markdown: 'In the cellar.' }));
    await store.createAnswerPage(page(LAST));

    expect(await listed([GONE_ID, KEPT_ID, KEPT_ID, 'DDDDDDDDDDDDDDDDDDDDDD'])).toEqual([
      [GONE_ID, 'Bek paints.', undefined],
      [KEPT_ID, 'In the cellar.', undefined],
    ]);
    expect(await listed([])).toEqual([]);
  });

  it('dates each page by the reader’s own threads from it and under those, and by nobody else’s', async () => {
    for (const id of [GONE_ID, KEPT_ID, LAST]) await store.createAnswerPage(page(id, { markdown: 'In the cellar.' }));
    const first = '11111111-1111-4111-8111-111111111111';
    await conversation(first, { originPageId: GONE_ID, createdAt: at(9) });
    await store.recordChatMessage({ chatId: READER, conversationId: first, threadId: null, messageId: 7, senderId: null, senderName: 'RaisBobo', chatTitle: null, date: at(9), text: 'By the stairs.' });
    await conversation('22222222-2222-4222-8222-222222222222', { parentConversationId: first, originMessageId: 7, createdAt: at(12) });
    await conversation('33333333-3333-4333-8333-333333333333', { originPageId: KEPT_ID, createdAt: at(10) });
    await conversation('44444444-4444-4444-8444-444444444444', { originPageId: LAST, createdAt: at(11), userId: 5_987_654_321 });

    expect(await listed([GONE_ID, KEPT_ID, LAST], READER)).toEqual([
      [GONE_ID, 'In the cellar.', at(12)],
      [KEPT_ID, 'In the cellar.', at(10)],
      [LAST, 'In the cellar.', undefined],
    ]);
  });

  it('leaves out a page whose conversation is deleted', async () => {
    const chat = '11111111-1111-4111-8111-111111111111';
    await conversation(chat, { kind: 'chat' });
    await store.createAnswerPage(page(GONE_ID, { chatId: READER, conversationId: chat }));
    await store.createAnswerPage(page(KEPT_ID, { markdown: 'In the cellar.' }));
    await store.deleteConversation(READER, chat, at(9));

    expect(await listed([GONE_ID, KEPT_ID], READER)).toEqual([[KEPT_ID, 'In the cellar.', undefined]]);
  });
});
