// What the Mini App's pages hand each other through sessionStorage, shared so the storage keys, the follow-up payload
// shape, the length limits and the answer page id rule live in one module.

/** The stored answer page id: 128 random bits as 22 base64url characters. */
export const PAGE_ID = /^[A-Za-z0-9_-]{22}$/;
/** The longest follow-up and chat question the server takes. */
export const MAX_TEXT_CHARS = 4000;
/** The longest quote a reply carries, after trimming. */
export const MAX_QUOTE_CHARS = 500;
/** Message ids are stored as 32-bit integers; the visibility read looks one id past the answer. */
export const MIN_MESSAGE_ID = -2147483648;
export const MAX_MESSAGE_ID = 2147483646;
/** Where an answer page leaves the follow-up for the chat, in sessionStorage only. */
export const FOLLOWUP_KEY = 'rais.followup';
/** Where the chat marks the answer page it opened, so the page's Back button returns through history. */
export const FROM_CHAT_KEY = 'rais.fromChat';
/** Where the chat marks the launch and start_param the redirect was taken for, so one launch is not redirected twice. */
export const STARTED_KEY = 'rais.started';

/** Where an answer page leaves its own address as it opens the app at a task or a page, and the app leaves it for the way back. */
export const CAME_KEY = 'rais.came';
/** Where a message the chat could not send before the details form waits for the chat, in sessionStorage only. */
export const DRAFT_KEY = 'rais.draft';

/** The session storage, or undefined where the WebView refuses it: every caller treats undefined as nothing stored. */
export function sessionStore() {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

/** Whether a value is a place in the plain text of an answer: its start and its end. */
const isPlace = (value) => value !== null && typeof value === 'object' && Number.isSafeInteger(value.start) && Number.isSafeInteger(value.end) && value.start >= 0 && value.start < value.end;

/**
 * The trimmed follow-up entry for one page, or null when the field is empty, over the limit or the page id is malformed.
 * `quote` is where the quoted words stand in the page's plain text; the words themselves are never handed over.
 */
export function followUpEntry(pageId, value, quote) {
  if (typeof pageId !== 'string' || !PAGE_ID.test(pageId) || typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length === 0 || text.length > MAX_TEXT_CHARS) return null;
  return { pageId, text, ...(isPlace(quote) ? { quote: { start: quote.start, end: quote.end } } : {}) };
}

/**
 * Reads and clears the follow-up an answer page stored before sending the reader to the chat. The entry is removed
 * before it is parsed, so a reload never sends it twice. Null when it is missing, malformed or outside the limits;
 * `{ feedback: true }` when the page sent the reader to the feedback form instead.
 */
export function takeFollowUp(storage) {
  if (storage === undefined) return null;
  let raw;
  try {
    raw = storage.getItem(FOLLOWUP_KEY);
    storage.removeItem(FOLLOWUP_KEY);
  } catch {
    return null;
  }
  if (typeof raw !== 'string') return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  if (value.feedback === true) return { feedback: true };
  return followUpEntry(value.pageId, value.text, value.quote);
}

/** Marks an answer page opened from the chat, so its Back button uses history; false for any other link or when storage refuses. */
export function markFromChat(storage, href) {
  if (storage === undefined) return false;
  const id = typeof href === 'string' && href.startsWith('/a/') ? href.slice(3) : '';
  if (!PAGE_ID.test(id)) return false;
  try {
    storage.setItem(FROM_CHAT_KEY, id);
    return true;
  } catch {
    return false;
  }
}

/**
 * Takes the note of an answer page, once: its path as `page`, the start value it opened the app at as `target` (null on
 * the way back), how far it was scrolled and whether the chat had opened it. Null when there is none.
 */
export function takeCame(storage) {
  let value;
  try {
    const raw = storage?.getItem(CAME_KEY);
    if (typeof raw !== 'string') return null;
    storage.removeItem(CAME_KEY);
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const { page, target, y, chat } = value ?? {};
  if (typeof page !== 'string' || !page.startsWith('/a/') || !PAGE_ID.test(page.slice(3))) return null;
  return { page, target: typeof target === 'string' ? target : null, y: Number.isFinite(y) && y > 0 ? y : 0, chat: chat === true };
}

/** Takes the chat's mark on arrival, so it describes only this visit: true when the chat opened this answer page. */
export function takeFromChat(storage, pageId) {
  if (storage === undefined) return false;
  try {
    const marked = storage.getItem(FROM_CHAT_KEY) ?? null;
    if (marked !== null) storage.removeItem(FROM_CHAT_KEY);
    return marked === pageId;
  } catch {
    return false;
  }
}

/** A key with its dashes, however they are spaced. It needs no digit: nothing else is written like this. */
const DASHED = /(?<![a-z0-9])[a-z0-9]{4}(?:\s*\p{Pd}\s*[a-z0-9]{4}){3}(?![a-z0-9])/iu;
/** Every place where sixteen letters or digits stand in one piece or in four groups, also where two places overlap. */
const UNDASHED = /(?<![a-z0-9])(?=([a-z0-9]{4}(?:\s*[a-z0-9]{4}){3})(?![a-z0-9]))/giu;
/** What may stand between the parts of a key that was typed, copied or spoken: spaces, dashes and the punctuation of a transcript. */
const BETWEEN = /^[\s\u200B\u2060\u2212\p{Pd},.;:]*$/u;
/** Whether a part of a key has both a letter and a digit. */
const mixes = (part) => /[a-z]/i.test(part) && /\d/.test(part);

/**
 * The key that stands in more than four parts, or with `, . ; :` between them, found as `candidatesIn` of
 * src/feedback/keys.ts finds it, or null. It needs a digit, and either single characters or two groups of four that mix
 * letters and digits, since a list or a sentence with numbers adds up to sixteen too. Short words beside a key add up
 * to sixteen as well, so of several places the one with the most such groups counts, then the one with the longer start.
 */
function spelledKey(text) {
  const parts = [...text.matchAll(/[a-z0-9]+/gi)];
  let best = null;
  for (let first = 0; first < parts.length; first += 1) {
    const taken = [];
    let length = 0;
    let marked = false;
    let end = 0;
    for (const { 0: part, index } of parts.slice(first, first + 16)) {
      const between = taken.length === 0 ? '' : text.slice(end, index);
      if (!BETWEEN.test(between)) break;
      marked ||= /[,.;:]/.test(between);
      taken.push(part);
      length += part.length;
      end = index + part.length;
      if (length >= 16) break;
    }
    if (length !== 16 || (taken.length <= 4 && !marked) || !/\d/.test(taken.join(''))) continue;
    const mixed = taken.filter((part) => part.length === 4 && mixes(part)).length;
    if (mixed < 2 && !taken.every((part) => part.length === 1)) continue;
    const head = taken[0].length;
    if (best === null || mixed > best.mixed || (mixed === best.mixed && head > best.head)) best = { key: text.slice(parts[first].index, end), mixed, head };
  }
  return best;
}

/**
 * The access key a text seems to hold, as it stands there, or null. Without dashes it needs a digit, since four short
 * words look like that too; with spaces it also has to have two groups that mix letters and digits, or be the whole
 * message, since a year among short words or an account number looks like that too. In more parts, or with punctuation
 * between them, `spelledKey` decides.
 */
export function keyShaped(text) {
  const dashed = DASHED.exec(text);
  if (dashed !== null) return dashed[0];
  const whole = text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  let key = null;
  let most = -1;
  for (const [, found] of text.matchAll(UNDASHED)) {
    if (!/\d/.test(found)) continue;
    const groups = found.replace(/\s+/g, '').match(/.{4}/g);
    const mixed = /\s/.test(found) ? groups.filter(mixes).length : groups.length;
    if ((mixed >= 2 || found === whole) && mixed > most) [key, most] = [found, mixed];
  }
  const spelled = spelledKey(text);
  return spelled !== null && spelled.mixed > most ? spelled.key : key;
}
