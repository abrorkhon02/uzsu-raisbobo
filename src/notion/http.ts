import { realSleep, type Sleep } from '../text';
import { blocksToText, richTextText } from './blocks';
import { NotionError, type NotionBlock, type NotionBlockNode, type NotionClient, type NotionPageSummary } from './types';

export const NOTION_ENDPOINT = 'https://api.notion.com/v1';
export const NOTION_VERSION = '2022-06-28';
/** Blocks are read this many levels below the page. */
export const MAX_BLOCK_DEPTH = 3;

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

type SendOutcome =
  | { kind: 'ok'; body: Record<string, unknown> }
  | { kind: 'rate_limited'; waitSeconds: number }
  | { kind: 'failed'; error: NotionError };

/**
 * Notion over HTTP with `fetch`, read-only: search pages and read their
 * blocks. Requests are spaced to at most three per second, a 429 is waited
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
    const pages: NotionPageSummary[] = [];
    let cursor: string | null = null;
    for (;;) {
      const body: Record<string, unknown> = {
        filter: { property: 'object', value: 'page' },
        page_size: PAGE_SIZE,
      };
      if (cursor !== null) body.start_cursor = cursor;
      const answer = await this.request('/search', { method: 'POST', body: JSON.stringify(body) });
      for (const result of arrayOf(answer.results)) {
        const page = parsePage(result);
        if (page) pages.push(page);
      }
      const next = nextCursor(answer);
      if (next === null || next === cursor) return pages;
      cursor = next;
    }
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
      if (error instanceof NotionError && (error.status === 403 || error.status === 404)) return [];
      throw error;
    }
  }

  private async listChildren(blockId: string): Promise<NotionBlock[]> {
    const blocks: NotionBlock[] = [];
    let cursor: string | null = null;
    for (;;) {
      const query = new URLSearchParams({ page_size: String(PAGE_SIZE) });
      if (cursor !== null) query.set('start_cursor', cursor);
      const path = `/blocks/${encodeURIComponent(blockId)}/children?${query.toString()}`;
      const answer = await this.request(path, { method: 'GET' });
      for (const item of arrayOf(answer.results)) {
        const block = parseBlock(item);
        if (block) blocks.push(block);
      }
      const next = nextCursor(answer);
      if (next === null || next === cursor) return blocks;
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
