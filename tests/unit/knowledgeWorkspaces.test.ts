import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { createLogger } from '../../src/logger';
import { knowledgeJobKey, runKnowledgeTicks, syncKnowledge, type KnowledgeSource } from '../../src/notion/sync';
import { NotionError } from '../../src/notion/types';
import { FakeNotion, knowledgePage, notionPage, publicLink } from '../helpers/fakeNotion';
import { MemoryStore } from '../helpers/memoryStore';

const AT_HOUR = new Date('2026-11-08T02:00:00.000Z');
const EDITED = '2026-11-01T10:00:00.000Z';

function setup() {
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
  const de = new FakeNotion();
  const uk = new FakeNotion();
  const index = new KnowledgeIndex(['DE', 'UK']);
  const common = { store, clock: () => AT_HOUR, logger, index };
  const sources: KnowledgeSource[] = [
    { workspace: 'DE', notion: de },
    { workspace: 'UK', notion: uk },
  ];
  return { store, de, uk, index, logs, common, sources };
}

/** Two pages per workspace, synced through the real tick. */
async function synced() {
  const context = setup();
  context.de.pages = [notionPage('de1', EDITED, 'Hall booking', true), notionPage('de2', EDITED, 'Budget Germany')];
  context.uk.pages = [notionPage('uk1', EDITED, 'Visa guide', true), notionPage('uk2', EDITED, 'Budget UK')];
  for (const id of ['de1', 'de2', 'uk1', 'uk2']) (id.startsWith('de') ? context.de : context.uk).texts.set(id, `text of ${id} budget`);
  expect(await runKnowledgeTicks({ ...context.common, hour: 3 }, context.sources)).toBe(true);
  return context;
}

const ids = async (store: MemoryStore, workspace: 'DE' | 'UK'): Promise<string[]> =>
  (await store.listKnowledgePages()).filter((page) => page.workspace === workspace).map((page) => page.id).sort();

describe('two workspaces, one tick', () => {
  it('syncs each workspace under its own claim key and labels the rows', async () => {
    const { store } = await synced();
    expect(await ids(store, 'DE')).toEqual(['de1', 'de2']);
    expect(await ids(store, 'UK')).toEqual(['uk1', 'uk2']);
    expect(store.jobRuns.get(knowledgeJobKey('2026-11-08', 'DE'))?.status).toBe('finished');
    expect(store.jobRuns.get(knowledgeJobKey('2026-11-08', 'UK'))?.status).toBe('finished');
    expect(knowledgeJobKey('2026-11-08', 'UK')).toBe('knowledge:UK:2026-11-08');
  });

  it('leaves the other workspace untouched when a DE listing no longer contains a page', async () => {
    const { store, de, index, common } = await synced();
    de.pages = [notionPage('de1', EDITED, 'Hall booking', true)];

    await syncKnowledge({ ...common, workspace: 'DE', notion: de });

    expect(await ids(store, 'DE')).toEqual(['de1']);
    expect(await ids(store, 'UK')).toEqual(['uk1', 'uk2']);
    index.load(await store.listKnowledgePages());
    expect(index.search('budget', 'all').map((hit) => hit.id).sort()).toEqual(['de1', 'uk1', 'uk2']);
  });

  it('removes only the UK row when one UK page answers 403', async () => {
    const { store, uk, de, common } = await synced();
    uk.pages = [notionPage('uk1', '2026-11-05T10:00:00.000Z', 'Visa guide', true), notionPage('uk2', '2026-11-05T10:00:00.000Z', 'Budget UK')];
    uk.readErrors.set('uk2', new NotionError('forbidden', 403));

    await syncKnowledge({ ...common, workspace: 'UK', notion: uk });

    expect(await ids(store, 'UK')).toEqual(['uk1']);
    expect(await ids(store, 'DE')).toEqual(['de1', 'de2']);
    expect(de.reads.length).toBe(2);
  });

  it('never deletes or overwrites a row of the other workspace, even for an equal id', async () => {
    const { store, uk, common } = await synced();
    uk.pages = [notionPage('uk1', EDITED, 'Visa guide', true)];
    await syncKnowledge({ ...common, workspace: 'UK', notion: uk });
    // A UK deletion naming a DE id removes nothing.
    await store.deleteKnowledgePages('UK', ['de1']);
    expect(await ids(store, 'DE')).toEqual(['de1', 'de2']);
  });

  it('leaves a DE row and its workspace unchanged when a UK sync lists the same id', async () => {
    const { store, uk, logs, common } = await synced();
    const before = (await store.listKnowledgePages()).find((page) => page.id === 'de1');
    uk.pages = [notionPage('de1', '2026-11-05T10:00:00.000Z', 'Hijacked title', true), notionPage('uk1', EDITED, 'Visa guide', true)];
    uk.texts.set('de1', 'uk text for a de id');

    await syncKnowledge({ ...common, workspace: 'UK', notion: uk }).catch(() => undefined);

    expect((await store.listKnowledgePages()).find((page) => page.id === 'de1')).toEqual(before);
    expect(await ids(store, 'UK')).toEqual(['uk1']);
    const log = logs.join('');
    expect(log).toContain('"event":"knowledge_sync_workspace_conflict"');
    expect(log).not.toContain('Hijacked title');
  });

  it('fails the run on a cross-workspace page, so the claim is retried', async () => {
    const { uk, common, logs } = await synced();
    uk.pages = [notionPage('de1', '2026-11-05T10:00:00.000Z', 'Hijacked title'), notionPage('uk1', EDITED, 'Visa guide', true)];
    await expect(syncKnowledge({ ...common, workspace: 'UK', notion: uk })).rejects.toThrow('knowledge_sync_page_write_failed');
    expect(logs.join('')).toContain('"failed":1');
  });

  it('keeps the DE results when the UK listing fails, and retries only UK later', async () => {
    const context = setup();
    context.de.pages = [notionPage('de1', EDITED, 'Hall booking', true)];
    context.de.texts.set('de1', 'hall text');
    context.uk.listError = new NotionError('unavailable', 503);

    await runKnowledgeTicks({ ...context.common, hour: 3 }, context.sources);

    expect(await ids(context.store, 'DE')).toEqual(['de1']);
    expect(context.store.jobRuns.get('knowledge:DE:2026-11-08')?.status).toBe('finished');
    expect(context.store.jobRuns.get('knowledge:UK:2026-11-08')?.status).toBe('failed');
    expect(context.logs.join('')).toContain('knowledge_sync_failed');

    context.uk.listError = null;
    context.uk.pages = [notionPage('uk1', EDITED, 'Visa guide', true)];
    context.uk.texts.set('uk1', 'visa text');
    const deReads = context.de.reads.length;
    expect(await runKnowledgeTicks({ ...context.common, hour: 3 }, context.sources)).toBe(true);
    expect(context.de.reads.length).toBe(deReads);
    expect(await ids(context.store, 'UK')).toEqual(['uk1']);
  });

  it('keeps the DE listing in the index while a UK listing is empty and proven revoked', async () => {
    const { store, uk, index, common } = await synced();
    uk.pages = [];
    uk.probeErrors.set('uk1', new NotionError('gone', 404));

    await syncKnowledge({ ...common, workspace: 'UK', notion: uk });

    expect(await ids(store, 'UK')).toEqual([]);
    expect(await ids(store, 'DE')).toEqual(['de1', 'de2']);
    index.load(await store.listKnowledgePages());
    expect(index.search('hall', 'public').map((hit) => hit.id)).toEqual(['de1']);
  });
});

describe('the index with a removed workspace', () => {
  it('does not index stored rows of a workspace that is no longer configured', () => {
    const index = new KnowledgeIndex(['DE']);
    index.load([
      knowledgePage({ id: 'de1', workspace: 'DE', title: 'Hall', text: 'hall budget' }),
      knowledgePage({ id: 'uk1', workspace: 'UK', title: 'Hall', text: 'hall budget' }),
    ]);
    expect(index.search('hall', 'all').map((hit) => hit.id)).toEqual(['de1']);
    expect(index.page('uk1', 'all')).toBeNull();
    expect(index.size).toBe(1);
  });
});

describe('every page read refused', () => {
  it('keeps the rows but hides the refused pages from members', async () => {
    const { store, de, index, common } = await synced();
    de.pages = [notionPage('de1', '2026-11-05T10:00:00.000Z', 'Hall booking', true)];
    de.readErrors.set('de1', new NotionError('gone', 403));
    expect(index.memberVisibleId('de1')).toBe(true);

    await expect(syncKnowledge({ ...common, workspace: 'DE', notion: de })).rejects.toThrow('knowledge_sync_all_refused');

    expect(await ids(store, 'DE')).toEqual(['de1', 'de2']);
    expect(index.memberVisibleId('de1')).toBe(false);
  });
});

describe('the index over both workspaces', () => {
  const pages = [
    knowledgePage({ id: 'de-open', workspace: 'DE', title: 'Hall booking', text: 'Book the hall.', publicUrl: publicLink('de-open') }),
    knowledgePage({ id: 'de-closed', workspace: 'DE', title: 'Hall budget', text: 'Hall budget internal.' }),
    knowledgePage({ id: 'uk-open', workspace: 'UK', title: 'Hall visit', text: 'Visit the hall in London.', publicUrl: publicLink('uk-open') }),
    knowledgePage({ id: 'uk-closed', workspace: 'UK', title: 'Hall rota', text: 'Hall rota internal.' }),
  ];

  function built(): KnowledgeIndex {
    const index = new KnowledgeIndex(['DE', 'UK']);
    index.load(pages);
    index.applyListing('DE', pages.filter((page) => page.workspace === 'DE').map((page) => ({ id: page.id, publicUrl: page.publicUrl })));
    index.applyListing('UK', pages.filter((page) => page.workspace === 'UK').map((page) => ({ id: page.id, publicUrl: page.publicUrl })));
    return index;
  }

  it('gives an exec hits from both workspaces with their labels', () => {
    const hits = built().search('hall', 'all');
    expect(hits.map((hit) => [hit.id, hit.workspace]).sort()).toEqual([
      ['de-closed', 'DE'],
      ['de-open', 'DE'],
      ['uk-closed', 'UK'],
      ['uk-open', 'UK'],
    ]);
  });

  it('gives a member only the published pages of both workspaces', () => {
    const index = built();
    expect(index.search('hall', 'public').map((hit) => [hit.id, hit.workspace]).sort()).toEqual([
      ['de-open', 'DE'],
      ['uk-open', 'UK'],
    ]);
    expect(index.memberVisibleId('uk-open')).toBe(true);
    expect(index.memberVisibleId('uk-closed')).toBe(false);
  });

  it('hides a UK page from members once the UK listing shows it unpublished, leaving DE alone', () => {
    const index = built();
    index.applyListing('UK', [
      { id: 'uk-open', publicUrl: null },
      { id: 'uk-closed', publicUrl: null },
    ]);
    expect(index.memberVisibleId('uk-open')).toBe(false);
    expect(index.memberVisibleId('de-open')).toBe(true);
    expect(index.search('hall', 'public').map((hit) => hit.id)).toEqual(['de-open']);
  });

  it('tracks the first listing per workspace', () => {
    const index = new KnowledgeIndex(['DE', 'UK']);
    expect(index.applyFirstListing('UK', [])).toBe(true);
    expect(index.hasListing('UK')).toBe(true);
    expect(index.hasListing('DE')).toBe(false);
    expect(index.applyFirstListing('DE', [])).toBe(true);
    expect(index.multiWorkspace).toBe(true);
    expect(new KnowledgeIndex().multiWorkspace).toBe(false);
  });

  it('forgets a page of one workspace only', () => {
    const index = built();
    index.forget('UK', ['uk-open', 'de-open']);
    expect(index.memberVisibleId('uk-open')).toBe(false);
    expect(index.memberVisibleId('de-open')).toBe(true);
  });
});
