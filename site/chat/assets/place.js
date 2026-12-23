// The reader's place in the list of messages: the message at the top of the view and how far it stands from that top, or
// the end. It is the one rule for whatever re-wraps the list, the menu beside the chat and a window of another width.
// The place is noted while the person reads, since a window that has changed is laid out anew before anything is told.

/**
 * `list` scrolls, `covered` px at its top lie under the header and `shift(node)` is how far a move under way shows a node
 * from where it is laid out. `atEnd()` says whether the reader is at the end and
 * `toEnd()` goes there. `fit()` brings what folds by its height in line with the width. While `moving()` is true a finger
 * or a jump has the list, and it is left alone.
 */
export function readingPlace({ list, covered, shift, atEnd, toEnd, fit, moving }) {
  /** `{ node, offset }`, or `{ end: true }`. */
  let kept = null;
  /** Where the list stood once the place was put back, so that its own scroll is not taken for the reader's. */
  let left = null;
  let width = globalThis.innerWidth;

  const offsetOf = (node) => node.getBoundingClientRect().top - shift(node) - list.getBoundingClientRect().top;

  const read = () => {
    if (atEnd()) return { end: true };
    const seen = list.getBoundingClientRect().top + covered;
    // What is only seen going is nobody's place.
    const node = [...list.children].find((child) => !child.inert && child.getBoundingClientRect().bottom - shift(child) > seen);
    return node === undefined ? null : { node, offset: offsetOf(node) };
  };

  const untouched = () => left !== null && kept?.node?.parentNode === list && list.scrollTop === left.at && Math.abs(offsetOf(kept.node) - left.offset) < 1;

  const note = () => {
    // A window of another width shows nobody's place until the kept one is put back.
    if (globalThis.innerWidth !== width || untouched()) return;
    left = null;
    kept = read();
  };

  const put = () => {
    width = globalThis.innerWidth;
    fit();
    if (kept === null || moving()) return;
    if (kept.end) return toEnd();
    const { node, offset } = kept;
    if (node.parentNode !== list) return;
    // A message that became shorter than what had been passed of it keeps its last line in view.
    const least = covered + 1 - node.getBoundingClientRect().height;
    list.scrollTop += offsetOf(node) - Math.max(offset, Math.min(least, 0));
    // The place itself stays as it was read: a window turned and turned back ends where it began.
    left = { at: list.scrollTop, offset: offsetOf(node) };
  };

  return {
    note,
    /** Puts the place back once the window is of another width. */
    rewrapped() {
      if (globalThis.innerWidth !== width) put();
    },
    /** Makes `change`, which gives the list another width, and leaves the reader where they were. */
    across(change) {
      note();
      change();
      put();
    },
  };
}
