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
    question: 'Where is the ladder?',
    markdown: 'Summary.\n\n- The cellar',
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    ...over,
  };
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
