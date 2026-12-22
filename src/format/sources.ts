import type { StoredSource } from '../store/types';
import { MAX_SOURCES, type AnswerSource, type AnswerTier } from './answer';
import { filterMarkdownLinks, linkAllowed, type LinkPolicy } from './links';
import { safeUrl } from '../reminders/html';
import { truncate } from '../text';

// The one owner of which sources an answer lists: the marker line the model names them with, the choice stored with the
// answer's row, and what one reader sees of it, at first showing and on every later read.

/** Said in both system prompts: how an answer names the sources it rests on. */
export const SOURCES_RULE =
  'Sources: when a knowledge tool or a web search gave you anything for this answer, end the answer with a line of its own, ---sources: <list>---, and nothing after it. The list names only what the answer really rests on, at most 3, separated by commas: the id of a knowledge page, the full address of a web result. Write ---sources: none--- when nothing you were given supports the answer, also when you say that you could not find it. The line is taken off before the person sees the answer: never mention it.';

/** The marker wherever it stands, bare or wrapped in bold or backticks, to its closing dashes or, cut off, to the end of the line. */
const MARKER = /[ \t]*(?:\*\*|__|`{1,3})?-{3,}[ \t]*sources?[ \t]*:((?:(?!-{3,}(?:\*\*|__|`|\s|$))[^\n])*)(-{3,}(?:\*\*|__|`{1,3})?)?/gi;
/** A marker cut off inside its own word, at the very end. */
const CUT_MARKER = /[ \t]*(?:\*\*|__|`{1,3})?-{3,}[ \t]*s(?:o(?:u(?:r(?:c(?:es?)?)?)?)?)?[ \t]*$/i;
/** The fence left empty when the marker was its only line. */
const EMPTY_FENCE = /(?:^|\n)[ \t]*```[a-z]*[ \t]*\n[ \t]*```[ \t]*$/i;
/** Between two names: white space, or a comma that no address continues after. */
const BETWEEN = /[\s;]+|,(?=\s|https?:|[0-9a-f]{8}-?[0-9a-f]{4}|$)/i;

/** The names one marker holds, none for "none"; undefined when it was cut off or holds nothing. */
function namesOf(body: string, closed: boolean): string[] | undefined {
  const names = body
    .split(BETWEEN)
    .map((name) => name.replace(/^[<[("'`]+|[>\])"'`.]+$/g, ''))
    .filter((name) => name !== '');
  if (!closed || names.length === 0) return undefined;
  return names.length === 1 && names[0]!.toLowerCase() === 'none' ? [] : names;
}

/**
 * A model answer without its sources marker, wherever and however often it stands, and what the last one names:
 * undefined when there is none or it cannot be read.
 */
export function takeSources(text: string): { text: string; used?: readonly string[] } {
  let marked = false;
  let used: string[] | undefined;
  const lines = text.split('\n').flatMap((line) => {
    const rest = line.replace(MARKER, (_whole, body: string, close: string | undefined) => {
      marked = true;
      used = namesOf(body, close !== undefined);
      return '';
    });
    return rest !== line && rest.trim() === '' ? [] : [rest];
  });
  const joined = lines.join('\n');
  const whole = joined.replace(CUT_MARKER, '');
  if (!marked && whole === joined) return { text };
  return { text: whole.replace(EMPTY_FENCE, '').trim(), ...(used === undefined || whole !== joined ? {} : { used }) };
}

/** The longest title stored with a source. */
const MAX_TITLE_CHARS = 200;

/** The sources an answer may list under its link rule. A web result is one only when the answer's own text shows no link. */
export function chosenSources(text: string, sources: readonly AnswerSource[], policy: LinkPolicy): AnswerSource[] {
  const allowed = sources.filter((source) => safeUrl(source.url) !== null && linkAllowed(source.url, policy));
  if (!allowed.some((source) => source.web === true)) return allowed;
  const linked = /\]\(https:/.test(filterMarkdownLinks(text, policy));
  return linked ? allowed.filter((source) => source.web !== true) : allowed;
}

/** The chosen sources as the answer's row keeps them. */
export const storedSources = (sources: readonly AnswerSource[]): StoredSource[] =>
  sources.map(({ title, url, pageId }) => ({ title: truncate(title, MAX_TITLE_CHARS), url, ...(pageId === undefined ? {} : { pageId }) }));

/**
 * What one reader sees of an answer's sources, judged now: anyone but an exec only the pages members may read at this
 * moment, and at most MAX_SOURCES. A page that cannot be judged is left out.
 */
export function shownSources(sources: readonly StoredSource[], reader: AnswerTier, memberVisible: ((pageId: string) => boolean) | undefined): { title: string; url: string }[] {
  return sources
    .filter(({ pageId }) => reader === 'exec' || pageId === undefined || memberVisible?.(pageId) === true)
    .slice(0, MAX_SOURCES)
    .map(({ title, url }) => ({ title, url }));
}

/** The sources of a stored row as read back; anything malformed is left out. */
export function parseStoredSources(value: unknown): StoredSource[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { title, url, pageId } = entry as Record<string, unknown>;
    if (typeof title !== 'string' || typeof url !== 'string' || safeUrl(url) === null) return [];
    return [{ title, url, ...(typeof pageId === 'string' ? { pageId } : {}) }];
  });
}
