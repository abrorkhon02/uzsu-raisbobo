import { hasOpenFence, isClosingFence, isOpeningFence } from './html';

/** The emojis a reaction may be, for the person and for Rais; the first six are the quick row. */
export const REACTIONS = ['👍', '❤️', '😂', '🎉', '🤔', '🙏', '🔥', '👏', '😍', '😮', '😢', '👎', '👀', '💯', '✅', '🤝'] as const;

export type Reaction = (typeof REACTIONS)[number];

export const isReaction = (value: unknown): value is Reaction => (REACTIONS as readonly unknown[]).includes(value);

/** A marker that is a line of its own; the emoji never holds `---`, so words between two of them are not taken for it. */
const MARKER_LINE = /^---react:(?:(?!---).)*---$/;

/** A marker at the start of the answer, bare or wrapped in bold or backticks, with whatever else its line holds. */
const LEADING_MARKER = /^[ \t]*(\*\*|__|`)?---react:((?:(?!---).)*)---(\1)?[ \t]*/;

/**
 * The text without a marker that opens its first line, and that marker's emoji. The rest of the line is kept, with the
 * wrapper that only opened before the marker.
 */
function takeLeading(text: string): { rest: string; emoji?: string } {
  const found = LEADING_MARKER.exec(text);
  if (found === null) return { rest: text };
  const [all, open, emoji, close] = found;
  const after = text.slice(all.length);
  const kept = open !== undefined && close === undefined && /^[^\r\n]/.test(after) ? open : '';
  return { rest: kept + after, emoji };
}

/** A text without the marker lines it ends with, unless they stand in a code block. */
export function beforeReaction(text: string): string {
  let cut: number | undefined;
  let end = text.trimEnd().length;
  while (end > 0) {
    const line = text.lastIndexOf('\n', end - 1) + 1;
    if (!MARKER_LINE.test(text.slice(line, end).trim())) break;
    cut = line;
    end = text.slice(0, line).trimEnd().length;
  }
  // Neither a marker line nor an empty one opens or closes a block, so the fences before the first of them decide for all.
  return cut === undefined || hasOpenFence(text.slice(0, cut)) ? text : text.slice(0, cut);
}

/**
 * A model answer without its reaction markers. Only a listed emoji at the start of the first line is Rais's reaction; an
 * unknown one, or a marker line further down, is dropped and ignored. Lines inside a fenced block are the answer's own
 * text, as is a quoted line.
 */
export function takeReaction(text: string): { text: string; reaction?: Reaction } {
  const { rest, emoji } = takeLeading(text);
  let fenced = false;
  let marked = emoji !== undefined;
  const kept = rest.split('\n').filter((line) => {
    if (fenced) {
      fenced = !isClosingFence(line);
      return true;
    }
    if (isOpeningFence(line)) {
      fenced = true;
      return true;
    }
    if (!MARKER_LINE.test(line.trim())) return true;
    marked = true;
    return false;
  });
  if (!marked) return { text };
  return { text: kept.join('\n').trim(), ...(isReaction(emoji) ? { reaction: emoji } : {}) };
}
