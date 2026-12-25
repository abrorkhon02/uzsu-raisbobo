// Quoting an answer, shared by the chat and the answer page: the pop-up over selected words, the bar above the field, and
// the plain text of a full answer, in which a quote is a place (start and end) wherever its words may not be stored.

import { el, icon } from './common.js?v=98a0073fd3a5';
import { cards } from './markdown.js?v=20ceb2654155';
import { MAX_QUOTE_CHARS } from './handoff.js?v=a2e088128397';

const EDGE = 8;
/** What a phone draws around a selection: its handles hang this far below the words, its own menu stands this far above them. */
const HANDLES = 28;
const PHONE_MENU = 64;

/** A quote cut to the limit, trimmed at both ends; the cut never splits an emoji or another character of two code units. */
export function quoteOf(text) {
  const clean = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (clean.length <= MAX_QUOTE_CHARS) return clean;
  const last = clean.charCodeAt(MAX_QUOTE_CHARS - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? MAX_QUOTE_CHARS - 1 : MAX_QUOTE_CHARS;
  return clean.slice(0, end).trimEnd();
}

/** What the bar says of a quote: the words picked with Quote, or replied to with Reply. */
export const quoting = (quote) => ({ quote, label: 'Quoting', icon: 'quote' });
export const replying = (quote) => ({ quote, label: 'Replying to Rais', icon: 'reply' });

export function replyBar(reply) {
  return el(
    'div',
    { class: 'replybar' },
    el('span', { class: 'rb-i', 'aria-hidden': 'true' }, icon(reply.icon, 18)),
    el('span', { class: 'rb-tt' }, el('span', { class: 'rb-l' }, reply.label), el('span', { class: 'rb-t' }, reply.quote)),
    el('button', { class: 'ib rb-x', type: 'button', 'aria-label': 'Cancel reply', 'data-action': 'cancel-reply' }, icon('close', 18)),
  );
}

// The plain text of a full answer

/** Drawn with the answer but no part of it: Rais's name over it and the host under a source. */
const ADDED = ['who', 'file-m'];
/** Runs within a line; every other element stands apart from its neighbours. */
const INLINE = new Set(['a', 'b', 'strong', 'em', 'code', 'span', 'i']);

const isAdded = (names) => (names ?? '').split(' ').some((name) => ADDED.includes(name));

function treeText(nodes) {
  return nodes
    .map((node) => {
      if (typeof node === 'string') return node;
      if (isAdded(node.attrs?.class)) return '';
      const text = treeText(node.children ?? []);
      return INLINE.has(node.tag) ? text : ` ${text} `;
    })
    .join('');
}

/** The plain text of a full answer as `cards` draws it, on one line. */
export const answerText = (markdown) => treeText(cards(markdown, '')).replace(/\s+/g, ' ').trim();

const inkOf = (text) => text.replace(/\s/g, '').length;

/** The text nodes of an answer on screen, in order. */
function textNodes(node) {
  if (node.nodeType === 3) return [node];
  if (node.nodeType !== 1 || isAdded(node.getAttribute('class'))) return [];
  return [...node.childNodes].flatMap(textNodes);
}

/**
 * Where the selected part of an answer drawn in `host` stands in `text`, its plain text; null when nothing of the answer
 * is selected. The screen breaks lines where the text has a space, so the two are matched by their visible characters.
 */
export function placeOf(host, range, text) {
  let seen = 0;
  let from = null;
  let to = 0;
  for (const node of [...host.querySelectorAll('.rais, .card')].flatMap(textNodes)) {
    const { data } = node;
    if (range.intersectsNode(node)) {
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : data.length;
      const chosen = inkOf(data.slice(start, end));
      if (chosen > 0) {
        from ??= seen + inkOf(data.slice(0, start));
        to = seen + inkOf(data.slice(0, start)) + chosen;
      }
    }
    seen += inkOf(data);
  }
  if (from === null) return null;
  const visible = [...text.matchAll(/\S/g)];
  return visible[to - 1] === undefined ? null : { start: visible[from].index, end: visible[to - 1].index + 1 };
}

/** The quote at a place in the plain text of an answer; empty when the place does not fit it. */
export function quoteAt(text, { start, end }) {
  if (end > text.length || start >= end || text[start] === ' ' || text[end - 1] === ' ') return '';
  return quoteOf(text.slice(start, end));
}

/**
 * What a jump back to a quote marks in the message drawn in `host`: `range`, the quoted words; `card`, the one card of
 * several in which they begin, for a reply to the `whole` message or where words cannot be highlighted; null where the
 * message is marked as one.
 */
export function quotedIn(host, quote, whole, nodes = textNodes(host)) {
  const want = quote.replace(/\s/g, '');
  const places = [];
  let ink = '';
  for (const node of nodes)
    for (const { index, 0: sign } of node.data.matchAll(/\S/gu)) {
      for (let unit = 0; unit < sign.length; unit += 1) places.push({ node, from: index, to: index + sign.length });
      ink += sign;
    }
  const at = want === '' ? -1 : ink.indexOf(want);
  if (at === -1) return null;
  const first = places[at];
  const last = places[at + want.length - 1];
  const parts = [...host.querySelectorAll('.rais, .card')];
  const card = parts.length > 1 ? parts.findIndex((part) => part.contains(first.node)) : -1;
  if (!whole && (card === -1 || globalThis.CSS?.highlights !== undefined)) {
    const range = document.createRange();
    range.setStart(first.node, first.from);
    range.setEnd(last.node, last.to);
    return { range };
  }
  return card === -1 ? null : { card };
}

// The pop-up
const CHAT_BUTTONS = [
  ['quote-sel', 'quote', 'Quote'],
  ['reply-sel', 'reply', 'Reply'],
];
const elementOf = (node) => (node instanceof Element ? node : node.parentElement);

/**
 * The pop-up by selected words, with Quote and Reply or the `buttons` given as action, icon and name. `hostOf` gives the element the words are quoted from by the one
 * the selection starts in, `pick(host, range, words)` what is quoted there; null from either shows none. `clips(host)`
 * says that `pick` takes only what stands in the host. `opening` runs before it shows, `bounds` gives the top and bottom
 * it stays between, and the left and right where those are not the window's. `parting(node)` is called before it goes and what that returns after; one that follows a
 * selection still being made only takes the place of the last.
 */
export function selectionPop({ build, hostOf, pick, clips = () => false, opening = () => {}, bounds, parting = () => () => {}, buttons = CHAT_BUTTONS }) {
  let pop = null;

  /**
   * Places it by the selected range, inside the bounds. With a mouse it stands above the words, or below them. By touch
   * the phone puts its own menu (Copy, Translate) right above them, so it stands below the handles, or over that menu.
   */
  const place = () => {
    if (pop === null || !pop.node.isConnected) return;
    const { node, range, host } = pop;
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const rect = range.getBoundingClientRect();
    const { top: highest, bottom: lowest, left: nearest = 0, right: farthest = document.documentElement.clientWidth } = bounds();
    const touch = globalThis.matchMedia?.('(pointer:coarse)').matches === true;
    const left = Math.max(nearest + EDGE, Math.min(rect.right - width, farthest - width - EDGE));
    const above = rect.top - height - (touch ? PHONE_MENU : EDGE);
    const below = rect.bottom + (touch ? HANDLES : EDGE);
    const fitsAbove = above >= highest + EDGE;
    const fitsBelow = below <= lowest - EDGE - height;
    let top = (touch ? fitsBelow || !fitsAbove : !fitsAbove && fitsBelow) ? below : above;
    top = Math.max(highest + EDGE, Math.min(top, lowest - EDGE - height));
    const base = host.getBoundingClientRect();
    node.style.right = 'auto';
    node.style.left = `${left - base.left}px`;
    node.style.top = `${top - base.top}px`;
    // It grows out of the words it belongs to.
    node.style.transformOrigin = top >= rect.bottom ? '80% 0' : '';
  };

  const clear = () => {
    if (pop === null) return;
    const { node } = pop;
    pop = null;
    const go = node.parentNode === null ? null : parting(node);
    node.remove();
    go?.();
  };

  const update = () => {
    const selection = document.getSelection();
    const words = selection === null || selection.rangeCount === 0 || selection.isCollapsed ? '' : selection.toString();
    if (words.trim() === '') return clear();
    const range = selection.getRangeAt(0);
    const host = hostOf(elementOf(range.startContainer));
    if (host === null) return clear();
    // Three clicks on the last paragraph select up to the very start of what follows it.
    if (!host.contains(range.endContainer) && !(clips(host) && range.endOffset === 0)) return clear();
    if (pop !== null && pop.host === host && pop.words === words && pop.node.parentElement === host) return;
    const picked = pick(host, range, words);
    if (picked === null) return clear();
    pop?.node.remove();
    pop = null;
    opening();
    const [node] = build([
      el(
        'div',
        { class: 'qpop', role: 'toolbar', 'aria-label': 'Selection actions' },
        ...buttons.map(([action, mark, name]) => el('button', { class: 'qp', type: 'button', 'data-action': action }, icon(mark, 16), el('span', null, name))),
      ),
    ]);
    // A press on it keeps the selection.
    node.addEventListener('pointerdown', (event) => event.preventDefault());
    node.addEventListener('mousedown', (event) => event.preventDefault());
    host.appendChild(node);
    pop = { node, host, words, picked, range: range.cloneRange() };
    place();
  };
  document.addEventListener('selectionchange', update);

  /** Takes it away with the selection; gives what was picked, or null when it was not open. */
  const take = () => {
    const picked = pop?.picked ?? null;
    clear();
    document.getSelection()?.removeAllRanges();
    return picked;
  };

  return { place, clear, take, isOpen: () => pop !== null };
}
