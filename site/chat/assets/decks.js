// What the page keeps of the cards that wait for the person's own yes: how a check or a read of them is taken in, which
// cards stand together in a deck and what a press or a change makes of them. Pure: decks come in and decks go out.
import { readParts } from './items.js?v=592dee7f0ae4';
import { keepOut } from './steps.js?v=e169a2903f80';

export const OPEN = new Set(['waiting', 'running', 'left']);
/** Ended in a way the person has to know about: such a card stays until it was seen. */
export const TOLD = new Set(['failed', 'partly', 'unconfirmed', 'changed', 'refused', 'expired', 'ended']);
const ANSWERS = new Set(['done', 'partly', 'unconfirmed', 'failed', 'changed', 'refused', 'running', 'skipped', 'expired']);
/** The ways a card ends as the server tells them. */
const ENDS = new Set([...ANSWERS].filter((state) => state !== 'running'));

/** What became of each action of an ended card, where the server still tells it. */
function readResults(card) {
  const results = (Array.isArray(card.results) ? card.results : [])
    .filter((result) => typeof result?.title === 'string' && typeof result.state === 'string')
    .map(({ what, title, url, state, sentence, next, did, person }) => ({
      what: typeof what === 'string' ? what : '',
      title,
      state: state === 'done' || state === 'unconfirmed' ? state : 'failed',
      ...(typeof url === 'string' ? { url } : {}),
      ...(typeof sentence === 'string' ? { sentence } : {}),
      ...(typeof next === 'string' ? { next } : {}),
      ...(typeof did === 'string' ? { did } : {}),
      ...(typeof person === 'string' ? { person } : {}),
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
      if (ENDS.has(card.state)) return { ...base, state: card.state, ended: true, replaced: card.replaced === true, ...(card.replaced === true && typeof card.replacedBy === 'string' ? { replacedBy: card.replacedBy } : {}), ...(card.restored === 'all' || card.restored === 'part' ? { restored: card.restored } : {}), ...readResults(card) };
      const state = card.state === 'running' ? 'running' : 'waiting';
      return typeof card.title !== 'string' ? { ...base, state, bare: true } : {
        ...base,
        kind: typeof card.kind === 'string' ? card.kind : '',
        title: card.title,
        lines: (Array.isArray(card.lines) ? card.lines : []).filter((line) => typeof line === 'string'),
        parts: readParts(card),
        ...(typeof card.notIncluded === 'string' && card.notIncluded !== '' ? { notIncluded: card.notIncluded } : {}),
        state,
        doAll: card.doAll === true,
        ...(card.kind === 'ask_people' && Array.isArray(card.question?.people) && Array.isArray(card.question.files) ? { question: card.question } : {}),
        ...(card.kind === 'save_routine' && Array.isArray(card.routine?.days) && typeof card.routine.time === 'string' ? { routine: card.routine } : {}),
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
/** Whether what the page shows of a card may give way to a new version: a card that ran or was skipped never does. */
const givesWay = (item) => unsettled(item) || item.state === 'changed';
/**
 * A card Do it may run: it waits, or it was never started, and no change of it is typed or on its way, which would run
 * the old version. The one rule for a single card, a list and the keyboard.
 */
export const pressable = (item) => item.changing === undefined && item.pending === undefined && (item.state === 'waiting' || (item.state === 'failed' && item.again === true));

/** The new version of each replaced card in a read of the cards, by the id of the old one. */
export const heirsOf = (listed) => new Map(listed.filter((card) => card.replacedBy !== undefined).map((card) => [card.id, card.replacedBy]));
/** The id of the newest version of the card `id`: its own while nothing took its place. */
export function newestOf(heirs, id) {
  let newest = id;
  for (let steps = heirs.size; steps > 0 && heirs.has(newest); steps -= 1) newest = heirs.get(newest);
  return newest;
}

/**
 * The decks after a read of the cards. A deck holds the cards of one turn and keeps the answered ones for this visit.
 * The list says how a card ended for some time after; one it no longer has, and that this page is not pressing, ended
 * before that. An ended card that no deck holds stands in the chat as its message, and a bare one is not shown.
 * A new version stands in the place of the card it is named for, with the steps left out there; one that no old card
 * names is a new card like any other.
 * `listed` null changes nothing. Returns `decks` itself when nothing changed.
 */
export function nextDecks(decks, listed, rows) {
  if (listed === null) return decks;
  const byId = new Map(listed.map((card) => [card.id, card]));
  const known = new Map(decks.flatMap((deck) => deck.items.map((item) => [item.id, item])));
  const heirs = heirsOf(listed);
  const heirOf = (item) => (heirs.has(item.id) && givesWay(item) ? newestOf(heirs, item.id) : undefined);
  const replaced = decks.flatMap((deck) => deck.items.filter((item) => heirOf(item) !== undefined));
  const takeOver = (card) => replaced.filter((item) => heirOf(item) === card.id).reduce((next, item) => keepOut(item, next), card);
  // Kept by id until one of the cards it replaces, or its own turn, gives it a place.
  const fresh = new Map(listed.filter((card) => !known.has(card.id) && card.ended !== true && card.bare !== true).map((card) => [card.id, takeOver(card)]));
  // A check can bring the new version before the old card has ended. It stands on its own until then, and moves into the
  // old one's place.
  const moving = new Set(replaced.map(heirOf).filter((id) => known.has(id)));
  /** What stands where `item` stood: the card as this read has it, its new version, or nothing. */
  const read = (item) => {
    const card = byId.get(item.id);
    if (card !== undefined && card.ended !== true) {
      if (!unsettled(item)) return [item];
      // A press that brought no answer and left the card waiting did not get through. A skip stays what it was.
      const held = item.notSkipped === true && card.state === 'waiting' ? item.state : item.state === 'left' && card.state === 'waiting' ? 'left' : (item.state === 'failed' || item.lost === true) && card.state === 'waiting' ? 'failed' : card.state;
      return [{ ...without(item, 'again', 'lost', ...(card.state === 'running' ? ['notSkipped'] : [])), ...without(card, 'bare'), state: held, ...(held === 'failed' ? { again: true } : {}) }];
    }
    if (card === undefined && !unsettled(item)) return [item];
    if (card?.replaced === true) {
      if (!givesWay(item)) return [item];
      const heir = fresh.get(heirOf(item));
      if (heir === undefined) return [];
      fresh.delete(heir.id);
      return [heir];
    }
    // Undo pressed in Telegram or on another device.
    if (card !== undefined) {
      const back = card.restored === 'all' ? { undone: true } : card.restored === 'part' ? { restored: card.restored } : {};
      const gone = card.restored === 'all' ? ['undo', 'undoFailed', 'restored'] : [];
      return [{ ...without(item, 'again', 'ask', 'lost', 'notSkipped', ...gone), state: card.state, ...(card.results === undefined ? {} : { results: card.results }), ...back }];
    }
    // A press under way answers for itself.
    if (item.pending !== undefined) return [{ ...item, state: item.state === 'left' ? 'left' : 'waiting' }];
    return [{ ...without(item, 'again', 'ask', 'lost', 'notSkipped'), state: item.lost === true && item.notSkipped !== true ? item.state : 'ended' }];
  };
  for (const id of moving) {
    const [now] = read(known.get(id));
    if (now !== undefined) fresh.set(id, takeOver(now));
  }
  let next = decks.map((deck) => ({ ...deck, items: deck.items.flatMap((item) => (moving.has(item.id) ? [] : read(item))) }));
  for (const card of fresh.values()) {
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

/**
 * The decks with `changing` on exactly the cards a change is `sent` for, or else `typed`; `decks` itself when that is so
 * already.
 */
export function underChange(decks, typed, sent) {
  const phase = (item) => (sent.has(item.id) ? 'sent' : typed.has(item.id) ? 'typed' : undefined);
  const ids = decks.flatMap((deck) => deck.items.filter((item) => item.changing !== phase(item)).map((item) => item.id));
  return changeCards(decks, ids, (item) => ({ ...without(item, 'changing'), ...(phase(item) === undefined ? {} : { changing: phase(item) }) }));
}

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
    const rest = without(item, 'pending', 'again', 'ask', 'lost', 'notSkipped', 'half');
    const result = byId.get(item.id);
    const none = result === undefined || !ANSWERS.has(result.state);
    if (item.pending === 'skip' && OPEN.has(item.state) && (none || result.state === 'refused' || (result.state === 'failed' && result.again === true))) {
      return { ...rest, state: item.state === 'left' ? 'left' : 'waiting', notSkipped: true, ...(none && lost ? { lost: true } : {}) };
    }
    // A check said how it ended while it was pressed: that stands where the call brought nothing.
    if (none) return !OPEN.has(item.state) ? rest : lost ? { ...rest, state: 'unconfirmed', lost: true } : { ...rest, state: 'failed', again: true };
    if (result.state === 'running') return { ...rest, state: 'running', ask: item.pending ?? 'own' };
    // An invite holds its code: it is kept with the card in memory and nowhere else.
    return { ...rest, state: result.state, ...(result.invite === undefined ? {} : { invite: result.invite }), ...(result.undo === true ? { undo: true } : {}), ...(result.state === 'failed' && result.again === true ? { again: true, ...(result.half === undefined ? {} : { half: result.half }) } : {}) };
  });
}

/**
 * The decks after Undo on the card `id` was answered. Without an answer the button stays, to be pressed again while its
 * minute lasts; the server says whether it still does.
 */
export function undoneCards(decks, id, result) {
  return changeCards(decks, [id], (item) => {
    const rest = without(item, 'undoing', 'undo', 'undoFailed');
    if (result?.state === 'done') return { ...without(rest, 'restored'), undone: true };
    if (result === undefined) return { ...rest, undo: true };
    if (result.restored === 'part') return { ...rest, restored: 'part', ...(result.undo === true ? { undo: true } : {}) };
    // Its minute has passed: the card keeps saying what was deleted.
    if (result.state === 'expired') return rest;
    return { ...rest, undoFailed: true, ...(result.undo === true ? { undo: true } : {}) };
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

/**
 * A card made in part or not confirmed whose results are told, or one that found all of it so already: its closing line
 * says which, so it does not stay open.
 */
const counted = (item) => item.results !== undefined && (item.state === 'partly' || item.state === 'unconfirmed' || item.results[0]?.did === 'nothing');
export const holds = (item) => item.pending !== undefined || OPEN.has(item.state) || item.again === true || (TOLD.has(item.state) && !counted(item) && item.seen !== true && item.asked !== true);
export const closedDeck = (deck) => !deck.items.some(holds);
