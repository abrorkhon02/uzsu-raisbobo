// Notion access behind one interface, so the sync, the smoke check and the
// confirmed writes can run against a fake client in tests.

/** One page as the search endpoint returns it. */
export interface NotionPageSummary {
  id: string;
  url: string;
  /** Text of the page's title property; empty when the page has none. */
  title: string;
  lastEditedTime: Date;
  /** The page's `public_url` when it is a non-empty string (published to the web), else null. */
  publicUrl: string | null;
}

/** A raw block as the API returns it: `type` names the payload key. */
export interface NotionBlock {
  id: string;
  type: string;
  has_children?: boolean;
  [key: string]: unknown;
}

/** A block with the children read below it, up to the depth limit. */
export interface NotionBlockNode {
  block: NotionBlock;
  children: NotionBlockNode[];
}

/** Where a page or a database stands. A page that is not in the tree is one Notion does not know (404). `unknown`: Notion does not say, or refuses to, so nothing may be concluded from it. */
export type NotionParent = { type: 'page' | 'database'; id: string } | { type: 'workspace' } | { type: 'unknown' };

/** One filled property of a page, for reading. */
export interface NotionValue {
  name: string;
  type: string;
  /** Empty for a relation, which has `pages` instead. */
  text: string;
  url?: string;
  /** The ids of the pages a relation names. */
  pages?: string[];
  /** The first day of a date, as `2026-11-08` or with a time behind it. */
  start?: string;
}

/** One page or database of a workspace, with its place in it. */
export interface NotionTreeNode {
  kind: 'page' | 'database';
  id: string;
  title: string;
  url: string;
  /** An emoji; null for none and for a picture. */
  icon: string | null;
  parent: NotionParent;
  lastEditedTime: Date;
  /** Without the title; empty for a database. */
  values: NotionValue[];
  /** Read only for the place of a page below it: it is not in the listing and not shown. */
  unlisted?: true;
}

/** A block as the write endpoints take it: `type` names the payload key. */
export type NotionBlockInput = Record<string, unknown> & { object: 'block'; type: string };

/** The property types a write can change. */
export const WRITABLE_PROPERTY_TYPES = ['title', 'rich_text', 'select', 'status', 'date', 'checkbox', 'number'] as const;
export type WritablePropertyType = (typeof WRITABLE_PROPERTY_TYPES)[number];

/** One property of a page: its type, its current value as text, and for select and status the options its database allows. */
export interface NotionPageProperty {
  name: string;
  /** Notion's type name; it may be one a write cannot change. */
  type: string;
  /** The current value as text; null when empty. */
  current: string | null;
  options: string[];
}

/** Notion client: reads, and the writes that run only after a confirmed card. The HTTP implementation is HttpNotionClient. */
export interface NotionClient {
  /** Every page shared with the integration, paged through the search endpoint. */
  listPages(): Promise<NotionPageSummary[]>;
  /** One page by id, as the listing summarizes it. Throws a NotionError when Notion refuses or cannot find it. */
  getPage(id: string): Promise<NotionPageSummary>;
  /** Every page and database shared with the integration, with parents and properties, and the unlisted pages above them. Removed ones are left out. */
  listTree(): Promise<NotionTreeNode[]>;
  /**
   * The first `max` blocks of a page in reading order; `cut` when it has more, some nested deeper than is read, or it
   * takes too many requests; `skipped` when Notion refused the blocks below one of them.
   */
  pageBlocks(id: string, max: number): Promise<{ nodes: NotionBlockNode[]; cut: boolean; skipped?: boolean }>;
  /** One block alone, as it is now. */
  getBlock(blockId: string): Promise<NotionBlock>;
  /** The page's blocks rendered to plain text, cut to 40,000 characters. */
  pageText(id: string): Promise<string>;
  /**
   * Reads only the page's own first level of children, to tell a refused
   * page (403 or 404) from an empty listing. Throws a NotionError when the
   * probe is refused or cannot be read.
   */
  probePage(id: string): Promise<void>;
  /** The name of the Notion workspace this token reads, from the bot identity endpoint; empty when Notion gives none. */
  workspaceName(): Promise<string>;
  /** Creates a page below a page, with the body blocks (chunked to 100 per request). Returns the new page. */
  createPage(parentId: string, title: string, blocks: readonly NotionBlockInput[]): Promise<{ id: string; url: string }>;
  /** Appends blocks at the end of a page, at most 100 per request. */
  appendBlocks(pageId: string, blocks: readonly NotionBlockInput[]): Promise<void>;
  /** Moves a block to Notion's trash, never further: the page history keeps it. */
  deleteBlock(blockId: string): Promise<void>;
  /** Replaces the rich text of a block of this type; everything else about the block stays. */
  updateBlockText(blockId: string, type: string, richText: readonly Record<string, unknown>[]): Promise<void>;
  /** The properties of a page, with the select and status options of its database. */
  getPageProperties(pageId: string): Promise<NotionPageProperty[]>;
  /** Sets properties of a page; `properties` is the request's `properties` object. */
  updateProperties(pageId: string, properties: Record<string, unknown>): Promise<void>;
}

/**
 * A Notion failure. The message is a fixed sentence; status and code are the
 * HTTP status and Notion's error code. Neither the token nor page text is
 * ever part of it.
 */
export class NotionError extends Error {
  override readonly name = 'NotionError';

  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

/**
 * A multi-request write that failed after an earlier request had landed:
 * `page` is the page created before the failure (a new page's later body
 * batches), null when the write was appending to an existing page. The
 * target now holds part of the text.
 */
export class NotionPartialWriteError extends NotionError {
  constructor(
    message: string,
    readonly page: { id: string; url: string } | null,
    status?: number,
    code?: string,
  ) {
    super(message, status, code);
  }
}
