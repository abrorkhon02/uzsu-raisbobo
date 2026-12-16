import { Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { createLogger } from '../../src/logger';
import { KNOWLEDGE_SYNC_INTERVAL_MS, knowledgeSlot, runKnowledgeTick, syncKnowledge } from '../../src/notion/sync';
import { NotionError, type NotionPageSummary } from '../../src/notion/types';
import { scheduleEvery } from '../../src/scheduler';
import type { KnowledgePage, KnowledgeWorkspace } from '../../src/store/types';
import { FakeNotion, knowledgePage, notionPage, publicLink } from '../helpers/fakeNotion';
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
  const options = { workspace: 'DE' as const, store, notion, clock: () => state.now, logger, index };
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

    await runKnowledgeTick(options);

    expect(index.size).toBe(1);
    expect(index.search('budget', 'all').map((hit) => hit.id)).toEqual(['p1']);
  });
});

/** Resolves once every promise already settled has run its handlers. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const DAY_THREE = new Date('2026-11-10T02:00:00.000Z');
const LINK_B = 'https://uzsu.notion.site/budget-moved';

/** p1 to p3 published and synced on the first day; members see all three. The clock then moves to the next day. */
async function threePublished() {
  const context = setup();
  const { notion, index, options, state } = context;
  notion.pages = [
    notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true),
    notionPage('p2', '2026-11-01T10:00:00.000Z', 'Budget plan', true),
    notionPage('p3', '2026-11-01T10:00:00.000Z', 'Budget memo', true),
  ];
  notion.texts.set('p1', 'The budget is approved.');
  notion.texts.set('p2', 'The budget plan.');
  notion.texts.set('p3', 'The budget memo.');
  expect(await runKnowledgeTick(options)).toBe(true);
  expect(index.search('budget', 'public').map((hit) => hit.id).sort()).toEqual(['p1', 'p2', 'p3']);
  state.now = NEXT_DAY;
  return context;
}

/** The stored rows as [id, publicUrl], read past any replaced store method. */
async function storedLinks(store: MemoryStore): Promise<[string, string | null][]> {
  return (await MemoryStore.prototype.listKnowledgePages.call(store)).map((page) => [page.id, page.publicUrl]);
}

describe('V1 and V6: nothing is member-visible before the first listing', () => {
  it('shows members no page while no listing was applied, whatever links the table holds, and execs every page', () => {
    const index = new KnowledgeIndex();
    index.load([
      knowledgePage({ id: 'p1', title: 'Budget', text: 'The budget is approved.', publicUrl: publicLink('p1') }),
      knowledgePage({ id: 'p2', title: 'Budget plan', text: 'The budget plan.', publicUrl: publicLink('p2') }),
    ]);

    expect(index.search('budget', 'public')).toEqual([]);
    expect(index.page('p1', 'public')).toBeNull();
    expect(index.search('budget', 'all').map((hit) => hit.id).sort()).toEqual(['p1', 'p2']);
  });

  it('shows members nothing after a restart, also a page whose clearing write failed before it', async () => {
    const { store, notion, index, options } = await threePublished();
    store.upsertKnowledgePage = (page: KnowledgePage) =>
      page.id === 'p1' && page.publicUrl === null ? Promise.reject(new Error('write failed')) : MemoryStore.prototype.upsertKnowledgePage.call(store, page);
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false)];
    expect(await runKnowledgeTick(options)).toBe(false);
    expect(index.page('p1', 'public')).toBeNull();

    const restarted = new KnowledgeIndex();
    restarted.load(await store.listKnowledgePages());

    expect(await storedLinks(store)).toContainEqual(['p1', publicLink('p1')]);
    expect(restarted.search('budget', 'public')).toEqual([]);
    expect(restarted.page('p1', 'public')).toBeNull();
    expect(restarted.page('p1', 'all')?.text).toBe('The budget is approved.');
  });
});

describe('V3: the listing is applied the moment it returns', () => {
  it('hides a page the listing shows unpublished or leaves out while the table read is still pending', async () => {
    const { store, notion, index, options } = await threePublished();
    const read = deferred<KnowledgePage[]>();
    store.listKnowledgePages = () => read.promise;
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false), notionPage('p3', '2026-11-01T10:00:00.000Z', 'Budget memo', true)];

    const run = syncKnowledge(options);
    await flush();

    expect(index.page('p1', 'public')).toBeNull();
    expect(index.page('p2', 'public')).toBeNull();
    expect(index.search('budget', 'public').map((hit) => hit.id)).toEqual(['p3']);
    expect(index.page('p1', 'all')?.text).toBe('The budget is approved.');

    read.resolve(await MemoryStore.prototype.listKnowledgePages.call(store));
    await run;
    expect(await storedLinks(store)).toEqual([
      ['p1', null],
      ['p3', publicLink('p3')],
    ]);
  });

  it('keeps the listing applied when the table read after it fails', async () => {
    const { store, notion, index, options } = await threePublished();
    store.listKnowledgePages = () => Promise.reject(new Error('database down'));
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false), notionPage('p3', '2026-11-01T10:00:00.000Z', 'Budget memo', true)];

    expect(await runKnowledgeTick(options)).toBe(false);

    expect(index.page('p1', 'public')).toBeNull();
    expect(index.page('p2', 'public')).toBeNull();
    expect(index.search('budget', 'public').map((hit) => hit.id)).toEqual(['p3']);
    expect(await storedLinks(store)).toEqual([
      ['p1', publicLink('p1')],
      ['p2', publicLink('p2')],
      ['p3', publicLink('p3')],
    ]);
  });

  it('applies an empty listing whose probe proves access gone before the delete, even when the delete and the reload fail', async () => {
    const { store, notion, index, options } = await threePublished();
    let reads = 0;
    store.listKnowledgePages = () =>
      reads++ === 0 ? MemoryStore.prototype.listKnowledgePages.call(store) : Promise.reject(new Error('database down'));
    store.deleteKnowledgePages = () => Promise.reject(new Error('database down'));
    notion.pages = [];
    notion.probeErrors.set('p1', new NotionError('access gone', 403));

    expect(await runKnowledgeTick(options)).toBe(false);

    expect(reads).toBe(2);
    expect(await storedLinks(store)).toHaveLength(3);
    expect(index.page('p1', 'all')?.text).toBe('The budget is approved.');
    expect(index.search('budget', 'public')).toEqual([]);
    expect(index.page('p1', 'public')).toBeNull();
  });

  it('keeps the previous listing when an empty listing comes with a probe that does not prove access gone', async () => {
    const { notion, index, options } = await threePublished();
    notion.pages = [];

    expect(await runKnowledgeTick(options)).toBe(false);

    expect(notion.probes).toEqual(['p1']);
    expect(index.search('budget', 'public').map((hit) => hit.id).sort()).toEqual(['p1', 'p2', 'p3']);
  });
});

describe('V2 and V4: a page is member-visible only while its stored link equals the listed one', () => {
  it('hides a relinked page until the stored row carries the new link, also through a failed relink write', async () => {
    const { store, notion, index, options, state } = await threePublished();
    const writes = { fail: true };
    store.upsertKnowledgePage = (page: KnowledgePage) =>
      writes.fail && page.publicUrl === LINK_B ? Promise.reject(new Error('write failed')) : MemoryStore.prototype.upsertKnowledgePage.call(store, page);
    notion.pages = [{ ...notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true), publicUrl: LINK_B }];

    expect(await runKnowledgeTick(options)).toBe(false);

    expect(await storedLinks(store)).toEqual([['p1', publicLink('p1')]]);
    expect(index.page('p1', 'public')).toBeNull();
    expect(index.search('budget', 'public')).toEqual([]);
    expect(store.jobRuns.get('knowledge:DE:2026-11-09T02')?.status).toBe('failed');

    writes.fail = false;
    state.now = new Date('2026-11-09T03:00:00.000Z');
    expect(await runKnowledgeTick(options)).toBe(true);

    expect(index.search('budget', 'public').map((hit) => [hit.id, hit.url])).toEqual([['p1', LINK_B]]);
  });

  it('shows a page republished after its row was cleared only once the stored row carries the link again', async () => {
    const { store, notion, index, options, state } = await threePublished();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false)];
    expect(await runKnowledgeTick(options)).toBe(true);
    expect(await storedLinks(store)).toEqual([['p1', null]]);

    const write = deferred<undefined>();
    store.upsertKnowledgePage = (page: KnowledgePage) => write.promise.then(() => MemoryStore.prototype.upsertKnowledgePage.call(store, page));
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true)];
    state.now = DAY_THREE;
    const run = runKnowledgeTick(options);
    await flush();

    expect(index.page('p1', 'public')).toBeNull();

    write.resolve(undefined);
    expect(await run).toBe(true);
    expect(index.page('p1', 'public')?.publicUrl).toBe(publicLink('p1'));
  });

  it('hides a page the listing leaves out from an index a failed reload left stale', async () => {
    const { store, notion, index, options } = await threePublished();
    let reads = 0;
    store.listKnowledgePages = () =>
      reads++ === 0 ? MemoryStore.prototype.listKnowledgePages.call(store) : Promise.reject(new Error('database down'));
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true), notionPage('p3', '2026-11-01T10:00:00.000Z', 'Budget memo', true)];

    expect(await runKnowledgeTick(options)).toBe(false);

    expect(await storedLinks(store)).toEqual([
      ['p1', publicLink('p1')],
      ['p3', publicLink('p3')],
    ]);
    expect(index.page('p2', 'all')?.publicUrl).toBe(publicLink('p2'));
    expect(index.page('p2', 'public')).toBeNull();
    expect(index.search('budget', 'public').map((hit) => hit.id).sort()).toEqual(['p1', 'p3']);
  });

  it('hides every page the listing shows unpublished or leaves out when every read is refused, whatever the table holds', async () => {
    const { store, notion, index, options } = await threePublished();
    notion.pages = [
      notionPage('p1', '2026-11-05T10:00:00.000Z', 'Budget', false),
      notionPage('p2', '2026-11-05T10:00:00.000Z', 'Budget plan', true),
    ];
    notion.readErrors.set('p1', new NotionError('gone', 403));
    notion.readErrors.set('p2', new NotionError('gone', 403));

    expect(await runKnowledgeTick(options)).toBe(false);

    expect(await storedLinks(store)).toEqual([
      ['p1', publicLink('p1')],
      ['p2', publicLink('p2')],
      ['p3', publicLink('p3')],
    ]);
    // The refused pages (p1, p2) are forgotten before the run throws; p3 is left out of the listing.
    expect(index.search('budget', 'public').map((hit) => hit.id)).toEqual([]);
    expect(index.page('p1', 'public')).toBeNull();
    expect(index.page('p2', 'public')).toBeNull();
    expect(index.page('p3', 'public')).toBeNull();
    expect(index.page('p1', 'all')?.text).toBe('The budget is approved.');
    expect(index.page('p3', 'all')?.text).toBe('The budget memo.');
  });

  it('fails the run and keeps the claim open when the write of an edited, relinked page fails after its read', async () => {
    const { store, notion, index, logs, options, state } = await threePublished();
    const writes = { fail: true };
    store.upsertKnowledgePage = (page: KnowledgePage) =>
      writes.fail && page.id === 'p1' ? Promise.reject(new Error('write failed')) : MemoryStore.prototype.upsertKnowledgePage.call(store, page);
    notion.pages = [
      { ...notionPage('p1', '2026-11-05T10:00:00.000Z', 'Budget', true), publicUrl: LINK_B },
      notionPage('p2', '2026-11-01T10:00:00.000Z', 'Budget plan', true),
      notionPage('p3', '2026-11-01T10:00:00.000Z', 'Budget memo', true),
    ];
    notion.texts.set('p1', 'The budget is revised.');
    logs.length = 0;

    await expect(syncKnowledge(options)).rejects.toThrow('knowledge_sync_page_write_failed');
    const synced = logs.filter((entry) => entry.includes('"event":"knowledge_sync"'));
    expect(synced).toHaveLength(1);
    expect(JSON.parse(synced[0]!)).toMatchObject({ listed: 3, read: 0, unchanged: 2, failed: 1, deleted: 0 });
    expect(logs.filter((entry) => entry.includes('knowledge_page_write_failed'))).toHaveLength(1);

    expect(await runKnowledgeTick(options)).toBe(false);

    expect(store.jobRuns.get('knowledge:DE:2026-11-09T02')?.status).toBe('failed');
    expect((await MemoryStore.prototype.listKnowledgePages.call(store)).find((page) => page.id === 'p1')).toMatchObject({
      text: 'The budget is approved.',
      publicUrl: publicLink('p1'),
    });
    expect(index.page('p1', 'public')).toBeNull();
    expect(index.search('budget', 'public').map((hit) => hit.id).sort()).toEqual(['p2', 'p3']);

    writes.fail = false;
    state.now = new Date('2026-11-09T02:30:00.000Z');
    expect(await runKnowledgeTick(options)).toBe(true);

    expect(store.jobRuns.get('knowledge:DE:2026-11-09T02')?.status).toBe('finished');
    expect(index.page('p1', 'public')).toMatchObject({ text: 'The budget is revised.', publicUrl: LINK_B });
  });

  it('never publishes the old text of an edited page whose re-read fails', async () => {
    const { store, notion, index, options, state } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false)];
    notion.texts.set('p1', 'The private budget draft.');
    await runKnowledgeTick(options);

    notion.pages = [notionPage('p1', '2026-11-05T10:00:00.000Z', 'Budget', true)];
    notion.failReads.add('p1');
    state.now = NEXT_DAY;
    expect(await runKnowledgeTick(options)).toBe(true);

    expect((await store.listKnowledgePages()).map((page) => [page.id, page.text, page.publicUrl])).toEqual([
      ['p1', 'The private budget draft.', null],
    ]);
    expect(index.search('budget', 'public')).toEqual([]);
    expect(index.page('p1', 'public')).toBeNull();
  });
});

describe('V5: the stored links converge on the listing', () => {
  it('shows a page published without an edit-time change to members after the next sync, without a re-read', async () => {
    const { notion, index, options, state } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false)];
    notion.texts.set('p1', 'The budget is approved.');
    await runKnowledgeTick(options);
    expect(index.search('budget', 'all').map((hit) => hit.id)).toEqual(['p1']);
    expect(index.search('budget', 'public')).toEqual([]);

    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true)];
    state.now = NEXT_DAY;
    expect(await runKnowledgeTick(options)).toBe(true);

    expect(index.search('budget', 'public').map((hit) => hit.id)).toEqual(['p1']);
    expect(index.page('p1', 'public')?.text).toBe('The budget is approved.');
    expect(notion.reads).toEqual(['p1']);
  });

  it('clears the link of an unpublished page without a re-read', async () => {
    const { store, notion, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true)];
    await syncKnowledge(options);

    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false)];
    const counts = await syncKnowledge(options);

    expect(counts).toMatchObject({ unchanged: 1, read: 0, published: 1 });
    expect(await storedLinks(store)).toEqual([['p1', null]]);
  });

  it('clears the link of an unpublished page whose re-read fails, keeping its old text', async () => {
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

  it('fails the run when the clearing write of an unpublished page whose re-read failed fails, and keeps the page hidden', async () => {
    const { store, notion, index, options } = await threePublished();
    store.upsertKnowledgePage = (page: KnowledgePage) =>
      page.publicUrl === null ? Promise.reject(new Error('write failed')) : MemoryStore.prototype.upsertKnowledgePage.call(store, page);
    notion.pages = [
      notionPage('p1', '2026-11-05T10:00:00.000Z', 'Budget', false),
      notionPage('p2', '2026-11-05T10:00:00.000Z', 'Budget plan', true),
      notionPage('p3', '2026-11-01T10:00:00.000Z', 'Budget memo', true),
    ];
    notion.failReads.add('p1');

    expect(await runKnowledgeTick(options)).toBe(false);

    expect(await storedLinks(store)).toEqual([
      ['p1', publicLink('p1')],
      ['p2', publicLink('p2')],
      ['p3', publicLink('p3')],
    ]);
    expect(index.page('p1', 'public')).toBeNull();
    expect(index.search('budget', 'public').map((hit) => hit.id).sort()).toEqual(['p2', 'p3']);
  });

  it('logs a failed clearing write once, goes on with the rest of the sync, then fails the run', async () => {
    const { store, notion, index, logs, options } = await threePublished();
    store.upsertKnowledgePage = (page: KnowledgePage) =>
      page.id === 'p1' && page.publicUrl === null ? Promise.reject(new Error('write failed')) : MemoryStore.prototype.upsertKnowledgePage.call(store, page);
    notion.pages = [
      notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false),
      notionPage('p2', '2026-11-01T10:00:00.000Z', 'Budget plan', false),
      notionPage('p4', '2026-11-05T10:00:00.000Z', 'Budget news', false),
    ];
    notion.texts.set('p4', 'The budget news.');
    logs.length = 0;

    await expect(syncKnowledge(options)).rejects.toThrow('knowledge_sync_link_write_failed');

    const synced = logs.filter((entry) => entry.includes('"event":"knowledge_sync"'));
    expect(synced).toHaveLength(1);
    expect(JSON.parse(synced[0]!)).toMatchObject({ listed: 3, read: 1, unchanged: 2, published: 1, deleted: 1, failed: 1 });
    expect(await storedLinks(store)).toEqual([
      ['p1', publicLink('p1')],
      ['p2', null],
      ['p4', null],
    ]);
    expect(index.page('p1', 'public')).toBeNull();
    expect(index.page('p2', 'public')).toBeNull();
    expect(logs.filter((entry) => entry.includes('knowledge_publish_write_failed'))).toHaveLength(1);
    expect(logs.join('')).not.toContain('Budget');
  });

  it("keeps a page whose clearing write failed hidden through the reload, retries the claim, and shows it again once a listing shows it published", async () => {
    const { store, notion, index, options, state } = await threePublished();
    const writes = { fail: true };
    store.upsertKnowledgePage = (page: KnowledgePage) =>
      writes.fail && page.id === 'p1' && page.publicUrl === null ? Promise.reject(new Error('write failed')) : MemoryStore.prototype.upsertKnowledgePage.call(store, page);
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false)];
    expect(await runKnowledgeTick(options)).toBe(false);
    expect(store.jobRuns.get('knowledge:DE:2026-11-09T02')?.status).toBe('failed');
    expect(await storedLinks(store)).toEqual([['p1', publicLink('p1')]]);

    index.load(await store.listKnowledgePages());
    expect(index.page('p1', 'public')).toBeNull();
    expect(index.page('p1', 'all')?.text).toBe('The budget is approved.');

    writes.fail = false;
    state.now = new Date('2026-11-09T02:30:00.000Z');
    expect(await runKnowledgeTick(options)).toBe(true);
    expect(store.jobRuns.get('knowledge:DE:2026-11-09T02')?.status).toBe('finished');
    expect(await storedLinks(store)).toEqual([['p1', null]]);
    expect(index.page('p1', 'public')).toBeNull();

    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true)];
    state.now = DAY_THREE;
    expect(await runKnowledgeTick(options)).toBe(true);
    expect(index.search('budget', 'public').map((hit) => hit.id)).toEqual(['p1']);
  });

  it('deletes the row of a page the listing leaves out or Notion refuses without clearing its link first', async () => {
    const { store, notion, options } = await threePublished();
    const written: [string, string | null][] = [];
    store.upsertKnowledgePage = (page: KnowledgePage) => {
      written.push([page.id, page.publicUrl]);
      return MemoryStore.prototype.upsertKnowledgePage.call(store, page);
    };
    notion.pages = [
      notionPage('p1', '2026-11-05T10:00:00.000Z', 'Budget', true),
      notionPage('p3', '2026-11-05T10:00:00.000Z', 'Budget memo', false),
    ];
    notion.readErrors.set('p3', new NotionError('gone', 404));

    expect(await runKnowledgeTick(options)).toBe(true);

    expect(written).toEqual([['p1', publicLink('p1')]]);
    expect(await storedLinks(store)).toEqual([['p1', publicLink('p1')]]);
  });

  it('reloads the index from the table after a failed run, so a page deleted in it is gone', async () => {
    const { store, notion, index, options, state } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true), notionPage('p2', '2026-11-01T10:00:00.000Z', 'Parking')];
    notion.texts.set('p1', 'The budget is approved.');
    notion.texts.set('p2', 'Parking permits are at the desk.');
    await runKnowledgeTick(options);
    expect(index.search('parking', 'all').map((hit) => hit.id)).toEqual(['p2']);

    store.upsertKnowledgePage = (page: KnowledgePage) =>
      page.id === 'p1' && page.publicUrl === null ? Promise.reject(new Error('write failed')) : MemoryStore.prototype.upsertKnowledgePage.call(store, page);
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false)];
    state.now = NEXT_DAY;
    expect(await runKnowledgeTick(options)).toBe(false);

    expect((await store.listKnowledgePages()).map((page) => page.id)).toEqual(['p1']);
    expect(index.search('parking', 'all')).toEqual([]);
    expect(index.page('p2', 'all')).toBeNull();
  });
});

describe('the two-hourly knowledge sync job', () => {
  it('has no hour gate: a filled table with a listing applied syncs in whatever slot it is', async () => {
    const { store, notion, state, options } = setup(new Date('2026-11-08T21:30:00.000Z'));
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];
    await syncKnowledge(options);
    options.index.applyListing('DE', notion.pages);

    expect(await runKnowledgeTick(options)).toBe(true);
    expect(store.jobRuns.get('knowledge:DE:2026-11-08T22')?.status).toBe('finished');

    state.now = new Date('2026-11-08T23:30:00.000Z');
    expect(await runKnowledgeTick(options)).toBe(true);
    expect(store.jobRuns.get('knowledge:DE:2026-11-09T00')?.status).toBe('finished');
  });

  it('claims one run per Berlin two-hour slot', async () => {
    const { store, state, notion, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];
    const listings = countListings(notion);

    expect(await runKnowledgeTick(options)).toBe(true);
    expect(store.jobRuns.get('knowledge:DE:2026-11-08T02')?.status).toBe('finished');
    const afterFirst = listings.count;

    state.now = new Date('2026-11-08T02:00:30.000Z');
    expect(await runKnowledgeTick(options)).toBe(false);
    state.now = new Date('2026-11-08T02:59:00.000Z');
    expect(await runKnowledgeTick(options)).toBe(false);
    expect(listings.count).toBe(afterFirst);

    state.now = new Date('2026-11-08T03:00:00.000Z');
    expect(await runKnowledgeTick(options)).toBe(true);
    expect(store.jobRuns.get('knowledge:DE:2026-11-08T04')?.status).toBe('finished');
    state.now = new Date('2026-11-08T03:10:00.000Z');
    expect(await runKnowledgeTick(options)).toBe(false);
  });

  it('names the slot by the even Berlin hour, in winter and summer time', () => {
    expect(knowledgeSlot(new Date('2026-12-16T11:59:00.000Z'))).toBe('2026-12-16T12');
    expect(knowledgeSlot(new Date('2026-12-16T12:00:00.000Z'))).toBe('2026-12-16T12');
    expect(knowledgeSlot(new Date('2026-12-16T13:00:00.000Z'))).toBe('2026-12-16T14');
    expect(knowledgeSlot(new Date('2026-12-16T22:59:00.000Z'))).toBe('2026-12-16T22');
    expect(knowledgeSlot(new Date('2026-12-16T23:00:00.000Z'))).toBe('2026-12-17T00');
    expect(knowledgeSlot(new Date('2026-07-01T09:59:00.000Z'))).toBe('2026-07-01T10');
  });

  it('keeps the rows and fails the run when the listing is empty and the probe still works', async () => {
    const { store, notion, logs, options } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];
    await syncKnowledge(options);

    notion.pages = [];
    expect(await runKnowledgeTick(options)).toBe(false);
    expect((await store.listKnowledgePages()).map((page) => page.id)).toEqual(['p1']);
    expect(notion.probes).toEqual(['p1']);
    expect(store.jobRuns.get('knowledge:DE:2026-11-08T02')?.status).toBe('failed');
    expect(logs.join('')).toContain('"event":"knowledge_sync_empty"');
  });

  it('deletes every row and finishes the run when the empty listing comes with a refused probe', async () => {
    const { store, notion, index, options, state } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z'), notionPage('p2', '2026-11-01T10:00:00.000Z')];
    await runKnowledgeTick(options);
    expect(index.size).toBe(2);

    notion.pages = [];
    notion.probeErrors.set('p1', new NotionError('access gone', 403));
    state.now = NEXT_DAY;
    expect(await runKnowledgeTick(options)).toBe(true);

    expect(await store.listKnowledgePages()).toEqual([]);
    expect(index.size).toBe(0);
    expect(store.jobRuns.get('knowledge:DE:2026-11-09T02')?.status).toBe('finished');
  });

  it('fails the claim when listing fails, so the next tick retries it', async () => {
    const { store, notion, options } = setup();
    notion.listError = new Error('notion down');

    expect(await runKnowledgeTick(options)).toBe(false);
    expect(store.jobRuns.get('knowledge:DE:2026-11-08T02')?.status).toBe('failed');

    notion.listError = null;
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z')];
    expect(await runKnowledgeTick(options)).toBe(true);
    expect(store.jobRuns.get('knowledge:DE:2026-11-08T02')?.status).toBe('finished');
  });

  it('drops a deleted page from the search index before the run finishes', async () => {
    const { notion, index, options, state } = setup();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget'), notionPage('p2', '2026-11-01T10:00:00.000Z', 'Parking')];
    notion.texts.set('p1', 'The budget is approved.');
    notion.texts.set('p2', 'Parking permits are at the desk.');
    await runKnowledgeTick(options);
    expect(index.search('parking', 'all').map((hit) => hit.id)).toEqual(['p2']);

    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget')];
    state.now = NEXT_DAY;
    expect(await runKnowledgeTick(options)).toBe(true);

    expect(index.search('parking', 'all')).toEqual([]);
    expect(index.search('budget', 'all').map((hit) => hit.id)).toEqual(['p1']);
  });
});

/** The process after a restart inside a slot whose run already finished: three stored published pages, a fresh index loaded from the table, and every store write recorded. */
async function restartedOverThree() {
  const context = await threePublished();
  const { store } = context;
  const writes: string[] = [];
  store.upsertKnowledgePage = (page: KnowledgePage) => {
    writes.push(`upsert ${page.id}`);
    return MemoryStore.prototype.upsertKnowledgePage.call(store, page);
  };
  store.deleteKnowledgePages = (workspace: KnowledgeWorkspace, ids: readonly string[]) => {
    writes.push(`delete ${ids.join(',')}`);
    return MemoryStore.prototype.deleteKnowledgePages.call(store, workspace, ids);
  };
  const slotKey = 'knowledge:DE:2026-11-09T02';
  await store.claimJobRun(slotKey, NEXT_DAY);
  await store.finishJobRun(slotKey, NEXT_DAY);
  const restarted = new KnowledgeIndex();
  restarted.load(await store.listKnowledgePages());
  return { ...context, writes, restarted, startup: { ...context.options, index: restarted } };
}

/** Counts the Notion listings from here on; each call still reaches the fake. */
function countListings(notion: FakeNotion): { count: number } {
  const counter = { count: 0 };
  const listPages = notion.listPages.bind(notion);
  notion.listPages = () => {
    counter.count += 1;
    return listPages();
  };
  return counter;
}

describe('the first ticks after a restart, while no listing is applied', () => {
  it('syncs an empty pages table on the first tick under the slot\'s claim, then lists nothing more', async () => {
    const { store, notion, index, options, state } = setup(BEFORE_HOUR);
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true)];
    notion.texts.set('p1', 'The budget is approved.');

    expect(await runKnowledgeTick(options)).toBe(true);

    expect(notion.reads).toEqual(['p1']);
    expect(store.jobRuns.get('knowledge:DE:2026-11-08T02')?.status).toBe('finished');
    expect(index.search('budget', 'public').map((hit) => hit.id)).toEqual(['p1']);

    const listings = countListings(notion);
    notion.reads.length = 0;
    state.now = new Date('2026-11-08T01:10:00.000Z');
    expect(await runKnowledgeTick(options)).toBe(false);
    expect(listings.count).toBe(0);
    expect(notion.reads).toEqual([]);
  });

  it('retries a failed empty-table sync on the next tick of the same slot', async () => {
    const { store, notion, index, options } = setup(BEFORE_HOUR);
    notion.listError = new Error('notion down');

    expect(await runKnowledgeTick(options)).toBe(false);
    expect(store.jobRuns.get('knowledge:DE:2026-11-08T02')?.status).toBe('failed');
    expect(index.hasListing('DE')).toBe(false);

    notion.listError = null;
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true)];
    expect(await runKnowledgeTick(options)).toBe(true);
    expect(store.jobRuns.get('knowledge:DE:2026-11-08T02')?.status).toBe('finished');
    expect(index.search('budget', 'public').map((hit) => hit.id)).toEqual(['p1']);
  });

  it('makes the published pages of a filled table member-visible with one listing inside an already finished slot, with no page read or write', async () => {
    const { store, notion, logs, writes, restarted, startup } = await restartedOverThree();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true), notionPage('p2', '2026-11-01T10:00:00.000Z', 'Budget plan', false)];
    notion.reads.length = 0;
    expect(restarted.search('budget', 'public')).toEqual([]);

    expect(await runKnowledgeTick(startup)).toBe(false);

    expect(restarted.search('budget', 'public').map((hit) => hit.id)).toEqual(['p1']);
    expect(restarted.page('p2', 'public')).toBeNull();
    expect(restarted.page('p3', 'public')).toBeNull();
    expect(restarted.search('budget', 'all')).toHaveLength(3);
    expect(notion.reads).toEqual([]);
    expect(notion.probes).toEqual([]);
    expect(writes).toEqual([]);
    expect(store.jobRuns.get('knowledge:DE:2026-11-09T02')?.status).toBe('finished');
    expect(logs.join('')).toContain('"event":"knowledge_startup_listing","workspace":"DE","listed":2,"applied":true');
  });

  it('lists nothing on a tick once a listing is applied', async () => {
    const { notion, restarted, startup } = await restartedOverThree();
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true)];
    expect(await runKnowledgeTick(startup)).toBe(false);
    const listings = countListings(notion);

    expect(await runKnowledgeTick(startup)).toBe(false);

    expect(listings.count).toBe(0);
    expect(restarted.search('budget', 'public').map((hit) => hit.id)).toEqual(['p1']);
  });

  it('ignores an empty listing over a filled table, probing and writing nothing, and applies the next tick\'s listing once it is not empty', async () => {
    const { notion, logs, writes, restarted, startup } = await restartedOverThree();
    notion.pages = [];

    expect(await runKnowledgeTick(startup)).toBe(false);
    expect(restarted.hasListing('DE')).toBe(false);
    expect(restarted.search('budget', 'public')).toEqual([]);
    expect(restarted.search('budget', 'all')).toHaveLength(3);
    expect(notion.probes).toEqual([]);
    expect(writes).toEqual([]);
    expect(logs.join('')).toContain('"event":"knowledge_startup_listing","workspace":"DE","listed":0,"applied":false');

    notion.pages = [notionPage('p3', '2026-11-01T10:00:00.000Z', 'Budget memo', true)];
    expect(await runKnowledgeTick(startup)).toBe(false);

    expect(restarted.search('budget', 'public').map((hit) => hit.id)).toEqual(['p3']);
  });

  it('logs a failed listing and leaves nothing member-visible, execs unaffected', async () => {
    const { store, notion, logs, writes, restarted, startup } = await restartedOverThree();
    notion.listError = new Error('notion down');

    expect(await runKnowledgeTick(startup)).toBe(false);

    expect(logs.join('')).toContain('knowledge_startup_listing_failed');
    expect(restarted.hasListing('DE')).toBe(false);
    expect(restarted.search('budget', 'public')).toEqual([]);
    expect(restarted.search('budget', 'all')).toHaveLength(3);
    expect(writes).toEqual([]);
    expect(store.jobRuns.get('knowledge:DE:2026-11-09T02')?.status).toBe('finished');
  });

  it('logs a failed table read and goes on as over a filled table: one listing, no second run in the finished slot', async () => {
    const { store, notion, logs, writes, restarted, startup } = await restartedOverThree();
    store.listKnowledgePages = () => Promise.reject(new Error('database down'));
    notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true)];
    notion.reads.length = 0;

    expect(await runKnowledgeTick(startup)).toBe(false);

    expect(logs.join('')).toContain('knowledge_startup_failed');
    expect(restarted.search('budget', 'public').map((hit) => hit.id)).toEqual(['p1']);
    expect(notion.reads).toEqual([]);
    expect(writes).toEqual([]);
    expect(store.jobRuns.get('knowledge:DE:2026-11-09T02')?.status).toBe('finished');
  });
});

describe('one knowledge tick at a time', () => {
  it('starts no second listing while the first tick\'s listing is in flight, so the sync\'s newer listing is applied after the stale one', async () => {
    const { store, notion, restarted, startup } = await restartedOverThree();
    store.jobRuns.delete('knowledge:DE:2026-11-09T02');
    const first = deferred<NotionPageSummary[]>();
    let listings = 0;
    const listPages = notion.listPages.bind(notion);
    notion.listPages = () => (listings++ === 0 ? first.promise : listPages());
    vi.useFakeTimers();
    try {
      const stop = scheduleEvery(startup.logger, 'knowledge_sync', KNOWLEDGE_SYNC_INTERVAL_MS, () => runKnowledgeTick(startup), {
        runNow: true,
      });

      await vi.advanceTimersByTimeAsync(3 * KNOWLEDGE_SYNC_INTERVAL_MS);
      expect(listings).toBe(1);

      notion.pages = [notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', false), notionPage('p3', '2026-11-01T10:00:00.000Z', 'Budget memo', true)];
      first.resolve([notionPage('p1', '2026-11-01T10:00:00.000Z', 'Budget', true), notionPage('p2', '2026-11-01T10:00:00.000Z', 'Budget plan', true)]);
      await vi.advanceTimersByTimeAsync(2 * KNOWLEDGE_SYNC_INTERVAL_MS);
      stop();

      expect(listings).toBe(2);
      expect(restarted.search('budget', 'public').map((hit) => hit.id)).toEqual(['p3']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a page the sync deletes is forgotten at once', () => {
  it('hides a refused page whose row is deleted from an index a failed reload left stale', async () => {
    const { store, notion, index, options } = await threePublished();
    let reads = 0;
    store.listKnowledgePages = () =>
      reads++ === 0 ? MemoryStore.prototype.listKnowledgePages.call(store) : Promise.reject(new Error('database down'));
    notion.pages = [
      notionPage('p1', '2026-11-05T10:00:00.000Z', 'Budget', true),
      notionPage('p2', '2026-11-01T10:00:00.000Z', 'Budget plan', true),
      notionPage('p3', '2026-11-05T10:00:00.000Z', 'Budget memo', true),
    ];
    notion.readErrors.set('p3', new NotionError('gone', 404));

    expect(await runKnowledgeTick(options)).toBe(false);

    expect(await storedLinks(store)).toEqual([
      ['p1', publicLink('p1')],
      ['p2', publicLink('p2')],
    ]);
    expect(index.page('p3', 'all')?.publicUrl).toBe(publicLink('p3'));
    expect(index.page('p3', 'public')).toBeNull();
    expect(index.search('budget', 'public').map((hit) => hit.id).sort()).toEqual(['p1', 'p2']);
  });

  it('hides a refused page whose delete fails, through the reload of its kept row', async () => {
    const { store, notion, index, options } = await threePublished();
    store.deleteKnowledgePages = () => Promise.reject(new Error('database down'));
    notion.pages = [
      notionPage('p1', '2026-11-05T10:00:00.000Z', 'Budget', true),
      notionPage('p2', '2026-11-01T10:00:00.000Z', 'Budget plan', true),
      notionPage('p3', '2026-11-05T10:00:00.000Z', 'Budget memo', true),
    ];
    notion.readErrors.set('p3', new NotionError('gone', 403));

    expect(await runKnowledgeTick(options)).toBe(false);

    expect(await storedLinks(store)).toHaveLength(3);
    expect(index.page('p3', 'all')?.publicUrl).toBe(publicLink('p3'));
    expect(index.page('p3', 'public')).toBeNull();
    expect(index.search('budget', 'public').map((hit) => hit.id).sort()).toEqual(['p1', 'p2']);
  });
});

describe('a failed delete after a failed page write', () => {
  it.each([
    ['a page Notion refuses', '403'],
    ['a page the listing leaves out', 'left out'],
  ])('fails the run with the page write when the delete of %s also fails, and logs the delete error', async (_label, kind) => {
    const { store, notion, logs, options } = await threePublished();
    store.upsertKnowledgePage = (page: KnowledgePage) =>
      page.id === 'p1' ? Promise.reject(new Error('write failed')) : MemoryStore.prototype.upsertKnowledgePage.call(store, page);
    store.deleteKnowledgePages = () => Promise.reject(new Error('database down'));
    notion.pages = [notionPage('p1', '2026-11-05T10:00:00.000Z', 'Budget', true), notionPage('p2', '2026-11-01T10:00:00.000Z', 'Budget plan', true)];
    if (kind === '403') {
      notion.pages.push(notionPage('p3', '2026-11-05T10:00:00.000Z', 'Budget memo', true));
      notion.readErrors.set('p3', new NotionError('gone', 403));
    }

    await expect(syncKnowledge(options)).rejects.toThrow('knowledge_sync_page_write_failed');

    const line = logs.join('');
    expect(line).toContain('knowledge_page_write_failed');
    expect(line).toContain('knowledge_sync_delete_failed');
  });
});
