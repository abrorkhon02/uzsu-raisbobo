import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { AnswerPage } from '../../src/store/types';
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
