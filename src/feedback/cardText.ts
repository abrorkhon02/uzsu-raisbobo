import { escapeHtml, TELEGRAM_MAX_TEXT, visibleLength } from '../text';
import { feedbackCopy as copy } from './copy';

/** A bold title with a text under it, in HTML. */
export const entry = (title: string, text: string | null): string => `<b>${escapeHtml(title)}</b>${text === null ? '' : `\n${escapeHtml(text)}`}`;

/**
 * `fixed` and then the entries of `groups`, each oldest first, as one message of Telegram. What does not fit is left out
 * from the last group on, the oldest first, and one line says how many entries that are.
 */
export function fitted(fixed: readonly string[], groups: readonly (readonly string[])[]): string {
  const kept = groups.map((entries) => [...entries]);
  const draw = (leftOut: number): string => [...fixed, ...(leftOut === 0 ? [] : [copy.leftOut(leftOut)]), ...kept.flat()].join('\n\n');
  let leftOut = 0;
  // The line that says how many are left out needs room as well.
  let over = visibleLength(draw(0)) <= TELEGRAM_MAX_TEXT ? 0 : visibleLength(draw(kept.flat().length)) - TELEGRAM_MAX_TEXT;
  while (over > 0) {
    const oldest = kept.findLast((entries) => entries.length > 0)?.shift();
    if (oldest === undefined) break;
    over -= visibleLength(oldest) + 2;
    leftOut += 1;
  }
  return draw(leftOut);
}
