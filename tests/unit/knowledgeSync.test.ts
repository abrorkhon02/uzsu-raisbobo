import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { createLogger } from '../../src/logger';
import { runKnowledgeStartup, runKnowledgeTick, syncKnowledge } from '../../src/notion/sync';
import { NotionError } from '../../src/notion/types';
import type { KnowledgePage } from '../../src/store/types';
import { FakeNotion, notionPage, publicLink } from '../helpers/fakeNotion';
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

    expect(counts).toEqual({ listed: 2, read: 2, unchanged: 0, published: 0, deleted: 0, failed: 0 });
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

  it('deletes the row of a page whose read returns 403 or 404 while other pages read fine', async () => {
    const { store, notion, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z'), notionPage('p2', '2026-11-01T10:00:00.000Z')];
    notion.texts.set('p1', 'old p1');
    notion.texts.set('p2', 'p2 text');
    await syncKnowledge(options);

    // Newer edit times make both due; Notion says p2 is gone.
    notion.pages = [notionPage('p1', '2026-11-03T10:00:00.000Z'), notionPage('p2', '2026-11-03T10:00:00.000Z')];
    notion.texts.set('p1', 'new p1');
    notion.readErrors.set('p2', new NotionError('page not found', 404));
    const counts = await syncKnowledge(options);

    expect(counts).toMatchObject({ read: 1, deleted: 1, failed: 0 });
    expect((await store.listKnowledgePages()).map((page) => page.id)).toEqual(['p1']);
  });

  it('deletes nothing and throws when every page read in a run was refused', async () => {
    const { store, notion, logs, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z'), notionPage('p2', '2026-11-01T10:00:00.000Z')];
    notion.texts.set('p1', 'old p1');
    notion.texts.set('p2', 'old p2');
    await syncKnowledge(options);

    notion.pages = [notionPage('p1', '2026-11-03T10:00:00.000Z'), notionPage('p2', '2026-11-03T10:00:00.000Z')];
    notion.readErrors.set('p1', new NotionError('gone', 403));
    notion.readErrors.set('p2', new NotionError('gone', 404));

    await expect(syncKnowledge(options)).rejects.toThrow('knowledge_sync_all_refused');

    expect((await store.listKnowledgePages()).map((page) => page.id).sort()).toEqual(['p1', 'p2']);
    expect(logs.join('')).toContain('"event":"knowledge_sync_all_refused"');
  });

  it('rebuilds the index from the table after a run', async () => {
    const { notion, index, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget')];
    notion.texts.set('p1', 'The budget is approved in November.');

    await runKnowledgeTick({ ...options, hour: 3 });

    expect(index.size).toBe(1);
    expect(index.search('budget', 'all').map((hit) => hit.id)).toEqual(['p1']);
  });
});

describe('the published flag of a page', () => {
  it('shows a page published without an edit-time change to members after the next sync, without a re-read', async () => {
    const { notion, index, options, state } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false)];
    notion.texts.set('p1', 'The budget is approved.');
    await runKnowledgeTick({ ...options, hour: 3 });
    expect(index.search('budget', 'all').map((hit) => hit.id)).toEqual(['p1']);
    expect(index.search('budget', 'public')).toEqual([]);

    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true)];
    state.now = NEXT_DAY;
    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(true);

    expect(index.search('budget', 'public').map((hit) => hit.id)).toEqual(['p1']);
    expect(index.page('p1', 'public')?.text).toBe('The budget is approved.');
    expect(notion.reads).toEqual(['p1']);
  });

  it('hides an unpublished page from members after the next sync, without a re-read', async () => {
    const { store, notion, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true)];
    await syncKnowledge(options);

    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false)];
    const counts = await syncKnowledge(options);

    expect(counts).toMatchObject({ unchanged: 1, read: 0, published: 1 });
    expect((await store.listKnowledgePages()).map((page) => [page.id, page.publicUrl])).toEqual([['p1', null]]);
  });

  it('hides an unpublished page even when the re-read of the edited page fails', async () => {
    const { store, notion, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true)];
    notion.texts.set('p1', 'Old text.');
    await syncKnowledge(options);

    notion.pages = [notionPage('p1', '2026-11-05T10:00:00.000Z', 'Budget', false)];
    notion.failReads.add('p1');
    const counts = await syncKnowledge(options);

    expect(counts).toMatchObject({ failed: 1, published: 1 });
    expect((await store.listKnowledgePages()).map((page) => [page.id, page.text, page.publicUrl])).toEqual([['p1', 'Old text.', null]]);
  });

  it('never publishes the old text of an edited page whose re-read fails', async () => {
    const { store, notion, index, options, state } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false)];
    notion.texts.set('p1', 'The private budget draft.');
    await runKnowledgeTick({ ...options, hour: 3 });

    notion.pages = [notionPage('p1', '2026-11-05T10:00:00.000Z', 'Budget', true)];
    notion.failReads.add('p1');
    state.now = NEXT_DAY;
    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(true);

    expect((await store.listKnowledgePages()).map((page) => [page.id, page.text, page.publicUrl])).toEqual([
      ['p1', 'The private budget draft.', null],
    ]);
    expect(index.search('budget', 'public')).toEqual([]);
    expect(index.page('p1', 'public')).toBeNull();
  });

  it('keeps the unpublishing of every listed page when every read is refused, in the table and the index', async () => {
    const { store, notion, index, options, state } = setup();
    notion.pages = [
      notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true),
      notionPage('p2', '2026-11-01T10:00:00.000Z', 'Budget plan', true),
    ];
    notion.texts.set('p1', 'The budget is approved.');
    notion.texts.set('p2', 'The budget plan.');
    await runKnowledgeTick({ ...options, hour: 3 });
    expect(index.search('budget', 'public').map((hit) => hit.id).sort()).toEqual(['p1', 'p2']);

    notion.pages = [
      notionPage('p1', '2026-11-05T10:00:00.000Z', 'Budget', false),
      notionPage('p2', '2026-11-05T10:00:00.000Z', 'Budget plan', true),
    ];
    notion.readErrors.set('p1', new NotionError('gone', 403));
    notion.readErrors.set('p2', new NotionError('gone', 403));
    state.now = NEXT_DAY;
    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(false);

    expect((await store.listKnowledgePages()).map((page) => [page.id, page.publicUrl])).toEqual([
      ['p1', null],
      ['p2', publicLink('p2')],
    ]);
    expect(index.search('budget', 'public').map((hit) => hit.id)).toEqual(['p2']);
    expect(index.page('p1', 'public')).toBeNull();
    expect(index.page('p1', 'all')?.text).toBe('The budget is approved.');
  });

  it('logs a failed unpublishing write and goes on with the rest of the sync', async () => {
    const { store, notion, index, logs, options, state } = setup();
    notion.pages = [
      notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true),
      notionPage('p2', '2026-11-01T10:00:00.000Z', 'Budget plan', true),
    ];
    notion.texts.set('p1', 'The budget is approved.');
    notion.texts.set('p2', 'The budget plan.');
    await runKnowledgeTick({ ...options, hour: 3 });

    const upsert = store.upsertKnowledgePage.bind(store);
    store.upsertKnowledgePage = (page: KnowledgePage) =>
      page.id === 'p1' && page.publicUrl === null ? Promise.reject(new Error('write failed')) : upsert(page);
    notion.pages = [
      notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false),
      notionPage('p2', '2026-11-01T10:00:00.000Z', 'Budget plan', false),
      notionPage('p3', '2026-11-05T10:00:00.000Z', 'Budget news', false),
    ];
    notion.texts.set('p3', 'The budget news.');
    state.now = NEXT_DAY;
    const counts = await syncKnowledge(options);

    expect(counts).toMatchObject({ read: 1, published: 1 });
    expect(counts.failed).toBeGreaterThan(0);
    expect((await store.listKnowledgePages()).map((page) => [page.id, page.publicUrl]).sort()).toEqual([
      ['p1', publicLink('p1')],
      ['p2', null],
      ['p3', null],
    ]);
    expect(index.page('p2', 'public')).toBeNull();
    expect(logs.some((entry) => entry.includes('knowledge_publish_write_failed'))).toBe(true);
    expect(logs.join('')).not.toContain('Budget');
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

  it('keeps the rows and fails the run when the listing is empty and the probe still works', async () => {
    const { store, notion, logs, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];
    await syncKnowledge(options);

    notion.pages = [];
    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(false);
    expect((await store.listKnowledgePages()).map((page) => page.id)).toEqual(['p1']);
    expect(notion.probes).toEqual(['p1']);
    expect(store.jobRuns.get('knowledge:2026-11-08')?.status).toBe('failed');
    expect(logs.join('')).toContain('"event":"knowledge_sync_empty"');
  });

  it('deletes every row and finishes the run when the empty listing comes with a refused probe', async () => {
    const { store, notion, index, options, state } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z'), notionPage('p2', '2026-11-01T10:00:00.000Z')];
    await runKnowledgeTick({ ...options, hour: 3 });
    expect(index.size).toBe(2);

    notion.pages = [];
    notion.probeErrors.set('p1', new NotionError('access gone', 403));
    state.now = NEXT_DAY;
    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(true);

    expect(await store.listKnowledgePages()).toEqual([]);
    expect(index.size).toBe(0);
    expect(store.jobRuns.get('knowledge:2026-11-09')?.status).toBe('finished');
  });

  it('fails the claim when listing fails, so the next tick retries it', async () => {
    const { store, notion, options } = setup();
    notion.listError = new Error('notion down');

    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(false);
    expect(store.jobRuns.get('knowledge:2026-11-08')?.status).toBe('failed');

    notion.listError = null;
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];
    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(true);
    expect(store.jobRuns.get('knowledge:2026-11-08')?.status).toBe('finished');
  });

  it('drops a deleted page from the search index before the run finishes', async () => {
    const { notion, index, options, state } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget'), notionPage('p2', '2026-11-01T10:00:00.000Z', 'Parking')];
    notion.texts.set('p1', 'The budget is approved.');
    notion.texts.set('p2', 'Parking permits are at the desk.');
    await runKnowledgeTick({ ...options, hour: 3 });
    expect(index.search('parking', 'all').map((hit) => hit.id)).toEqual(['p2']);

    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget')];
    state.now = NEXT_DAY;
    expect(await runKnowledgeTick({ ...options, hour: 3 })).toBe(true);

    expect(index.search('parking', 'all')).toEqual([]);
    expect(index.search('budget', 'all').map((hit) => hit.id)).toEqual(['p1']);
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
