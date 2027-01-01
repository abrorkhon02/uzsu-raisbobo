// The one message of a conversation that waits while Rais answers: what may join it, how it stands above the field and
// how it outlasts the page. When it waits, goes or stays is decided in chat.js, which holds it as `state.waiting`:
//   clientId  the id it is sent under, made when it starts to wait and never changed
//   text, files, voice, bar (its reply bar), pageId (its answer page)
//   mentions  what it names with "@"; absent without any. The names stay in the page's memory: storage gets kind and id
//             (or the words searched for) and nothing else
//   stage     'waiting' while Rais answers, 'due' once that answer is on the page, 'held' after anything else: a held
//             one goes only when the reader sends it, or tries the failed question again and that is answered.
//   behind    the bubble of the question it was held behind, when that question ended without an answer

import { el, icon } from './common.js?v=4c34d4c7f64a';
import { joinPicks, MAX_PICKS } from './mention.js?v=fa8950aeb156';
import { MAX_TEXT_CHARS } from './handoff.js?v=a2e088128397';
import { clock } from './voice.js?v=9c07ed2e1134';

/** Where the waiting messages of this visit are kept, in sessionStorage only. */
export const WAITING_KEY = 'rais.waiting';

/** Where the messages that failed without a connection are kept, for they have to outlast the app. */
export const UNSENT_KEY = 'rais.unsent';

/**
 * `more` added to the waiting message as a new line, or null when the two cannot be one message: a recording holds no
 * text, a message has one quote and one answer page, a follow-up to an answer page and a change of a card take no files,
 * a change of a card names nothing with "@", and the server takes no longer text and no more picks.
 */
export function joinWaiting(first, more, stage) {
  if (first.voice !== undefined || more.voice !== undefined) return null;
  if (first.bar !== null && more.bar !== null) return null;
  if (first.pageId !== null && more.pageId !== null && first.pageId !== more.pageId) return null;
  const text = [first.text, more.text].filter((part) => part !== '').join('\n');
  const files = [...first.files, ...more.files];
  const pageId = first.pageId ?? more.pageId;
  const bar = first.bar ?? more.bar;
  const mentions = joinPicks(first.mentions, more.mentions);
  if (mentions.length > MAX_PICKS || (bar?.revises === true && mentions.length > 0)) return null;
  if (text.length > MAX_TEXT_CHARS || ((pageId !== null || bar?.revises === true) && files.length > 0)) return null;
  return { ...first, text, files, bar, pageId, stage, ...(mentions.length === 0 ? {} : { mentions }) };
}

/** The names of the files in two lines at most; the second one ends with how many more there are. */
function fileLines(files) {
  const rest = files.length - 2;
  return files.slice(0, 2).map((file, at) =>
    at === 1 && rest > 0
      ? el('span', { class: 'wf wfm' }, el('span', { class: 'wfn' }, file.name), el('span', { class: 'wfx' }, `+${rest}`))
      : el('span', { class: 'wf' }, file.name),
  );
}

/** The row above the field: its sign, the words, the names of the files, the pencil and the x. A recording has no pencil. */
export function waitingRow(waiting, chip) {
  const held = waiting.stage === 'held';
  const words = waiting.voice === undefined ? waiting.text : `Voice message, ${clock(waiting.voice.seconds)}`;
  const sign = held ? 'pause' : waiting.voice !== undefined ? 'mic' : waiting.files.length > 0 ? 'file' : 'clock';
  return el(
    'div',
    { class: held ? 'waitrow held' : 'waitrow', role: 'group', 'aria-label': 'Next message' },
    el('span', { class: 'wi', role: 'img', 'aria-label': held ? 'Not sent' : 'Waiting' }, icon(sign, 18)),
    el(
      'span',
      { class: 'wb' },
      ...(held ? [el('span', { class: 'wn', 'aria-hidden': 'true' }, 'Not sent')] : []),
      // The command stands beside its words, outside their two lines, so that the whole of it can be pressed.
      ...(words === '' ? [] : [chip === undefined ? el('span', { class: 'wt' }, words) : el('span', { class: 'wc' }, chip, el('span', { class: 'wt' }, words.slice(chip.children[0].length).trim()))]),
      ...fileLines(waiting.files),
    ),
    ...(waiting.voice === undefined ? [el('button', { class: 'ib', type: 'button', 'aria-label': 'Edit next message', 'data-action': 'waiting-edit' }, icon('edit', 20))] : []),
    el('button', { class: 'ib', type: 'button', 'aria-label': 'Remove next message', 'data-action': 'waiting-remove' }, icon('close', 20)),
  );
}

/** Keeps the text of the messages that wait, each with its conversation; files and recordings do not outlast the page. */
export function keepWaiting(storage, items) {
  try {
    if (items.length === 0) storage?.removeItem(WAITING_KEY);
    else storage?.setItem(WAITING_KEY, JSON.stringify(items));
  } catch {
    // Storage refuses: the messages wait in this page only.
  }
}

/** The messages an earlier visit left waiting. */
export function keptWaiting(storage) {
  try {
    const items = JSON.parse(storage?.getItem(WAITING_KEY) ?? '[]');
    return Array.isArray(items) ? items.filter((item) => typeof item?.text === 'string' && item.text !== '') : [];
  } catch {
    return [];
  }
}

/**
 * The messages the Telegram account `user` could not send for want of a connection, under a key of its own; without an
 * account nothing is kept or read. Another window of the account keeps its messages there too, so a write merges by
 * `clientId` with what stands there now: what this window held and holds no longer was sent or removed here, and what it
 * still holds that is gone from there was sent or removed in the other one.
 */
export function unsentStore(storage, user) {
  const key = user === undefined || user === null ? null : `${UNSENT_KEY}.${user}`;
  /** The ids this window held when it last read or wrote, without those storage did not take. */
  let held = new Set();
  const stored = () => {
    try {
      const items = JSON.parse((key !== null && storage?.getItem(key)) || '[]');
      return Array.isArray(items) ? items.filter((item) => typeof item?.text === 'string' && item.text !== '' && typeof item.clientId === 'string') : [];
    } catch {
      return [];
    }
  };
  const put = (items) => {
    if (items.length === 0) storage?.removeItem(key);
    else storage?.setItem(key, JSON.stringify(items));
  };
  return {
    /** The messages an earlier visit, or another window, left. */
    read() {
      const items = stored();
      held = new Set(items.map((item) => item.clientId));
      return items;
    },
    write(items) {
      if (key === null) return;
      const before = stored();
      const there = new Set(before.map((item) => item.clientId));
      const now = new Map(items.map((item) => [item.clientId, item]));
      const left = before.filter((item) => now.has(item.clientId) || !held.has(item.clientId));
      const added = items.filter((item) => !there.has(item.clientId) && !held.has(item.clientId));
      held = new Set(now.keys());
      /** What storage did not take is not held: it is written once there is room. */
      const refused = (entries) => entries.forEach((item) => held.delete(item.clientId));
      try {
        put([...left.map((item) => now.get(item.clientId) ?? item), ...added]);
      } catch {
        refused(added);
        // Storage refuses: what is new stays in this page only, and nothing sent may stay behind.
        try {
          put(left);
        } catch {
          refused(left);
          try {
            storage.removeItem(key);
          } catch {
            // It refuses this too: nothing more to do.
          }
        }
      }
    },
  };
}
