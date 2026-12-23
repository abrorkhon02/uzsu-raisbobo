// The requests that wait for the person's own yes: what the page keeps of the cards a check or a read brings, what it
// pressed itself, and the card that shows them, one at a time or, from four on, as one list. The first part is pure;
// `cardsView` builds and patches the nodes, every word of them set as text.
import { kit, rehome } from './draw.js?v=ab017129197c';

/** From this many requests of one turn on, they can also be done together from a list. */
const LIST_FROM = 4;
/** Taps are ignored while a card is on its way, so a double tap never answers the next one. */
const MOVING_MS = 360;
/** How long an answered card stays in view before the next one comes. */
const SETTLE_MS = 550;

const OPEN = new Set(['waiting', 'running', 'left']);
/** Ended in a way the person has to know about: such a card stays until it was seen. */
const TOLD = new Set(['failed', 'partly', 'unconfirmed', 'changed', 'refused', 'expired', 'ended']);
const ANSWERS = new Set(['done', 'partly', 'unconfirmed', 'failed', 'changed', 'refused', 'running', 'skipped', 'expired']);
/** The ways a card ends as the server tells them. */
const ENDS = new Set([...ANSWERS].filter((state) => state !== 'running'));

/** What a card that ended other than done or skipped says about itself. */
const SENTENCES = {
  failed: ['Not done', 'Nothing was changed'],
  again: ['Not done', 'It did not get through'],
  partly: ['Partly done', 'Only some changes were made'],
  unconfirmed: ['Not confirmed', 'It may be done already'],
  changed: ['Changed meanwhile', 'Left as it is'],
  refused: ['Not run', 'It cannot be run here'],
  expired: ['Expired', 'Nothing was changed'],
  ended: ['No longer waiting', 'It ended a while ago'],
};
const NOT_SKIPPED = 'Not skipped';
const SAVE_REFUSED = ['Not run', 'Press it in Telegram'];
const WORDS = { waiting: 'waiting', running: 'in progress', done: 'done', skipped: 'skipped', left: 'left out', failed: 'failed', partly: 'partly done', unconfirmed: 'not confirmed', changed: 'changed meanwhile', refused: 'not run', expired: 'expired', ended: 'no longer waiting' };
const TALLY = ['done', 'skipped', 'left', 'partly', 'unconfirmed', 'changed', 'failed', 'refused', 'expired', 'ended'];

export const sentenceOf = (item) => {
  if (item.state === 'refused' && item.kind === 'save_fact') return SAVE_REFUSED;
  return item.state === 'failed' && item.again === true ? SENTENCES.again : SENTENCES[item.state];
};

/** The cards a check or a read brought; null when it says nothing about them, so that the shown ones stay. */
export function readCards(body) {
  if (body === null || typeof body !== 'object' || body.cardsUnknown === true || body.unborn === true || typeof body.mark !== 'string') return null;
  return (Array.isArray(body.cards) ? body.cards : [])
    .filter((card) => typeof card?.id === 'string' && Number.isSafeInteger(card.messageId) && (ENDS.has(card.state) || typeof card.title === 'string'))
    .map((card) => (ENDS.has(card.state) ? { id: card.id, messageId: card.messageId, state: card.state, ended: true, replaced: card.replaced === true } : {
      id: card.id,
      messageId: card.messageId,
      kind: typeof card.kind === 'string' ? card.kind : '',
      title: card.title,
      lines: (Array.isArray(card.lines) ? card.lines : []).filter((line) => typeof line === 'string'),
      state: card.state === 'running' ? 'running' : 'waiting',
      doAll: card.doAll === true,
    }));
}

/** The reader's question a card was asked under, null where the page does not hold its row. */
function turnOf(rows, messageId) {
  const at = rows.findIndex((row) => row.id === messageId);
  if (at < 0) return null;
  for (let up = at - 1; up >= 0; up -= 1) if (rows[up].role === 'user') return rows[up].id;
  return 0;
}

const same = (one, two) => JSON.stringify(one) === JSON.stringify(two);
const without = (item, ...keys) => Object.fromEntries(Object.entries(item).filter(([key]) => !keys.includes(key)));
/** Whether what the page shows of a card is not its end yet: it can be pressed, is at work, or its press brought no answer. */
const unsettled = (item) => OPEN.has(item.state) || (item.state === 'failed' && item.again === true) || item.lost === true;
/**
 * A card Do it may run: it waits, or it was never started, and no change of it is on its way, which would run the old
 * version. The one rule for a single card, a list and the keyboard.
 */
export const pressable = (item) => item.changing !== true && item.pending === undefined && (item.state === 'waiting' || (item.state === 'failed' && item.again === true));

/**
 * The decks after a read of the cards. A deck holds the cards of one turn and keeps the answered ones for this visit.
 * The list says how a card ended for some time after; one it no longer has, and that this page is not pressing, ended
 * before that. An ended card that no deck holds stands in the chat as its message.
 * `listed` null changes nothing. Returns `decks` itself when nothing changed.
 */
export function nextDecks(decks, listed, rows) {
  if (listed === null) return decks;
  const byId = new Map(listed.map((card) => [card.id, card]));
  const known = new Set(decks.flatMap((deck) => deck.items.map((item) => item.id)));
  const fresh = listed.filter((card) => !known.has(card.id) && card.ended !== true);
  let next = decks.map((deck) => ({
    ...deck,
    items: deck.items.flatMap((item) => {
      const card = byId.get(item.id);
      if (card !== undefined && card.ended !== true) {
        if (!unsettled(item)) return [item];
        // A press that brought no answer and left the card waiting did not get through. A skip stays what it was.
        const held = item.notSkipped === true && card.state === 'waiting' ? item.state : item.state === 'left' && card.state === 'waiting' ? 'left' : (item.state === 'failed' || item.lost === true) && card.state === 'waiting' ? 'failed' : card.state;
        return [{ ...without(item, 'again', 'lost', ...(card.state === 'running' ? ['notSkipped'] : [])), ...card, state: held, ...(held === 'failed' ? { again: true } : {}) }];
      }
      if (card === undefined && !unsettled(item)) return [item];
      // A change in the person's own words replaces the card: the new one takes this place.
      if (item.revising === true) {
        const at = fresh.findIndex((entry) => entry.kind === item.kind);
        if (at >= 0) return fresh.splice(at, 1);
      }
      if (card !== undefined) return card.replaced ? [] : [{ ...without(item, 'again', 'ask', 'lost', 'notSkipped'), state: card.state }];
      // A press under way answers for itself.
      if (item.pending !== undefined) return [{ ...item, state: item.state === 'left' ? 'left' : 'waiting' }];
      return [{ ...without(item, 'again', 'ask', 'lost', 'notSkipped'), state: item.lost === true && item.notSkipped !== true ? item.state : 'ended' }];
    }),
  }));
  for (const card of fresh) {
    const turn = turnOf(rows, card.messageId);
    const at = next.findIndex((deck) => deck.turn === turn && (turn !== null || deck.items.some((item) => OPEN.has(item.state))));
    if (at < 0) next.push({ key: `d${card.id}`, turn, items: [card] });
    else next[at] = { ...without(next[at], 'under'), items: [...next[at].items, card] };
  }
  // A thread's list holds no card message and the server names no question for a card: its deck stands under the answer
  // that was newest when the cards came, and stays there when the reader writes on.
  const newest = rows.at(-1)?.role === 'rais' ? rows.at(-1).id : undefined;
  next = next
    .filter((deck) => deck.items.length > 0)
    .map((deck) => {
      const turn = turnOf(rows, Math.max(...deck.items.map((item) => item.messageId))) ?? deck.turn;
      const under = turn === null ? (deck.under ?? newest) : undefined;
      return { ...without(deck, 'under'), turn, ...(under === undefined ? {} : { under }) };
    });
  return same(next, decks) ? decks : next;
}

/** The decks with `changing` on exactly the cards of the set `ids`; `decks` itself when that is so already. */
export const underChange = (decks, ids) =>
  changeCards(decks, decks.flatMap((deck) => deck.items.filter((item) => (item.changing === true) !== ids.has(item.id)).map((item) => item.id)), (item) => (ids.has(item.id) ? { ...item, changing: true } : without(item, 'changing')));

/** The decks with each card of `ids` changed by `change`; `decks` itself when none of them is there. */
export function changeCards(decks, ids, change) {
  const wanted = new Set(ids);
  const next = decks.map((deck) => (deck.items.some((item) => wanted.has(item.id)) ? { ...deck, items: deck.items.map((item) => (wanted.has(item.id) ? change(item) : item)) } : deck));
  return same(next, decks) ? decks : next;
}

/**
 * The decks after a press of `ids` was answered. A card without an answer still waits when the server took the call for
 * nothing: it offers Try again. With `lost`, the answer did not arrive and the press may have run: the card is not
 * confirmed until the next check says what became of it.
 *
 * A skip that did not get through leaves the card as it stood before, waiting or left out, with `notSkipped`: it is
 * never offered as a press to try again, which would run the card.
 */
export function answeredCards(decks, ids, results, lost = false) {
  const byId = new Map((Array.isArray(results) ? results : []).map((result) => [result?.id, result]));
  return changeCards(decks, ids, (item) => {
    const rest = without(item, 'pending', 'again', 'ask', 'lost', 'notSkipped');
    const result = byId.get(item.id);
    const none = result === undefined || !ANSWERS.has(result.state);
    if (item.pending === 'skip' && OPEN.has(item.state) && (none || result.state === 'refused' || (result.state === 'failed' && result.again === true))) {
      return { ...rest, state: item.state === 'left' ? 'left' : 'waiting', notSkipped: true, ...(none && lost ? { lost: true } : {}) };
    }
    // A check said how it ended while it was pressed: that stands where the call brought nothing.
    if (none) return !OPEN.has(item.state) ? rest : lost ? { ...rest, state: 'unconfirmed', lost: true } : { ...rest, state: 'failed', again: true };
    if (result.state === 'running') return { ...rest, state: 'running', ask: item.pending ?? 'own' };
    return { ...rest, state: result.state, ...(result.state === 'failed' && result.again === true ? { again: true } : {}) };
  });
}

/** Every held result counts as read: the person has sent the next message. One that goes by itself reads nothing. */
export const seenCards = (decks) =>
  changeCards(
    decks,
    decks.flatMap((deck) => (deck.items.some((item) => item.pending !== undefined) ? [] : deck.items.filter((item) => TOLD.has(item.state) && item.again !== true).map((item) => item.id))),
    (item) => ({ ...item, seen: true }),
  );

/** Whether a press or a card at work is under way, or a press brought no answer, which the page checks on at the quicker pace. */
export const cardsBusy = (decks) => decks.some((deck) => deck.items.some((item) => item.pending !== undefined || item.state === 'running' || item.lost === true));

/**
 * Where each deck stands in the list of `rows`: under the answer of its turn, else where its last card is, else at the
 * end. `hidden` are the card messages, which the deck shows in their place.
 */
export function deckSpots(decks, rows) {
  const hidden = new Set(decks.flatMap((deck) => deck.items.map((item) => item.messageId)));
  const after = new Map();
  const tail = [];
  for (const deck of decks) {
    const ids = new Set(deck.items.map((item) => item.messageId));
    let at = rows.findLastIndex((row) => ids.has(row.id));
    if (at < 0 && deck.under !== undefined) at = rows.findIndex((row) => row.id === deck.under);
    if (at < 0) {
      tail.push(deck.key);
      continue;
    }
    let answer = -1;
    let from = at;
    while (from > 0 && rows[from - 1].role !== 'user') from -= 1;
    for (let down = from; down < rows.length && rows[down].role !== 'user'; down += 1) if (!hidden.has(rows[down].id) && rows[down].card !== true) answer = down;
    if (answer >= 0) at = answer;
    after.set(rows[at].id, [...(after.get(rows[at].id) ?? []), deck.key]);
  }
  return { hidden: new Set(rows.filter((row) => hidden.has(row.id)).map((row) => row.id)), after, tail };
}

const holds = (item) => item.pending !== undefined || OPEN.has(item.state) || item.again === true || (TOLD.has(item.state) && item.seen !== true && item.asked !== true);
export const closedDeck = (deck) => !deck.items.some(holds);
export const tallyOf = (items) =>
  TALLY.map((state) => [state, items.filter((item) => item.state === state).length])
    .filter(([, count]) => count > 0)
    .map(([state, count]) => `${count} ${state === 'changed' ? 'changed' : WORDS[state]}`)
    .join(', ');

const sourceOf = (kind) => {
  if (kind.startsWith('notion')) return 'Notion';
  if (kind.startsWith('meeting')) return 'Calendar';
  if (kind.includes('poll') || kind.includes('pin')) return 'Telegram';
  return /issue|linear|due_date|state|assign|comment/.test(kind) ? 'Linear' : 'Rais';
};
const kindIcon = (kind) => {
  if (kind.startsWith('meeting') || kind === 'set_due_date' || kind === 'chat_reminder') return 'date';
  return kind.startsWith('notion') || kind === 'add_comment' || kind === 'save_fact' || kind === 'forget_message' ? 'note' : 'create';
};
/** Ended without a run: drawn with the lighter mark. */
const UNTOUCHED = new Set(['changed', 'expired', 'ended']);
const markOf = (state) => {
  if (state === 'done') return 'done';
  if (state === 'skipped' || state === 'left') return 'dropped';
  return UNTOUCHED.has(state) ? 'changed' : 'failed';
};

/**
 * The nodes of one conversation's decks. A deck keeps one element for the visit, so that the card shown, a typed change
 * and what was opened stay through every redraw of the list. The presses go out through `act`: press(ids, how),
 * leave(id), seen(id), change(id, text), typing(id, has), giveBack(text) and askAgain(id). What the cards change by themselves goes through `moved`, by
 * which the list makes room, or `inPlace`, by which it also stays under the finger.
 */
export function cardsView({ doc, reduced, say, inPlace, moved, act }) {
  const records = new Map();
  const { make, words, icon, chev, star, fade, reshape, unfold } = kit(doc, reduced);
  let msgsNode = null;

  const svg = (name, size = '16', width = '2.4', cls = name) => icon(name, cls, size, width);
  const button = (cls, key, attrs, ...children) => make('button', { type: 'button', class: cls, 'data-key': key, ...attrs }, ...children);
  const slot = (child) => make('span', { class: 'slot' }, child);
  const off = (node, disabled) => {
    if (disabled) node.setAttribute('disabled', '');
    return node;
  };

  const recordFor = (key) => {
    let record = records.get(key);
    if (record !== undefined) return record;
    const card = make('div', { class: 'kard ask', tabindex: '-1' });
    record = { key, node: make('div', { class: 'turn deckrow' }, card), card, deck: null, view: null, shown: null, at: 0, listOpen: false, why: new Set(), full: new Set(), drafts: new Map(), sig: '', frame: null, slides: [], moving: 0, settling: null, states: new Map(), unskipped: new Set(), run: null };
    card.addEventListener('click', (event) => click(record, event));
    card.addEventListener('submit', (event) => submit(record, event));
    card.addEventListener('input', (event) => typed(record, event));
    card.addEventListener('keydown', (event) => arrow(record, event));
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) card.addEventListener(type, (event) => drag(record, event));
    records.set(key, record);
    return record;
  };

  const listed = (deck) => deck.items.filter((item) => item.doAll);
  const own = (deck) => deck.items.filter((item) => !item.doAll);
  const batch = (deck) => deck.items.length >= LIST_FROM && listed(deck).length > 0;
  /** The rows not decided yet, also those a change is on its way for. */
  const undecided = (deck) => listed(deck).filter((item) => item.state === 'waiting' && item.pending === undefined);
  const openRows = (deck) => undecided(deck).filter(pressable);
  const retryRows = (deck) => listed(deck).filter((item) => item.state === 'failed' && pressable(item));
  const slideItems = (record) => (record.shown === 'own' ? own(record.deck) : record.deck.items);
  /** The card shown first in a carousel: the first one still to be answered, else the first one that did not go through. */
  const firstAt = (items) => {
    const at = items.findIndex((item) => OPEN.has(item.state) || item.again === true);
    return at >= 0 ? at : Math.max(0, items.findIndex(holds));
  };
  const viewOf = (record) => {
    const { deck } = record;
    if (record.settling === null && closedDeck(deck)) return 'closed';
    if (!batch(deck)) return 'cards';
    if (record.view === 'own' && own(deck).length === 0) return 'list';
    return record.view ?? 'choice';
  };

  // The carousel

  const answer = (item) => {
    const busy = item.pending !== undefined || item.state === 'running';
    if (item.state === 'waiting' || item.state === 'running' || item.state === 'left') {
      if (item.state === 'left') return [stood(item, 'Left out', '', button('no bring', `bring-${item.id}`, {}, doc.createTextNode('Bring back')))];
      const input = off(make('input', { type: 'text', 'aria-label': 'Change something', placeholder: 'Change something', autocomplete: 'off', enterkeyhint: 'send', 'data-key': `field-${item.id}` }), busy);
      const send = button('snd', `send-${item.id}`, { 'aria-label': 'Send the change' }, make('span', {}, svg('up', '18')));
      send.setAttribute('type', 'submit');
      const yes = off(button('yes', `yes-${item.id}`, item.pending !== 'skip' && busy ? { 'aria-busy': 'true' } : {}, doc.createTextNode('Do it')), busy);
      const no = off(button('no', `no-${item.id}`, item.pending === 'skip' ? { 'aria-busy': 'true' } : {}, doc.createTextNode('Skip')), busy);
      const told = item.notSkipped === true ? [words('p', { class: 'unskipped' }, `${NOT_SKIPPED}. ${SENTENCES.again[1]}.`)] : [];
      return [...told, make('form', { class: 'field', novalidate: '' }, input, send), make('div', { class: 'btns' }, yes, no)];
    }
    if (item.state === 'done' || item.state === 'skipped') return [outcome(item.state, markOf(item.state), item.state === 'done' ? 'Done' : 'Skipped', '')];
    const [word, small] = sentenceOf(item);
    if (item.state === 'failed' && item.again === true) return [stood(item, word, small, off(button('yes again1', `again-${item.id}`, {}, doc.createTextNode('Try again')), item.pending !== undefined))];
    if (item.state === 'failed' && item.asked !== true) return [stood(item, word, small, button('no ask-again', `ask-${item.id}`, {}, doc.createTextNode('Ask Rais again')))];
    return [outcome(item.state, markOf(item.state), word, small)];
  };
  const outcome = (state, mark, word, small) =>
    make('div', { class: `outcome ${state}` }, make('span', { class: 'tile' }, svg(mark, '20')), make('span', {}, words('b', {}, word), ...(small === '' ? [] : [words('small', {}, small)])));
  const stood = (item, word, small, control) => make('div', { class: 'stood' }, outcome(item.state === 'left' ? 'skipped' : 'failed', markOf(item.state), word, small), control);

  const answerSig = (item) => `${item.state} ${item.pending ?? ''} ${item.again === true} ${item.asked === true} ${item.notSkipped === true}`;

  /** Builds the carousel once for its set of cards; a change of one card redraws its own answer block only. */
  const carousel = (record, fresh) => {
    const items = slideItems(record);
    const pagerShown = items.length > 1 || record.shown === 'own';
    const frame = `${record.shown} ${items.map((item) => `${item.id}:${item.title}:${item.lines.join('|')}`).join(' ')}`;
    if (fresh || record.frame !== frame) {
      record.frame = frame;
      record.slides = items.map((item) => {
        const box = make('div', { class: 'answer' });
        const node = make('div', { class: 'slide', role: 'group', tabindex: '-1' }, words('h3', {}, item.title), make('p', { class: 'meta' }, ...item.lines.map((line) => words('span', {}, line))), box);
        return { node, box, sig: '' };
      });
      const track = make('div', { class: 'track' }, ...record.slides.map((entry) => entry.node));
      record.track = track;
      record.vps = make('div', { class: 'vps' }, track);
      record.pos = words('span', {}, '');
      record.prev = button('prev', 'prev', {}, svg('back', '18', '2.2'));
      record.next = button('next', 'next', { 'aria-label': 'Next request' }, svg('chev', '18', '2.2'));
      record.swap = make('div', { class: 'swap' }, button('doall', 'doall', {}, doc.createTextNode('Do all')));
      record.card.replaceChildren(...(pagerShown ? [make('div', { class: 'pager' }, record.prev, record.pos, record.next)] : []), record.vps);
    }
    record.at = Math.min(record.at, items.length - 1);
    items.forEach((item, at) => {
      const entry = record.slides[at];
      entry.node.setAttribute('aria-label', `${items.length > 1 ? `${at + 1} of ${items.length}, ` : ''}${item.title}${item.state === 'waiting' ? '' : `, ${WORDS[item.state]}`}`);
      if (at === record.at) entry.node.removeAttribute('inert');
      else entry.node.setAttribute('inert', '');
      const sig = answerSig(item);
      if (entry.sig === sig) return;
      const changed = entry.sig !== '';
      entry.sig = sig;
      entry.box.replaceChildren(...answer(item));
      entry.box.classList.toggle('told', entry.box.querySelector('.unskipped') !== null);
      const input = entry.box.querySelector('input');
      if (input !== null) {
        input.value = record.drafts.get(item.id) ?? '';
      }
      if (changed) fade(entry.box.firstElementChild, 200);
    });
    record.slides.forEach((entry, at) => sync(entry, items[at]));
    record.pos.textContent = `${record.at + 1} of ${items.length}`;
    const back = record.shown === 'own' && record.at === 0;
    record.prev.setAttribute('aria-label', back ? 'Back to the list' : 'Previous request');
    record.prev.disabled = record.at === 0 && !back;
    record.next.disabled = record.at === items.length - 1;
    place(record);
    const swaps = record.shown === 'cards' && batch(record.deck) && undecided(record.deck).length > 0;
    if (swaps && record.swap.parentElement === null) record.card.appendChild(record.swap);
    else if (!swaps && record.swap.parentElement !== null) record.swap.remove();
    record.vps.classList.toggle('swapped', swaps);
    record.card.setAttribute('class', `kard ask${pagerShown ? ' multi' : ''}${batch(record.deck) ? ' batch' : ''}`);
    label(record, items.length > 1);
  };
  const place = (record) => {
    record.track.style.transform = `translateX(${-100 * record.at}%)`;
  };
  const label = (record, moves) => {
    record.card.setAttribute('role', 'group');
    if (moves) record.card.setAttribute('aria-roledescription', 'carousel');
    else record.card.removeAttribute('aria-roledescription');
    record.card.setAttribute('aria-label', record.deck.items.length > 1 ? 'Requests waiting for you' : 'Request waiting for you');
  };
  /** What a card's field and its change allow, set on the nodes that are there: the field may be in use. */
  const sync = (entry, item) => {
    const send = entry.box.querySelector('.snd');
    if (send !== null) send.hidden = entry.box.querySelector('input').value.trim() === '';
    const yes = entry.box.querySelector('.yes');
    if (yes !== null) yes.disabled = !pressable(item);
  };

  const go = (record, to, focus) => {
    const items = slideItems(record);
    if (to < 0 && record.shown === 'own') return show(record, 'list');
    if (to < 0 || to >= items.length) return place(record);
    const changed = to !== record.at;
    record.at = to;
    if (!changed) return place(record);
    record.moving = Date.now() + MOVING_MS;
    moved(() => carousel(record, false));
    if (reduced()) fade(record.slides[to].node, 120);
    if (focus) record.slides[to].node.focus({ preventScroll: true });
    say(`${to + 1} of ${items.length}, ${items[to].title}${items[to].state === 'waiting' ? '' : `, ${WORDS[items[to].state]}`}`);
  };

  // The list and the choice

  const rowMark = (item, current) => {
    if (current) return star();
    if (item.state === 'waiting' && !pressable(item)) return svg('waiting', '14', '2');
    if (item.state === 'running') return star();
    if (item.state === 'waiting') return svg(kindIcon(item.kind), '17', '1.8');
    return svg(markOf(item.state), '16', UNTOUCHED.has(item.state) ? '2' : '2.4');
  };
  const reasonRow = (record, item, prefix) => {
    const shown = record.why.has(item.id);
    const [word, small] = sentenceOf(item);
    const part = make('div', { class: 'whyt' }, words('p', {}, `${word}. ${small}.`));
    if (item.state === 'failed' && item.again !== true && item.asked !== true) part.firstElementChild.appendChild(button('ask-again link', `${prefix}ask-${item.id}`, { 'data-id': item.id }, doc.createTextNode('Ask Rais again')));
    part.hidden = !shown;
    return part;
  };
  const list = (record) => {
    const { deck } = record;
    const running = record.run !== null;
    const rows = listed(deck);
    const current = running ? (rows.find((item) => item.pending !== undefined && item.state === 'running') ?? rows.find((item) => item.pending !== undefined && item.state === 'waiting')) : undefined;
    const open = openRows(deck).length;
    const undone = undecided(deck).length;
    const failed = retryRows(deck).length;
    const left = rows.some((item) => item.state === 'left');
    const ownOpen = own(deck).filter(holds).length;
    const items = rows.map((item) => {
      const told = TOLD.has(item.state) && item.pending === undefined;
      const toggles = !running && item.pending === undefined && (item.state === 'waiting' || item.state === 'left');
      const full = record.full.has(item.id) || (told && record.why.has(item.id));
      const state = item !== current && item.state === 'waiting' && !pressable(item) ? 'queued' : item === current ? 'running' : item.state;
      const text = button('rtx', `t-${item.id}`, { 'data-id': item.id, 'aria-expanded': String(told ? record.why.has(item.id) : full), ...(told ? { 'data-why': 'yes' } : {}) }, words('span', { class: 'rt' }, item.title), words('span', { class: 'rs' }, [...(item.notSkipped === true ? [NOT_SKIPPED] : []), ...item.lines].join(' · ')), ...(item.state === 'waiting' && pressable(item) ? [] : [words('span', { class: 'vh' }, `, ${state === 'queued' ? 'waiting' : WORDS[state]}`)]));
      const end = toggles
        ? button('rdrop', `x-${item.id}`, { 'data-id': item.id, 'aria-label': `${item.state === 'left' ? 'Bring back' : 'Leave out'}: ${item.title}` }, item.state === 'left' ? svg('undo', '18', '2') : svg('x', '15', '2'))
        : make('span', { class: 'rend' }, ...(told ? [chev()] : []));
      return make('li', { 'data-st': state, ...(full ? { class: 'full' } : {}) }, make('div', { class: 'rline' }, slot(rowMark(item, item === current)), text, end), ...(told ? [reasonRow(record, item, 'l-')] : []));
    });
    const count = own(deck).filter(holds).length;
    const ownInner = () => [slot(svg('you', '16', '2')), words('span', { class: 'sum' }, `${count} ${count === 1 ? 'needs its' : 'need their'} own yes`)];
    const ownRow = ownOpen === 0 ? [] : [!running && (record.ran || open === 0) ? button('own', 'own', {}, ...ownInner(), make('span', { class: 'rend' }, chev())) : make('p', { class: 'own' }, ...ownInner())];
    const one = () => off(button('no one', 'one', {}, doc.createTextNode('One by one')), running);
    const skipping = rows.some((item) => item.pending === 'skip');
    const press = (cls, key, name, text, disabled) => off(button(cls, key, record.run?.by === name || (name === 'do' && skipping) ? { 'aria-busy': 'true' } : {}, doc.createTextNode(text)), disabled || running || skipping);
    const skipAll = !running && undone === 0 && left;
    const doIt = () => press('yes do', 'do', 'do', skipAll ? (rows.every((item) => item.state === 'left') ? 'Skip all' : `Skip ${rows.filter((item) => item.state === 'left').length}`) : `Do ${running ? record.run.label : open || 'all'}`, open === 0 && !skipAll);
    const retry = () => press('yes retry', 'retry', 'retry', 'Try again', false);
    const buttons = running ? record.run.buttons : failed > 0 && undone > 0 ? 'both' : failed > 0 ? 'again' : undone > 0 || left ? 'pick' : 'none';
    const foot = {
      both: () => [make('div', { class: 'btns' }, doIt(), retry()), one()],
      again: () => [make('div', { class: 'btns' }, retry(), one())],
      pick: () => [make('div', { class: 'btns' }, doIt(), one())],
      none: () => [],
    }[buttons]();
    record.buttons = buttons;
    const at = current === undefined ? 0 : record.run.ids.indexOf(current.id);
    const head = make('div', { class: 'bhead' }, words('h3', {}, `${deck.items.length} actions`), ...(running ? [words('span', { class: 'pos', 'aria-hidden': 'true' }, `${Math.max(0, at) + 1} of ${record.run.ids.length}`)] : []));
    const scroll = record.card.querySelector('.rows')?.scrollTop ?? 0;
    const rowList = make('ol', { class: 'rows', 'aria-label': 'Actions' }, ...items);
    record.card.replaceChildren(head, rowList, ...ownRow, make('div', { class: 'bfoot' }, ...foot));
    record.card.setAttribute('class', 'kard ask batch');
    label(record, false);
    rowList.scrollTop = scroll;
    fit(rowList);
    if (current !== undefined && record.current !== current.id) {
      record.current = current.id;
      follow(rowList, items[rows.indexOf(current)]);
      say(`${Math.max(0, at) + 1} of ${record.run.ids.length}, ${current.title}`);
    }
  };
  /** A row that is not cut has nothing to open; a list with more below fades at its end. */
  const fit = (rowList) => {
    const room = msgsNode?.closest?.('.vp')?.clientHeight ?? 0;
    if (room > 0) rowList.style.setProperty('--room', `${room}px`);
    for (const node of rowList.querySelectorAll('.rtx')) {
      if (node.dataset.why !== undefined || node.closest('li').classList.contains('full')) continue;
      const cut = [...node.querySelectorAll('.rt,.rs')].some((part) => part.scrollWidth > part.clientWidth);
      if (cut) continue;
      node.setAttribute('tabindex', '-1');
      node.removeAttribute('aria-expanded');
    }
    const more = () => rowList.classList.toggle('more', rowList.scrollHeight - rowList.clientHeight - rowList.scrollTop > 2);
    more();
    rowList.onscroll = more;
  };
  /** Keeps the running row inside the list without moving the chat. */
  const follow = (rowList, row) => {
    if (typeof row?.getBoundingClientRect !== 'function') return;
    const box = rowList.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    if (at.bottom > box.bottom - 32) rowList.scrollTop += at.bottom - box.bottom + 32;
    else if (at.top < box.top) rowList.scrollTop -= box.top - at.top;
  };

  const choice = (record) => {
    const { deck } = record;
    const sources = [...new Set(deck.items.map((item) => sourceOf(item.kind)))].join(', ');
    record.card.replaceChildren(
      make('div', { class: 'bhead' }, words('h3', {}, `${deck.items.length} actions`)),
      make('div', { class: 'choose' }, words('p', { class: 'meta' }, sources), make('div', { class: 'btns' }, button('yes doall', 'doall', {}, doc.createTextNode('Do all')), button('no one', 'one', {}, doc.createTextNode('One by one')))),
    );
    record.card.setAttribute('class', 'kard ask batch');
    label(record, false);
  };

  // The closing line

  const closed = (record) => {
    const { items } = record.deck;
    // A changed card was left as it is: it does not mark the whole line.
    const worst = items.find((item) => TOLD.has(item.state) && item.state !== 'changed')?.state ?? (items.some((item) => item.state === 'done') ? 'done' : 'skipped');
    const mark = () => slot(svg(markOf(worst), '16', UNTOUCHED.has(worst) ? '2' : '2.4'));
    const row = (item) => {
      const head = [slot(svg(markOf(item.state), '16', UNTOUCHED.has(item.state) ? '2' : '2.4')), words('span', { class: 'st', title: item.title }, item.title)];
      if (!TOLD.has(item.state)) return make('li', { 'data-st': item.state }, ...head, words('span', { class: 'vh' }, `, ${WORDS[item.state]}`));
      return make('li', { 'data-st': item.state, class: 'has-why' }, button('row why', `c-${item.id}`, { 'data-id': item.id, 'aria-expanded': String(record.why.has(item.id)), 'aria-label': `${item.title}, ${WORDS[item.state]}` }, ...head, chev()), reasonRow(record, item, 'c-'));
    };
    if (items.length === 1 && !TOLD.has(items[0].state)) {
      record.card.replaceChildren(make('div', { class: 'line' }, mark(), words('span', { class: 'sum' }, items[0].title), words('span', { class: 'vh' }, `, ${WORDS[items[0].state]}`)));
    } else {
      const head = button('phead', 'closed', { 'aria-expanded': String(record.listOpen), 'data-worst': TOLD.has(worst) && !UNTOUCHED.has(worst) ? 'failed' : 'done' }, mark(), words('span', { class: 'sum' }, tallyOf(items)), chev());
      const done = make('ul', { class: 'done-list' }, ...items.map(row));
      done.hidden = !record.listOpen;
      record.card.replaceChildren(head, done);
    }
    record.card.setAttribute('class', `kard ask${batch(record.deck) ? ' batch' : ''} closed`);
    for (const name of ['role', 'aria-roledescription', 'aria-label']) record.card.removeAttribute(name);
  };

  // Drawing

  const signature = (record) =>
    JSON.stringify([record.shown, record.at, record.listOpen, [...record.why], [...record.full], record.run, record.ran, record.deck.items]);

  const draw = (record) => {
    const shown = viewOf(record);
    const changed = record.shown !== null && record.shown !== shown;
    const held = record.card.contains(doc.activeElement) ? (doc.activeElement.dataset?.key ?? '') : null;
    if (record.shown !== shown) {
      record.shown = shown;
      record.sig = '';
      record.frame = null;
      if (shown === 'closed') record.listOpen = false;
      else if (shown === 'cards' || shown === 'own') record.at = firstAt(slideItems(record));
    }
    const sig = signature(record);
    if (sig === record.sig) return;
    record.sig = sig;
    const fill = () => {
      if (shown === 'cards' || shown === 'own') carousel(record, false);
      else if (shown === 'list') list(record);
      else if (shown === 'choice') choice(record);
      else closed(record);
    };
    if (!changed) fill();
    else {
      reshape(record.card, fill);
      for (const child of record.card.children) fade(child, 220, 60);
      if (shown === 'closed') sayClosed(record);
    }
    if (held === null || record.card.contains(doc.activeElement)) return;
    const control = held === '' ? null : record.card.querySelector(`[data-key="${held}"]:not(:disabled)`);
    (control ?? (shown === 'closed' ? record.card.querySelector('.phead') : null) ?? (shown === 'cards' || shown === 'own' ? record.slides[record.at]?.node : null) ?? record.card).focus({ preventScroll: true });
  };

  const sayEnd = (record, line) => {
    record.told = line;
    say(line);
  };
  /** A closing line that only repeats what was just read out, as that of a single card does, is not read again. */
  const sayClosed = (record) => {
    const { items } = record.deck;
    const [first] = items;
    const line = items.length === 1 && !TOLD.has(first.state) ? `${first.title}, ${WORDS[first.state]}` : tallyOf(items);
    if (line !== record.told) say(line);
    record.told = null;
  };

  /** Once the card has shown its result, the next one comes; a card that did not go through stays in view. */
  const advance = (record, focus) => {
    record.settling = null;
    if (record.shown === 'cards' || record.shown === 'own') {
      const items = slideItems(record);
      const item = items[record.at];
      if (item !== undefined && !TOLD.has(item.state)) {
        const after = items.findIndex((entry, at) => at > record.at && entry.state === 'waiting');
        const next = after >= 0 ? after : items.findIndex((entry) => entry.state === 'waiting');
        if (next >= 0) go(record, next, focus);
        else if (record.shown === 'own') {
          if (listed(record.deck).some((row) => row.state !== 'changed' && holds(row))) show(record, 'list');
          // The last own yes is given: a changed row counts as read, so the closing line comes by itself and counts it.
          else if (!own(record.deck).some(holds)) for (const row of listed(record.deck).filter(holds)) act.seen(row.id);
        }
      }
    } else if (record.shown === 'list' && undecided(record.deck).length === 0 && retryRows(record.deck).length === 0 && !listed(record.deck).some(holds) && own(record.deck).some(holds)) {
      show(record, 'own');
    }
    moved(() => draw(record));
  };
  const settle = (record, ms, focus) => {
    globalThis.clearTimeout(record.settling?.timer);
    record.settling = { timer: globalThis.setTimeout(() => advance(record, focus), ms) };
  };

  /** What changed since the last drawing: it is read out once, and an answered card gives way to the next. */
  const news = (record, deck) => {
    const ran = record.run !== null;
    const ended = [];
    const unskipped = [];
    for (const item of deck.items) {
      const was = record.states.get(item.id);
      if (item.notSkipped !== true) record.unskipped.delete(item.id);
      else if (!record.unskipped.has(item.id)) {
        record.unskipped.add(item.id);
        unskipped.push(item);
      }
      record.states.set(item.id, item.state);
      if (was !== undefined && was !== item.state && !OPEN.has(item.state)) ended.push(item);
    }
    if (ran && !deck.items.some((item) => record.run.ids.includes(item.id) && item.pending !== undefined)) {
      record.run = null;
      record.ran = true;
      record.current = null;
      sayEnd(record, tallyOf(deck.items));
      settle(record, 900, record.card.contains(doc.activeElement));
    } else if (!ran && ended.length > 0) {
      const item = ended.at(-1);
      sayEnd(record, `${item.title}, ${WORDS[item.state]}`);
      settle(record, SETTLE_MS, record.card.contains(doc.activeElement));
    }
    if (unskipped.length > 0) say(`${unskipped.length === 1 ? unskipped[0].title : unskipped.length}, not skipped`);
  };

  const show = (record, view) => {
    record.view = view;
    record.listOpen = false;
    moved(() => draw(record));
    if (record.shown === 'list') {
      record.card.focus({ preventScroll: true });
      say(`${openRows(record.deck).length} actions to do, in one list`);
    } else if (record.shown === 'cards' || record.shown === 'own') {
      const items = slideItems(record);
      record.slides[record.at].node.focus({ preventScroll: true });
      say(`${record.at + 1} of ${items.length}, ${items[record.at].title}`);
    }
  };

  // Input

  const runList = (record, rows, by) => {
    if (record.run !== null || rows.length === 0) return;
    const ids = rows.map((item) => item.id);
    record.run = { by, ids, buttons: record.buttons, label: by === 'do' ? ids.length : openRows(record.deck).length };
    record.why.clear();
    record.card.focus({ preventScroll: true });
    act.press(ids, 'cards');
  };

  /** Takes what stands typed in the fields of the cards `ids`; the call it returns gives it to the composer. */
  const takeTyped = (record, ids) => {
    const typed = ids.map((id) => (record.drafts.get(id) ?? '').trim()).filter((words) => words !== '');
    for (const id of ids) record.drafts.delete(id);
    return () => {
      for (const id of ids) act.typing(id, false);
      if (typed.length > 0) act.giveBack(typed.join('\n'));
    };
  };
  /** Cancels cards. What stands typed in their fields goes to the composer, as the fields go with the cards. */
  const skip = (record, ids) => {
    act.press(ids, 'skip');
    takeTyped(record, ids)();
  };
  /** The same for the cards that ended elsewhere or gave way to a new one, once the drawing under way is done. */
  const freeTyped = (record, items) => {
    const open = new Set(items.filter((item) => OPEN.has(item.state)).map((item) => item.id));
    const gone = [...record.drafts.keys()].filter((id) => !open.has(id));
    if (gone.length > 0) globalThis.queueMicrotask(takeTyped(record, gone));
  };

  const click = (record, event) => {
    if (record.swiped) {
      record.swiped = false;
      event.preventDefault();
      return;
    }
    const target = event.target.closest('button');
    if (target === null || target.disabled || target.getAttribute('type') === 'submit') return;
    if (Date.now() < record.moving) return;
    const has = (name) => target.classList.contains(name);
    const items = record.shown === 'cards' || record.shown === 'own' ? slideItems(record) : [];
    const item = items[record.at];
    const id = target.dataset.id;
    if (has('phead')) {
      record.listOpen = inPlace(() => unfold(target, target.nextElementSibling));
      record.sig = signature(record);
    } else if (has('ask-again')) act.askAgain(id ?? item.id);
    else if (has('why')) {
      if (inPlace(() => unfold(target, target.nextElementSibling))) record.why.add(id);
      else record.why.delete(id);
      record.sig = signature(record);
    } else if (has('doall')) show(record, 'list');
    else if (has('one')) show(record, 'cards');
    else if (has('own')) show(record, 'own');
    else if (has('do')) {
      if (openRows(record.deck).length > 0) runList(record, openRows(record.deck), 'do');
      else {
        const left = listed(record.deck).filter((entry) => entry.state === 'left').map((entry) => entry.id);
        skip(record, left);
      }
    } else if (has('retry')) runList(record, retryRows(record.deck), 'retry');
    else if (has('rdrop')) act.leave(id);
    else if (has('rtx')) open(record, target);
    else if (has('prev') || has('next')) {
      const had = doc.activeElement === target;
      go(record, record.at + (has('next') ? 1 : -1), false);
      // An arrow that reached its end is disabled: focus moves to the other one.
      if (had && target.disabled) (has('next') ? record.prev : record.next).focus();
    } else if (has('bring')) act.leave(item.id);
    else if (has('yes') || has('again1')) act.press([item.id], 'own');
    else if (has('no')) skip(record, [item.id]);
  };
  /** A cut name opens in place; a row that ended some other way opens its reason, and counts as seen once shut again. */
  const open = (record, target) => {
    const { id, why } = target.dataset;
    if (why === undefined) {
      if (target.getAttribute('tabindex') === '-1') return;
      if (!record.full.delete(id)) record.full.add(id);
      inPlace(() => draw(record));
      return;
    }
    const shown = record.why.delete(id);
    if (!shown) record.why.add(id);
    inPlace(() => draw(record));
    if (shown) act.seen(id);
  };

  const typed = (record, event) => {
    const input = event.target.closest('.field input');
    if (input === null) return;
    const { id } = slideItems(record)[record.at];
    record.drafts.set(id, input.value);
    act.typing(id, input.value.trim() !== '');
    sync(record.slides[record.at], slideItems(record)[record.at]);
  };
  /** A change in the person's own words goes to Rais. The request it brings back still needs its own yes. */
  const submit = (record, event) => {
    event.preventDefault();
    const input = event.target.querySelector('input');
    const item = slideItems(record)[record.at];
    const value = input.value.trim();
    if (value === '' || !act.change(item.id, value)) return;
    record.drafts.delete(item.id);
    input.value = '';
    act.typing(item.id, false);
    sync(record.slides[record.at], slideItems(record)[record.at]);
  };
  const arrow = (record, event) => {
    if ((record.shown !== 'cards' && record.shown !== 'own') || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.target.tagName === 'INPUT' || slideItems(record).length < 2) return;
    event.preventDefault();
    go(record, record.at + (event.key === 'ArrowRight' ? 1 : -1), true);
  };
  const drag = (record, event) => {
    if (record.shown !== 'cards' && record.shown !== 'own') return;
    if (event.type === 'pointerdown') {
      record.swiped = false;
      if (event.button !== 0 || event.target.closest('.vps') === null || event.target.closest('input') !== null || slideItems(record).length < 2) return;
      record.drag = { x: event.clientX, y: event.clientY, id: event.pointerId, on: false, dx: 0 };
      return;
    }
    const from = record.drag;
    if (!from || event.pointerId !== from.id) return;
    if (event.type === 'pointermove') {
      from.dx = event.clientX - from.x;
      if (!from.on) {
        if (Math.abs(from.dx) < 8 || Math.abs(from.dx) < Math.abs(event.clientY - from.y)) return;
        from.on = true;
        record.vps.setPointerCapture?.(from.id);
      }
      const end = (record.at === 0 && from.dx > 0) || (record.at === slideItems(record).length - 1 && from.dx < 0);
      record.track.style.transition = 'none';
      if (!reduced()) record.track.style.transform = `translateX(calc(${-100 * record.at}% + ${end ? from.dx / 4 : from.dx}px))`;
      return;
    }
    record.drag = null;
    if (!from.on) return;
    // The click that follows a drag is no tap on what lies under the finger.
    record.swiped = true;
    record.track.style.transition = '';
    go(record, Math.abs(from.dx) > 48 ? record.at + (from.dx < 0 ? 1 : -1) : record.at, false);
  };

  return {
    /** Fills the row the list `msgs` holds for each deck. `focused` had the focus before the list was drawn again. */
    paint(msgs, decks, focused = null) {
      msgsNode = msgs;
      const keys = new Set(decks.map((deck) => deck.key));
      for (const [key, record] of records) {
        if (keys.has(key)) continue;
        freeTyped(record, []);
        record.node.remove();
        records.delete(key);
      }
      for (const deck of decks) {
        const spot = msgs.querySelector(`[data-deck="${deck.key}"]`);
        const record = recordFor(deck.key);
        if (spot !== null) rehome(record, spot);
        record.node.setAttribute('data-deck', deck.key);
        record.deck = deck;
        freeTyped(record, deck.items);
        news(record, deck);
        draw(record);
      }
      if (focused !== null && msgs.contains(focused) && doc.activeElement !== focused) focused.focus({ preventScroll: true });
    },
  };
}
