import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { berlinDate } from '../../src/clock';
import { createLogger } from '../../src/logger';
import { purgeAnswerPages } from '../../src/pages/answerPages';
import type { AnswerFollowUp, AnswerPage, Store } from '../../src/store/types';
import { makeStore, testPrisma, usingPrisma } from '../helpers/harness';
import { Writable } from 'node:stream';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const NOW = new Date('2026-12-21T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * DAY);

function page(id: string, createdAt: Date): AnswerPage {
  return { id, chatId: -1001000000001, askerId: 11, threadId: null, requiredTier: 'exec', question: 'Who is on the Bonn team?', markdown: 'Summary.\n\nDetails.', createdAt };
}

function followUp(pageId: string, userId: number, createdAt: Date): AnswerFollowUp {
  return { id: randomUUID(), pageId, userId, question: 'And Munich?', answer: 'Two people.', postedAt: null, createdAt };
}

const OLD = 'oldoldoldoldoldoldold_';
const FRESH = 'freshfreshfreshfresh_-';
const JUST_IN = 'justjustjustjustjust_-';
const EDGE = 'edgeedgeedgeedgeedge_-';

function runner(store: Store, clock: () => Date = () => NOW): { run: () => ReturnType<typeof purgeAnswerPages>; logs: string[] } {
  const logs: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      logs.push(chunk.toString());
      callback();
    },
  });
  return { run: () => purgeAnswerPages({ store, logger: createLogger('trace', sink), clock }), logs };
}

describe('the daily answer page purge', () => {
  it('deletes pages older than 30 days with their follow-ups, leaves a tombstone each, and keeps younger pages', async () => {
    const store = await makeStore();
    await store.createAnswerPage(page(OLD, daysAgo(31)));
    await store.createAnswerPage(page(FRESH, daysAgo(29)));
    await store.createAnswerPage(page(JUST_IN, daysAgo(29.5)));
    await store.createAnswerFollowUp(followUp(OLD, 11, daysAgo(30)));
    await store.createAnswerFollowUp(followUp(FRESH, 11, daysAgo(28)));

    const result = await runner(store).run();

    expect(result).toEqual({ pages: 1, tombstones: 0 });
    expect(await store.getAnswerPage(OLD)).toBeNull();
    expect(await store.getAnswerPageTombstone(OLD)).toEqual({ id: OLD, deletedAt: NOW });
    expect(await store.listAnswerFollowUps(OLD, 11)).toEqual([]);
    expect(await store.getAnswerPage(FRESH)).toMatchObject({ id: FRESH, markdown: 'Summary.\n\nDetails.' });
    expect(await store.getAnswerPageTombstone(FRESH)).toBeNull();
    expect(await store.getAnswerPage(JUST_IN)).not.toBeNull();
    expect(await store.listAnswerFollowUps(FRESH, 11)).toHaveLength(1);
  });

  it('deletes tombstones older than 180 days and keeps younger ones, and does not delete the tombstone it writes', async () => {
    const store = await makeStore();
    await store.createAnswerPage(page(OLD, daysAgo(40)));
    await store.purgeAnswerPages(daysAgo(30), daysAgo(1000), daysAgo(181));
    await store.createAnswerPage(page(EDGE, daysAgo(35)));
    await store.purgeAnswerPages(daysAgo(30), daysAgo(1000), daysAgo(179));
    expect(await store.getAnswerPageTombstone(OLD)).not.toBeNull();
    expect(await store.getAnswerPageTombstone(EDGE)).not.toBeNull();

    const result = await runner(store).run();

    expect(result).toEqual({ pages: 0, tombstones: 1 });
    expect(await store.getAnswerPageTombstone(OLD)).toBeNull();
    expect(await store.getAnswerPageTombstone(EDGE)).toEqual({ id: EDGE, deletedAt: daysAgo(179) });
  });

  it('runs once per Berlin day, and logs counts and the key date only', async () => {
    const store = await makeStore();
    await store.createAnswerPage(page(OLD, daysAgo(31)));
    const { run, logs } = runner(store);

    expect(await run()).toEqual({ pages: 1, tombstones: 0 });
    expect(await run()).toBeNull();

    const line = JSON.parse(logs.find((entry) => entry.includes('answer_pages_purged'))!) as Record<string, unknown>;
    expect(line).toMatchObject({ event: 'answer_pages_purged', pages: 1, tombstones: 0 });
    expect(logs.join('')).not.toContain('Bonn');
    expect(logs.join('')).not.toContain(OLD);
    expect(berlinDate(NOW)).toBe('2026-12-21');
  });

  it('retries a failed run on the next tick of the same day', async () => {
    const store = await makeStore();
    await store.createAnswerPage(page(OLD, daysAgo(31)));
    const original = store.purgeAnswerPages.bind(store);
    let fail = true;
    store.purgeAnswerPages = (...args): ReturnType<Store['purgeAnswerPages']> => {
      if (fail) {
        fail = false;
        return Promise.reject(new Error('database down'));
      }
      return original(...args);
    };
    const { run } = runner(store);

    expect(await run()).toBeNull();
    expect(await store.getAnswerPage(OLD)).not.toBeNull();
    expect(await run()).toEqual({ pages: 1, tombstones: 0 });
    expect(await store.getAnswerPage(OLD)).toBeNull();
  });

  it('lists follow-ups of one person on one page, oldest first', async () => {
    const store = await makeStore();
    await store.createAnswerPage(page(FRESH, daysAgo(1)));
    const second = followUp(FRESH, 11, daysAgo(0));
    const first = followUp(FRESH, 11, daysAgo(0.5));
    await store.createAnswerFollowUp(second);
    await store.createAnswerFollowUp(first);
    await store.createAnswerFollowUp(followUp(FRESH, 12, daysAgo(0.2)));

    expect((await store.listAnswerFollowUps(FRESH, 11)).map((row) => row.id)).toEqual([first.id, second.id]);
  });
});
