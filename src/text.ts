/** Telegram's limit for one message. */
export const TELEGRAM_MAX_TEXT = 4096;

/** Escapes text for Telegram's HTML parse mode. Every user-supplied value goes through this. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Send options for a message in HTML parse mode with link previews off. */
export const HTML_OPTIONS = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } } as const;

/** Length of an HTML message as Telegram counts it: tags removed and entities decoded. */
export function visibleLength(html: string): number {
  return html.replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot);/g, '_').length;
}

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

/** Shortens text to `max` characters by an ellipsis in the middle; the last `tail` characters stay. */
export function truncateMiddle(text: string, max: number, tail: number): string {
  if (text.length <= max) return text;
  // An end that would start inside a surrogate pair starts after it.
  const end = text.length - tail + (isHighSurrogate(text.charCodeAt(text.length - tail - 1)) ? 1 : 0);
  return truncate(text, max - tail) + text.slice(end);
}

/** Control (Cc) and format (Cf) characters, bidi overrides and zero-width characters included. */
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/gu;
/** The same, except the line feed. */
const CONTROL_OR_FORMAT_BUT_NEWLINE = /(?!\n)[\p{Cc}\p{Cf}]/gu;
/** The same, except the line feed and the two joiners (U+200C, U+200D) that hold an emoji or a word together. */
const CONTROL_OR_FORMAT_BUT_NEWLINE_AND_JOINERS = /(?![\n\u200C\u200D])[\p{Cc}\p{Cf}]/gu;

/**
 * Text for one line of a card: control and format characters removed and
 * every run of whitespace, line breaks included, collapsed to one space.
 */
export function singleLine(text: string): string {
  return text.replace(/\s+/g, ' ').replace(CONTROL_OR_FORMAT, '').replace(/ {2,}/g, ' ').trim();
}

const blockWithout = (dropped: RegExp) => (text: string): string =>
  text
    .replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n')
    .replace(/\t/g, ' ')
    .replace(dropped, '')
    .trim();

/**
 * Multi-line text such as a comment: line breaks kept as "\n", tabs turned
 * into spaces, every other control and format character removed.
 */
export const textBlock = blockWithout(CONTROL_OR_FORMAT_BUT_NEWLINE);

/** As textBlock, with the joiners kept: for words that are matched against a page or written back to it. */
export const joinedTextBlock = blockWithout(CONTROL_OR_FORMAT_BUT_NEWLINE_AND_JOINERS);

/** Apostrophe variants, removed from a name so O'tkir, Oʻtkir and Otkir are one word. */
export const APOSTROPHES = /['\u2018\u2019\u02B9\u02BB\u02BC\u00B4`]/gu;

/** The words of a name: diacritics and apostrophes removed, lowercased, split on anything that is not a letter or digit. */
export function nameWords(name: string): string[] {
  return name
    // Before the normal form too, which makes a space and a mark of an acute accent standing alone.
    .replace(APOSTROPHES, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(APOSTROPHES, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
}

/** A first name as a label: control, invisible and bidi characters, @ and brackets removed, spaces collapsed, at most 64 characters. */
export function safeFirstName(name: string): string {
  const clean = name
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029@()]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64)
    .trim();
  return clean === '' ? 'Someone' : clean;
}
