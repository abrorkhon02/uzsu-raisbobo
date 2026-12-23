import type Anthropic from '@anthropic-ai/sdk';
import { notionPageIdFromLink } from '../notion/link';
import { safeUrl } from '../reminders/html';
import { truncate } from '../text';
import { DETAILS_MARKER, hasOpenFence, isClosingFence, isOpeningFence } from './html';
import { siteAddress, turnLinkSet } from './links';

/** The summary of an answer and, when there is more to say, its details; both still Markdown. */
export interface AnswerParts {
  summary: string;
  details: string | null;
}

export type AnswerTier = 'exec' | 'member';

/** Longest details by tier, in characters of model text. */
export const MAX_DETAILS_CHARS: Record<AnswerTier, number> = { exec: 3000, member: 1200 };
/** Details are folded only past this many characters; shorter details go out in the message, as one answer. */
export const FOLD_DETAILS_CHARS = 350;
const SHORT_SUMMARY_LINES = 3;

/** Cuts text to `max` characters at a line boundary, marking the cut with an ellipsis. */
export function capDetails(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = text.slice(0, max - 1);
  const at = room.lastIndexOf('\n');
  // A spoiler cut mid-line would lose its closing bars and show its text, so it goes whole.
  if (at <= 0) return /^\s*\|\|(?!\|)/.test(text) ? '…' : `${truncate(text, max).slice(0, -1).trimEnd()}…`;
  return markCut(room.slice(0, at).trimEnd());
}

/**
 * A text whose end was cut off, marked with an ellipsis. After a spoiler or a closing fence the ellipsis takes a line of
 * its own, since on theirs it would undo them. A code block the cut left open is closed first.
 */
export function markCut(kept: string): string {
  const lines = kept.split('\n');
  const last = lines.at(-1)!;
  if (hasOpenFence(kept)) {
    // An opening fence as the last kept line would become an empty pre, so it goes with the cut.
    const before = lines.slice(0, -1).join('\n').trimEnd();
    return isOpeningFence(last) && !hasOpenFence(before) ? markCut(before) : `${kept}\n\`\`\`\n…`;
  }
  return /\|\|\s*$/.test(last) || isClosingFence(last) ? `${kept}\n…` : `${kept}…`;
}

/** A fenced block's opening and closing line indices; an unclosed fence ends on the last line. */
interface FenceSpan {
  open: number;
  close: number;
}

function fenceSpans(lines: readonly string[]): FenceSpan[] {
  const spans: FenceSpan[] = [];
  let open = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (open >= 0) {
      if (isClosingFence(line)) {
        spans.push({ open, close: i });
        open = -1;
      }
    } else if (isOpeningFence(line)) {
      open = i;
    }
  }
  if (open >= 0) spans.push({ open, close: lines.length - 1 });
  return spans;
}

/** Whether a line index or a cut before it falls strictly inside a fenced block (not before its opening line or after its closing line). */
function insideFence(spans: readonly FenceSpan[], index: number): boolean {
  return spans.some((span) => span.open < index && index <= span.close);
}

/**
 * Splits a model answer. The summary ends at a line holding exactly the
 * marker, or else after the first paragraph (three lines at most); the rest is
 * the details, capped by tier. A marker or blank line inside a fenced block
 * does not end anything, and a cut never falls inside one: it moves before the
 * opening fence line when text precedes it, otherwise after the closing fence.
 * Details of at most FOLD_DETAILS_CHARS are not folded: the whole answer is the
 * summary, without the marker line. `cap` replaces the tier's cap on the
 * details; Infinity keeps them whole.
 */
export function parseAnswer(text: string, tier: AnswerTier, cap: number = MAX_DETAILS_CHARS[tier]): AnswerParts {
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n');
  const spans = fenceSpans(lines);
  const marker = lines.findIndex((line, index) => line.trim() === DETAILS_MARKER && !insideFence(spans, index));
  let summary: string;
  let rest: string;
  if (marker >= 0) {
    summary = lines.slice(0, marker).join('\n').trim();
    rest = lines.slice(marker + 1).join('\n').trim();
    if (summary.length === 0) {
      summary = rest;
      rest = '';
    }
    if (rest.length === 0) return { summary, details: null };
    if (rest.length <= FOLD_DETAILS_CHARS) return { summary: `${summary}\n\n${rest}`, details: null };
  } else {
    const paragraphEnd = lines.findIndex((line, index) => line.trim() === '' && !insideFence(spans, index));
    const paragraph = paragraphEnd < 0 ? lines : lines.slice(0, paragraphEnd);
    let cut = Math.min(SHORT_SUMMARY_LINES, paragraph.length);
    const span = spans.find((entry) => entry.open < cut && cut <= entry.close);
    if (span !== undefined) cut = span.open > 0 ? span.open : Math.min(span.close + 1, paragraph.length);
    summary = paragraph.slice(0, cut).join('\n');
    rest = [...paragraph.slice(cut), ...(paragraphEnd < 0 ? [] : lines.slice(paragraphEnd))].join('\n').trim();
    if (rest.length <= FOLD_DETAILS_CHARS) return { summary: lines.join('\n'), details: null };
  }
  return { summary, details: rest.length === 0 ? null : capDetails(rest, cap) };
}

/** An answer in one text: its summary, then its details. */
export const wholeText = ({ summary, details }: AnswerParts): string => (details === null ? summary : `${summary}\n\n${details}`);

/** A page the answer drew on. */
export interface AnswerSource {
  title: string;
  url: string;
  /** The Notion page id, when the tool result carried or was asked for one. */
  pageId?: string;
  /** The page's country, DE or UK; set only when more than one workspace is configured, and then shown before the title. */
  workspace?: string;
  /** A web search result; listed only under a text that shows no link (`listedSources`). */
  web?: true;
  /** Where the answer cites it, as offsets in the answer's text (`citations.ts`); absent without a mark. */
  marks?: readonly number[];
}

/** The most sources under a Telegram message, and of an answer that names none. */
export const MAX_SOURCES = 3;
/** The most sources of one kind an answer holds, and the most the Mini App shows. */
export const MAX_APP_SOURCES = 8;
/** Longest source button label. */
export const MAX_SOURCE_BUTTON_CHARS = 30;

/**
 * The pages the knowledge tools returned during one answer, and its web search results. When the answer names the ones it
 * used, only those count. Otherwise pages opened with get_knowledge_page win, the top search hits count only when no page
 * was opened, and a web result counts when the answer cites it.
 */
export class SourceCollector {
  private readonly opened = new Map<string, AnswerSource>();
  private readonly hits = new Map<string, AnswerSource>();
  private readonly offered = new Map<string, AnswerSource>();
  private readonly web = new Map<string, AnswerSource>();
  private readonly cited = new Map<string, AnswerSource>();

  /** `labelled`: the sources carry their workspace, because more than one is configured. */
  constructor(private readonly labelled = false) {}

  /** Notes one successful tool result; anything that is not a knowledge result is ignored. */
  note(tool: string, content: string, input?: unknown): void {
    let value: unknown;
    try {
      value = JSON.parse(content);
    } catch {
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    if (tool === 'get_knowledge_page') {
      const asked = typeof input === 'object' && input !== null ? (input as { id?: unknown }).id : undefined;
      this.add(this.opened, value, typeof asked === 'string' ? (notionPageIdFromLink(asked) ?? asked) : undefined);
    }
    else if (tool === 'search_knowledge') {
      this.addResults(this.hits, value);
    }
  }

  /** Notes the pages given with the question, before any search: nobody asked for them, so they are sources only when the answer names them. */
  offer(content: string): void {
    this.addResults(this.offered, JSON.parse(content) as object);
  }

  private addResults(into: Map<string, AnswerSource>, value: object): void {
    const { results } = value as { results?: unknown };
    if (!Array.isArray(results)) return;
    for (const hit of results) {
      const id = typeof hit === 'object' && hit !== null ? (hit as { id?: unknown }).id : undefined;
      this.add(into, hit, typeof id === 'string' ? id : undefined);
    }
  }

  private add(into: Map<string, AnswerSource>, value: unknown, pageId?: string): void {
    if (typeof value !== 'object' || value === null) return;
    const { title, url, workspace } = value as { title?: unknown; url?: unknown; workspace?: unknown };
    if (typeof title !== 'string' || typeof url !== 'string' || !/^https?:\/\//.test(url) || into.has(url)) return;
    const label = this.labelled && (workspace === 'DE' || workspace === 'UK') ? workspace : undefined;
    into.set(url, { title, url, ...(pageId === undefined ? {} : { pageId }), ...(label === undefined ? {} : { workspace: label }) });
  }

  /** Notes the web search results of one model response, and those its text cites. */
  noteWeb(content: readonly Anthropic.ContentBlock[]): void {
    const add = (into: Map<string, AnswerSource>, url: string, title: string | null): void => {
      if (/^https?:\/\//.test(url) && URL.canParse(url) && !into.has(url)) into.set(url, { title: title ?? '', url, web: true });
    };
    for (const block of content) {
      if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) for (const result of block.content) add(this.web, result.url, result.title);
      if (block.type === 'text') for (const citation of block.citations ?? []) if (citation.type === 'web_search_result_location') add(this.cited, citation.url, citation.title);
    }
  }

  /**
   * The sources of the answer, knowledge pages first. `marked` holds the addresses its marks name, in the order of the
   * text, and `used` the page ids and addresses of its list, a bare host standing for one address of its site
   * (`siteAddress`). A source in either counts, the marked ones first, each kind at most MAX_APP_SOURCES. Without a mark a
   * list that names none of the given sources counts as no list, and without a list each kind holds at most MAX_SOURCES
   * and the pages given unasked are left out.
   */
  sources(used?: readonly string[], marked: readonly string[] = []): AnswerSource[] {
    const pages = new Map([...this.opened, ...this.hits, ...this.offered]);
    const web = new Map([...this.web, ...this.cited]);
    const cited = new Set(marked);
    if (used !== undefined || cited.size > 0) {
      const wanted = new Set((used ?? []).map((ref) => sourceKey((BARE_HOST.test(ref) ? siteAddress(ref, [this.cited.keys(), web.keys()]) : null) ?? ref)));
      const all = [...pages.values(), ...web.values()];
      const listed = all.filter(({ url, pageId }) => !cited.has(url) && (wanted.has(sourceKey(url)) || (pageId !== undefined && wanted.has(sourceKey(pageId)))));
      const named = [...[...cited].flatMap((url) => pages.get(url) ?? web.get(url) ?? []), ...listed];
      if (named.length > 0 || used?.length === 0) return capped(named.filter((source) => source.web !== true), named.filter((source) => source.web === true), MAX_APP_SOURCES);
    }
    return capped([...(this.opened.size > 0 ? this.opened : this.hits).values()], [...this.cited.values()], MAX_SOURCES);
  }

  /** The addresses the answer points to, for the link rule (`LinkPolicy.pointedUrls`): those it named, then those it cites. */
  pointed(used: readonly string[] = []): string[][] {
    const refs = new Set(used.map(sourceKey));
    const results = [...this.web.keys(), ...this.cited.keys()].filter((url) => refs.has(sourceKey(url)));
    return [[...turnLinkSet([...used, ...results])], [...turnLinkSet(this.cited.keys())]];
  }
}

/** A host written alone, as the answer may name a web result. */
const BARE_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

const capped = (pages: readonly AnswerSource[], web: readonly AnswerSource[], max: number): AnswerSource[] => [...pages.slice(0, max), ...web.slice(0, max)];

/** A page id or an address as the model may write it: a page id with or without its dashes, an address with or without its last slash. */
const sourceKey = (ref: string): string => (/^[0-9a-f-]{32,36}$/i.test(ref) ? ref.replaceAll('-', '').toLowerCase() : ref.replace(/\/$/, ''));

/** One URL button of the sources keyboard. */
export interface SourceButton {
  text: string;
  url: string;
}

/**
 * How a source is named wherever sources are listed: a Notion page by its title, with the DE/UK prefix when present, and
 * anything else by its host first, since a web page chooses its own title and could call itself one of ours.
 */
export function sourceLabel(source: AnswerSource): string {
  const title = sourceTitle(source);
  const host = siteOf(source);
  return source.pageId !== undefined || title === host ? title : `${host}: ${title}`;
}

const siteOf = ({ url }: AnswerSource): string => new URL(url).hostname.replace(/^www\./, '');

/** The title of a source alone, for a place that shows its site beside it; the site where it has none. */
export function sourceTitle(source: AnswerSource): string {
  const name = source.title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return `${source.pageId === undefined || source.workspace === undefined ? '' : `${source.workspace} · `}${name || siteOf(source)}`;
}

/**
 * The source buttons under an answer: one per source, its label (`sourceLabel`)
 * cut to about 30 characters, and its https URL. A
 * source without a safe URL is dropped; at most MAX_SOURCES buttons.
 */
export function sourceButtons(sources: readonly AnswerSource[]): SourceButton[] {
  const buttons: SourceButton[] = [];
  for (const source of sources) {
    if (buttons.length >= MAX_SOURCES) break;
    const url = safeUrl(source.url);
    if (url === null) continue;
    buttons.push({ text: truncate(sourceLabel(source), MAX_SOURCE_BUTTON_CHARS), url });
  }
  return buttons;
}
