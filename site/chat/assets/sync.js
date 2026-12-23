// How an open chat stays in step with the server: when the page checks for news, and how a new read of the history is
// merged into the rows on screen. No page state and no DOM here; chat.js holds both.

/** How often an open chat checks for news, how much slower once the reader has been away, and how far failures stretch it. */
const CHECK_MS = 4000;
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
  if (next.unproven === true) {
    if (next.reaction === undefined) delete result.reaction;
    else result.reaction = next.reaction;
    return result;
  }
  // A row shown whole and one shown in part are different texts of the same answer.
  if (next.closed === true || next.whole !== row.whole || (last !== undefined && last !== next.markdown)) result.markdown = next.markdown;
  for (const key of ['pageId', 'sources', 'reaction', 'card', 'reply', 'summary', 'closed', 'whole', 'unproven']) {
    if (next[key] === undefined) delete result[key];
    else result[key] = next[key];
  }
  // Marks count in one text and one list of sources, and go when either is another.
  const { marks } = result.markdown === next.markdown ? next : JSON.stringify(row.sources) === JSON.stringify(next.sources) ? row : {};
  if (marks === undefined) delete result.marks;
  else result.marks = marks;
  if (row.files === undefined && next.files !== undefined) result.files = next.files;
  if (row.voice === undefined && next.voice !== undefined) result.voice = next.voice;
  return result;
}

/**
 * The rows of the page after a read of the history from the page's oldest row on. The history decides which rows there
 * are and their order, with two exceptions. A row it never held (`readAs` has the text of each it did) is an answer
 * the server gave but did not store, and stays at its time. The page's own unsettled question (`own`, sent under
 * `clientId`) stays the bubble it is, and what the history holds of that send is left out, until `settled`: then the
 * stored question takes the bubble's place.
 */
export function mergeRows(rows, { fresh, origin }, { readAs, own, clientId, running, settled }) {
  const held = new Map(rows.filter((row) => row.local !== true).map((row) => [row.id, row]));
  const mine = (row) => own !== undefined && origin.get(row.id) === clientId;
  const asked = fresh.findLast((row) => row.role === 'user' && mine(row));
  const merged = fresh.flatMap((row) => {
    if (row === asked) return [settled ? { ...refreshed(own, row), id: row.id, localId: own.id, at: row.at, markdown: row.markdown, local: undefined } : own];
    if (mine(row) && !settled) return [];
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
  if (own === undefined || asked !== undefined) return merged;
  // Nothing of the send is stored yet: a running one comes after all that is, a failed one stays below the row it followed.
  if (running) return [...merged, own];
  const ids = new Set(merged.map((row) => row.id));
  const above = rows.slice(0, rows.indexOf(own)).findLast((row) => ids.has(row.id));
  merged.splice(above === undefined ? 0 : merged.findIndex((row) => row.id === above.id) + 1, 0, own);
  return merged;
}

/** Rows as text, each with the reaction `reactionOf` gives it, so that two readings of them can be compared. */
export const printed = (rows, reactionOf) =>
  JSON.stringify(rows.map((row) => Object.entries({ ...row, reaction: reactionOf(row) }).filter(([, value]) => value !== undefined).sort(([one], [two]) => (one < two ? -1 : 1))));

/** Whether the last row is a stored question that nothing on this page is waiting for. */
export const asksElsewhere = (rows, pending) => pending === null && rows.length > 0 && rows[rows.length - 1].role === 'user' && rows[rows.length - 1].local !== true;

/**
 * Keeps an open chat current: `sync` every few seconds while the page is not `asleep`, slower once the reader has been
 * away and after failures (`sync` resolves to false). `start` begins with the next check, `check` catches up at once
 * and brings a page that slept back, `touch` notes that the reader or the chat did something.
 */
export function watchChanges(sync, asleep) {
  let timer = 0;
  let running = false;
  let again = false;
  let failures = 0;
  let active = Date.now();
  const idle = () => Date.now() - active >= IDLE_AFTER_MS;
  const schedule = (ms) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(run, ms);
  };
  const run = async () => {
    window.clearTimeout(timer);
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
    schedule(failures === 0 ? (idle() ? IDLE_CHECK_MS : CHECK_MS) : Math.min(CHECK_MS * 2 ** failures, MAX_CHECK_MS));
  };
  return {
    start: () => schedule(CHECK_MS),
    check() {
      failures = 0;
      void run();
    },
    touch() {
      if (idle() && failures === 0 && !running) schedule(CHECK_MS);
      active = Date.now();
    },
  };
}
