// Helpers for the Telegram HTML parse mode used by the Goose takeover. Every
// Linear or user-supplied value goes through escapeHtml (directly or through
// link) before it is sent.

export type { Sleep } from '../text';

/** Escapes text for Telegram's HTML parse mode. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export const bold = (html: string): string => `<b>${html}</b>`;

/** The first `length` UTF-16 units of the text, without half of a surrogate pair at the end. */
function sliceWhole(text: string, length: number): string {
  const part = text.slice(0, length);
  return /[\uD800-\uDBFF]$/.test(part) ? part.slice(0, -1) : part;
}

/** Shortens text to at most `max` characters, ending in an ellipsis when cut. Never splits an emoji. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${sliceWhole(text, Math.max(0, max - 1)).trimEnd()}…`;
}

/** Longest title in a message of the group, whole title or not. */
export const TITLE_MAX = 42;

/**
 * Shortens a title to at most `max` characters including the ellipsis, at a
 * word boundary when the cut leaves a reasonable part of the title, and
 * ending without dangling punctuation.
 */
export function cutTitle(title: string, max: number = TITLE_MAX): string {
  const text = oneLine(title);
  if (text.length <= max) return text;
  const room = max - 1;
  let cut = sliceWhole(text, room);
  // The cut fell inside a word: step back to the previous space, unless that would drop most of the title.
  if (text[room] !== ' ') {
    const space = cut.lastIndexOf(' ');
    if (space >= room / 2) cut = cut.slice(0, space);
  }
  return `${cut.replace(/[\s,;:.\-–(]+$/u, '')}…`;
}

/** Collapses line breaks and runs of spaces, so a Linear title stays on one line. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Only absolute https links are put into messages and buttons. */
export function safeUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** An HTML link; the label is escaped. Falls back to the plain label when the URL is not https. */
export function link(url: string, label: string): string {
  const safe = safeUrl(url);
  return safe ? `<a href="${escapeHtml(safe)}">${escapeHtml(label)}</a>` : escapeHtml(label);
}

/** Length of an HTML message as Telegram counts it: tags removed and entities decoded. */
export function visibleLength(html: string): number {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot);/g, '_').length;
}

/** Send options for a message in HTML parse mode with link previews off. */
export const HTML_OPTIONS = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } } as const;
