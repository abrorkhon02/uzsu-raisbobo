import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { createLogger } from '../../src/logger';
import { runKnowledgeStartup, runKnowledgeTick, syncKnowledge } from '../../src/notion/sync';
import { NotionError } from '../../src/notion/types';
import { FakeNotion, notionPage } from '../helpers/fakeNotion';
import { MemoryStore } from '../helpers/memoryStore';

// Berlin is UTC+1 in November: 03:00 Berlin is 02:00Z.
const BEFORE_HOUR = new Date('2026-11-08T01:00:00.000Z');
const AT_HOUR = new Date('2026-11-08T02:00:00.000Z');
const NEXT_DAY = new Date('2026-11-09T02:00:00.000Z');

function setup(now = AT_HOUR) {
  const logs: string[] = [];
  const logger = createLogger(
    'trace',
    new Writable({
      write(chunk: Buffer | string, _e, cb) {
        logs.push(chunk.toString());
        cb();
      },
    }),
  );
  const store = new MemoryStore();
  const notion = new FakeNotion();
  const state = { now };
  const index = new KnowledgeIndex();
  const options = { store, notion, clock: () => state.now, logger, index };
  return { store, notion, state, index, logs, options };
}

describe('syncKnowledge', () => {
  it('reads every page on the first run and logs counts only', async () => {
    const { store, notion, logs, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z'), notionPage('p2', '2026-11-02T10:00:00.000Z')];
    notion.texts.set('p1', 'Hall booking rules.');
    notion.texts.set('p2', 'Contact list.');

    const counts = await syncKnowledge(options);

    expect(counts).toEqual({ listed: 2, read: 2, unchanged: 0, deleted: 0, failed: 0 });
    const stored = await store.listKnowledgePages();
    expect(stored.map((page) => [page.id, page.text, page.editedAt.toISOString()])).toEqual([
      ['p1', 'Hall booking rules.', '2026-11-01T10:00:00.000Z'],
      ['p2', 'Contact list.', '2026-11-02T10:00:00.000Z'],
    ]);
    const line = logs.join('');
    expect(line).toContain('"event":"knowledge_sync"');
    expect(line).toContain('"listed":2');
    expect(line).not.toContain('Hall booking rules');
  });

  it('does not re-read a page whose edit time did not change', async () => {
    const { notion, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];
    await syncKnowledge(options);
    notion.reads.length = 0;

    const counts = await syncKnowledge(options);

    expect(counts).toMatchObject({ unchanged: 1, read: 0 });
    expect(notion.reads).toEqual([]);
  });

  it('deletes pages Notion no longer returns', async () => {
    const { store, notion, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z'), notionPage('p2', '2026-11-02T10:00:00.000Z')];
    await syncKnowledge(options);
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];

    const counts = await syncKnowledge(options);

    expect(counts.deleted).toBe(1);
    expect((await store.listKnowledgePages()).map((page) => page.id)).toEqual(['p1']);
  });

  it('keeps the old row of a page whose read failed and continues with the rest', async () => {
    const { store, notion, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z'), notionPage('p2', '2026-11-02T10:00:00.000Z')];
    notion.texts.set('p1', 'old p1');
    notion.texts.set('p2', 'old p2');
    await syncKnowledge(options);

    // A newer edit time makes p2 due for a read, and that read fails.
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z'), notionPage('p2', '2026-11-03T10:00:00.000Z')];
    notion.failReads.add('p2');
    const counts = await syncKnowledge(options);

    expect(counts).toMatchObject({ read: 0, unchanged: 1, failed: 1, deleted: 0 });
    const p2 = (await store.listKnowledgePages()).find((page) => page.id === 'p2')!;
    expect(p2.text).toBe('old p2');
    expect(p2.editedAt.toISOString()).toBe('2026-11-02T10:00:00.000Z');
  });

  it('deletes the row of a page whose read returns 403 or 404', async () => {
    const { store, notion, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z'), notionPage('p2', '2026-11-01T10:00:00.000Z')];
    notion.texts.set('p1', 'p1 text');
    notion.texts.set('p2', 'p2 text');
    await syncKnowledge(options);

    // A newer edit time makes p2 due for a read; Notion says it is gone.
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z'), notionPage('p2', '2026-11-03T10:00:00.000Z')];
    notion.readErrors.set('p2', new NotionError('page not found', 404));
    const counts = await syncKnowledge(options);

    expect(counts).toMatchObject({ read: 0, deleted: 1, failed: 0 });
    expect((await store.listKnowledgePages()).map((page) => page.id)).toEqual(['p1']);
  });

  it('rebuilds the index from the table after a run', async () => {
    const { notion, index, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget')];
    notion.texts.set('p1', 'The budget is approved in November.');

    await runKnowledgeTick({ ...options, hour: 3 });

    expect(index.size).toBe(1);
    expect(index.search('budget').map((hit) => hit.id)).toEqual(['p1']);
  });
});

describe('the daily knowledge sync job', () => {
  it('runs nothing before the Berlin hour', async () => {
    const { notion, options } = setup(BEFORE_HOUR);
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];

    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(false);
    expect(notion.reads).toEqual([]);
  });

  it('claims one run per Berlin date', async () => {
    const { store, state, notion, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];

    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(true);
    expect(store.jobRuns.get('knowledge:2026-11-08')).toBeDefined();

    state.now = new Date('2026-11-08T15:00:00.000Z');
    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(false);

    state.now = NEXT_DAY;
    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(true);
  });

  it('keeps the rows and fails the run when the listing comes back empty', async () => {
    const { store, notion, logs, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];
    await syncKnowledge(options);

    notion.pages = [];
    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(false);
    expect((await store.listKnowledgePages()).map((page) => page.id)).toEqual(['p1']);
    expect(store.jobRuns.has('knowledge:2026-11-08')).toBe(false);
    expect(logs.join('')).toContain('"event":"knowledge_sync_empty"');
  });

  it('releases the claim when listing fails, so the next tick retries', async () => {
    const { store, notion, options } = setup();
    notion.listError = new Error('notion down');

    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(false);
    expect(store.jobRuns.has('knowledge:2026-11-08')).toBe(false);

    notion.listError = null;
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];
    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(true);
  });
});

describe('the startup sync', () => {
  it('syncs only while the pages table is empty', async () => {
    const { notion, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];

    expect(await runKnowledgeStartup(options)).toBe(true);
    expect(notion.reads).toEqual(['p1']);

    notion.reads.length = 0;
    expect(await runKnowledgeStartup(options)).toBe(false);
    expect(notion.reads).toEqual([]);
  });
});
