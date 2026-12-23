// What Rais noted: the lines under an answer. Trees are mounted by the Markdown module, so the text of a note reaches
// the page only as a text node.

import { el, icon } from './common.js?v=4c3843422647';

export const NOTE_CHANGED = 'This note has changed since, or it is gone.';
export const NOTE_FULL = 'Memory is full. Delete a note first.';
export const NOTE_UNDO_FAILED = 'That did not work. Try again.';

const WORDS = { remembered: 'Remembered', updated: 'Updated memory', forgot: 'Forgot' };
const CHANGE = /^[A-Za-z0-9_-]{1,64}$/;
const isChange = (value) => typeof value === 'string' && CHANGE.test(value);

/** What names a line on this page: its change, or the first of those it counts. */
export const lineKey = (line) => line.change ?? line.changes[0];

/** The lines a message came with, keeping only those that can be drawn. */
export function memoryOf(value) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((line) => {
    if (line === null || typeof line !== 'object' || !Object.hasOwn(WORDS, line.verb)) return [];
    if (line.verb === 'forgot' && Array.isArray(line.changes)) {
      return Number.isSafeInteger(line.count) && line.changes.length > 0 && line.changes.every(isChange) ? [{ verb: 'forgot', count: line.count, changes: [...line.changes] }] : [];
    }
    return isChange(line.change) && typeof line.text === 'string' ? [{ change: line.change, verb: line.verb, text: line.text, undoable: line.undoable === true }] : [];
  });
}

/**
 * The lines of a row brought up to date from the history. It no longer lists a change that was taken back, so a line
 * taken back on this page stays where it stood, and a line whose arrow was refused stays without one.
 */
export function refreshedMemory(old = [], next = []) {
  const fresh = new Map(next.map((line) => [lineKey(line), line]));
  const kept = old.flatMap((line) => {
    const key = lineKey(line);
    const now = fresh.get(key);
    fresh.delete(key);
    if (line.undone === true) return [line];
    if (now === undefined) return [];
    return [line.gone === true ? { ...now, gone: true } : now];
  });
  return [...kept, ...fresh.values()];
}

function wordsOf(line) {
  const what = line.changes === undefined ? line.text : `${line.count} notes`;
  if (line.undone !== true) return `${WORDS[line.verb]}: ${what}`;
  return `${line.verb === 'remembered' ? 'Not remembered' : 'Kept'}: ${what}`;
}

function lineTree(line) {
  const key = lineKey(line);
  const words = [icon('mark', 16), el('span', null, wordsOf(line))];
  if (line.undone === true) return el('div', { class: 'ml done', 'data-id': key }, ...words);
  const arrow = line.gone !== true && (line.undoable === true || line.changes !== undefined);
  return el(
    'div',
    { class: 'ml' },
    el('button', { class: 'ml-t', type: 'button', 'data-action': 'memory-open', 'data-id': key }, ...words),
    ...(arrow ? [el('button', { class: 'ml-u', type: 'button', 'data-action': 'memory-undo', 'data-id': key, 'aria-label': 'Undo' }, icon('undo', 18))] : []),
  );
}

/** The lines of one message, as none or one node of the list. A question holds them when no answer came with them. */
export function memoryLines(row) {
  const lines = row.role === 'user' ? row.noted : row.memory;
  if (lines === undefined || lines.length === 0) return [];
  return [el('div', { class: row.role === 'user' ? 'memo end' : 'memo', 'data-id': String(row.id) }, ...lines.map(lineTree))];
}

const CURVE = 'cubic-bezier(.2,.8,.2,1)';

/** Lines that just arrived rise into place, after the answer has started. */
export function linesCome(node, reduced) {
  node?.animate?.(reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: reduced ? 120 : 220, delay: reduced ? 0 : 80, easing: CURVE, fill: 'backwards' });
}

/** The words of a line that was just taken back fade in. */
export function lineUndone(node, reduced) {
  node?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: reduced ? 120 : 160 });
}
