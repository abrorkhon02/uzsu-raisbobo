import { NotionError, type NotionBlock, type NotionBlockInput, type NotionPartialWriteError, type NotionClient, type NotionBlockNode, type NotionPageProperty, type NotionPageSummary, type NotionTreeNode } from '../../src/notion/types';
import type { KnowledgePage } from '../../src/store/types';

/** An in-memory Notion: the pages it lists and the text it returns by id. */
export class FakeNotion implements NotionClient {
  pages: NotionPageSummary[] = [];
  readonly texts = new Map<string, string>();
  /** Ids whose read this fake refuses, as a revoked page access would. */
  readonly failReads = new Set<string>();
  /** Ids whose read rejects with this exact error, for a 403 or 404 answer. */
  readonly readErrors = new Map<string, Error>();
  /** Runs at the start of every property read, as something that happens while the read is in flight. */
  onReadProperties: (() => void) | null = null;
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

  /** The pages and databases with their places; null puts the listed pages side by side in the workspace. */
  tree: NotionTreeNode[] | null = null;
  /** The blocks of a page by id; without them its text is one paragraph a line. */
  readonly blocks = new Map<string, NotionBlockNode[]>();
  /** Every read of the tree (`tree`) or of a page's blocks (its id), in order. */
  readonly viewReads: string[] = [];
  /** When set, both fail with it. */
  viewError: Error | null = null;
  /** Both wait for it. */
  viewGate: Promise<void> = Promise.resolve();

  async listTree(): Promise<NotionTreeNode[]> {
    this.viewReads.push('tree');
    await this.viewGate;
    if (this.viewError) throw this.viewError;
    return this.tree ?? this.pages.map(({ id, url, title, lastEditedTime }) => ({ kind: 'page', id, url, title, lastEditedTime, icon: null, parent: { type: 'workspace' }, values: [] }));
  }

  /** Pages of which Notion refuses a part below one block. */
  readonly skippedPages = new Set<string>();

  async pageBlocks(id: string, max: number): Promise<{ nodes: NotionBlockNode[]; cut: boolean; skipped: boolean }> {
    this.viewReads.push(id);
    await this.viewGate;
    const failure = this.viewError ?? this.readErrors.get(id);
    if (failure) throw failure;
    const nodes = this.nodesOf(id);
    return { nodes: nodes.slice(0, max), cut: nodes.length > max, skipped: this.skippedPages.has(id) };
  }

  protected nodesOf(id: string): NotionBlockNode[] {
    const lines = (this.texts.get(id) ?? '').split('\n');
    return this.blocks.get(id) ?? lines.map((line, at) => ({ block: { id: `${id}-${at}`, type: 'paragraph', paragraph: { rich_text: [{ plain_text: line }] } }, children: [] }));
  }

  /** What a read of one block alone gives in place of the block on its page: another block, or a failure. */
  readonly fresh = new Map<string, NotionBlock | Error>();
  /** Every read of one block, delete and change, in order. */
  readonly blockCalls: string[] = [];

  getBlock(blockId: string): Promise<NotionBlock> {
    this.blockCalls.push(`read ${blockId}`);
    const find = (nodes: readonly NotionBlockNode[]): NotionBlock | undefined => {
      for (const node of nodes) {
        const found = node.block.id === blockId ? node.block : find(node.children);
        if (found) return found;
      }
      return undefined;
    };
    const given = this.fresh.get(blockId) ?? [...new Set([...this.blocks.keys(), ...this.texts.keys()])].map((id) => find(this.nodesOf(id))).find((block) => block !== undefined);
    if (given instanceof Error) return Promise.reject(given);
    return given ? Promise.resolve(given) : Promise.reject(new NotionError('Notion answered HTTP 404', 404, 'object_not_found'));
  }

  /** Runs after each delete, as what a colleague does while the press is under way. */
  onDelete: ((blockId: string) => void) | null = null;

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

  /** Every write this fake received, in order; nothing else records writes. */
  readonly writes: (
    | { kind: 'create'; parentId: string; title: string; blocks: readonly NotionBlockInput[] }
    | { kind: 'append'; pageId: string; blocks: readonly NotionBlockInput[] }
    | { kind: 'update'; pageId: string; properties: Record<string, unknown> }
    | { kind: 'remove'; blockId: string }
    | { kind: 'change'; blockId: string; type: string; richText: readonly Record<string, unknown>[] }
  )[] = [];
  /** The properties getPageProperties returns, by page id. */
  readonly properties = new Map<string, NotionPageProperty[]>();
  /** Ids whose write rejects with this exact error, as a refused page would. */
  readonly writeErrors = new Map<string, Error>();
  /** Ids whose write lands and then rejects with this error, as a multi-request write cut off by a later failure. */
  readonly partialErrors = new Map<string, NotionPartialWriteError>();
  /** The id and url the next created page gets. */
  createdPage = { id: 'created-page', url: 'https://www.notion.so/created-page' };

  createPage(parentId: string, title: string, blocks: readonly NotionBlockInput[]): Promise<{ id: string; url: string }> {
    const refused = this.writeErrors.get(parentId);
    if (refused) return Promise.reject(refused);
    this.writes.push({ kind: 'create', parentId, title, blocks });
    const partial = this.partialErrors.get(parentId);
    if (partial) return Promise.reject(partial);
    return Promise.resolve({ ...this.createdPage });
  }

  appendBlocks(pageId: string, blocks: readonly NotionBlockInput[]): Promise<void> {
    const refused = this.writeErrors.get(pageId);
    if (refused) return Promise.reject(refused);
    this.writes.push({ kind: 'append', pageId, blocks });
    const partial = this.partialErrors.get(pageId);
    if (partial) return Promise.reject(partial);
    return Promise.resolve();
  }

  /** Block ids whose delete or change rejects with this exact error. */
  readonly blockErrors = new Map<string, Error>();

  deleteBlock(blockId: string): Promise<void> {
    this.blockCalls.push(`delete ${blockId}`);
    const refused = this.blockErrors.get(blockId);
    if (refused) return Promise.reject(refused);
    this.writes.push({ kind: 'remove', blockId });
    this.onDelete?.(blockId);
    return Promise.resolve();
  }

  updateBlockText(blockId: string, type: string, richText: readonly Record<string, unknown>[]): Promise<void> {
    this.blockCalls.push(`change ${blockId}`);
    const refused = this.blockErrors.get(blockId);
    if (refused) return Promise.reject(refused);
    this.writes.push({ kind: 'change', blockId, type, richText });
    return Promise.resolve();
  }

  getPageProperties(pageId: string): Promise<NotionPageProperty[]> {
    this.onReadProperties?.();
    const mapped = this.readErrors.get(pageId);
    if (mapped) return Promise.reject(mapped);
    return Promise.resolve((this.properties.get(pageId) ?? []).map((property) => ({ ...property, options: [...property.options] })));
  }

  updateProperties(pageId: string, properties: Record<string, unknown>): Promise<void> {
    const refused = this.writeErrors.get(pageId);
    if (refused) return Promise.reject(refused);
    this.writes.push({ kind: 'update', pageId, properties });
    return Promise.resolve();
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
