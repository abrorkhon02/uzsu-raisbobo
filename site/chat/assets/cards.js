// The requests that wait for the person's own yes: what the page keeps of the cards a check or a read brings, what it
// pressed itself, and the card that shows them: one action as one card, more as one list, and both one by one. The first
// part is pure; `cardsView` builds and patches the nodes, every word of them set as text.
import { kit, rehome } from './draw.js?v=cca0ce295f0b';
import { iconOf, itemNodes, measure, metaOf, readParts, shortOf, yesOf } from './items.js?v=32f1b645ee97';
import { linkAttributes, webAddress } from './links.js?v=52288b8c5115';
import { allOut, cardOf, changeText, entriesOf, goes, going, isOut, keepOut, leftOut, nextAt, stepped, toDecide, unsent } from './steps.js?v=bcee429bde7a';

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

/** What became of each action of an ended card, where the server still tells it. */
function readResults(card) {
  const results = (Array.isArray(card.results) ? card.results : [])
    .filter((result) => typeof result?.title === 'string' && typeof result.state === 'string')
    .map(({ what, title, url, state, sentence }) => ({
      what: typeof what === 'string' ? what : '',
      title,
      state: state === 'done' || state === 'unconfirmed' ? state : 'failed',
      ...(typeof url === 'string' ? { url } : {}),
      ...(typeof sentence === 'string' ? { sentence } : {}),
    }));
  return results.length > 0 ? { results } : {};
}

/**
 * The cards a check or a read brought; null when it says nothing about them, so that the shown ones stay. An open card
 * whose words the server may not tell here comes without a title and is `bare`: it says its state and nothing else.
 */
export function readCards(body) {
  if (body === null || typeof body !== 'object' || body.cardsUnknown === true || body.unborn === true || typeof body.mark !== 'string') return null;
  return (Array.isArray(body.cards) ? body.cards : [])
    .filter((card) => typeof card?.id === 'string' && Number.isSafeInteger(card.messageId))
    .map((card) => {
      const base = { id: card.id, messageId: card.messageId };
      if (ENDS.has(card.state)) return { ...base, state: card.state, ended: true, replaced: card.replaced === true, ...readResults(card) };
      const state = card.state === 'running' ? 'running' : 'waiting';
      return typeof card.title !== 'string' ? { ...base, state, bare: true } : {
        ...base,
        kind: typeof card.kind === 'string' ? card.kind : '',
        title: card.title,
        lines: (Array.isArray(card.lines) ? card.lines : []).filter((line) => typeof line === 'string'),
        parts: readParts(card),
        state,
        doAll: card.doAll === true,
      };
    });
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
 * before that. An ended card that no deck holds stands in the chat as its message, and a bare one is not shown.
 * `listed` null changes nothing. Returns `decks` itself when nothing changed.
 */
export function nextDecks(decks, listed, rows) {
  if (listed === null) return decks;
  const byId = new Map(listed.map((card) => [card.id, card]));
  const known = new Set(decks.flatMap((deck) => deck.items.map((item) => item.id)));
  const fresh = listed.filter((card) => !known.has(card.id) && card.ended !== true && card.bare !== true);
  let next = decks.map((deck) => ({
    ...deck,
    items: deck.items.flatMap((item) => {
      const card = byId.get(item.id);
      if (card !== undefined && card.ended !== true) {
        if (!unsettled(item)) return [item];
        // A press that brought no answer and left the card waiting did not get through. A skip stays what it was.
        const held = item.notSkipped === true && card.state === 'waiting' ? item.state : item.state === 'left' && card.state === 'waiting' ? 'left' : (item.state === 'failed' || item.lost === true) && card.state === 'waiting' ? 'failed' : card.state;
        return [{ ...without(item, 'again', 'lost', ...(card.state === 'running' ? ['notSkipped'] : [])), ...without(card, 'bare'), state: held, ...(held === 'failed' ? { again: true } : {}) }];
      }
      if (card === undefined && !unsettled(item)) return [item];
      // A change in the person's own words replaces the card: the new one takes this place and keeps what was left out.
      if (item.revising === true) {
        const at = fresh.findIndex((entry) => entry.kind === item.kind);
        if (at >= 0) return [keepOut(item, fresh.splice(at, 1)[0])];
      }
      if (card !== undefined) return card.replaced ? [] : [{ ...without(item, 'again', 'ask', 'lost', 'notSkipped'), state: card.state, ...(card.results === undefined ? {} : { results: card.results }) }];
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

/** A card made in part or not confirmed whose results are told: its closing line says which, so it does not stay open. */
const counted = (item) => item.results !== undefined && (item.state === 'partly' || item.state === 'unconfirmed');
const holds = (item) => item.pending !== undefined || OPEN.has(item.state) || item.again === true || (TOLD.has(item.state) && !counted(item) && item.seen !== true && item.asked !== true);
export const closedDeck = (deck) => !deck.items.some(holds);
/** Ended without a run: drawn with the lighter mark. */
const UNTOUCHED = new Set(['changed', 'expired', 'ended']);

/** What the one action of a kind did, in the words of the closing line. A new Linear task is counted instead. */
const DONE = {
  set_due_date: 'Due date moved in Linear', set_state: 'Status changed in Linear', assign: 'Assignee changed in Linear', update_issue: 'Task changed in Linear',
  add_comment: 'Comment added in Linear', linear_invite: 'Person added in Linear', save_fact: 'Saved to the knowledge base', forget_message: 'Message forgotten',
  update_person: 'People register updated', notion_create_page: 'Page saved in Notion', notion_append: 'Added to a Notion page', notion_update_property: 'Notion page changed',
  create_poll: 'Poll posted', close_poll: 'Poll closed', pin_message: 'Message pinned', unpin_message: 'Message unpinned', chat_reminder: 'Reminder set',
  send_idea: 'Idea sent to the developer', meeting_create: 'Meeting added to Google Calendar', meeting_update: 'Meeting changed in Google Calendar', meeting_cancel: 'Meeting cancelled',
};
const TRIED = new Set(['done', 'failed', 'unconfirmed']);
const PLACES = [[/Linear/, ' in Linear'], [/Notion/, ' in Notion'], [/meeting/i, ' in Google Calendar']];
/** Where the actions were meant to happen, when it is one place. */
const placeOf = (entries) => {
  const places = new Set(entries.map(({ what }) => PLACES.find(([pattern]) => pattern.test(what))?.[1] ?? ''));
  return places.size === 1 ? [...places][0] : '';
};
/** The actions of an ended card: as the server tells them, else the steps it was to run, under the state of the card. */
const outcomesOf = (item) => {
  const state = item.state === 'done' ? 'done' : item.state === 'skipped' || item.state === 'left' ? 'skipped' : item.state === 'unconfirmed' ? 'unconfirmed' : UNTOUCHED.has(item.state) ? item.state : 'failed';
  if (item.results !== undefined && state !== 'skipped') return item.results.map((result) => ({ ...result, kind: item.kind }));
  return item.parts.filter((part) => part.leftOut !== true && item.out?.includes(part.step) !== true).map((part) => ({ what: part.what, title: part.title, state, kind: item.kind }));
};

/** The one line of a turn's ended cards: its mark, its words, and the results it opens, where the server told them. */
export function doneLine(items) {
  const all = items.flatMap(outcomesOf);
  const tried = all.filter((entry) => TRIED.has(entry.state));
  const made = tried.filter((entry) => entry.state === 'done');
  const bad = tried.filter((entry) => entry.state !== 'done');
  const untouched = items.filter((item) => UNTOUCHED.has(item.state));
  const results = items.flatMap((item) => (item.state === 'skipped' || item.state === 'left' ? [] : (item.results ?? [])));
  const line = (mark, text) => ({ mark, text, results });
  if (tried.length === 0) {
    if (untouched.length === 0) return line('dropped', all.length > 1 ? `${all.length} skipped, nothing changed` : 'Skipped, nothing changed');
    return line('changed', items.length === 1 ? sentenceOf(items[0])[0] : tallyOf(items));
  }
  // A list made in part, without its results, cannot be counted.
  if (items.some((item) => item.state === 'partly' && item.results === undefined)) return line('failed', items.length === 1 ? `Partly done${placeOf(tried)}` : tallyOf(items));
  const unsure = bad.length > 0 && bad.every((entry) => entry.state === 'unconfirmed');
  const count = (noun, end) => (bad.length > 0 ? `${made.length} of ${tried.length} ${noun}s ${end}` : `${made.length} ${noun}${made.length === 1 ? '' : 's'} ${end}`);
  let text;
  if (unsure && made.length === 0) text = `Not confirmed${placeOf(bad)}`;
  else if (tried.length === 1 && bad.length > 0) text = `Not done${placeOf(bad)}`;
  else if (tried.every((entry) => entry.what === 'New task in Linear')) text = count('task', 'created in Linear');
  else if (tried.length === 1) text = DONE[tried[0].kind] ?? '1 action done';
  else text = count('action', 'done');
  return line(unsure ? 'alert' : bad.length > 0 ? 'failed' : 'done', untouched.length > 0 ? `${text}, ${tallyOf(untouched)}` : text);
}

export const tallyOf = (items) =>
  TALLY.map((state) => [state, items.filter((item) => item.state === state).length])
    .filter(([, count]) => count > 0)
    .map(([state, count]) => `${count} ${WORDS[state]}`)
    .join(', ');

const markOf = (state) => {
  if (state === 'done') return 'done';
  if (state === 'skipped' || state === 'left') return 'dropped';
  return UNTOUCHED.has(state) ? 'changed' : 'failed';
};

/**
 * The nodes of one conversation's decks. A deck keeps one element for the visit, so that the card shown, a typed change
 * and what was opened stay through every redraw of the list. The presses go out through `act`: press(ids, how),
 * leave(id, step), choose(id, step, choice), seen(id), change(id, text), typing(id, has), giveBack(text) and
 * askAgain(id). `leave` takes or gives back one step of a list card, or without `step` the whole card; `choose` marks a
 * step 'go' or 'out'. What the cards change by themselves goes through `moved`, by which the list makes room, or
 * `inPlace`, by which it also stays under the finger.
 */
export function cardsView({ doc, reduced, say, inPlace, moved, act }) {
  const records = new Map();
  const tools = kit(doc, reduced);
  const { make, words, icon, chev, star, fade, reshape, unfold } = tools;
  const { detail, field } = itemNodes(tools);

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
    record = { key, node: make('div', { class: 'turn deckrow' }, card), card, deck: null, view: null, shown: null, at: 0, entry: null, order: [], listOpen: false, why: new Set(), full: new Set(), opened: null, rows: new Map(), drafts: new Map(), sig: '', frame: null, slides: [], moving: 0, settling: null, marking: false, states: new Map(), unskipped: new Set(), run: null };
    card.addEventListener('click', (event) => click(record, event));
    card.addEventListener('submit', (event) => submit(record, event));
    card.addEventListener('input', (event) => typed(record, event));
    card.addEventListener('keydown', (event) => keyed(record, event));
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) card.addEventListener(type, (event) => drag(record, event));
    records.set(key, record);
    return record;
  };

  const nameOf = (card) => (stepped(card) ? card.title : card.parts[0].title);
  const hasWords = (value) => value !== undefined && value.trim() !== '';
  const typedOn = (record, id) => [...record.drafts].some(([key, value]) => cardOf(key) === id && hasWords(value));
  const typedAny = (record) => [...record.drafts.values()].some(hasWords);
  /** A card that asks first is asked for after the others; one that stands alone runs as a whole. */
  const apart = (deck) => (deck.items.length > 1 ? deck.items.filter((item) => !item.doAll) : []);
  const listed = (deck) => deck.items.filter((item) => deck.items.length === 1 || item.doAll);
  /** The cards not decided yet, also those a change is on its way for. */
  const undecided = (items) => items.filter((item) => item.state === 'waiting' && item.pending === undefined);
  /** The actions Do would run. Words typed in a field switch it off and leave its count. */
  const runnable = (record) =>
    entriesOf(listed(record.deck)).filter((entry) => entry.card.state === 'waiting' && !isOut(entry) && pressable(typedOn(record, entry.card.id) ? { ...entry.card, changing: false } : entry.card));
  const retryRows = (deck) => listed(deck).filter((item) => item.state === 'failed' && pressable(item));
  const slideItems = (record) => entriesOf(record.shown === 'own' ? apart(record.deck) : record.deck.items);
  /** The card shown first one by one: the first one still to be decided, else the first one that did not go through. */
  const firstAt = (entries) => {
    let at = entries.findIndex(toDecide);
    if (at < 0) at = entries.findIndex(({ card }) => OPEN.has(card.state) || card.again === true);
    return at >= 0 ? at : Math.max(0, entries.findIndex(({ card }) => holds(card)));
  };
  const inTurn = (shown) => shown === 'cards' || shown === 'own';
  /**
   * Finds the shown card again by its key, as the cards before it may be gone. When it is gone itself, the next one still
   * to be decided from its place on is shown, and taps are ignored for a moment: one meant for the old card never answers
   * the new one.
   */
  const find = (record) => {
    const entries = slideItems(record);
    const keys = entries.map(({ key }) => key);
    if (record.entry === null) record.at = firstAt(entries);
    else if (keys.includes(record.entry)) record.at = keys.indexOf(record.entry);
    else {
      const before = record.order.slice(0, record.order.indexOf(record.entry));
      const from = Math.max(-1, ...before.map((key) => keys.indexOf(key))) + 1;
      const next = entries.findIndex((entry, at) => at >= from && toDecide(entry));
      record.at = next >= 0 ? next : firstAt(entries);
      record.moving = Math.max(record.moving, Date.now() + MOVING_MS);
    }
    record.entry = keys[record.at] ?? null;
    record.order = keys;
  };
  const viewOf = (record) => {
    const { deck } = record;
    if (record.settling === null && closedDeck(deck)) return 'closed';
    if (entriesOf(deck.items).length < 2) return 'cards';
    if (record.view === 'own' && apart(deck).length === 0) return 'list';
    return record.view ?? 'list';
  };

  // The carousel

  const busyOf = (item) => item.pending !== undefined || item.state === 'running';
  /** The press a card is under, also between two checks of one at work. */
  const pressOf = (item) => item.pending ?? (item.state === 'running' ? item.ask : undefined);
  const answer = (record, entry) => {
    const { card: item, key } = entry;
    const busy = busyOf(item);
    const skipping = pressOf(item) === 'skip';
    if (item.state === 'waiting' || item.state === 'running' || item.state === 'left') {
      if (item.state === 'left' && !stepped(item)) return [stood(item, 'Left out', '', button('no bring', `bring-${key}`, {}, doc.createTextNode('Bring back')))];
      const chosen = (name) => (goes(entry) || isOut(entry) ? { 'aria-pressed': String(name === (goes(entry) ? 'yes' : 'no')) } : {});
      const danger = yesOf(item.kind);
      const tick = (name) => (chosen(name)['aria-pressed'] === 'true' ? [svg('done', '16', '2.4', 'tick')] : []);
      const yes = off(button(`yes${danger === undefined ? '' : ' danger'}`, `yes-${key}`, { ...chosen('yes'), ...(!skipping && busy ? { 'aria-busy': 'true' } : {}) }, ...tick('yes'), doc.createTextNode(danger ?? 'Do it')), busy);
      const no = off(button('no', `no-${key}`, { ...chosen('no'), ...(skipping ? { 'aria-busy': 'true' } : {}) }, ...tick('no'), doc.createTextNode('Skip')), busy);
      const told = item.notSkipped === true ? [words('p', { class: 'unskipped' }, `${NOT_SKIPPED}. ${SENTENCES.again[1]}.`)] : [];
      return [...told, field(key, busy), make('div', { class: 'btns' }, yes, no), ...(stepped(item) ? [button('yes sendmarks', `marks-${key}`, {})] : [])];
    }
    if (isOut(entry)) return [outcome('skipped', 'dropped', 'Left out', '')];
    if (item.state === 'done' || item.state === 'skipped') return [outcome(item.state, markOf(item.state), item.state === 'done' ? 'Done' : 'Skipped', '')];
    const [word, small] = sentenceOf(item);
    if (item.state === 'failed' && item.again === true) return [stood(item, word, small, off(button('yes again1', `again-${key}`, {}, doc.createTextNode('Try again')), item.pending !== undefined))];
    if (item.state === 'failed' && item.asked !== true) return [stood(item, word, small, button('no ask-again', `ask-${key}`, {}, doc.createTextNode('Ask Rais again')))];
    return [outcome(item.state, markOf(item.state), word, small)];
  };
  const outcome = (state, mark, word, small) =>
    make('div', { class: `outcome ${state}` }, make('span', { class: 'tile' }, svg(mark, '20')), make('span', {}, words('b', {}, word), ...(small === '' ? [] : [words('small', {}, small)])));
  const stood = (item, word, small, control) => make('div', { class: 'stood' }, outcome(item.state === 'left' ? 'skipped' : 'failed', markOf(item.state), word, small), control);

  /** What an answer block shows. A card sent and a card at work look the same, and so do two checks of one at work. */
  const phaseOf = (item) => (busyOf(item) && (item.state === 'waiting' || item.state === 'running') ? `busy ${pressOf(item) === 'skip'}` : `${item.state} ${item.pending ?? ''}`);
  const answerSig = (entry) => `${phaseOf(entry.card)} ${entry.card.again === true} ${entry.card.asked === true} ${entry.card.notSkipped === true} ${isOut(entry)} ${goes(entry)}`;

  /** Builds the cards one by one once for their set; a change of one redraws its own answer block only. */
  const carousel = (record, fresh) => {
    const entries = slideItems(record);
    const many = entries.length > 1;
    const frame = `${record.shown} ${[...record.full].join()} ${JSON.stringify(entries.map(({ key, part }) => [key, part.what, part.title, part.text, part.facts]))}`;
    if (fresh || record.frame !== frame) {
      record.frame = frame;
      record.slides = entries.map(({ card, part, key }) => {
        const box = make('div', { class: 'answer' });
        const node = make('div', { class: 'slide', role: 'group', tabindex: '-1' }, words('p', { class: 'where' }, part.what), words('h3', {}, part.title), ...detail(card.kind, part, key, record.full.has(key)), box);
        return { node, box, sig: '' };
      });
      const track = make('div', { class: 'track' }, ...record.slides.map((entry) => entry.node));
      record.track = track;
      record.vps = make('div', { class: 'vps' }, track);
      record.pos = words('span', {}, '');
      record.prev = button('prev', 'prev', { 'aria-label': 'Previous request' }, svg('back', '18', '2.2'));
      record.next = button('next', 'next', { 'aria-label': 'Next request' }, svg('chev', '18', '2.2'));
      record.swap = make('div', { class: 'swap' }, button('tolist', 'tolist', {}, doc.createTextNode('Show list')));
      record.card.replaceChildren(...(many ? [make('div', { class: 'pager' }, record.prev, record.pos, record.next)] : []), record.vps, ...(entriesOf(record.deck.items).length > 1 ? [record.swap] : []));
    }
    entries.forEach((entry, at) => {
      const slide = record.slides[at];
      const { state } = entry.card;
      slide.node.setAttribute('aria-label', `${many ? `${at + 1} of ${entries.length}, ` : ''}${entry.part.title}${state === 'waiting' ? '' : `, ${WORDS[state]}`}`);
      if (at === record.at) slide.node.removeAttribute('inert');
      else slide.node.setAttribute('inert', '');
      const sig = answerSig(entry);
      if (slide.sig === sig) return;
      const changed = slide.sig !== '';
      slide.sig = sig;
      slide.box.replaceChildren(...answer(record, entry));
      slide.box.classList.toggle('told', slide.box.querySelector('.unskipped') !== null);
      const input = slide.box.querySelector('input');
      if (input !== null) input.value = record.drafts.get(entry.key) ?? '';
      if (changed) fade(slide.box.firstElementChild, 200);
    });
    record.slides.forEach((slide, at) => sync(record, slide.node, entries[at].card));
    record.pos.textContent = `${record.at + 1} of ${entries.length}`;
    record.prev.disabled = record.at === 0;
    record.next.disabled = record.at === entries.length - 1;
    place(record);
    record.card.setAttribute('class', `kard ask one-up${many ? ' multi' : ''}`);
    label(record, many);
    measure(record.card);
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
  /** What a field's words and its card's change allow, set on the nodes that are there: the field may be in use. */
  const sync = (record, root, item) => {
    const input = root.querySelector('input');
    if (input === null) return;
    const typed = input.value.trim() !== '';
    root.querySelector('.snd').hidden = !typed;
    const yes = root.querySelector('.yes');
    // Words in one step's field hold back the list as a whole, not the mark of another step: that one has its own field.
    const held = stepped(item) && typedOn(record, item.id);
    const free = held ? { ...item, changing: false } : item;
    // A list card left out whole is taken back by Do it on one of its steps.
    if (yes !== null) yes.disabled = typed || !(pressable(free) || (stepped(item) && item.state === 'left' && item.pending === undefined && free.changing !== true));
    const marks = root.querySelector('.sendmarks');
    if (marks === null) return;
    // It stands as long as the hold does, so that words typed or deleted never move the field and the buttons over it.
    marks.hidden = !unsent(item) || record.marking;
    marks.disabled = held || !pressable(item);
    marks.textContent = `Do ${going(item)}`;
  };

  const go = (record, to, focus) => {
    const entries = slideItems(record);
    if (to < 0 || to >= entries.length) return place(record);
    const changed = to !== record.at;
    record.at = to;
    record.entry = entries[to].key;
    record.marking = false;
    if (!changed) return place(record);
    record.moving = Date.now() + MOVING_MS;
    moved(() => carousel(record, false));
    if (reduced()) fade(record.slides[to].node, 120);
    if (focus) record.slides[to].node.focus({ preventScroll: true });
    const { card, part } = entries[to];
    say(`${to + 1} of ${entries.length}, ${part.title}${card.state === 'waiting' ? '' : `, ${WORDS[card.state]}`}`);
  };

  // The list

  const rowMark = (entry, state, current) => {
    if (current || state === 'running') return star();
    if (state === 'queued') return svg('waiting', '18', '2');
    if (state === 'waiting' || state === 'left') return svg(iconOf(entry.card.kind, entry.part), '18', '1.8');
    return svg(markOf(state), '16', UNTOUCHED.has(state) ? '2' : '2.4');
  };
  const reasonRow = (record, item, key, prefix) => {
    const shown = record.why.has(key);
    const [word, small] = sentenceOf(item);
    const part = make('div', { class: 'whyt' }, words('p', {}, `${word}. ${small}.`));
    if (item.state === 'failed' && item.again !== true && item.asked !== true) part.firstElementChild.appendChild(button('ask-again link', `${prefix}ask-${key}`, { 'data-id': item.id }, doc.createTextNode('Ask Rais again')));
    part.hidden = !shown;
    return part;
  };

  /** One row: its line is built anew, what stands under it only when it changes, so that a field in use stays. */
  const rowOf = (record, entry, running, current) => {
    const { card: item, part, key } = entry;
    const out = isOut(entry);
    const told = TOLD.has(item.state) && item.pending === undefined && !out;
    const idle = item.state === 'waiting' && !pressable(item) && !typedOn(record, item.id);
    const state = current ? 'running' : out ? 'left' : idle ? 'queued' : item.state;
    const toggles = !running && item.pending === undefined && (item.state === 'waiting' || item.state === 'left');
    const opens = !told && state !== 'left' && !running && (item.state === 'waiting' || item.state === 'queued');
    if (!opens && record.opened === key) record.opened = null;
    // A row whose field holds words stays open, so that what switches Do off is in sight.
    const opened = opens && (record.opened === key || hasWords(record.drafts.get(key)));
    const asks = apart(record.deck).includes(item) && item.state === 'waiting' && !out;
    const meta = state === 'left' ? ['Left out'] : opened ? [part.what] : asks ? [`${shortOf(part)}, asks you first`] : [metaOf(part)];
    const small = words('span', { class: 'rs' }, [...(item.notSkipped === true ? [NOT_SKIPPED] : []), ...meta].join(' · '));
    if (asks && !opened) small.insertBefore(svg('you', '14', '2.2'), small.childNodes[0] ?? null);
    const text = button('rtx', `t-${key}`, { 'data-part': key, ...(opens ? { 'aria-expanded': String(opened) } : told ? { 'aria-expanded': String(record.why.has(key)), 'data-why': 'yes' } : { 'aria-disabled': 'true', tabindex: '-1' }) },
      slot(rowMark(entry, state, current)),
      make('span', { class: 'tx' }, words('span', { class: 'rt' }, part.title), small, ...(state === 'waiting' || state === 'left' ? [] : [words('span', { class: 'vh' }, `, ${state === 'queued' ? 'waiting' : WORDS[state]}`)])));
    const end = toggles
      ? button('rdrop', `x-${key}`, { 'data-part': key, 'aria-label': `${state === 'left' ? 'Bring back' : 'Leave out'}: ${part.title}` }, state === 'left' ? svg('undo', '18', '2') : svg('x', '18', '2'))
      : make('span', { class: 'rend' }, ...(told ? [chev()] : []));
    let row = record.rows.get(key);
    if (row === undefined) {
      const line = make('div', { class: 'rline' });
      const body = make('div', { class: 'open' });
      const why = make('div', {});
      row = { li: make('li', {}, line, body, why), line, body, why, sig: '' };
      record.rows.set(key, row);
    }
    row.li.setAttribute('data-st', state);
    row.line.replaceChildren(text, end);
    const sig = opened ? JSON.stringify([part, record.full.has(key)]) : '';
    if (row.sig !== sig) {
      const fresh = row.sig === '';
      row.sig = sig;
      row.body.replaceChildren(...(opened ? [...detail(item.kind, part, key, record.full.has(key)), field(key, false)] : []));
      const input = row.body.querySelector('input');
      if (input !== null) input.value = record.drafts.get(key) ?? '';
      if (opened && fresh) fade(row.body, 200);
    }
    row.body.hidden = !opened;
    sync(record, row.body, item);
    row.why.replaceChildren(...(told ? [reasonRow(record, item, key, 'l-')] : []));
    return row;
  };

  const list = (record) => {
    const { deck } = record;
    const running = record.run !== null;
    const entries = entriesOf(deck.items);
    const current = running
      ? (entries.find(({ card }) => card.pending !== undefined && card.state === 'running') ?? entries.find((entry) => entry.card.pending !== undefined && entry.card.state === 'waiting' && !isOut(entry)))
      : undefined;
    const open = runnable(record).length;
    const undone = undecided(deck.items).length;
    const failed = retryRows(deck).length;
    const left = entries.some((entry) => leftOut(entry) && OPEN.has(entry.card.state));
    const typed = typedAny(record);
    const one = (cls) => off(button(`${cls} one`, 'one', {}, doc.createTextNode('One by one')), running || typed);
    const skipping = deck.items.some((item) => item.pending === 'skip');
    const press = (cls, key, name, text, disabled) => off(button(cls, key, record.run?.by === name || (name === 'do' && skipping) ? { 'aria-busy': 'true' } : {}, doc.createTextNode(text)), disabled || running || skipping);
    const gone = listed(deck).filter((item) => item.state === 'left');
    const skipAll = !running && open === 0 && gone.length > 0 && undecided(listed(deck)).every(allOut);
    const all = entriesOf(listed(deck)).length;
    const doIt = () => {
      if (skipAll) return press('no do', 'do', 'do', gone.length === deck.items.length ? 'Skip all' : `Skip ${entriesOf(gone).length}`, false);
      const count = running ? record.run.label : open;
      return press(`yes do`, 'do', 'do', count === all && all === entries.length ? `Do all ${count}` : `Do ${count}`, open === 0 || typed);
    };
    const retry = () => press('yes retry', 'retry', 'retry', 'Try again', typed);
    const nothing = open === 0 && !skipAll && !running;
    const buttons = running ? record.run.buttons : failed > 0 && undone > 0 ? 'both' : failed > 0 ? 'again' : undone > 0 || left ? 'pick' : 'none';
    const foot = {
      both: () => [make('div', { class: 'btns' }, doIt(), retry()), one('no wide')],
      again: () => [make('div', { class: 'btns' }, retry(), one('no'))],
      pick: () => (nothing ? [one('yes wide')] : skipAll ? [doIt()] : [make('div', { class: 'btns' }, doIt(), one('no'))]),
      none: () => [],
    }[buttons]();
    record.buttons = buttons;

    if (record.frame !== 'list') {
      record.frame = 'list';
      record.rows.clear();
      record.head = make('div', { class: 'bhead' });
      record.list = make('ol', { class: 'rows', 'aria-label': 'Actions' });
      record.foot = make('div', { class: 'bfoot' });
      record.card.replaceChildren(record.head, record.list, record.foot);
    }
    const mixed = new Set(entries.map(({ part }) => shortOf(part))).size > 1;
    const at = current === undefined ? 0 : record.run.ids.indexOf(current.card.id);
    record.head.replaceChildren(...(mixed ? [words('h3', {}, `${entries.length} actions`)] : []), ...(mixed && running ? [words('span', { class: 'pos', 'aria-hidden': 'true' }, `${Math.max(0, at) + 1} of ${record.run.ids.length}`)] : []));
    record.head.hidden = !mixed;
    const rows = entries.map((entry) => rowOf(record, entry, running, entry.key === current?.key));
    for (const [key, row] of record.rows) {
      if (rows.includes(row)) continue;
      row.li.remove();
      record.rows.delete(key);
    }
    // A row that stands in its place already is not touched: taking it out would take the focus from its field.
    rows.forEach((row, index) => {
      if (record.list.children[index] !== row.li) record.list.insertBefore(row.li, record.list.children[index] ?? null);
    });
    record.foot.replaceChildren(...foot);
    record.card.setAttribute('class', 'kard ask batch');
    label(record, false);
    measure(record.card);
    if (current !== undefined && record.current !== current.key) {
      record.current = current.key;
      say(`${Math.max(0, at) + 1} of ${record.run.ids.length}, ${current.part.title}`);
    }
  };

  // The closing line

  /** One result under the closing line: a made one opens its page, one that was not made says why. */
  const resultRow = ({ title, state, url, sentence }) => {
    const done = state === 'done';
    const body = [
      slot(svg(done ? 'done' : state === 'unconfirmed' ? 'alert' : 'failed', '16', '2.2')),
      make('span', { class: 'tx' }, words('span', {}, title), words('span', { class: 'vh' }, `, ${WORDS[state]}`), ...(!done && sentence !== undefined ? [words('small', {}, sentence)] : [])),
    ];
    const link = done && webAddress(url) !== null;
    return make('li', { 'data-st': state }, link ? make('a', { class: 'dres', ...linkAttributes(url) }, ...body, svg('out', '16', '2')) : make('div', { class: 'dres' }, ...body));
  };
  const closed = (record) => {
    const { items } = record.deck;
    const { mark, text, results } = doneLine(items);
    const head = [slot(svg(mark, '16', mark === 'changed' || mark === 'dropped' ? '2' : '2.2')), words('span', { class: 'sum' }, text)];
    const bad = mark === 'failed' || mark === 'alert' ? { 'data-worst': 'failed' } : {};
    if (results.length === 0) record.card.replaceChildren(make('div', { class: 'line', ...bad }, ...head));
    else {
      const done = make('ul', { class: 'done-list', 'aria-label': 'Results' }, ...results.map(resultRow));
      done.hidden = !record.listOpen;
      record.card.replaceChildren(button('phead', 'closed', { 'aria-expanded': String(record.listOpen), ...bad }, ...head, chev()), done);
    }
    record.card.setAttribute('class', `kard ask${items.length > 1 ? ' batch' : ''} closed`);
    for (const name of ['role', 'aria-roledescription', 'aria-label']) record.card.removeAttribute(name);
  };

  // Drawing

  const signature = (record) =>
    JSON.stringify([record.shown, record.at, record.listOpen, [...record.why], [...record.full], record.opened, typedAny(record), record.run, record.ran, record.deck.items]);

  const draw = (record) => {
    const shown = viewOf(record);
    const changed = record.shown !== null && record.shown !== shown;
    const held = record.card.contains(doc.activeElement) ? (doc.activeElement.dataset?.key ?? '') : null;
    record.node.setAttribute('class', `turn deckrow${shown === 'closed' ? ' quietline' : ''}`);
    if (record.shown !== shown) {
      if (!inTurn(record.shown)) record.entry = null;
      record.shown = shown;
      record.sig = '';
      record.frame = null;
      if (shown === 'closed') record.listOpen = false;
    }
    if (inTurn(shown)) find(record);
    const sig = signature(record);
    if (sig === record.sig) return;
    record.sig = sig;
    const fill = () => {
      if (inTurn(shown)) carousel(record, false);
      else if (shown === 'list') list(record);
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
    (control ?? (shown === 'closed' ? record.card.querySelector('.phead') : null) ?? (inTurn(shown) ? record.slides[record.at]?.node : null) ?? record.card).focus({ preventScroll: true });
  };

  const sayEnd = (record, line) => {
    record.told = line;
    say(line);
  };
  /** A closing line that only repeats what was just read out, as that of a single card does, is not read again. */
  const sayClosed = (record) => {
    const { items } = record.deck;
    const [first] = items;
    const { text } = doneLine(items);
    // The end of the one card on screen was just read out with its title: the line only repeats it.
    const read = record.told === tallyOf(items) || (items.length === 1 && !TOLD.has(first.state) && record.told === `${first.title}, ${WORDS[first.state]}`);
    if (!read && text !== record.told) say(text);
    record.told = null;
  };

  /** The button of the marks waits while the step just marked gives way, and comes with the next drawing after that. */
  const endMarking = (record) => {
    if (!record.marking) return;
    record.marking = false;
    record.sig = '';
  };

  /**
   * Once the card has shown its result, the next one comes; a card that did not go through stays in view, and so does one
   * still to be decided, which the person went to meanwhile.
   */
  const advance = (record, focus) => {
    record.settling = null;
    endMarking(record);
    if (inTurn(record.shown)) {
      const entries = slideItems(record);
      const entry = entries[record.at];
      if (entry !== undefined && !TOLD.has(entry.card.state) && !toDecide(entry)) {
        const next = nextAt(entries, record.at, ({ key }) => hasWords(record.drafts.get(key)));
        if (next >= 0) go(record, next, focus);
        else if (record.shown === 'own' && !unsent(entry.card)) {
          if (listed(record.deck).some((row) => row.state !== 'changed' && holds(row))) show(record, 'list');
          // The last own yes is given: a changed row counts as read, so the closing line comes by itself and counts it.
          else if (!apart(record.deck).some(holds)) for (const row of listed(record.deck).filter(holds)) act.seen(row.id);
        }
      }
    } else if (record.shown === 'list' && undecided(listed(record.deck)).length === 0 && retryRows(record.deck).length === 0 && !listed(record.deck).some(holds) && apart(record.deck).some(holds)) {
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
      // A run that closes the deck is read out as its closing line, which says it once.
      sayEnd(record, closedDeck(deck) ? doneLine(deck.items).text : tallyOf(deck.items));
      settle(record, 900, record.card.contains(doc.activeElement));
    } else if (!ran && ended.length > 0) {
      const item = ended.at(-1);
      sayEnd(record, `${nameOf(item)}, ${WORDS[item.state]}`);
      settle(record, SETTLE_MS, record.card.contains(doc.activeElement));
    }
    if (unskipped.length > 0) say(`${unskipped.length === 1 ? nameOf(unskipped[0]) : unskipped.length}, not skipped`);
  };

  const show = (record, view) => {
    record.view = view;
    record.listOpen = false;
    moved(() => draw(record));
    if (record.shown === 'list') {
      record.card.focus({ preventScroll: true });
      say(`${runnable(record).length} actions to do, in one list`);
    } else if (inTurn(record.shown)) {
      const entries = slideItems(record);
      record.slides[record.at].node.focus({ preventScroll: true });
      say(`${record.at + 1} of ${entries.length}, ${entries[record.at].part.title}`);
    }
  };

  // Input

  const runList = (record, cards, by, label) => {
    if (record.run !== null || cards.length === 0) return;
    const ids = cards.map((item) => item.id);
    record.run = { by, ids, buttons: record.buttons, label };
    record.why.clear();
    record.opened = null;
    record.card.focus({ preventScroll: true });
    // A card that asks first runs on its own yes, which the one list of one card gives with its button.
    if (cards.length === 1 && !cards[0].doAll) act.press(ids, 'own');
    else act.press(ids, 'cards');
  };

  /** Takes what stands typed in the fields under `keys`; the call it returns gives it to the composer. */
  const takeTyped = (record, keys) => {
    const typed = keys.map((key) => (record.drafts.get(key) ?? '').trim()).filter((words) => words !== '');
    for (const key of keys) record.drafts.delete(key);
    return () => {
      for (const id of new Set(keys.map(cardOf))) act.typing(id, typedOn(record, id));
      if (typed.length > 0) act.giveBack(typed.join('\n'));
    };
  };
  const keysOf = (record, ids) => [...record.drafts.keys()].filter((key) => ids.includes(cardOf(key)));
  /** Cancels cards. What stands typed in their fields goes to the composer, as the fields go with the cards. */
  const skip = (record, ids) => {
    act.press(ids, 'skip');
    takeTyped(record, keysOf(record, ids))();
  };
  /** The same for the cards that ended elsewhere or gave way to a new one, once the drawing under way is done. */
  const freeTyped = (record, items) => {
    const open = new Set(items.filter((item) => OPEN.has(item.state)).map((item) => item.id));
    const gone = [...record.drafts.keys()].filter((key) => !open.has(cardOf(key)));
    if (gone.length > 0) globalThis.queueMicrotask(takeTyped(record, gone));
  };

  /**
   * Do it or Skip on one step of a list card only marks it. The card is sent once its last step is marked: the skipped
   * ones are left out, and with every one skipped it is a skip. Nothing is sent past a change: while words stand in a
   * step's field or a change is on its way the marks wait, and are sent by their own button once it is over. The button
   * comes with the step the page goes to, or at once where the page stays, and takes no press until the hold is over. It
   * also sends a card that was left out whole and is taken back, as its other steps may be wanted back as well.
   */
  const mark = (record, entry, choice) => {
    const focus = record.card.contains(doc.activeElement);
    record.moving = Date.now() + SETTLE_MS;
    if (choice === 'out') takeTyped(record, [entry.key])();
    const taken = entry.card.state === 'left';
    // A button that stands already stays.
    record.marking = !taken && !unsent(entry.card);
    act.choose(entry.card.id, entry.step, choice);
    const card = record.deck.items.find((item) => item.id === entry.card.id);
    const entries = slideItems(record);
    const next = nextAt(entries, record.at, ({ key }) => hasWords(record.drafts.get(key)));
    if (allOut(card) || next < 0 || next === record.at) endMarking(record);
    if (allOut(card)) return skip(record, [card.id]);
    if (!unsent(card) || taken || typedOn(record, card.id) || !pressable(card)) {
      say(`${entry.part.title}, ${choice === 'go' ? 'will be done' : 'skipped'}`);
      // The step taken back stays in view, as its card is sent from there.
      if (taken) return undefined;
      moved(() => draw(record));
      return settle(record, SETTLE_MS, focus);
    }
    return sendMarks(card);
  };
  const sendMarks = (card) => act.press([card.id], card.doAll ? 'cards' : 'own');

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
    const entry = inTurn(record.shown) ? slideItems(record)[record.at] : undefined;
    const item = entry?.card;
    const { id, part: key } = target.dataset;
    const row = key === undefined ? undefined : entriesOf(record.deck.items).find((one) => one.key === key);
    if (has('phead')) {
      record.listOpen = inPlace(() => unfold(target, target.nextElementSibling));
      record.sig = signature(record);
    } else if (has('ask-again')) act.askAgain(id ?? item.id);
    else if (has('one')) {
      // With nothing left that runs at once, the cards that ask first are the ones to go through.
      show(record, undecided(listed(record.deck)).length === 0 && undecided(apart(record.deck)).length > 0 ? 'own' : 'cards');
    }
    else if (has('tolist')) show(record, 'list');
    else if (has('do')) {
      const rows = runnable(record);
      if (rows.length > 0) runList(record, [...new Set(rows.map((one) => one.card))], 'do', rows.length);
      else skip(record, listed(record.deck).filter((one) => one.state === 'left').map((one) => one.id));
    } else if (has('retry')) runList(record, retryRows(record.deck), 'retry', runnable(record).length);
    else if (has('rdrop')) {
      takeTyped(record, [key])();
      act.leave(row.card.id, stepped(row.card) ? row.step : undefined);
    } else if (has('more')) {
      if (!record.full.delete(key)) record.full.add(key);
      record.sig = '';
      inPlace(() => draw(record));
    } else if (has('rtx')) open(record, target);
    else if (has('prev') || has('next')) {
      const had = doc.activeElement === target;
      go(record, record.at + (has('next') ? 1 : -1), false);
      // An arrow that reached its end is disabled: focus moves to the other one.
      if (had && target.disabled) (has('next') ? record.prev : record.next).focus();
    } else if (has('bring')) act.leave(item.id);
    else if (has('again1')) act.press([item.id], item.doAll && stepped(item) ? 'cards' : 'own');
    else if (has('sendmarks')) sendMarks(item);
    else if (has('yes')) {
      if (stepped(item)) mark(record, entry, 'go');
      else act.press([item.id], 'own');
    } else if (has('no')) {
      if (stepped(item)) mark(record, entry, 'out');
      else skip(record, [item.id]);
    }
  };
  /** A row opens in place, one at a time; one that ended some other way opens its reason, and counts as seen once shut again. */
  const open = (record, target) => {
    const { part: key, why } = target.dataset;
    if (why === undefined) {
      if (target.getAttribute('aria-disabled') === 'true') return;
      record.opened = record.opened === key ? null : key;
      inPlace(() => draw(record));
      return;
    }
    const shown = record.why.delete(key);
    if (!shown) record.why.add(key);
    inPlace(() => draw(record));
    if (shown) act.seen(cardOf(key));
  };

  const fieldOf = (event) => event.target.closest('.field input');
  const typed = (record, event) => {
    const input = fieldOf(event);
    if (input === null) return;
    const key = input.dataset.part;
    const id = cardOf(key);
    record.drafts.set(key, input.value);
    // An emptied field stays where it is: its row does not shut under the person.
    if (record.shown === 'list' && !hasWords(input.value)) record.opened = key;
    const root = input.closest('.open') ?? input.closest('.slide');
    act.typing(id, typedOn(record, id));
    sync(record, root, record.deck.items.find((one) => one.id === id));
    if (record.shown === 'list') {
      record.sig = signature(record);
      list(record);
    }
  };
  /** A change in the person's own words goes to Rais. The request it brings back still needs its own yes. */
  const submit = (record, event) => {
    event.preventDefault();
    const input = event.target.querySelector('input');
    const entry = entriesOf(record.deck.items).find((one) => one.key === input.dataset.part);
    const value = input.value.trim();
    if (value === '' || !act.change(entry.card.id, changeText(entry, value))) return;
    record.drafts.delete(entry.key);
    input.value = '';
    act.typing(entry.card.id, typedOn(record, entry.card.id));
    sync(record, input.closest('.open') ?? input.closest('.slide'), record.deck.items.find((one) => one.id === entry.card.id));
    draw(record);
  };
  const keyed = (record, event) => {
    const input = fieldOf(event);
    if (input !== null && event.key === 'Escape' && input.value !== '') {
      event.preventDefault();
      event.stopPropagation();
      input.value = '';
      typed(record, event);
    } else arrow(record, event);
  };
  const arrow = (record, event) => {
    if (!inTurn(record.shown) || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.target.tagName === 'INPUT' || slideItems(record).length < 2) return;
    event.preventDefault();
    go(record, record.at + (event.key === 'ArrowRight' ? 1 : -1), true);
  };
  const drag = (record, event) => {
    if (!inTurn(record.shown)) return;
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
      const keys = new Set(decks.map((deck) => deck.key));
      for (const [key, record] of records) {
        if (keys.has(key)) continue;
        globalThis.clearTimeout(record.settling?.timer);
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
