import { NotionError, type NotionClient, type NotionPageSummary } from '../../src/notion/types';
import type { KnowledgePage } from '../../src/store/types';

/** An in-memory Notion: the pages it lists and the text it returns by id. */
export class FakeNotion implements NotionClient {
  pages: NotionPageSummary[] = [];
  readonly texts = new Map<string, string>();
  /** Ids whose read this fake refuses, as a revoked page access would. */
  readonly failReads = new Set<string>();
  /** Ids whose read rejects with this exact error, for a 403 or 404 answer. */
  readonly readErrors = new Map<string, Error>();
  /** Every page read, in order. */
  readonly reads: string[] = [];
  /** When set, listing fails with it. */
  listError: Error | null = null;
  /** Ids whose root-children probe rejects with this exact error. */
  readonly probeErrors = new Map<string, Error>();
  /** The workspace name the bot identity endpoint reports. */
  workspace = 'Workspace';
  /** Every root-children probe, in order. */
  readonly probes: string[] = [];

  listPages(): Promise<NotionPageSummary[]> {
    if (this.listError) return Promise.reject(this.listError);
    return Promise.resolve(this.pages.map((page) => ({ ...page })));
  }

  /** Pages readable by id although the listing does not carry them, as a page created since the last sync. */
  readonly unlisted = new Map<string, NotionPageSummary>();
  /** Every single-page read, in order. */
  readonly pageReads: string[] = [];

  getPage(id: string): Promise<NotionPageSummary> {
    this.pageReads.push(id);
    const found = this.pages.find((page) => page.id === id) ?? this.unlisted.get(id);
    return found ? Promise.resolve({ ...found }) : Promise.reject(new NotionError('Notion answered HTTP 404', 404, 'object_not_found'));
  }

  workspaceName(): Promise<string> {
    return Promise.resolve(this.workspace);
  }

  probePage(id: string): Promise<void> {
    this.probes.push(id);
    const mapped = this.probeErrors.get(id);
    return mapped ? Promise.reject(mapped) : Promise.resolve();
  }

  pageText(id: string): Promise<string> {
    this.reads.push(id);
    const mapped = this.readErrors.get(id);
    if (mapped) return Promise.reject(mapped);
    if (this.failReads.has(id)) return Promise.reject(new Error('the page could not be read'));
    return Promise.resolve(this.texts.get(id) ?? '');
  }
}

/** The web link of a page published to the web, as Notion gives it in `public_url`. */
export function publicLink(id: string): string {
  return `https://uzsu.notion.site/${id}`;
}

/** A page summary as the search endpoint returns it; a published page carries publicLink(id). */
export function notionPage(id: string, editedAt: string, title = `Page ${id}`, published = false): NotionPageSummary {
  return {
    id,
    url: `https://www.notion.so/${id}`,
    title,
    lastEditedTime: new Date(editedAt),
    publicUrl: published ? publicLink(id) : null,
  };
}

/** A stored page, ready for a KnowledgeIndex. */
export function knowledgePage(overrides: Partial<KnowledgePage> & { id: string }): KnowledgePage {
  return {
    workspace: 'DE',
    title: `Page ${overrides.id}`,
    url: `https://www.notion.so/${overrides.id}`,
    text: '',
    editedAt: new Date('2026-11-01T10:00:00.000Z'),
    syncedAt: new Date('2026-11-02T02:00:00.000Z'),
    publicUrl: null,
    ...overrides,
  };
}
