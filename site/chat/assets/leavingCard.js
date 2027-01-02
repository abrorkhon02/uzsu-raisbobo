// The card of somebody who leaves, where its message stands in the chat: what ends before the press, and how it goes
// after it. The server words it, its buttons included, and checks the right at every press; what is here lays its rows
// out. A card stays as long as the server lists it. Names and group titles reach the page as text only.

import { el } from './common.js?v=7b3fe16f990a';
import { make } from './formSheet.js?v=8c4e6ea50aeb';
import { initials } from './taskParts.js?v=28c61287d975';

const PRESSES = new Set(['remove', 'cancel', 'back', 'again', 'again_back', 'hand']);
const LINES = { failed: 'Try again', limited: 'Too many for now. Try later', refused: 'You can’t do this' };

const isView = (view) => typeof view?.name === 'string' && typeof view.place === 'string' && typeof view.pill === 'string' && Array.isArray(view.facts) && Array.isArray(view.buttons);
const DOES = new Set(['remove', 'again', 'back']);
const readView = ({ name, place, pill, alarm, facts, note, buttons, going, does }) => ({
  name,
  place,
  pill,
  alarm: alarm === true,
  facts: facts.filter((row) => typeof row?.label === 'string' && Array.isArray(row.items)).map(({ label, items, as }) => ({ label, items: items.filter((item) => typeof item === 'string'), ...(typeof as === 'string' ? { as } : {}) })),
  note: typeof note === 'string' ? note : null,
  buttons: buttons.filter((button) => PRESSES.has(button?.press) && typeof button.label === 'string').map(({ press, label }) => ({ press, label })),
  going: going === true,
  ...(DOES.has(does) ? { does } : {}),
});

/** One card as the server told it; null for what is none. */
export function readCard(card) {
  if (typeof card?.id !== 'string' || !Number.isSafeInteger(card.messageId) || typeof card.state !== 'string') return null;
  const { id, messageId, state, view, line } = card;
  return { id, messageId, state, ...(isView(view) ? { view: readView(view) } : {}), ...(typeof line === 'string' ? { line } : {}) };
}

/** The cards a check or a read brought; null when it says nothing about them, so that the shown ones stay. */
export function readLeavings(body) {
  if (body === null || typeof body !== 'object' || body.cardsUnknown === true || body.unborn === true || typeof body.mark !== 'string') return null;
  return (Array.isArray(body.leavings) ? body.leavings : []).map(readCard).filter((card) => card !== null);
}

const open = (state) => state === 'waiting' || state === 'running';

/** The cards after a read. `listed` null changes nothing; returns `held` itself when nothing changed. */
export function nextLeavings(held, listed) {
  if (listed === null) return held;
  const old = new Map(held.map((card) => [card.id, card]));
  const next = listed.flatMap((card) => {
    const had = old.get(card.id);
    old.delete(card.id);
    // Read before the press landed: the card stays under way.
    if (had?.pending !== undefined && card.state === 'waiting') return [had];
    // Ended with nobody leaving: said on the card this page shows, which has the name. Elsewhere its message says it.
    if (card.view === undefined) return had === undefined ? [] : [{ id: card.id, messageId: card.messageId, state: card.state, view: { ...had.view, pill: '', facts: [], note: null, buttons: [], going: false }, ...(card.line === undefined ? {} : { line: card.line }) }];
    return [had?.said !== undefined && had.state === card.state ? { ...card, said: had.said } : card];
  });
  // A press that is still on its way answers for itself.
  next.push(...[...old.values()].filter((card) => card.calling === true));
  return JSON.stringify(next) === JSON.stringify(held) ? held : next;
}

/** `held` with the card `id` changed by `change`. */
export const changeLeaving = (held, id, change) => held.map((card) => (card.id === id ? change(card) : card));

/** A card that a press brought no more than this: no pending press, and these words above its buttons. */
const settled = ({ pending: _, calling: __, ...card }, said) => ({ ...card, ...(said === undefined ? {} : { said }) });

/** The card after the server answered "Remove" or "Cancel", whose end the next read brings. */
export function pressAnswered(card, { status, body }) {
  if (status !== 200) return settled(card, status === 429 ? LINES.limited : LINES.failed);
  const result = body?.cards?.find((one) => one?.id === card.id);
  if (result === undefined) return settled(card, LINES.failed);
  if (result.state === 'refused') return settled(card, LINES.refused);
  // Never started: the card still waits.
  if (result.again === true) return settled(card, LINES.failed);
  return { ...card, calling: undefined };
}

/** The card after the server answered "Take back" or "Try again": as it stands now, with why it did nothing. */
export function actAnswered(card, { status, body }) {
  if (status === 403) return settled(card, LINES.refused);
  if (status !== 200) return settled(card, status === 429 ? LINES.limited : LINES.failed);
  const view = isView(body?.leaving) ? readView(body.leaving) : card.view;
  return settled({ ...card, view }, typeof body?.text === 'string' ? body.text : undefined);
}

/** Whether a card is at work, which the page checks on at the quicker pace. */
export const leavingsBusy = (held) => held.some((card) => card.pending !== undefined || card.state === 'running' || card.view?.going === true);

export const leavingSlot = (id) => el('div', { class: 'turn deckrow leaverow', 'data-id': `leave-${id}` });

const items = (list) => list.map((item) => make('li', {}, item));

/** Before the press: each row under its label, what ends side by side. */
const sections = (facts) =>
  facts.filter(({ as }) => as !== 'undo').map((row) => make('section', { class: 'lsec' }, make('h4', {}, row.label), make('ul', row.as === 'ends' ? { class: 'lends' } : {}, ...items(row.items))));

/** After it: the rows as they stand. */
const rows = (facts) => (facts.length === 0 ? [] : [make('dl', { class: 'facts' }, ...facts.flatMap((row) => [make('dt', {}, row.label), make('dd', {}, ...row.items.map((item) => make('span', {}, item)))]))]);

/** `press(id, which)` sends a button of a card; `say` tells a screen reader that a card stands otherwise. */
export function leavingView({ press, say }) {
  /** What each node shows, so that a draw that says the same leaves its controls alone. */
  const drawn = new WeakMap();
  const status = new Map();

  const button = (card, { press: which, label }, wide) => {
    const busy = card.pending ?? (card.state === 'running' ? 'remove' : undefined);
    // One button carries the accent: what finishes the way out before what follows it.
    const look = which === 'remove' ? (card.view.does === 'back' ? 'yes' : 'yes danger') : which === 'again' || which === 'again_back' || (which === 'hand' && !card.view.buttons.some(({ press }) => press === 'again')) ? 'yes' : 'no';
    const node = make('button', { type: 'button', class: wide ? `${look} wide` : look, 'data-action': `leave-${which}` }, label);
    node.disabled = busy !== undefined;
    if (busy === which) node.setAttribute('aria-busy', 'true');
    node.addEventListener('click', () => press(card.id, which));
    return node;
  };

  const parts = (card) => {
    const { view } = card;
    const undo = view.facts.find(({ as }) => as === 'undo');
    return [
      make('div', { class: 'ph-head' }, make('span', { class: 'pa', 'aria-hidden': 'true' }, initials(view.name)), make('div', { class: 'lhead' }, make('div', { class: 't' }, make('b', {}, view.name), make('span', { class: 'sub' }, view.place)), ...(view.pill === '' ? [] : [make('span', { class: view.alarm ? 'lpill alarm' : 'lpill' }, view.pill)]))),
      ...(card.line === undefined ? [] : [make('p', { class: 'lline' }, card.line)]),
      ...(open(card.state) ? sections(view.facts) : rows(view.facts)),
      ...(view.note === null ? [] : [make('p', { class: 'lnote' }, view.note)]),
      ...(card.said === undefined ? [] : [make('p', { class: 'pnote', role: 'alert' }, card.said)]),
      ...(view.buttons.length === 0 ? [] : [make('div', { class: 'btns pbtns' }, ...view.buttons.map((one) => button(card, one, view.buttons.length === 1)))]),
      ...(undo === undefined ? [] : [make('p', { class: 'lundo' }, `${undo.label} ${undo.items.join(' ')}`)]),
    ];
  };

  /** Fills the places the chat drew for the cards of `held`. */
  return function paint(msgs, held) {
    for (const node of msgs.querySelectorAll('.leaverow')) {
      const card = held.find((one) => one.id === node.dataset.id.slice(6));
      if (card === undefined) continue;
      const shape = JSON.stringify(card);
      if (drawn.get(node) === shape) continue;
      drawn.set(node, shape);
      const focused = node.contains(document.activeElement) ? (document.activeElement.dataset.action ?? '') : null;
      const made = make('div', { class: 'kard pcard leave', role: 'group', 'aria-label': `Leaving of ${card.view.name}`, tabindex: '-1' }, ...parts(card));
      node.replaceChildren(made);
      const said = status.get(card.id);
      status.set(card.id, card.view.pill);
      if (said !== undefined && said !== card.view.pill && card.view.pill !== '') say(`${card.view.name}: ${card.view.pill}`);
      if (focused === null) continue;
      const next = [...made.querySelectorAll('[data-action]')].find((one) => one.dataset.action === focused && !one.disabled);
      (next ?? made).focus({ preventScroll: true });
    }
  };
}
