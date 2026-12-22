import { isClosingFence, isOpeningFence } from './html';

/** The emojis a reaction may be, for the person and for Rais; the first six are the quick row. */
export const REACTIONS = ['👍', '❤️', '😂', '🎉', '🤔', '🙏', '🔥', '👏', '😍', '😮', '😢', '👎', '👀', '💯', '✅', '🤝'] as const;

export type Reaction = (typeof REACTIONS)[number];

export const isReaction = (value: unknown): value is Reaction => (REACTIONS as readonly unknown[]).includes(value);

const MARKER = /^---react:(.*)---$/;

/**
 * A model answer without its reaction marker lines. Only a listed emoji on the first line is Rais's reaction; an unknown
 * one, or a marker line further down, is dropped and ignored. Lines inside a fenced block are the answer's own text.
 */
export function takeReaction(text: string): { text: string; reaction?: Reaction } {
  let fenced = false;
  let marked = false;
  let reaction: Reaction | undefined;
  const kept = text.split('\n').filter((line, index) => {
    if (fenced) {
      fenced = !isClosingFence(line);
      return true;
    }
    if (isOpeningFence(line)) {
      fenced = true;
      return true;
    }
    const marker = MARKER.exec(line.trim());
    if (marker === null) return true;
    marked = true;
    if (index === 0 && isReaction(marker[1])) reaction = marker[1];
    return false;
  });
  if (!marked) return { text };
  return { text: kept.join('\n').trim(), ...(reaction === undefined ? {} : { reaction }) };
}
