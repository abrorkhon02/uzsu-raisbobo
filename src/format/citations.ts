import type Anthropic from '@anthropic-ai/sdk';
import { DETAILS_MARKER } from './html';
import { parseAnswer, wholeText, type AnswerSource, type AnswerTier } from './answer';
import { filterMarkdownLinks, markdownSpans, type LinkPolicy } from './links';
import { takeSources } from './sources';

// The one owner of the marks that tie a sentence of an answer to a source: the ids code gives the sources of a turn, the
// marks the model writes with them, and their places while the text changes. A text that leaves this module holds no
// mark; a place is a UTF-16 offset beside it, and it is dropped wherever it cannot be carried over for certain.

/** The most places read from one answer. */
const MAX_MARKS = 40;

/** Around the number of a citation of the API. Both are Unicode noncharacters, and they are taken out of what the model writes, so it cannot make one. */
const API_OPEN = '\uFDD0';
const API_CLOSE = '\uFDD1';
const API_CHARS = /[\uFDD0\uFDD1]/g;

const NAMED = '(?:(?:[Cc]ite|[Ss]ources?)[ \\t]*(?:[:=][ \\t]*)?)?[sS]\\d{1,4}';
const LIST = `[ \\t]*${NAMED}(?:[ \\t]*[,;|&][ \\t]*${NAMED})*[ \\t]*`;
/** What is taken off as a mark: the asked form, one with a page id, one with a bracket missing or of another kind, and a citation of the API. */
const MARK = [
  `\\[\\[${LIST}\\]\\]`,
  '\\[\\[[ \\t]*[0-9a-f]{8}-?[0-9a-f-]{23,27}[ \\t]*\\]\\]',
  `\\[\\[${LIST}\\](?!\\])`,
  `\\[\\[${LIST}(?![\\p{L}\\p{N}\\]])`,
  `(?<!\\[)\\[${LIST}\\]\\]`,
  `\u3010${LIST}\u3011`,
  '(?<![\\p{L}\\p{N}\\[\\]])\\[s\\d{1,4}\\](?![(:\\[\\]])',
  `${API_OPEN}\\d+${API_CLOSE}`,
].join('|');
const RUN = new RegExp(`(?:${MARK})(?:[ \\t]*(?:[,;][ \\t]*)?(?:${MARK}))*`, 'gu');
const ONE = new RegExp(MARK, 'gu');
/** The form the prompt asks for, the only one of the model that becomes a number; a list of ids counts as one mark for each. */
const ASKED = /^\[\[[ \t]*(s\d{1,4}(?:[ \t]*[,;][ \t]*s\d{1,4})*)[ \t]*\]\]$/;
/** Forms that are ordinary text in code, such as an index `a[s1]`. */
const LOOSE = /^(?:\[(?!\[)|\[\[(?!.*\]\]))/;

/** A text without the spaces and tabs at its end. */
function withoutEndSpace(text: string): string {
  let end = text.length;
  while (text[end - 1] === ' ' || text[end - 1] === '\t') end -= 1;
  return text.slice(0, end);
}

/** One place in a text and the address of the source it names. */
export interface Mark {
  at: number;
  url: string;
}

/** An answer without its marks, and where they stood. */
export interface MarkedText {
  text: string;
  marks: readonly Mark[];
}

/** The ids of the sources of one turn, and the marks written with them. */
export class Citations {
  private readonly ids = new Map<string, string>();
  private readonly urls = new Map<string, string>();
  private readonly api: string[] = [];

  /** The result of a tool with an id beside each knowledge page in it (`cite`), the same id whenever the page comes again; any other result as it is. */
  withIds(tool: string, content: string): string {
    if (tool !== 'search_knowledge' && tool !== 'get_knowledge_page') return content;
    let value: unknown;
    try {
      value = JSON.parse(content);
    } catch {
      return content;
    }
    if (typeof value !== 'object' || value === null) return content;
    if (tool === 'get_knowledge_page') return JSON.stringify(this.named(value));
    const { results } = value as { results?: unknown };
    return Array.isArray(results) ? JSON.stringify({ ...value, results: results.map((hit: unknown) => this.named(hit)) }) : content;
  }

  private named(value: unknown): unknown {
    if (typeof value !== 'object' || value === null) return value;
    const { url } = value as { url?: unknown };
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return value;
    let cite = this.ids.get(url);
    if (cite === undefined) {
      cite = `s${this.ids.size + 1}`;
      this.ids.set(url, cite);
      this.urls.set(cite, url);
    }
    return Object.assign({ cite }, value, { cite });
  }

  /** The names of a sources line, with the address in place of an id of this turn. */
  resolved(used: readonly string[] | undefined): readonly string[] | undefined {
    return used?.map((name) => this.urls.get(name.toLowerCase()) ?? name);
  }

  /** The text of a block, with a mark of its own at the end of what a web search citation of the API covers. */
  blockText(block: Anthropic.TextBlock): string {
    const text = block.text.replace(API_CHARS, '');
    const urls = [...new Set((block.citations ?? []).flatMap((citation) => (citation.type === 'web_search_result_location' ? [citation.url] : [])))];
    // A sources line in the same block stays the end of the text.
    const body = takeSources(text).text.trimEnd();
    const from = text.indexOf(body);
    if (urls.length === 0 || body === '' || from < 0) return text;
    const end = from + body.length;
    return text.slice(0, end) + urls.map((url) => `${API_OPEN}${this.api.push(url) - 1}${API_CLOSE}`).join('') + text.slice(end);
  }

  /**
   * Takes every mark out of an answer, with the space before it. A mark of the asked form with an id of this turn, or a
   * citation of the API, leaves its place, right behind the words it follows; one that opens its line follows none.
   */
  read(answer: string): MarkedText {
    const code = markdownSpans(answer).filter((span) => span.code);
    const marks: Mark[] = [];
    let text = '';
    let last = 0;
    for (const run of answer.matchAll(RUN)) {
      const end = run.index + run[0].length;
      if (LOOSE.test(run[0]) && code.some(({ from, to }) => from < run.index && run.index < to)) continue;
      const written = text + answer.slice(last, run.index);
      const kept = withoutEndSpace(written);
      const rest = answer.slice(end);
      const opens = kept === '' || kept.endsWith('\n');
      last = end;
      if (opens && !/^[ \t]*(?:\n|$)/.test(rest)) {
        // Words follow on the line: the mark goes, and the space behind it.
        text = written;
        last += /^[ \t]*/.exec(rest)![0].length;
        continue;
      }
      // Alone on its line, it belongs to the line before.
      text = opens ? kept.trimEnd() : kept;
      for (const url of this.addresses(run[0])) if (marks.length < MAX_MARKS) marks.push({ at: text.length, url });
      // The space parts the words around the mark.
      if (/^[\p{L}\p{N}]/u.test(rest)) text = written;
    }
    return { text: text + answer.slice(last), marks };
  }

  /** What a tool gets of an input the model wrote: every text in it without its marks, by the rule of the answer. */
  withoutMarks(input: unknown): unknown {
    if (typeof input === 'string') return this.read(input).text;
    if (Array.isArray(input)) return input.map((entry) => this.withoutMarks(entry));
    if (typeof input !== 'object' || input === null) return input;
    return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, this.withoutMarks(value)]));
  }

  /** The addresses the valid marks of one run name. */
  private addresses(run: string): string[] {
    return [...run.matchAll(ONE)].flatMap(([mark]) => {
      if (mark.startsWith(API_OPEN)) return this.api[Number(mark.slice(1, -1))] ?? [];
      return (ASKED.exec(mark)?.[1]?.split(/[ \t]*[,;][ \t]*/) ?? []).flatMap((id) => this.urls.get(id) ?? []);
    });
  }
}

const rising = (places: Iterable<number>): number[] => [...new Set(places)].sort((a, b) => a - b);

/** Sources with other places; a source left with none has no `marks`. */
function withPlaces<S extends { marks?: readonly number[] }>(sources: readonly S[], places: (source: S) => readonly number[]): S[] {
  return sources.map((source) => {
    const marks = rising(places(source));
    const { marks: _old, ...rest } = source;
    return (marks.length === 0 ? rest : { ...rest, marks }) as S;
  });
}

/** The listed sources of an answer with the places of their marks in `text`; a mark of a source that is not listed is dropped. */
export const markedSources = (sources: readonly AnswerSource[], { text: from, marks }: MarkedText, text: string): AnswerSource[] =>
  movedMarks(withPlaces(sources, ({ url }) => marks.filter((mark) => mark.url === url).map(({ at }) => at)), from, text);

/** A text with its marker lines blanked, every offset kept. */
const withoutMarker = (text: string): string =>
  text
    .split('\n')
    .map((line) => (line.trim() === DETAILS_MARKER ? ' '.repeat(line.length) : line))
    .join('\n');

/** How many characters that are no white space stand before each place. */
function countsOf(text: string, places: ReadonlySet<number>): Map<number, number> {
  const counts = new Map<number, number>();
  let count = 0;
  let last = 0;
  for (const at of rising(places)) {
    count += text.slice(last, at).replace(/\s/g, '').length;
    counts.set(at, count);
    last = at;
  }
  return counts;
}

/**
 * The places moved from one text to another that holds the same words, with other white space, with or without the details
 * marker, and perhaps with text before or after them. Without the same words every place is dropped.
 */
export function movedMarks<S extends { marks?: readonly number[] }>(sources: readonly S[], from: string, to: string): S[] {
  if (from === to || sources.every((source) => source.marks === undefined)) return [...sources];
  const source = withoutMarker(from);
  const target = withoutMarker(to);
  const words = source.replace(/\s/g, '');
  const wordsBefore = countsOf(source, new Set(sources.flatMap(({ marks = [] }) => marks)));
  const start = target.replace(/\s/g, '').lastIndexOf(words);
  if (words === '' || start < 0) return withPlaces(sources, () => []);
  // Where each character that is no white space ends in the target.
  const ends = [...target.matchAll(/\S/g)].map((match) => match.index + 1);
  return withPlaces(sources, ({ marks = [] }) =>
    marks.flatMap((at) => {
      const count = wordsBefore.get(at)!;
      return count === 0 ? [] : ends[start + count - 1]!;
    }),
  );
}

/** How many characters the link rule may read again for the places of one answer; the places after them are dropped. */
const MAX_REREAD_CHARS = 40_000;

/**
 * The places in what the link rule makes of a text. The text is cut at each place, and a place is kept when what the rule
 * makes of the pieces up to it is the start of what it makes of the whole. Where the rule joins two pieces in another way,
 * as with links that touch, the text up to the place is read in one piece.
 */
function filteredPlaces(text: string, filtered: string, places: Iterable<number>, policy: LinkPolicy): Map<number, number> {
  const spans = markdownSpans(text);
  const moved = new Map<number, number>();
  let from = 0;
  let to = 0;
  let left = MAX_REREAD_CHARS;
  const endOf = (start: number, at: number, out: number): number | undefined => {
    left -= at - start;
    if (left < 0) return undefined;
    const piece = filterMarkdownLinks(text.slice(start, at), policy);
    return filtered.startsWith(piece, out) ? out + piece.length : undefined;
  };
  for (const at of rising(places)) {
    if (!stands(text, spans, at)) continue;
    const end = endOf(from, at, to) ?? (from === 0 ? undefined : endOf(0, at, 0));
    if (end === undefined) continue;
    from = at;
    to = end;
    moved.set(at, to);
  }
  return moved;
}

const firstPlace = ({ marks = [] }: { marks?: readonly number[] }): number => marks[0] ?? Infinity;

/**
 * The sources with the places of their marks in the Markdown an answer is shown as: `text` after the link rule, with its
 * details whole. They come in the order of their numbers, by first mark, then those without one, which every surface keeps.
 */
export function placedMarks<S extends { marks?: readonly number[] }>(sources: readonly S[], text: string, policy: LinkPolicy, tier: AnswerTier): S[] {
  if (sources.every((source) => source.marks === undefined)) return [...sources];
  const filtered = filterMarkdownLinks(text, policy);
  const places = filteredPlaces(text, filtered, sources.flatMap((source) => source.marks ?? []), policy);
  const shown = wholeText(parseAnswer(filtered, tier, Infinity));
  const moved = movedMarks(withPlaces(sources, ({ marks = [] }) => marks.flatMap((at) => places.get(at) ?? [])), filtered, shown);
  const spans = markdownSpans(shown);
  // Infinity less Infinity is no number, and then the order stays.
  return withPlaces(moved, ({ marks = [] }) => marks.filter((at) => stands(shown, spans, at))).sort((a, b) => firstPlace(a) - firstPlace(b) || 0);
}

/** Whether a number may stand at a place: behind words on its line, and not inside a word, a link or code. */
function stands(text: string, spans: ReturnType<typeof markdownSpans>, at: number): boolean {
  const line = text.slice(text.lastIndexOf('\n', at - 1) + 1, at);
  if (!/[\p{L}\p{N}]/u.test(line.replace(/^\s*(?:(?:[-*+>]|#+|\d+[.)])\s*)+/, ''))) return false;
  // Behind the last bar of a table row it would break the row, and at the end of a code block that is never closed it would be code.
  if (line.endsWith('|') || spans.some(({ from, to, code }) => (from < at && at < to) || (code && at === to && text.startsWith('```', from)))) return false;
  const after = text.slice(at, at + 4);
  if (/^[\p{M}\u200D\p{Emoji_Modifier}\uDC00-\uDFFF]/u.test(after)) return false;
  // A word may hold a sign of these between two of its characters, as in 3.50 or don't.
  return !(/[\p{L}\p{N}\p{M}_]['\u2019\-.,:/@]?$/u.test(line) && /^['\u2019\-.,:/@]?[\p{L}\p{N}_]/u.test(after));
}
