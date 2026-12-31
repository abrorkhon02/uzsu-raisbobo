import type Anthropic from '@anthropic-ai/sdk';
import { DETAILS_MARKER } from './html';
import { parseAnswer, wholeText, type AnswerSource, type AnswerTier } from './answer';
import { filterMarkdownLinks, markdownSpans, normalEmails, type LinkPolicy } from './links';
import { beforeReaction } from './reactions';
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

const ID = '[sS]\\d{1,4}';
const PAGE_ID = '[0-9a-f]{8}-?[0-9a-f-]{23,27}';
/** One id or a list of them, as a mark writes them. */
function listOf(id: string): string {
  const named = `(?:\\^|(?:[Cc]ite|[Ss]ources?)[ \\t]*(?:[:=][ \\t]*)?)?${id}`;
  return `[ \\t]*${named}(?:(?:[ \\t]*[,;|&/][ \\t]*|[ \\t]+(?:and[ \\t]+)?)${named})*[ \\t]*`;
}
const LIST = listOf(ID);
/** What may be a mark; `Citations.isMark` says whether it is one. */
const MARK = new RegExp(
  [
    // Double brackets on one line, whatever they hold.
    '(?<!\\[)\\[{2,}(?:[^\\[\\]\\n]|\\[[^\\[\\]\\n]*\\])*\\]{2,}',
    // Double brackets that are not closed, around ids alone.
    `(?<!\\[)\\[{2,}${LIST}\\]?(?![\\p{L}\\p{N}\\]])`,
    // One bracket of any kind around ids alone, unless it is the label of a link. A "[" or "(" right behind a word is a call or an index.
    `(?:(?<![\\p{L}\\p{N}_])[\\[(]|\u3010)${LIST}(?:\\]{1,2}|[)\u3011])(?!\\((?!s\\d))`,
    `${API_OPEN}\\d+${API_CLOSE}`,
  ].join('|'),
  'gu',
);
const DOUBLE = /^\[\[.*\]\]$/;
/** Double brackets that hold nothing but ids. */
const IDS_ALONE = new RegExp(`^\\[{2,}${listOf(`(?:${ID}|${PAGE_ID})`)}\\]{2,}$`, 'u');
/** An id inside a mark, or the id of a page. */
const IDS = new RegExp(`(?<![\\p{L}\\p{N}])(?:${ID}|${PAGE_ID})(?![\\p{L}\\p{N}])`, 'gu');
/** What may stand between two marks that count as one place. */
const BETWEEN_MARKS = /^[ \t]*(?:[,;][ \t]*)?$/;

/** A line that is nothing but the label of a list of sources, once its marks are gone. */
const LABEL_ALONE = /^[ \t]*(?:[-*+][ \t]+)?(?:\*\*|__)?(?:sources?|quellen?)(?:\*\*|__)?[ \t]*:(?:\*\*|__)?[ \t]*(?:\([ \t]*\))?[ \t.,;]*$/i;

/** The ids one mark holds, as the turn gave them. Single brackets are read to the letter: "[S1]" may be a train. */
const idsIn = (mark: string): string[] => (mark.match(IDS) ?? []).map((id) => (mark.startsWith('[[') ? id.toLowerCase() : id));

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
  private readonly pages = new Set<string>();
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
    const { id, url } = value as { id?: unknown; url?: unknown };
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return value;
    let cite = this.ids.get(url);
    if (cite === undefined) {
      cite = `s${this.ids.size + 1}`;
      this.ids.set(url, cite);
      this.urls.set(cite, url);
    }
    if (typeof id === 'string') this.pages.add(id.replaceAll('-', ''));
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
    if (urls.length === 0) return text;
    // A sources line and a reaction line in the same block stay the end of the text.
    let body = text;
    for (let before = ''; before !== body; ) {
      before = body;
      body = takeSources(beforeReaction(body)).text.trimEnd();
    }
    const from = text.indexOf(body);
    if (body === '' || from < 0) return text;
    const end = from + body.length;
    return text.slice(0, end) + urls.map((url) => `${API_OPEN}${this.api.push(url) - 1}${API_CLOSE}`).join('') + text.slice(end);
  }

  /**
   * Takes every mark out of an answer, with the space before it. An id of this turn in double brackets, or a citation of
   * the API, leaves its place, right behind the words it follows; one that opens its line follows none. `givenOnly` takes
   * only double brackets that hold nothing but ids of this turn.
   */
  read(answer: string, givenOnly = false): MarkedText {
    const marks: Mark[] = [];
    let text = '';
    let last = 0;
    for (const { from, to: end, urls } of this.runs(answer, givenOnly)) {
      const written = text + answer.slice(last, from);
      const kept = withoutEndSpace(written);
      const rest = answer.slice(end);
      const opens = kept === '' || kept.endsWith('\n');
      last = end;
      const lineStart = kept.lastIndexOf('\n') + 1;
      const restOfLine = /^[^\n]*/.exec(rest)![0];
      // A label whose list was marks alone goes with them: it would name nothing.
      if (!givenOnly && LABEL_ALONE.test(kept.slice(lineStart) + restOfLine)) {
        text = kept.slice(0, lineStart).trimEnd();
        last += restOfLine.length;
        continue;
      }
      if (opens && !/^[ \t]*(?:\n|$)/.test(rest)) {
        // Words follow on the line: the mark goes, and the space behind it.
        text = written;
        last += /^[ \t]*/.exec(rest)![0].length;
        continue;
      }
      // Alone on its line, it belongs to the line before.
      text = opens ? kept.trimEnd() : kept;
      for (const url of urls) if (marks.length < MAX_MARKS) marks.push({ at: text.length, url });
      // The space parts the words around the mark, and the links, also one in brackets or in emphasis.
      if (/^(?:[\p{L}\p{N}]|(?:\(|\*{1,3}|_{1,3}|~~)*\[(?!\[))/u.test(rest)) text = written;
    }
    return { text: text + answer.slice(last), marks };
  }

  /** What a tool gets of an input the model wrote: every text in it without the marks of this turn (`givenOnly`) and with its email addresses written normally. Everything else is the text's own, word for word. */
  withoutMarks(input: unknown): unknown {
    if (typeof input === 'string') return this.read(normalEmails(input), true).text;
    if (Array.isArray(input)) return input.map((entry) => this.withoutMarks(entry));
    if (typeof input !== 'object' || input === null) return input;
    return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, this.withoutMarks(value)]));
  }

  /** The marks of a text with the addresses they name; those with nothing but a comma between them are one. */
  private runs(text: string, givenOnly: boolean): { from: number; to: number; urls: string[] }[] {
    const code = markdownSpans(text).filter((span) => span.code);
    const runs: { from: number; to: number; urls: string[] }[] = [];
    for (const { 0: mark, index: from } of text.matchAll(MARK)) {
      if (!this.isMark(mark, givenOnly, code.some((span) => span.from < from && from < span.to))) continue;
      const to = from + mark.length;
      const urls = this.addresses(mark);
      const last = runs.at(-1);
      if (last !== undefined && BETWEEN_MARKS.test(text.slice(last.to, from))) {
        last.to = to;
        last.urls.push(...urls);
      } else runs.push({ from, to, urls });
    }
    return runs;
  }

  /**
   * In an answer, double brackets that hold an id are a mark, in code only with an id of this turn; other brackets are one
   * when this turn gave every id in them, and never in code, where `a[s1]` is an index. In a text for a tool (`givenOnly`)
   * a mark is double brackets around nothing but ids of this turn.
   */
  private isMark(mark: string, givenOnly: boolean, inCode: boolean): boolean {
    if (mark.startsWith(API_OPEN)) return true;
    const ids = idsIn(mark);
    const given = (id: string): boolean => this.urls.has(id) || this.pages.has(id.replaceAll('-', ''));
    if (givenOnly) return IDS_ALONE.test(mark) && ids.length > 0 && ids.every(given);
    if (!mark.startsWith('[[')) return !inCode && ids.every(given);
    return inCode ? DOUBLE.test(mark) && ids.some(given) : ids.length > 0;
  }

  /** The addresses a mark names: none for one in other brackets than double ones. */
  private addresses(mark: string): string[] {
    if (mark.startsWith(API_OPEN)) return this.api.slice(Number(mark.slice(1, -1))).slice(0, 1);
    return DOUBLE.test(mark) ? idsIn(mark).flatMap((id) => this.urls.get(id) ?? []) : [];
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
