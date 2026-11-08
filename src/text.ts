/** Telegram's limit for one message. */
export const TELEGRAM_MAX_TEXT = 4096;

export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Chooses one of several text variants. Tests inject a fixed choice. */
export type Pick = <T>(options: readonly T[]) => T;
export const randomPick: Pick = (options) => options[Math.floor(Math.random() * options.length)]!;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * Splits text into parts of at most `limit` characters (UTF-16 units, as
 * Telegram counts them). A cut prefers the last line break in the second
 * half of a part, then the last space, and never separates a surrogate pair.
 */
export function splitMessage(text: string, limit = TELEGRAM_MAX_TEXT): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(' ', limit);
    if (cut < limit / 2) cut = limit;
    if (isHighSurrogate(rest.charCodeAt(cut - 1))) cut -= 1;
    const part = rest.slice(0, cut).trimEnd();
    if (part.length > 0) parts.push(part);
    rest = rest.slice(cut).replace(/^[\n ]+/, '');
  }
  if (rest.trim().length > 0) parts.push(rest);
  return parts;
}

/** Shortens text to `max` characters, marking the cut with an ellipsis. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = max - 1;
  if (isHighSurrogate(text.charCodeAt(cut - 1))) cut -= 1;
  return `${text.slice(0, cut)}…`;
}
