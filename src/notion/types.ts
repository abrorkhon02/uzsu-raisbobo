// Read-only Notion access behind one interface, so the sync and the smoke
// check can run against a fake client in tests.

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

/** Read-only Notion client. The HTTP implementation is HttpNotionClient. */
export interface NotionClient {
  /** Every page shared with the integration, paged through the search endpoint. */
  listPages(): Promise<NotionPageSummary[]>;
  /** One page by id, as the listing summarizes it. Throws a NotionError when Notion refuses or cannot find it. */
  getPage(id: string): Promise<NotionPageSummary>;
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
