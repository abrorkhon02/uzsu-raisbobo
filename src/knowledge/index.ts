import type { KnowledgePage, KnowledgeWorkspace } from '../store/types';

// In-memory BM25 index over the synced Notion pages. It is rebuilt from the
// pages table at startup and after every sync, so a search never reads the
// database and never reaches Notion. The index is the one owner of what
// members may read: a page is member-visible only when the latest successful
// Notion listing shows it published with a web link and the indexed stored row
// carries exactly that link. Before the first listing of the process no page
// is member-visible. The exec scope holds every indexed page.

/**
 * Which pages a reader may see: `all` for execs, `public` for members, who
 * see only the pages published to the web in Notion.
 */
export type KnowledgeScope = 'all' | 'public';

/**
 * The link a reader of the scope gets: members the published web link, which
 * they can open; execs the workspace url.
 */
export function pageLink(page: KnowledgePage, scope: KnowledgeScope): string {
  return scope === 'public' && page.publicUrl !== null ? page.publicUrl : page.url;
}

export const MAX_SEARCH_RESULTS = 5;
export const MAX_EXCERPT_CHARS = 600;
/** A match in the title counts this many times a match in the text. */
export const TITLE_WEIGHT = 3;
/** A page whose whole title appears in the query gets this score, shared across its title tokens. */
export const TITLE_MATCH_BOOST = 10;

/** The workspace's own names, indexed as title tokens so a query can name it without the page text doing so. */
const WORKSPACE_TITLE_TOKENS: Record<KnowledgeWorkspace, readonly string[]> = {
  DE: ['de', 'germany', 'deutschland'],
  UK: ['uk', 'britain', 'england'],
};

const K1 = 1.2;
const B = 0.75;

export interface KnowledgeHit {
  id: string;
  /** The Notion workspace the page is from: DE (UzSU Germany) or UK (UzSU UK). */
  workspace: KnowledgeWorkspace;
  title: string;
  url: string;
  excerpt: string;
}

interface Document {
  page: KnowledgePage;
  /** Every token with its count, a title or workspace token counting TITLE_WEIGHT times. */
  terms: Map<string, number>;
  /** Tokens of the page's own title, without workspace names, for the full-title match boost. */
  titleTokens: string[];
  length: number;
}

/**
 * The pages of one scope. Each scope ranks over its own pages only, so a page
 * outside the scope never shapes the ranking a reader of that scope sees.
 */
interface Corpus {
  documents: Document[];
  byId: Map<string, KnowledgePage>;
}

const EMPTY_CORPUS: Corpus = { documents: [], byId: new Map() };

function corpusOf(documents: readonly Document[]): Corpus {
  return { documents: [...documents], byId: new Map(documents.map((doc) => [doc.page.id, doc.page])) };
}

/**
 * Lowercased tokens on letters and digits only, so Uzbek and Russian text
 * works. Single characters are dropped: they match everything and rank nothing.
 */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 2);
}

/** Cuts text to at most `max` characters without separating a surrogate pair. */
function sliceAt(text: string, max: number): string {
  let cut = max;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return text.slice(0, cut);
}

/** Up to `max` characters around the first occurrence of any term. */
export function excerptAround(text: string, terms: readonly string[], max = MAX_EXCERPT_CHARS): string {
  if (text.length <= max) return text;
  const lower = text.toLowerCase();
  let position = -1;
  for (const term of terms) {
    const found = lower.indexOf(term);
    if (found >= 0 && (position < 0 || found < position)) position = found;
  }
  if (position < 0) return sliceAt(text, max);
  const lead = Math.floor(max / 3);
  const start = Math.max(0, Math.min(position - lead, text.length - max));
  return sliceAt(text.slice(start), max);
}

/** What a Notion listing says about one page's publication. */
export interface ListedPublication {
  id: string;
  publicUrl: string | null;
}

/** Search over the synced pages, rebuilt from the table. */
export class KnowledgeIndex {
  private documents: Document[] = [];
  private corpora: Record<KnowledgeScope, Corpus> = { all: EMPTY_CORPUS, public: EMPTY_CORPUS };
  /**
   * Per workspace, the web link of every page of its latest successful
   * listing, null for a page it shows unpublished. A workspace has no entry
   * until its first listing, so a page it leaves out, or any page of a
   * workspace without a listing, is hidden from members. A listing replaces
   * only its own workspace's entry.
   */
  private listed = new Map<KnowledgeWorkspace, ReadonlyMap<string, string | null>>();

  /** `workspaces` are the configured ones; with more than one the sources line names the country. */
  constructor(readonly workspaces: readonly KnowledgeWorkspace[] = ['DE']) {}

  /** Whether more than one workspace is configured. */
  get multiWorkspace(): boolean {
    return this.workspaces.length > 1;
  }

  /**
   * Replaces the indexed pages with the rows of the configured workspaces;
   * rows of any other workspace (a removed token) stay in the table but are
   * never indexed. The listing stays.
   */
  load(pages: readonly KnowledgePage[]): void {
    this.documents = pages.filter((page) => this.workspaces.includes(page.workspace)).map((page) => {
      const terms = new Map<string, number>();
      const textTokens = tokenize(page.text);
      for (const token of textTokens) terms.set(token, (terms.get(token) ?? 0) + 1);
      const titleTokens = tokenize(page.title);
      for (const token of titleTokens) terms.set(token, (terms.get(token) ?? 0) + TITLE_WEIGHT);
      const workspaceTokens = WORKSPACE_TITLE_TOKENS[page.workspace];
      for (const token of workspaceTokens) terms.set(token, (terms.get(token) ?? 0) + TITLE_WEIGHT);
      return { page, terms, titleTokens, length: textTokens.length + titleTokens.length + workspaceTokens.length };
    });
    this.rebuild();
  }

  /** Replaces this workspace's listing with this one; takes effect for members at once. */
  applyListing(workspace: KnowledgeWorkspace, listed: readonly ListedPublication[]): void {
    this.listed = new Map(this.listed).set(workspace, new Map(listed.map((page) => [page.id, page.publicUrl])));
    this.rebuild();
  }

  /**
   * Applies this listing only while the workspace has no listing yet, so a
   * recovery listing never replaces one a sync applied. Returns whether it
   * was applied.
   */
  applyFirstListing(workspace: KnowledgeWorkspace, listed: readonly ListedPublication[]): boolean {
    if (this.hasListing(workspace)) return false;
    this.applyListing(workspace, listed);
    return true;
  }

  /** Whether a listing of this workspace was applied in this process, an empty one included; a load is not one. */
  hasListing(workspace: KnowledgeWorkspace): boolean {
    return this.listed.has(workspace);
  }

  /** Drops these pages from the workspace's listing, so members stop seeing them at once, whatever rows stay indexed. */
  forget(workspace: KnowledgeWorkspace, ids: readonly string[]): void {
    const current = this.listed.get(workspace);
    if (current === undefined) return;
    const next = new Map(current);
    for (const id of ids) next.delete(id);
    this.listed = new Map(this.listed).set(workspace, next);
    this.rebuild();
  }

  /** Member-visible: the listing shows a web link and the stored row carries exactly it. */
  private memberVisible(page: KnowledgePage): boolean {
    const listedUrl = this.listed.get(page.workspace)?.get(page.id);
    return typeof listedUrl === 'string' && page.publicUrl === listedUrl;
  }

  private rebuild(): void {
    const visible = this.documents.filter((doc) => this.memberVisible(doc.page));
    this.corpora = { all: corpusOf(this.documents), public: corpusOf(visible) };
  }

  /** How many pages are indexed. */
  get size(): number {
    return this.corpora.all.documents.length;
  }

  /** The stored page with this id inside the scope, or null, also for a page outside it. */
  page(id: string, scope: KnowledgeScope): KnowledgePage | null {
    return this.corpora[scope].byId.get(id) ?? null;
  }

  /** Whether members may read this page right now. */
  memberVisibleId(id: string): boolean {
    return this.corpora.public.byId.has(id);
  }

  /** The best `limit` pages of the scope for the query, best first; empty when nothing matches. */
  search(query: string, scope: KnowledgeScope, limit = MAX_SEARCH_RESULTS): KnowledgeHit[] {
    const { documents } = this.corpora[scope];
    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0 || documents.length === 0) return [];
    const total = documents.length;
    const averageLength = documents.reduce((sum, doc) => sum + doc.length, 0) / total || 1;

    const weights = new Map<string, number>();
    for (const term of terms) {
      const matches = documents.filter((doc) => doc.terms.has(term)).length;
      if (matches === 0) continue;
      weights.set(term, Math.log(1 + (total - matches + 0.5) / (matches + 0.5)));
    }
    if (weights.size === 0) return [];

    const queryTerms = new Set(terms);
    const scored = documents.map((doc) => {
      let score = 0;
      for (const [term, idf] of weights) {
        const tf = doc.terms.get(term) ?? 0;
        if (tf === 0) continue;
        score += idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.length) / averageLength)));
      }
      if (doc.titleTokens.length > 0 && doc.titleTokens.every((token) => queryTerms.has(token))) {
        score += TITLE_MATCH_BOOST / doc.titleTokens.length;
      }
      return { doc, score };
    });

    return scored
      .filter((entry) => entry.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.doc.page.title.localeCompare(b.doc.page.title) ||
          a.doc.page.id.localeCompare(b.doc.page.id),
      )
      .slice(0, limit)
      .map(({ doc }) => ({
        id: doc.page.id,
        workspace: doc.page.workspace,
        title: doc.page.title,
        url: pageLink(doc.page, scope),
        excerpt: excerptAround(doc.page.text, terms),
      }));
  }
}
