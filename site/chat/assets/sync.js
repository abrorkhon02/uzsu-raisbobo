// How an open chat stays in step with the server: when the page checks for news, and how a new read of the history is
// merged into the rows on screen. No page state and no DOM here; chat.js holds both.

import { refreshedMemory } from './memory.js?v=f563cedaf268';

/** How often an open chat checks for news, how much slower once the reader has been away, and how far failures stretch it. */
const CHECK_MS = 4000;
const QUICK_CHECK_MS = 1500;
const IDLE_CHECK_MS = 15000;
const IDLE_AFTER_MS = 2 * 60 * 1000;
const MAX_CHECK_MS = 60000;

/** The history's order: by time, then by id. */
export const byAge = (one, two) => (one.at === two.at ? one.id - two.id : one.at < two.at ? -1 : 1);

/**
 * A row on the page brought up to date from the history. What only this visit holds stays: the time the row was drawn
 * with, its local id, its recording and its files. Its sources are those of the history, which lists only what the reader
 * may open now: none there means none here. `last` is the text the history gave before, undefined for a row it never gave: the server may store a shorter text than the one it answered
 * with, so the page's text goes only when the stored one changes, or when the page of a summary no longer opens. Of a row
 * whose page could not be judged just now, all that depends on that page stays as it is shown.
 */
function refreshed(row, next, last) {
  const result = { ...row };
  // What was noted stands apart from the answer and its page. A question's own lines (`noted`) are not in the history.
  const memory = refreshedMemory(row.memory, next.memory);
  if (memory.length === 0) delete result.memory;
  else result.memory = memory;
  if (next.unproven === true) {
    if (next.reaction === undefined) delete result.reaction;
    else result.reaction = next.reaction;
    return result;
  }
  // A row shown whole and one shown in part are different texts of the same answer.
  if (next.closed === true || next.whole !== row.whole || (last !== undefined && last !== next.markdown)) result.markdown = next.markdown;
  for (const key of ['pageId', 'sources', 'reaction', 'card', 'reply', 'summary', 'closed', 'whole', 'full', 'thread', 'unproven']) {
    if (next[key] === undefined) delete result[key];
    else result[key] = next[key];
  }
  // Marks count in one text and one list of sources, and go when either is another.
  const { marks } = result.markdown === next.markdown ? next : JSON.stringify(row.sources) === JSON.stringify(next.sources) ? row : {};
  if (marks === undefined) delete result.marks;
  else result.marks = marks;
  // A read without the picks could not name them: the ones shown stay.
  if (next.mentions !== undefined) result.mentions = next.mentions;
  if (row.files === undefined && next.files !== undefined) result.files = next.files;
  if (row.voice === undefined && next.voice !== undefined) result.voice = next.voice;
  return result;
}

/**
 * The rows of the page after a read of the history from the page's oldest row on. The history decides which rows there
 * are and their order, with two exceptions. A row it never held (`readAs` has the text of each it did) is an answer
 * the server gave but did not store, and stays at its time. The page's own unsettled questions (`own`, each the `bubble`
 * of a send under `clientId`) stay the bubbles they are, and what the history holds of those sends is left out, until one
 * is `settled`: then the stored question takes the bubble's place.
 */
export function mergeRows(rows, { fresh, origin }, { readAs, own }) {
  const held = new Map(rows.filter((row) => row.local !== true).map((row) => [row.id, row]));
  const sends = new Map(own.map((item) => [item.clientId, { ...item, asked: fresh.findLast((row) => row.role === 'user' && origin.get(row.id) === item.clientId) }]));
  const merged = fresh.flatMap((row) => {
    const mine = sends.get(origin.get(row.id));
    if (mine !== undefined && row === mine.asked && mine.settled) return [{ ...refreshed(mine.bubble, row), id: row.id, localId: mine.bubble.id, at: row.at, markdown: row.markdown, local: undefined }];
    // Under way and stored already: the bubble knows its row, so that it can be copied and deleted before the answer.
    if (mine !== undefined && row === mine.asked && mine.running) return [{ ...mine.bubble, storedId: row.id }];
    if (mine !== undefined && !mine.settled) return [];
    const old = held.get(row.id);
    return [old === undefined ? row : refreshed(old, row, readAs.get(row.id))];
  });
  const read = new Set(fresh.map((row) => row.id));
  for (const row of held.values()) {
    if (read.has(row.id) || readAs.has(row.id)) continue;
    let at = merged.length;
    while (at > 0 && (merged[at - 1].local === true || byAge(merged[at - 1], row) > 0)) at -= 1;
    merged.splice(at, 0, row);
  }
  // A running send nothing is stored of comes after all that is; one not sent stays below the row it followed, stored or not.
  const open = [...sends.values()].filter((item) => !item.settled);
  merged.push(...open.filter((item) => item.running && item.asked === undefined).map((item) => item.bubble));
  return placeUnsent(merged, rows, open.filter((item) => !item.running).map((item) => ({ localId: item.bubble.id })));
}

/**
 * Puts the bubbles of the questions not sent into `placed`, each below the row it follows in `rows`. That row may be a
 * bubble there and the stored question here, which keeps the bubble's id as `localId`, and an answer goes with its question.
 */
export function placeUnsent(placed, rows, unsent) {
  const waits = new Set(unsent.map((item) => item.localId));
  const result = [...placed];
  rows.forEach((row, at) => {
    if (!waits.has(row.id)) return;
    const placeOf = (item) => result.findIndex((other) => other.id === item.id || other.localId === item.id);
    const above = rows.slice(0, at).findLast((item) => placeOf(item) >= 0);
    let below = above === undefined ? 0 : placeOf(above) + 1;
    if (above?.role === 'user') while (result[below]?.role === 'rais') below += 1;
    result.splice(below, 0, row);
  });
  return result;
}

/** Rows as text, each with the reaction `reactionOf` gives it, so that two readings of them can be compared. */
export const printed = (rows, reactionOf) =>
  JSON.stringify(rows.map((row) => Object.entries({ ...row, reaction: reactionOf(row) }).filter(([, value]) => value !== undefined).sort(([one], [two]) => (one < two ? -1 : 1))));

/** Whether the last row is a stored question that nothing on this page is waiting for. */
export const asksElsewhere = (rows, pending) => pending === null && rows.length > 0 && rows[rows.length - 1].role === 'user' && rows[rows.length - 1].local !== true;

/**
 * Keeps an open chat current: `sync` every few seconds while the page is not `asleep`, slower once the reader has been
 * away and after failures (`sync` resolves to false), faster while `quick` says an answer is being made. `start` begins
 * with the next check, `check` catches up at once and brings a page that slept back, `hurry` brings the next check
 * forward to the quick pace, `touch` notes that the reader or the chat did something.
 */
export function watchChanges(sync, asleep, quick = () => false) {
  let timer = 0;
  let due = 0;
  let running = false;
  let again = false;
  let failures = 0;
  let active = Date.now();
  const idle = () => Date.now() - active >= IDLE_AFTER_MS;
  const schedule = (ms) => {
    window.clearTimeout(timer);
    due = Date.now() + ms;
    timer = window.setTimeout(run, ms);
  };
  const run = async () => {
    window.clearTimeout(timer);
    due = 0;
    if (asleep()) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    const ok = await sync().catch(() => false);
    running = false;
    failures = ok ? 0 : failures + 1;
    if (again) {
      again = false;
      return run();
    }
    const pace = quick() ? QUICK_CHECK_MS : idle() ? IDLE_CHECK_MS : CHECK_MS;
    schedule(failures === 0 ? pace : Math.min(CHECK_MS * 2 ** failures, MAX_CHECK_MS));
  };
  return {
    start: () => schedule(CHECK_MS),
    check() {
      failures = 0;
      void run();
    },
    hurry() {
      // Only a later timer moves: a running check sets the next one itself, and failures keep their pause.
      if (quick() && failures === 0 && !running && due - Date.now() > QUICK_CHECK_MS) schedule(QUICK_CHECK_MS);
    },
    touch() {
      if (idle() && failures === 0 && !running) schedule(CHECK_MS);
      active = Date.now();
    },
  };
}
