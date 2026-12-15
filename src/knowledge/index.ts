import type { KnowledgePage } from '../store/types';

// In-memory BM25 index over the synced Notion pages. It is rebuilt from the
// pages table at startup and after every sync, so a search never reads the
// database and never reaches Notion. The index is the one owner of what
// members may read: a page is member-visible only when its stored row carries
// a web link and no successful listing since the process started has shown
// it unpublished or left it out.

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

const K1 = 1.2;
const B = 0.75;

export interface KnowledgeHit {
  id: string;
  title: string;
  url: string;
  excerpt: string;
}

interface Document {
  page: KnowledgePage;
  /** Every token with its count, a title token counting TITLE_WEIGHT times. */
  terms: Map<string, number>;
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
   * Pages a successful listing showed unpublished or left out. They stay
   * hidden from members across every load, whatever link the table still
   * holds, until a later listing shows them published again.
   */
  private readonly revoked = new Set<string>();

  /** Replaces the whole index with these pages. */
  load(pages: readonly KnowledgePage[]): void {
    this.documents = pages.map((page) => {
      const terms = new Map<string, number>();
      const textTokens = tokenize(page.text);
      for (const token of textTokens) terms.set(token, (terms.get(token) ?? 0) + 1);
      const titleTokens = tokenize(page.title);
      for (const token of titleTokens) terms.set(token, (terms.get(token) ?? 0) + TITLE_WEIGHT);
      return { page, terms, length: textTokens.length + titleTokens.length };
    });
    this.rebuild();
  }

  /**
   * Applies a successful listing: a page it shows published is no longer
   * revoked; a page it shows unpublished, and a stored page it leaves out,
   * are revoked. Takes effect for members at once, before any write.
   */
  applyListing(listed: readonly ListedPublication[], storedIds: Iterable<string>): void {
    const published = new Set(listed.filter((page) => page.publicUrl !== null).map((page) => page.id));
    for (const id of published) this.revoked.delete(id);
    for (const page of listed) if (page.publicUrl === null) this.revoked.add(page.id);
    for (const id of storedIds) if (!published.has(id)) this.revoked.add(id);
    this.rebuild();
  }

  private rebuild(): void {
    const visible = this.documents.filter((doc) => doc.page.publicUrl !== null && !this.revoked.has(doc.page.id));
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

    const scored = documents.map((doc) => {
      let score = 0;
      for (const [term, idf] of weights) {
        const tf = doc.terms.get(term) ?? 0;
        if (tf === 0) continue;
        score += idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.length) / averageLength)));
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
        title: doc.page.title,
        url: pageLink(doc.page, scope),
        excerpt: excerptAround(doc.page.text, terms),
      }));
  }
}
