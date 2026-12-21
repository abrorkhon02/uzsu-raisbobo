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
/** Where the chat marks the start_param page the launch redirect was taken for, so the same link is not followed twice. */
export const STARTED_KEY = 'rais.started';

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

/** The trimmed follow-up entry for one page, or null when the field is empty, over the limit or the page id is malformed. */
export function followUpEntry(pageId, value) {
  if (typeof pageId !== 'string' || !PAGE_ID.test(pageId) || typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length === 0 || text.length > MAX_TEXT_CHARS) return null;
  return { pageId, text };
}

/**
 * Reads and clears the follow-up an answer page stored before sending the reader to the chat. The entry is removed
 * before it is parsed, so a reload never sends it twice. Null when it is missing, malformed or outside the limits.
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
  const { pageId, text } = value;
  if (typeof pageId !== 'string' || !PAGE_ID.test(pageId) || typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_TEXT_CHARS) return null;
  return { pageId, text: trimmed };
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
