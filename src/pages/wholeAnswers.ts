import { isBriefCard } from '../brief/card';
import { shownText, titleCount } from '../format/quotedWords';
import { hasTable, isListItem } from './answerPages';

// How the Mini App shows an answer: whole, or in the main chat as its first part when it is long, and whether the way
// into a thread stands under it. The server decides it for every row; the page only draws.

/** An answer longer than this shows its first part in the main chat. */
export const WHOLE_MAX_CHARS = 1200;
/** A complex answer of at least this many characters may be offered a thread. */
export const OFFER_MIN_CHARS = 600;
/** A list of this many items makes an answer complex. */
export const OFFER_MIN_LIST_ITEMS = 4;

/** Links in parentheses, which the page takes out of the text into the line of sources; after a colon they stay. */
const SOURCE_GROUP = /(?<![:(][^\S\n]*)[^\S\n]*\((?:\[[^[\]\n]+\]\(https?:[^\s()]+\)[,;]?[^\S\n]*)+\)/g;

/** The characters a reader sees of an answer: no markup, no addresses, no sources. */
export const shownLength = (markdown: string): number => shownText(markdown.replace(SOURCE_GROUP, '')).trim().length;

/** The items of the longest list; blank and indented lines go on with it. */
function longestList(markdown: string): number {
  let longest = 0;
  let items = 0;
  for (const line of markdown.split('\n')) {
    if (isListItem(line)) items += 1;
    else if (/^\S/.test(line)) items = 0;
    longest = Math.max(longest, items);
  }
  return longest;
}

/** Whether an answer covers several points: a list of OFFER_MIN_LIST_ITEMS items, a table, or two headings. */
export function isComplex(markdown: string): boolean {
  const prose = markdown.replace(/^\s*```[\s\S]*?(?:^\s*```[^\S\n]*$|$(?![\s\S]))/gm, '');
  return longestList(prose) >= OFFER_MIN_LIST_ITEMS || hasTable(prose) || titleCount(prose) >= 2;
}

/** Whether an answer is too long to stand whole in the main chat. */
export const isLong = (markdown: string): boolean => shownLength(markdown) > WHOLE_MAX_CHARS;

/** Whether a thread may be offered under an answer of the main chat, by its text alone. */
export function isOfferable(markdown: string): boolean {
  const length = shownLength(markdown);
  return length >= OFFER_MIN_CHARS && length <= WHOLE_MAX_CHARS && isComplex(markdown);
}

/** An answer of a conversation as its reader may see it now. */
export interface ReadAnswer {
  id: number;
  at: Date;
  /** Its whole text; undefined when its page is gone or does not open. */
  text: string | undefined;
  /** When the first standing thread was started from it. */
  threadAt?: Date | undefined;
}

export interface AnswerShape {
  whole: boolean;
  /** `button` under a first part, `offer` under a whole answer that may be worth a thread. */
  thread?: 'button' | 'offer';
}

/**
 * How each answer of one conversation shows, by id; `answers` oldest first. A separate chat and a thread show all whole.
 * In the main chat an offer is left out right after one that was ignored: no thread was started from that answer before
 * the next one came. A thread started later changes nothing below it. Nothing is stored of an offer, so once a thread is
 * deleted its answer counts as ignored, and the offers below it may move by one.
 */
export function answerShapes(answers: readonly ReadAnswer[], main: boolean): Map<number, AnswerShape> {
  const shapes = new Map<number, AnswerShape>();
  let offered: ReadAnswer | undefined;
  for (const answer of answers) {
    const { id, at, text, threadAt } = answer;
    const ignored = offered !== undefined && (offered.threadAt === undefined || offered.threadAt > at);
    offered = undefined;
    if (text === undefined) shapes.set(id, { whole: false });
    else if (!main || isBriefCard(text)) shapes.set(id, { whole: true });
    else if (isLong(text)) shapes.set(id, { whole: false, thread: 'button' });
    else {
      if (!ignored && isOfferable(text)) offered = answer;
      // An answer that has its thread shows the line of that thread instead.
      shapes.set(id, { whole: true, ...(offered !== undefined && threadAt === undefined ? { thread: 'offer' as const } : {}) });
    }
  }
  return shapes;
}
