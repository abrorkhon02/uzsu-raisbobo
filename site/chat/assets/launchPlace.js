// What a button in Telegram may open the app at: a conversation and a message in it, named by the address of the page, or
// a task or a Notion page, named by a start value. The address is read once. What the ids open is the server's to say;
// here they are only checked for their shape.

const CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MESSAGE = /^-[1-9]\d*$/;
/** How many older pages are read for a message. */
const MOST_PAGES = 10;

/**
 * Takes the place out of the address, so that a reload or Back does not go there again; the hash with the launch data
 * stays. Null when the address names none. `conversation` is null for the main chat, which also stands in for an id of
 * another shape, and then without the message: that one was not of the main chat.
 */
export function takePlace(location, history) {
  const query = new globalThis.URLSearchParams(location.search);
  const chat = query.get('chat');
  const message = query.get('message');
  if (chat === null && message === null) return null;
  query.delete('chat');
  query.delete('message');
  rewrite(location, history, query);
  if (chat !== null && !CONVERSATION.test(chat)) return { conversation: null, message: null };
  const id = MESSAGE.test(message ?? '') ? Number(message) : null;
  return { conversation: chat, message: Number.isSafeInteger(id) ? id : null };
}

/** Puts the address without what was taken out of `query`; the hash with the launch data stays. */
function rewrite(location, history, query) {
  const rest = query.toString();
  history.replaceState(history.state, '', `${location.pathname}${rest === '' ? '' : `?${rest}`}${location.hash}`);
}

/** Whether the address asks for Settings, as the way back from the details form does; taken out of it like the place. */
export function takeSettings(location, history) {
  const query = new globalThis.URLSearchParams(location.search);
  if (query.get('open') !== 'settings') return false;
  query.delete('open');
  rewrite(location, history, query);
  return true;
}

// The same forms as `startValue` in src/format/appLinks.ts: a page by its id, a task by the word its workspace has in its
// Linear address and its key.
const PAGE_START = /^n_([0-9a-f]{32})$/;
const TASK_START = /^t_([a-z0-9-]+)_([A-Z0-9]+-\d+)$/;
const START_MAX = 64;

const QUESTION_START = /^question-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const POSITION_START = /^position-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

const HAND_START = /^hand-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** The card of a leaving whose tasks a start value asks to hand over; null for any other value. */
export function startHandOver(value) {
  const found = typeof value === 'string' ? HAND_START.exec(value) : null;
  return found === null ? null : found[1];
}

/** The claim a start value asks to adjust; null for any other value. */
export function startPosition(value) {
  const found = typeof value === 'string' ? POSITION_START.exec(value) : null;
  return found === null ? null : found[1];
}

/** What a start value of the questions names: the list, or one question by its `id`; null for any other value. */
export function startQuestion(value) {
  if (value === 'questions') return {};
  const found = typeof value === 'string' ? QUESTION_START.exec(value) : null;
  return found === null ? null : { id: found[1] };
}

/** The address of what a start value names, made of the value alone; null for any other value. */
export function startAddress(value) {
  if (typeof value !== 'string' || value.length > START_MAX) return null;
  const page = PAGE_START.exec(value);
  if (page !== null) return `https://www.notion.so/${page[1]}`;
  const task = TASK_START.exec(value);
  return task === null ? null : `https://linear.app/${task[1]}/issue/${task[2]}`;
}

/** The start value the button of a private chat puts into the address, taken out of it like the place. */
export function takeTarget(location, history) {
  const query = new globalThis.URLSearchParams(location.search);
  const value = query.get('target');
  if (value === null) return null;
  query.delete('target');
  rewrite(location, history, query);
  return value;
}

/**
 * Goes to `message` in `chat` once, reading older pages until it is there. `step` is called after every draw of the
 * chat, `drawn()` says whether its messages are on the page, `jump` shows one, and `drop` gives up, as the reader's own
 * move does.
 */
export function messageJump(message, { chat, drawn, jump }) {
  let pages = 0;
  let waits = true;
  const drop = () => {
    waits = false;
  };
  const go = () => {
    const { phase, rows, hasMore, olderBusy, olderFailed, pending, tray } = chat.state;
    // A first read that failed may still succeed by Retry.
    if (!waits || phase === 'loading' || phase === 'failed') return;
    if (phase !== 'ready' || pending !== null || tray.length > 0) return drop();
    if (rows.some((row) => row.id === message)) {
      if (!drawn()) return;
      drop();
      jump(message);
      return;
    }
    if (olderBusy) return;
    if (!hasMore || olderFailed || pages === MOST_PAGES) return drop();
    pages += 1;
    void chat.loadOlder();
  };
  // Not within the draw that calls it, since each of these steps draws again.
  return { drop, step: () => waits && globalThis.queueMicrotask(go) };
}
