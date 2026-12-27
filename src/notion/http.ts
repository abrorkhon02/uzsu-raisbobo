import { realSleep, type Sleep } from '../text';
import { blocksToText, richTextText } from './blocks';
import { parseParent, parseTreeNode, type RawParent } from './tree';
import { NotionError, NotionPartialWriteError, type NotionBlock, type NotionBlockInput, type NotionBlockNode, type NotionClient, type NotionPageProperty, type NotionPageSummary, type NotionParent, type NotionTreeNode } from './types';
import { MAX_BLOCKS_PER_REQUEST, richText } from './write';

export const NOTION_ENDPOINT = 'https://api.notion.com/v1';
export const NOTION_VERSION = '2022-06-28';
/** Blocks are read this many levels below the page. */
export const MAX_BLOCK_DEPTH = 3;

/** Most blocks between a page and the page that holds it. */
const MAX_PARENT_BLOCKS = 8;
/** Pages looked up above a listed one to find where it stands. */
const MAX_PARENT_PAGES = 5;
/** Requests one read of a page's blocks may take. */
const MAX_PAGE_REQUESTS = 60;
/** Blocks that only hold others. */
const HOLDERS: ReadonlySet<string> = new Set(['column_list', 'column', 'synced_block']);

const REQUEST_TIMEOUT_MS = 15_000;
/** At most three requests per second: about one every 340 ms. */
const MIN_REQUEST_SPACING_MS = 340;
const PAGE_SIZE = 100;
const DEFAULT_RETRY_AFTER_SECONDS = 1;
const MAX_RETRY_AFTER_SECONDS = 30;

export interface HttpNotionOptions {
  token: string;
  /** Defaults to the global fetch; tests pass a stub. */
  fetch?: typeof fetch;
  /** Waits out rate limits and request spacing; tests pass one that does not wait. */
  sleep?: Sleep;
  endpoint?: string;
}

/** What one read of a page may still take; `cut` once something was left out. */
interface BlockBudget {
  left: number;
  requests: number;
  cut: boolean;
  skipped: boolean;
}

type SendOutcome =
  | { kind: 'ok'; body: Record<string, unknown> }
  | { kind: 'rate_limited'; waitSeconds: number }
  | { kind: 'failed'; error: NotionError };

/**
 * Notion over HTTP with `fetch`: search pages, read their blocks, and the
 * writes a confirmed card runs. Requests are spaced to at most three per second, a 429 is waited
 * out once, and every error carries only a fixed message, the HTTP status
 * and Notion's code.
 */
export class HttpNotionClient implements NotionClient {
  private readonly token: string;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly sleep: Sleep;
  private readonly endpoint: string;
  /** Serializes requests so the spacing holds under concurrency. */
  private chain: Promise<unknown> = Promise.resolve();
  private lastStartedAt = 0;

  constructor(options: HttpNotionOptions) {
    this.token = options.token;
    this.fetchImpl = options.fetch;
    this.sleep = options.sleep ?? realSleep;
    this.endpoint = options.endpoint ?? NOTION_ENDPOINT;
  }

  async listPages(): Promise<NotionPageSummary[]> {
    return (await this.search({ filter: { property: 'object', value: 'page' } })).flatMap((result) => parsePage(result) ?? []);
  }

  async listTree(): Promise<NotionTreeNode[]> {
    const owners = new Map<string, NotionParent>();
    const nodes: NotionTreeNode[] = [];
    for (const result of await this.search({})) {
      const node = parseTreeNode(result);
      if (node !== null) nodes.push({ ...node, parent: await this.ownerOf(node.parent, owners) });
    }
    return [...nodes, ...(await this.unlistedAbove(nodes, owners))];
  }

  async pageBlocks(id: string, max: number): Promise<{ nodes: NotionBlockNode[]; cut: boolean; skipped: boolean }> {
    const budget: BlockBudget = { left: max, requests: MAX_PAGE_REQUESTS, cut: false, skipped: false };
    const nodes = await this.firstBlocks(id, 0, budget);
    return { nodes, cut: budget.cut, skipped: budget.skipped };
  }

  async getBlock(blockId: string): Promise<NotionBlock> {
    const block = parseBlock(await this.request(`/blocks/${encodeURIComponent(blockId)}`, { method: 'GET' }));
    if (!block) throw new NotionError('Notion sent no block', 200);
    return block;
  }

  async getPage(id: string): Promise<NotionPageSummary> {
    const answer = await this.request(`/pages/${encodeURIComponent(id)}`, { method: 'GET' });
    const page = parsePage(answer);
    if (!page) throw new NotionError('Notion sent no page', 200);
    return page;
  }

  async pageText(id: string): Promise<string> {
    return blocksToText(await this.children(id, 0));
  }

  async probePage(id: string): Promise<void> {
    await this.listChildren(id);
  }

  async workspaceName(): Promise<string> {
    const answer = await this.request('/users/me', { method: 'GET' });
    const bot = asRecord(answer.bot);
    return typeof bot?.workspace_name === 'string' ? bot.workspace_name : '';
  }

  async createPage(parentId: string, title: string, blocks: readonly NotionBlockInput[]): Promise<{ id: string; url: string }> {
    const body = {
      parent: { page_id: parentId },
      properties: { title: { title: richText(title) } },
      children: blocks.slice(0, MAX_BLOCKS_PER_REQUEST),
    };
    const answer = await this.request('/pages', { method: 'POST', body: JSON.stringify(body) });
    const page = parsePage(answer);
    if (!page) throw new NotionError('Notion sent no page', 200);
    if (blocks.length > MAX_BLOCKS_PER_REQUEST) {
      try {
        await this.appendBlocks(page.id, blocks.slice(MAX_BLOCKS_PER_REQUEST));
      } catch (error) {
        if (error instanceof NotionError) throw new NotionPartialWriteError(error.message, { id: page.id, url: page.url }, error.status, error.code);
        throw error;
      }
    }
    return { id: page.id, url: page.url };
  }

  async appendBlocks(pageId: string, blocks: readonly NotionBlockInput[]): Promise<void> {
    for (let at = 0; at < blocks.length; at += MAX_BLOCKS_PER_REQUEST) {
      const children = blocks.slice(at, at + MAX_BLOCKS_PER_REQUEST);
      try {
        await this.request(`/blocks/${encodeURIComponent(pageId)}/children`, { method: 'PATCH', body: JSON.stringify({ children }) });
      } catch (error) {
        if (at > 0 && error instanceof NotionError && !(error instanceof NotionPartialWriteError)) throw new NotionPartialWriteError(error.message, null, error.status, error.code);
        throw error;
      }
    }
  }

  async deleteBlock(blockId: string): Promise<void> {
    await this.request(`/blocks/${encodeURIComponent(blockId)}`, { method: 'DELETE' });
  }

  async updateBlockText(blockId: string, type: string, richText: readonly Record<string, unknown>[]): Promise<void> {
    await this.request(`/blocks/${encodeURIComponent(blockId)}`, { method: 'PATCH', body: JSON.stringify({ [type]: { rich_text: richText } }) });
  }

  async getPageProperties(pageId: string): Promise<NotionPageProperty[]> {
    const page = await this.request(`/pages/${encodeURIComponent(pageId)}`, { method: 'GET' });
    const parent = asRecord(page.parent);
    const databaseId = parent?.type === 'database_id' && typeof parent.database_id === 'string' ? parent.database_id : null;
    const schema = databaseId === null ? null : asRecord((await this.request(`/databases/${encodeURIComponent(databaseId)}`, { method: 'GET' })).properties);
    const properties: NotionPageProperty[] = [];
    for (const [name, value] of Object.entries(asRecord(page.properties) ?? {})) {
      const property = asRecord(value);
      if (typeof property?.type !== 'string') continue;
      properties.push({ name, type: property.type, current: propertyText(property), options: optionNames(asRecord(schema?.[name]), property.type) });
    }
    return properties;
  }

  async updateProperties(pageId: string, properties: Record<string, unknown>): Promise<void> {
    await this.request(`/pages/${encodeURIComponent(pageId)}`, { method: 'PATCH', body: JSON.stringify({ properties }) });
  }

  /** Every result of the search endpoint for these filters. */
  private async search(filters: Record<string, unknown>): Promise<unknown[]> {
    const results: unknown[] = [];
    let cursor: string | null = null;
    for (;;) {
      const body: Record<string, unknown> = { ...filters, page_size: PAGE_SIZE };
      if (cursor !== null) body.start_cursor = cursor;
      const answer = await this.request('/search', { method: 'POST', body: JSON.stringify(body) });
      results.push(...arrayOf(answer.results));
      const next = nextCursor(answer);
      if (next === null || next === cursor) return results;
      cursor = next;
    }
  }

  /** The pages above listed ones that are not listed themselves, each asked for once. One that Notion does not know is left out. */
  private async unlistedAbove(listed: readonly NotionTreeNode[], owners: Map<string, NotionParent>): Promise<NotionTreeNode[]> {
    const nodes = new Map(listed.map((node) => [node.id, node]));
    const absent = new Set<string>();
    for (const node of listed) {
      let at = node;
      for (let step = 0; at.parent.type === 'page' && !nodes.has(at.parent.id) && !absent.has(at.parent.id); step += 1) {
        const { id } = at.parent;
        const above = step === MAX_PARENT_PAGES ? unplaced(id) : await this.unlistedPage(id, owners);
        if (above === null) {
          absent.add(id);
          break;
        }
        nodes.set(id, above);
        at = above;
      }
    }
    return [...nodes.values()].filter(({ unlisted }) => unlisted);
  }

  /** A page the listing lacks; without a place when it is in the trash or refused, null when Notion does not know it. */
  private async unlistedPage(id: string, owners: Map<string, NotionParent>): Promise<NotionTreeNode | null> {
    try {
      const node = parseTreeNode(await this.request(`/pages/${encodeURIComponent(id)}`, { method: 'GET' }));
      return node === null ? unplaced(id) : { ...node, id, parent: await this.ownerOf(node.parent, owners), unlisted: true };
    } catch (error) {
      if (!isOfOne(error)) throw error;
      return error.status === 404 ? null : unplaced(id);
    }
  }

  /** The page or database a parent stands for: a page inside a column or a toggle names that block, whose own parents lead there. */
  private async ownerOf(parent: RawParent, known: Map<string, NotionParent>): Promise<NotionParent> {
    const passed: string[] = [];
    let at = parent;
    while (at.type === 'block') {
      const found = known.get(at.id);
      if (found !== undefined) {
        at = found;
        break;
      }
      if (passed.includes(at.id) || passed.length === MAX_PARENT_BLOCKS) {
        at = { type: 'unknown' };
        break;
      }
      passed.push(at.id);
      try {
        at = parseParent((await this.request(`/blocks/${encodeURIComponent(at.id)}`, { method: 'GET' })).parent);
      } catch (error) {
        if (!isOfOne(error)) throw error;
        at = { type: 'unknown' };
      }
    }
    for (const id of passed) known.set(id, at);
    return at;
  }

  /** The blocks below `blockId` in reading order while the budget lasts. Columns and synced blocks only hold others and count as no level. */
  private async firstBlocks(blockId: string, depth: number, budget: BlockBudget): Promise<NotionBlockNode[]> {
    const nodes: NotionBlockNode[] = [];
    for (const block of await this.listChildren(blockId, budget)) {
      if (budget.left === 0) {
        budget.cut = true;
        break;
      }
      budget.left -= 1;
      const node: NotionBlockNode = { block, children: [] };
      nodes.push(node);
      if (block.has_children !== true || block.type === 'child_page' || block.type === 'child_database') continue;
      if (budget.left === 0 || (depth >= MAX_BLOCK_DEPTH && block.type !== 'table')) {
        budget.cut = true;
        continue;
      }
      try {
        node.children = await this.firstBlocks(block.id, HOLDERS.has(block.type) ? depth : depth + 1, budget);
      } catch (error) {
        if (!isOfOne(error)) throw error;
        budget.skipped = true;
      }
    }
    return nodes;
  }

  /** The blocks below `blockId`, whose own depth is `depth`, with children up to the limit. */
  private async children(blockId: string, depth: number): Promise<NotionBlockNode[]> {
    const nodes: NotionBlockNode[] = [];
    // A refusal on the page's own first level is a refused page. Deeper it
    // is only a block this integration cannot read: skip its children and
    // keep the rest of the page.
    for (const block of await this.listChildren(blockId)) {
      // A child page is synced as its own page, and a child database's
      // children are not blocks of this page; expanding either duplicates
      // text or fails the whole page. The child page still renders its title.
      const expandable = block.type !== 'child_page' && block.type !== 'child_database';
      const expand = expandable && block.has_children === true && depth < MAX_BLOCK_DEPTH;
      nodes.push({ block, children: expand ? await this.childBlocks(block.id, depth + 1) : [] });
    }
    return nodes;
  }

  /** One nested level, skipped when Notion refuses it with 403 or 404. */
  private async childBlocks(blockId: string, depth: number): Promise<NotionBlockNode[]> {
    try {
      return await this.children(blockId, depth);
    } catch (error) {
      if (isRefusal(error)) return [];
      throw error;
    }
  }

  /**
   * The blocks right below this one, with a budget no further request once there are more than it takes. A copy of a
   * synced block is left out: it can carry words of a page that is closed to the reader of this one.
   */
  private async listChildren(blockId: string, budget?: BlockBudget): Promise<NotionBlock[]> {
    const blocks: NotionBlock[] = [];
    let cursor: string | null = null;
    for (;;) {
      if (budget?.requests === 0) {
        budget.cut = true;
        return blocks;
      }
      if (budget !== undefined) budget.requests -= 1;
      const query = new URLSearchParams({ page_size: String(PAGE_SIZE) });
      if (cursor !== null) query.set('start_cursor', cursor);
      const path = `/blocks/${encodeURIComponent(blockId)}/children?${query.toString()}`;
      const answer = await this.request(path, { method: 'GET' });
      for (const item of arrayOf(answer.results)) {
        const block = parseBlock(item);
        if (block && !isSyncedCopy(block)) blocks.push(block);
      }
      const next = nextCursor(answer);
      if (next === null || next === cursor || blocks.length > (budget?.left ?? Infinity)) return blocks;
      cursor = next;
    }
  }

  /** One call, with one retry after a 429. */
  private async request(path: string, init: { method: string; body?: string }): Promise<Record<string, unknown>> {
    for (let attempt = 0; ; attempt += 1) {
      const outcome = await this.paced(() => this.send(path, init));
      if (outcome.kind === 'ok') return outcome.body;
      if (outcome.kind === 'rate_limited') {
        if (attempt >= 1) throw new NotionError('rate limited by Notion', 429);
        await this.sleep(outcome.waitSeconds * 1000);
        continue;
      }
      throw outcome.error;
    }
  }

  /** Runs one request after the spacing gap, one request at a time. */
  private paced<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      const wait = MIN_REQUEST_SPACING_MS - (Date.now() - this.lastStartedAt);
      if (wait > 0) await this.sleep(wait);
      this.lastStartedAt = Date.now();
      return work();
    });
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async send(path: string, init: { method: string; body?: string }): Promise<SendOutcome> {
    const doFetch = this.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await doFetch(`${this.endpoint}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Notion-Version': NOTION_VERSION,
          'Content-Type': 'application/json',
        },
        ...(init.body === undefined ? {} : { body: init.body }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'failed', error: new NotionError('Notion could not be reached') };
    }
    if (response.status === 429) {
      return { kind: 'rate_limited', waitSeconds: retryAfterSeconds(response) };
    }
    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    const body = asRecord(parsed);
    if (!response.ok) {
      const code = typeof body?.code === 'string' ? body.code : undefined;
      return { kind: 'failed', error: new NotionError(`Notion answered HTTP ${response.status}`, response.status, code) };
    }
    if (!body) return { kind: 'failed', error: new NotionError('Notion sent no data', response.status) };
    return { kind: 'ok', body };
  }
}

function retryAfterSeconds(response: Response): number {
  const header = Number(response.headers.get('retry-after'));
  const seconds = Number.isFinite(header) && header > 0 ? header : DEFAULT_RETRY_AFTER_SECONDS;
  return Math.min(seconds, MAX_RETRY_AFTER_SECONDS);
}

/** A 403 or 404: the integration may not read this, or it is gone. */
const isRefusal = (error: unknown): boolean => error instanceof NotionError && (error.status === 403 || error.status === 404);

/** A 4xx answer about the one thing asked for; a refused token and a rate limit concern every request. */
const isOfOne = (error: unknown): error is NotionError =>
  error instanceof NotionError && error.status !== undefined && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 429;

/** The original of a synced block names no source. */
const isSyncedCopy = (block: NotionBlock): boolean => block.type === 'synced_block' && asRecord(block.synced_block)?.synced_from !== null;

/** Stands for a page above a listed one whose own place is not known. */
const unplaced = (id: string): NotionTreeNode => ({ kind: 'page', id, title: '', url: '', icon: null, parent: { type: 'unknown' }, lastEditedTime: new Date(0), values: [], unlisted: true });

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The cursor of the next page, or null when the answer is the last one. */
function nextCursor(answer: Record<string, unknown>): string | null {
  return answer.has_more === true && typeof answer.next_cursor === 'string' ? answer.next_cursor : null;
}

function parsePage(value: unknown): NotionPageSummary | null {
  const node = asRecord(value);
  if (!node) return null;
  const id = typeof node.id === 'string' ? node.id : null;
  const url = typeof node.url === 'string' ? node.url : null;
  const edited = typeof node.last_edited_time === 'string' ? Date.parse(node.last_edited_time) : Number.NaN;
  if (!id || !url || !Number.isFinite(edited)) return null;
  // A missing or unreadable public_url counts as not published.
  const publicUrl = typeof node.public_url === 'string' && node.public_url.length > 0 ? node.public_url : null;
  return { id, url, title: pageTitle(node.properties), lastEditedTime: new Date(edited), publicUrl };
}

/** The text of the property whose type is `title`. */
function pageTitle(properties: unknown): string {
  const props = asRecord(properties);
  if (!props) return '';
  for (const value of Object.values(props)) {
    const property = asRecord(value);
    if (property?.type === 'title') return richTextText(property.title);
  }
  return '';
}

function parseBlock(value: unknown): NotionBlock | null {
  const node = asRecord(value);
  if (!node || typeof node.id !== 'string' || typeof node.type !== 'string') return null;
  return node as NotionBlock;
}

/** The current value of a page property as text; null when empty or of a type this reader does not show. */
function propertyText(property: Record<string, unknown>): string | null {
  const value = property[property.type as string];
  switch (property.type) {
    case 'title':
    case 'rich_text':
      return richTextText(value) || null;
    case 'select':
    case 'status': {
      const name = asRecord(value)?.name;
      return typeof name === 'string' ? name : null;
    }
    case 'date': {
      const date = asRecord(value);
      if (typeof date?.start !== 'string') return null;
      return typeof date.end === 'string' ? `${date.start} to ${date.end}` : date.start;
    }
    case 'checkbox':
      return value === true ? 'checked' : 'unchecked';
    case 'number':
      return typeof value === 'number' ? String(value) : null;
    default:
      return null;
  }
}

/** The option names a database schema property allows, for select and status. */
function optionNames(schema: Record<string, unknown> | null, type: string): string[] {
  if (type !== 'select' && type !== 'status') return [];
  const options = asRecord(schema?.[type])?.options;
  return arrayOf(options).flatMap((option) => {
    const name = asRecord(option)?.name;
    return typeof name === 'string' ? [name] : [];
  });
}
