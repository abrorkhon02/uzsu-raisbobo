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
/** How long a line Rais added to a page is in every excerpt of that page whose question it matches. */
export const ADDED_LINE_DAYS = 7;
/** The most of an excerpt those added lines take. */
const MAX_ADDED_EXCERPT_CHARS = 300;
/** The marker of a heading or list line of an added text. */
const BLOCK_MARKER = /^(?:#{1,3}|[-*]|\d+\.) /;
/** A match in the title counts this many times a match in the text. */
export const TITLE_WEIGHT = 3;
/** A page whose whole title appears in the query gains this factor of its score, as far as the title's rarest word weighs against the query's rarest. */
export const TITLE_MATCH_FACTOR = 1;
/** A page whose title is the whole query, fillers included, gains this on top: "How to join" stands above "Join" for "how to join". */
const EXACT_TITLE_FACTOR = 0.5;

/** The workspace's own names, indexed as title tokens so a query can name it without the page text doing so. */
const WORKSPACE_TITLE_TOKENS: Record<KnowledgeWorkspace, readonly string[]> = {
  DE: ['de', 'germany', 'deutschland'],
  UK: ['uk', 'britain', 'england'],
};

/** Question words and fillers: they stand in nearly every page of questions and say nothing about the topic. Words that also name something here stay out of the list: IT, US, May, Will. */
const STOP_WORDS: ReadonlySet<string> = new Set(
  ('a an the and or but if of to in on at by for from with about into during as is are was were be been am do does did have has had can could might must shall should would ' +
    'i me my mine we our you your he him his she her its they them their this that these those there here what which who whom whose when where why how much many long often ' +
    'please tell say know want need get got go come take give make let any some also just not no yes hi hello hey ok thanks rais').split(' '),
);

/** Words people use for one thing, looked up by their stems. A page that has only a related word still matches, at RELATED_WEIGHT. */
const RELATED_WORDS: readonly (readonly string[])[] = [
  ['guest', 'friend', 'family', 'relative', 'parent', 'brother', 'sister', 'wife', 'husband'],
  ['event', 'gala', 'party', 'festival', 'concert', 'meetup', 'dinner'],
  ['work', 'job', 'employment'],
  ['room', 'flat', 'apartment', 'housing', 'accommodation', 'dormitory', 'dorm', 'rent'],
  ['refund', 'reimbursement', 'reimburse'],
  ['lead', 'leader', 'head', 'chairperson'],
  ['term', 'semester'],
];
const RELATED: ReadonlyMap<string, readonly string[]> = new Map(
  RELATED_WORDS.map((group) => group.map(stem)).flatMap((group) => group.map((word) => [word, group.filter((other) => other !== word)] as const)),
);
export const RELATED_WEIGHT = 0.5;

const COUNTRY_WORDS: ReadonlySet<string> = new Set(Object.values(WORKSPACE_TITLE_TOKENS).flat());

/** A page is offered unasked only when it covers this share of the question's weight, with at least two of its words. */
const COVERED_SHARE = 0.5;
const COVERED_WORDS = 2;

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
  /** The topic words of the page's own title, without fillers and workspace names, for the full-title match boost. */
  titleTerms: string[];
  /** The page's own title as tokens, fillers included. */
  exactTitle: string;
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

/** The English singular or base form of a token, so "hours" finds "hour" and "working" finds "work"; other tokens stay as they are. */
export function stem(token: string): string {
  if (token.length < 4 || !/^[a-z]+$/.test(token)) return token;
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
  if (/(?:ss|us|is)$/.test(token)) return token;
  if (/(?:sh|ch|x|ss)es$/.test(token)) return token.slice(0, -2);
  return token.endsWith('s') ? token.slice(0, -1) : token;
}

const stems = (text: string): string[] => tokenize(text).map(stem);

/** The words of a query or title that carry its topic, once each; all of them when it has only fillers. */
function queryTerms(query: string): string[] {
  const tokens = tokenize(query);
  const topical = tokens.filter((token) => !STOP_WORDS.has(token));
  return [...new Set((topical.length > 0 ? topical : tokens).map(stem))];
}

/** Cuts text to at most `max` characters without separating a surrogate pair. */
function sliceAt(text: string, max: number): string {
  let cut = max;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return text.slice(0, cut);
}

/**
 * Up to `max` characters around the place where the terms that weigh most stand together; the first such place when
 * several tie. Without weights every term counts once, so a rare word of the question would weigh as much as "before".
 */
export function excerptAround(text: string, terms: readonly string[], max = MAX_EXCERPT_CHARS, weight: (term: string) => number = () => 1): string {
  if (text.length <= max) return text;
  const lower = text.toLowerCase();
  const places: { at: number; term: string }[] = [];
  for (const term of terms) {
    for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + term.length)) {
      if (at === 0 || !/[\p{L}\p{N}]/u.test(lower[at - 1]!)) places.push({ at, term });
    }
  }
  places.sort((a, b) => a.at - b.at);
  const lead = Math.floor(max / 3);
  let best: { at: number; found: number } | null = null;
  for (const [index, { at }] of places.entries()) {
    const together = new Set<string>();
    for (let next = index; next < places.length && places[next]!.at < at + max - lead; next += 1) together.add(places[next]!.term);
    const found = [...together].reduce((sum, term) => sum + weight(term), 0);
    if (best === null || found > best.found) best = { at, found };
  }
  if (best === null) return sliceAt(text, max);
  const start = Math.max(0, Math.min(best.at - lead, text.length - max));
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

  /** The texts Rais added to each page in this process, with when. */
  private readonly added = new Map<string, { text: string; at: Date }[]>();

  /** Keeps a text a card added to a page, so the next questions about it find it wherever it stands on the page. */
  noteAdded(pageId: string, text: string, at: Date): void {
    const oldest = at.getTime() - ADDED_LINE_DAYS * 86_400_000;
    this.added.set(pageId, [...(this.added.get(pageId) ?? []).filter((entry) => entry.at.getTime() > oldest), { text, at }]);
  }

  /** The excerpt of a page for these terms, with the lines Rais added lately that match them and stand outside it. */
  private excerptOf(page: KnowledgePage, terms: readonly string[], weight: (term: string) => number): string {
    const oldest = page.syncedAt.getTime() - ADDED_LINE_DAYS * 86_400_000;
    // A country's name matches every line about that country, so it picks no added line.
    const topical = terms.filter((term) => !COUNTRY_WORDS.has(term));
    const matches = (line: string): boolean => stems(line).some((token) => topical.includes(token));
    const recent = (this.added.get(page.id) ?? [])
      .filter((entry) => entry.at.getTime() > oldest)
      // Only what still stands on the page: a line somebody removed in Notion is not brought back.
      // A heading or list marker makes the block's type in Notion, so the page text holds the line without it.
      .map((entry) => entry.text.split('\n').map((line) => line.trim().replace(BLOCK_MARKER, '')).filter((line) => line !== '' && page.text.includes(line)))
      .filter((lines) => lines.some(matches))
      .flat();
    const whole = excerptAround(page.text, terms, MAX_EXCERPT_CHARS, weight);
    if (recent.every((line) => whole.includes(line))) return whole;
    const block = sliceAt(recent.join('\n'), MAX_ADDED_EXCERPT_CHARS);
    return `${excerptAround(page.text, terms, MAX_EXCERPT_CHARS - block.length - 3, weight)}\n…\n${block}`;
  }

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
      const textTokens = stems(page.text);
      for (const token of textTokens) terms.set(token, (terms.get(token) ?? 0) + 1);
      const titleTokens = stems(page.title);
      for (const token of titleTokens) terms.set(token, (terms.get(token) ?? 0) + TITLE_WEIGHT);
      const workspaceTokens = WORKSPACE_TITLE_TOKENS[page.workspace];
      for (const token of workspaceTokens) terms.set(token, (terms.get(token) ?? 0) + TITLE_WEIGHT);
      return { page, terms, titleTerms: queryTerms(page.title), exactTitle: tokenize(page.title).join(' '), length: textTokens.length + titleTokens.length + workspaceTokens.length };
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

  /** Every page of the scope. */
  pages(scope: KnowledgeScope): KnowledgePage[] {
    return this.corpora[scope].documents.map((doc) => doc.page);
  }

  /** The title and published address of a page members may read right now; null for any other page. */
  memberPage(id: string): { title: string; url: string } | null {
    const page = this.corpora.public.byId.get(id);
    return page === undefined || page.publicUrl === null ? null : { title: page.title, url: page.publicUrl };
  }

  /** The best `limit` pages of the scope for the query, best first; empty when nothing matches. Pages of `country`, the asker's own, that cover the question come first unless it names a country itself. */
  search(query: string, scope: KnowledgeScope, limit = MAX_SEARCH_RESULTS, country: KnowledgeWorkspace | null = null): KnowledgeHit[] {
    return this.ranked(query, scope, limit, country);
  }

  /**
   * The pages that cover most of a question, for a turn that has not searched
   * yet; empty when the question only brushes them. Ranked over the scope's
   * own pages, like a search.
   */
  covering(question: string, scope: KnowledgeScope, limit: number, country: KnowledgeWorkspace | null = null): KnowledgeHit[] {
    return this.ranked(question, scope, limit, country, (entry) => entry.words >= COVERED_WORDS && entry.share >= COVERED_SHARE);
  }

  /** The best `limit` pages that pass `keep`. An excerpt reads the whole page text, so only the pages returned get one. */
  private ranked(query: string, scope: KnowledgeScope, limit: number, country: KnowledgeWorkspace | null, keep: (entry: { share: number; words: number }) => boolean = () => true): KnowledgeHit[] {
    const { documents } = this.corpora[scope];
    const terms = queryTerms(query);
    if (terms.length === 0 || documents.length === 0) return [];
    const total = documents.length;
    const averageLength = documents.reduce((sum, doc) => sum + doc.length, 0) / total || 1;

    const idf = (term: string): number => {
      const matches = documents.filter((doc) => doc.terms.has(term)).length;
      return Math.log(1 + (total - matches + 0.5) / (matches + 0.5));
    };
    // Each query word with the words that stand for it in a page; a word no page has still counts in the share.
    const wanted = terms.map((term) => ({
      weight: idf(term),
      forms: [{ word: term, weight: idf(term) }, ...(RELATED.get(term) ?? []).map((word) => ({ word, weight: idf(word) * RELATED_WEIGHT }))],
    }));
    const wantedWeight = wanted.reduce((sum, { weight }) => sum + weight, 0);

    const heaviest = Math.max(...wanted.map(({ weight }) => weight));
    const asked = new Set(terms);
    const exactQuery = tokenize(query).join(' ');
    const preferred = tokenize(query).some((token) => COUNTRY_WORDS.has(token)) ? null : country;
    const scored = documents.map((doc) => {
      let score = 0;
      let covered = 0;
      let words = 0;
      for (const { weight, forms } of wanted) {
        const best = Math.max(
          ...forms.map((form) => {
            const tf = doc.terms.get(form.word) ?? 0;
            return tf === 0 ? 0 : form.weight * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.length) / averageLength)));
          }),
        );
        if (best === 0) continue;
        score += best;
        covered += weight;
        words += 1;
      }
      if (doc.titleTerms.length > 0 && doc.titleTerms.every((token) => asked.has(token))) {
        const titled = Math.max(...wanted.filter(({ forms }) => doc.titleTerms.includes(forms[0]!.word)).map(({ weight }) => weight));
        score *= 1 + (TITLE_MATCH_FACTOR * titled) / heaviest;
        if (doc.exactTitle === exactQuery) score *= 1 + EXACT_TITLE_FACTOR;
      }
      const share = covered / wantedWeight;
      return { doc, score, share, words, own: doc.page.workspace === preferred && share >= COVERED_SHARE };
    });
    const shown = wanted.flatMap(({ forms }) => forms.map((form) => form.word));
    const weights = new Map(wanted.flatMap(({ forms }) => forms.map((form) => [form.word, form.weight] as const)));

    const best = scored
      .filter((entry) => entry.score > 0 && keep(entry))
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.doc.page.title.localeCompare(b.doc.page.title) ||
          a.doc.page.id.localeCompare(b.doc.page.id),
      );
    // Pages of the asker's country that cover the question come first; the best page of all keeps a place whatever its country.
    const listed = [...best.filter(({ own }) => own), ...best.filter(({ own }) => !own)].slice(0, limit);
    if (limit > 1 && best.length > 0 && !listed.includes(best[0]!)) listed[limit - 1] = best[0]!;
    return listed
      .map(({ doc }) => ({
        id: doc.page.id,
        workspace: doc.page.workspace,
        title: doc.page.title,
        url: pageLink(doc.page, scope),
        excerpt: this.excerptOf(doc.page, shown, (term) => weights.get(term) ?? 0),
      }));
  }
}
