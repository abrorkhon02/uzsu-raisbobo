// The place the address of the page may name when a button in Telegram opened it: a conversation and a message in it.
// The address is read once. What the ids open is the server's to say; here they are only checked for their shape.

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
