import { afterAll, describe, expect, it } from 'vitest';
import { berlinDate } from '../../src/clock';
import { createLogger } from '../../src/logger';
import { purgeAnswerPages } from '../../src/pages/answerPages';
import type { AnswerPage, Store } from '../../src/store/types';
import { makeStore, testPrisma, usingPrisma } from '../helpers/harness';
import { Writable } from 'node:stream';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const NOW = new Date('2026-12-21T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * DAY);

function page(id: string, createdAt: Date): AnswerPage {
  return { id, chatId: -1001000000001, askerId: 11, threadId: null, requiredTier: 'exec', posted: false, question: 'Who is on the Bonn team?', markdown: 'Summary.\n\nDetails.', createdAt };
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

describe('the hourly answer page purge', () => {
  it('deletes pages older than 30 days, leaves a tombstone each, and keeps younger pages', async () => {
    const store = await makeStore();
    await store.createAnswerPage(page(OLD, daysAgo(31)));
    await store.createAnswerPage(page(FRESH, daysAgo(29)));
    await store.createAnswerPage(page(JUST_IN, daysAgo(29.5)));

    const result = await runner(store).run();

    expect(result).toEqual({ pages: 1, tombstones: 0 });
    expect(await store.getAnswerPage(OLD)).toBeNull();
    expect(await store.getAnswerPageTombstone(OLD)).toEqual({ id: OLD, chatId: -1001000000001, askerId: 11, requiredTier: 'exec', posted: false, deletedAt: NOW });
    expect(await store.getAnswerPage(FRESH)).toMatchObject({ id: FRESH, markdown: 'Summary.\n\nDetails.' });
    expect(await store.getAnswerPageTombstone(FRESH)).toBeNull();
    expect(await store.getAnswerPage(JUST_IN)).not.toBeNull();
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
    expect(await store.getAnswerPageTombstone(EDGE)).toEqual({ id: EDGE, chatId: -1001000000001, askerId: 11, requiredTier: 'exec', posted: false, deletedAt: daysAgo(179) });
  });

  it('runs once per Berlin hour, and logs counts and the key date only', async () => {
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

  it('purges a page that expired after the first tick when a later tick of the same day starts a new hour', async () => {
    const store = await makeStore();
    await store.createAnswerPage(page(OLD, daysAgo(31)));
    let now = NOW;
    const { run } = runner(store, () => now);

    expect(await run()).toEqual({ pages: 1, tombstones: 0 });
    await store.createAnswerPage(page(EDGE, daysAgo(31)));
    now = new Date(NOW.getTime() + 20 * 60 * 1000);
    expect(await run()).toBeNull();
    expect(await store.getAnswerPage(EDGE)).not.toBeNull();
    now = new Date(NOW.getTime() + 60 * 60 * 1000);
    expect(berlinDate(now)).toBe('2026-12-21');
    expect(await run()).toEqual({ pages: 1, tombstones: 0 });
    expect(await store.getAnswerPage(EDGE)).toBeNull();
  });

  it('runs on both ticks of the repeated Berlin hour when the clocks go back', async () => {
    const store = await makeStore();
    await store.createAnswerPage(page(OLD, new Date('2026-09-01T00:00:00.000Z')));
    let now = new Date('2026-10-25T00:30:00.000Z');
    const { run } = runner(store, () => now);

    expect(await run()).toEqual({ pages: 1, tombstones: 0 });
    await store.createAnswerPage(page(EDGE, new Date('2026-09-02T00:00:00.000Z')));
    now = new Date('2026-10-25T01:30:00.000Z');
    expect(await run()).toEqual({ pages: 1, tombstones: 0 });
    expect(await store.getAnswerPage(EDGE)).toBeNull();
  });

  it('retries a failed run on the next tick of the same hour', async () => {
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

});
