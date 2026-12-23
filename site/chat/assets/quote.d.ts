/** The plain text of a full answer as its page draws it, on one line. */
export function answerText(markdown: string): string;
/** The quote at a place in that text, cut to the limit; empty when the place does not fit it. */
export function quoteAt(text: string, place: { start: number; end: number }): string;
