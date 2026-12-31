import type { StoredSource } from '../store/types';
import { MAX_APP_SOURCES, MAX_SOURCES, sourceTitle, type AnswerSource, type AnswerTier } from './answer';
import { holdsLink, linkAllowed, type LinkPolicy } from './links';
import { notionPageOnWeb } from '../notion/link';
import { truncate } from '../text';

// The one owner of which sources an answer lists: the marker line the model names them with, the choice stored with the
// answer's row, and what one reader sees of it, at first showing and on every later read.

/** Said in both system prompts: how an answer names the sources it rests on. */
export const SOURCES_RULE =
  'Sources: when a knowledge tool or a web search gave you anything for this answer, end the answer with a line of its own, ---sources: <list>---, and nothing after it. The line is always in English and on one line, whatever language the answer is in. The list names only what the answer really rests on, at most 3, separated by commas: the id of a knowledge page, the full address of a web result. Write ---sources: none--- when nothing you were given supports the answer, also when you say that you could not find it, even if you name the pages you looked in. Example: "I can\'t find a dress code in the pages you may read, the FAQ says nothing on it." ends with ---sources: none---. The line is taken off before the person sees the answer: never mention it.';

/** Said right after SOURCES_RULE: how a sentence names the page it rests on. */
export const MARKS_RULE =
  'Marks: every knowledge page you are given carries a short id in `cite`, such as s1. Right behind each sentence that rests on such a page, write its id in double square brackets, also when the sources line leaves the page out: "Sign in at the portal [[s1]]." Two pages behind one sentence are [[s1]][[s2]]. Use only ids given to you in this turn, and only in the answer itself, never in a tool call, a heading, a link or code. Write no mark behind what you know from chat memory, saved facts, names or your own knowledge, and none for a web result, whose place is known without it. The marks are taken off before the person sees the answer: never mention them.';

/** What the model may wrap the marker in. */
const WRAP = /(?:\*\*|__|`{1,3})?/.source;
/** A run of dashes as the model writes them: hyphens, or en or em dashes. */
const DASHES = /(?:-{2,}|[\u2013\u2014]+)/.source;
/** The start of a marker, up to its colon when it has one. */
const OPENER = new RegExp(`${WRAP}(?<![-\\u2013\\u2014])(${DASHES})[ \\t]*(sources?|quellen?)\\b[ \\t]*(:?)`, 'gi');
/** The first dashes after the opener that end a word: those that close the marker. */
const CLOSER = new RegExp(`(?<![-\\u2013\\u2014])${DASHES}${WRAP}(?=\\s|$)`);
/** A line that opens with the marker the prompt asks for. */
const ASKED_LINE = new RegExp(`^[ \\t]*${WRAP}-{3,}[ \\t]*sources?[ \\t]*:`, 'i');
/** A name no reader would write in a sentence: a page id, the short id of a source, an address, or none. */
const PLAIN_NAME = /^(?:https?:\/\/\S+|[0-9a-f-]{32,36}|s\d{1,4}|none)$/i;
/** The longest list read; three addresses fit many times over. */
const MAX_LIST_CHARS = 4000;
/** A line of an unclosed list that holds words instead of names. */
const PROSE_LINE = /[^\s,;]\s+[^\s,;]/;
/** Between two names: white space, or a comma that no address continues after. */
const BETWEEN = /[\s;]+|,(?=\s|https?:|[0-9a-f]{8}-?[0-9a-f]{4}|$)/i;

/** The names one marker holds, none for "none"; undefined when it holds nothing. */
function namesOf(body: string): string[] | undefined {
  const names = body
    .slice(0, MAX_LIST_CHARS)
    .split(BETWEEN)
    .map((name) => name.replace(/^[-*<[("'`]+|[>\])"'`.]+$/g, ''))
    .filter((name) => name !== '');
  if (names.length === 0) return undefined;
  return names.length === 1 && names[0]!.toLowerCase() === 'none' ? [] : names;
}

/** A line without the dashes that close it at its very end; undefined when none do. */
function beforeClosing(line: string): string | undefined {
  const rest = line.trimEnd().replace(/(?:\*\*|__|`{1,3})$/, '');
  let end = rest.length;
  while (rest[end - 1] === '-') end -= 1;
  return rest.length - end < 2 ? undefined : rest.slice(0, end);
}

/** The list of a line that is one closed marker of the asked form and starts with a name no sentence would hold. */
function markerLine(line: string): string | undefined {
  const opener = ASKED_LINE.exec(line);
  if (opener === null) return undefined;
  const body = beforeClosing(line.slice(opener[0].length));
  return body !== undefined && PLAIN_NAME.test(body.trim().slice(0, MAX_LIST_CHARS).split(BETWEEN)[0]!) ? body : undefined;
}

/** A text without the lines that are a closed marker, wherever they stand, and the rule or empty code block left of them; `body` is the list of the last one. */
function withoutMarkerLines(text: string): { text: string; body?: string } {
  const kept: string[] = [];
  let body: string | undefined;
  let after = false;
  let inCode = false;
  for (const line of text.split('\n')) {
    const found = markerLine(line);
    if (found !== undefined) {
      body = found;
      after = true;
      continue;
    }
    if (after && line.trim() === '') {
      kept.push(line);
      continue;
    }
    const fence = /^[ \t]*```/.test(line);
    if (fence) inCode = !inCode;
    if (after && fence && !inCode && /^[ \t]*```[a-z]*[ \t]*$/i.test(kept.at(-1) ?? '')) kept.pop();
    else if (!after || !/^[ \t]*-{3,}[ \t]*$/.test(line)) kept.push(line);
    after = false;
  }
  return { text: kept.join('\n'), ...(body === undefined ? {} : { body }) };
}

/**
 * The marker a text ends with, and the text before it; null when it ends with none. The form the prompt asks for,
 * `---sources: <list>---`, may close the last sentence, or stand on lines of its own as one paragraph, where its closing
 * dashes may be missing, after "source" in the singular only before an id or an address. Any other form (another word, other dashes, no colon) counts only closed, as the last line.
 */
function trailingMarker(text: string): { before: string; used?: string[] } | null {
  const opener = [...text.matchAll(OPENER)].at(-1);
  if (opener === undefined) return null;
  let before = text.slice(0, opener.index);
  let rest = text.slice(opener.index + opener[0].length).trimEnd();
  const ownLine = /(?:^|\n)[ \t]*$/.test(before);
  // A code block that holds nothing but the marker goes with it.
  if (/(?:^|\n)[ \t]*```[a-z]*\s*$/i.test(before) && /\n[ \t]*```$/.test(rest)) {
    before = before.replace(/```[a-z]*\s*$/i, '');
    rest = rest.slice(0, -3).trimEnd();
  }
  const asked = /^-{3,}$/.test(opener[1]!) && /^sources?$/i.test(opener[2]!) && opener[3] === ':';
  let list: string | undefined;
  if (asked && !rest.includes('\n')) list = beforeClosing(rest);
  else {
    const closer = CLOSER.exec(rest);
    if (closer !== null && closer.index + closer[0].length < rest.length) return null;
    if (closer !== null) list = rest.slice(0, closer.index);
  }
  const closed = list !== undefined;
  const body = list ?? rest;
  const oneLine = !body.includes('\n');
  // Only the prompt's own word, with nothing but names behind it: a sentence may end with one source and its address.
  const named = /^sources$/i.test(opener[2]!) && body.trim().slice(0, MAX_LIST_CHARS).split(BETWEEN).every((name) => PLAIN_NAME.test(name));
  const placed = ownLine || (asked && oneLine && (closed || named));
  const formed = asked || (closed && oneLine && (opener[3] === ':' || body === ''));
  const oneParagraph = !/\n[ \t]*\n/.test(body.trim());
  const listOnly = closed || !body.split('\n').slice(1).some((line) => PROSE_LINE.test(line.replace(/^\s*[-*]\s+/, '')));
  if (!placed || !formed || !oneParagraph || !listOnly) return null;
  // "--- Source: the annual report" may be an honest last line: left open, the singular needs a name no sentence holds.
  const first = /^source$/i.test(opener[2]!) && !closed ? namesOf(body)?.[0] : undefined;
  if (first !== undefined && !PLAIN_NAME.test(first)) return null;
  const used = closed ? namesOf(body) : undefined;
  return { before: before.trimEnd(), ...(used === undefined ? {} : { used }) };
}

/** A model answer without its sources marker, also a doubled one, and what the last one names: undefined when there is none or it cannot be read. */
export function takeSources(text: string): { text: string; used?: readonly string[] } {
  const lines = withoutMarkerLines(text);
  const last = trailingMarker(lines.text);
  if (last === null && lines.body === undefined) return { text };
  const used = last === null ? namesOf(lines.body!) : last.used;
  let before = last === null ? lines.text : last.before;
  for (let marker = trailingMarker(before); marker !== null; marker = trailingMarker(before)) before = marker.before;
  return { text: before.trim(), ...(used === undefined ? {} : { used }) };
}

/** The longest title stored with a source. */
const MAX_TITLE_CHARS = 200;

/**
 * The sources an answer may list under its link rule. Which of them stand under one text is decided where that text is
 * shown (`listedSources`). From here on a source without a page id is a web result, so a page without one, which no
 * reader's rights could be checked for, is left out.
 */
export const chosenSources = (sources: readonly AnswerSource[], policy: LinkPolicy): AnswerSource[] =>
  sources.filter(({ url, web, pageId }) => (web === true || pageId !== undefined) && linkAllowed(url, policy));

/**
 * The chosen sources as the answer's row keeps them, with their marks (`placedMarks`) for the row's own text `row`, which
 * is the start of the answer or all of it, and for its page. Without both, as for a Telegram message, no mark is kept.
 */
export const storedSources = (sources: readonly AnswerSource[], { row, page = false }: { row?: string | undefined; page?: boolean } = {}): StoredSource[] =>
  sources.map(({ title, url, pageId, marks = [] }) => {
    const inRow = row === undefined ? [] : marks.filter((at) => at <= row.length);
    return {
      title: truncate(title, MAX_TITLE_CHARS),
      url,
      ...(pageId === undefined ? {} : { pageId }),
      ...(inRow.length === 0 ? {} : { marks: inRow }),
      ...(page && marks.length > 0 ? { pageMarks: marks } : {}),
    };
  });

/** The title and published address of a Notion page members may read now; null for any other page. */
export type MemberPage = (pageId: string) => { title: string; url: string } | null;

/** Who reads a list of sources; without `memberPage` a member sees no Notion page. */
export interface SourceReader {
  tier: AnswerTier;
  memberPage: MemberPage | undefined;
  /**
   * A post, which a whole group reads: judged as a member whatever the tier, and a page shows the title and address members
   * know it by, since an exec's answer stores the workspace address.
   */
  posted?: boolean | undefined;
}

/**
 * A source as this reader may see it now, or none: an exec every one, a member web results and the pages members may read.
 * A Notion page found by the web search is a Notion page: without an id that can be asked for, no member sees it.
 */
function seen<S extends StoredSource>(source: S, { tier, memberPage, posted = false }: SourceReader): S[] {
  if (tier === 'exec' && !posted) return [source];
  const pageId = source.pageId ?? notionPageOnWeb(source.url);
  if (pageId === undefined) return [source];
  const page = memberPage?.(pageId) ?? null;
  if (page === null) return [];
  return [posted ? { ...source, title: truncate(page.title, MAX_TITLE_CHARS), url: page.url } : source];
}

/** The sources that may stand under one text, however many. */
function readableSources<S extends StoredSource>(sources: readonly S[], reader: SourceReader, text: string): S[] {
  const linked = holdsLink(text);
  return sources.filter((source) => !(linked && source.pageId === undefined)).flatMap((source) => seen(source, reader));
}

/**
 * The sources that stand under one Telegram message, as its reader may see them at this moment, the first MAX_SOURCES in
 * the order of their numbers, which is the order given (`placedMarks`). `text` is what the message shows, after the link rule: a web result is listed only when it holds no link.
 */
export const listedSources = <S extends StoredSource>(sources: readonly S[], reader: SourceReader, text: string): S[] => readableSources(sources, reader, text).slice(0, MAX_SOURCES);

/** What a page of the Mini App gets of an answer's sources; empty without any. */
export interface ShownSources {
  /** In the order of their numbers, the first is 1. `ours` marks one of our Notion pages; the page names any other by the site of its address. */
  sources?: { title: string; url: string; ours?: true }[];
  /** The numbers in the text: `n` stands at the UTF-16 offset `at`. None under a single source. */
  marks?: { at: number; n: number }[];
}

/**
 * The sources of one text as the pages of the Mini App get them, numbered for this reader: those cited in the text by their
 * first mark, then the others, at most MAX_APP_SOURCES. A source the reader may not see takes its marks along, and nothing tells that it was there.
 * `places` says which marks belong to the text, those of the row or those of the page.
 */
export function shownSources(sources: readonly StoredSource[], reader: SourceReader, text: string, places: 'marks' | 'pageMarks'): ShownSources {
  const cited = readableSources(sources, reader, text).map((source) => ({ source, at: (source[places] ?? []).filter((at) => at <= text.length) }));
  const first = ({ at }: { at: readonly number[] }): number => at[0] ?? text.length + 1;
  const listed = cited.sort((a, b) => first(a) - first(b)).slice(0, MAX_APP_SOURCES);
  if (listed.length === 0) return {};
  const marks = listed.length < 2 ? [] : listed.flatMap(({ at }, index) => at.map((place) => ({ at: place, n: index + 1 }))).sort((a, b) => a.at - b.at || a.n - b.n);
  return { sources: listed.map(({ source }) => ({ title: sourceTitle(source), url: source.url, ...(source.pageId === undefined ? {} : { ours: true as const }) })), ...(marks.length === 0 ? {} : { marks }) };
}

/** Stored offsets as read back; a list that holds anything else is no list. */
const storedPlaces = (value: unknown): number[] =>
  Array.isArray(value) && value.every((at): at is number => Number.isSafeInteger(at) && at > 0) ? [...new Set(value)].sort((a, b) => a - b) : [];

/** The sources of a stored row as read back; anything malformed is left out. */
export function parseStoredSources(value: unknown): StoredSource[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { title, url, pageId, marks, pageMarks } = entry as Record<string, unknown>;
    if (typeof title !== 'string' || typeof url !== 'string' || !/^https?:\/\//i.test(url) || !URL.canParse(url)) return [];
    if (pageId !== undefined && typeof pageId !== 'string') return [];
    const inRow = storedPlaces(marks);
    const inPage = storedPlaces(pageMarks);
    return [{ title, url, ...(pageId === undefined ? {} : { pageId }), ...(inRow.length === 0 ? {} : { marks: inRow }), ...(inPage.length === 0 ? {} : { pageMarks: inPage }) }];
  });
}
