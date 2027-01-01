// The requests that wait for the person's own yes, as they are shown: one action as one card, more as one list, and both
// one by one. `cardsView` builds and patches the nodes, every word of them set as text; what it shows is kept by decks.js.
import { closedDeck, holds, OPEN, pressable, TOLD } from './decks.js?v=f1325bc62fa7';
import { kit, rehome } from './draw.js?v=ac0d4fa7773e';
import { ACCESS_DONE, iconOf, itemNodes, measure, metaOf, placeResults, sayOf, shortOf, yesOf } from './items.js?v=592dee7f0ae4';
import { linkAttributes, webAddress } from './links.js?v=659a81f6858a';
import { berlin, whenOf } from './routines.js?v=2e365fe0381c';
import { allOut, cardOf, changeText, entriesOf, fixed, goes, going, isOut, leftOut, nextAt, stepped, toDecide, unsent } from './steps.js?v=e169a2903f80';

/** Taps are ignored while a card is on its way, so a double tap never answers the next one. */
const MOVING_MS = 360;
/** How long an answered card stays in view before the next one comes. */
const SETTLE_MS = 550;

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
  if (item.state === 'changed' && idle(item)) return [DID.nothing, ''];
  if (item.state !== 'failed' || item.again !== true) return SENTENCES[item.state];
  // A task for several people that not everyone has: what exists. Whose part is missing is a row of the card.
  return item.half === undefined ? SENTENCES.again : [`Not everyone has ${item.half.identifier}`, ''];
};

/** Undo on deleted tasks brought back only some of it, in the words of the card in Telegram. */
const RESTORED_PART = 'Restored, but not every part';

/** Ended without a run: drawn with the lighter mark. */
const UNTOUCHED = new Set(['changed', 'expired', 'ended']);
/** Ended by a run whose results its message in Telegram lists. One that is not confirmed may have none. */
const RAN = new Set(['done', 'partly', 'failed']);

/** What the one action of a kind did, in the words of the closing line. A new Linear task is counted instead. */
const DONE = {
  ...ACCESS_DONE,
  set_due_date: 'Due date moved in Linear', set_state: 'Status changed in Linear', assign: 'Assignee changed in Linear', update_issue: 'Task changed in Linear',
  add_comment: 'Comment added in Linear', linear_invite: 'Person added in Linear', save_fact: 'Saved to the knowledge base', forget_message: 'Message forgotten',
  update_person: 'People register updated', notion_create_page: 'Page saved in Notion', notion_append: 'Added to a Notion page', notion_remove_text: 'Removed from a Notion page', notion_change_text: 'Text changed on a Notion page', notion_update_property: 'Notion page changed',
  create_poll: 'Poll posted', close_poll: 'Poll closed', pin_message: 'Message pinned', unpin_message: 'Message unpinned', chat_reminder: 'Reminder set',
  save_routine: 'Routine saved', invite_person: 'Invite link ready', change_invite: 'Invite link ready', ask_people: 'Question sent', remind_task: 'Reminder set', withdraw_question: 'Question withdrawn', status_round: 'Status asked', send_idea: 'Idea sent to the developer', meeting_create: 'Meeting added to Google Calendar', meeting_update: 'Meeting changed in Google Calendar', meeting_cancel: 'Meeting cancelled', delete_tasks: 'Task deleted',
};
const TRIED = new Set(['done', 'failed', 'unconfirmed']);
const PLACES = [[/Linear/, ' in Linear'], [/Notion/, ' in Notion'], [/meeting/i, ' in Google Calendar']];
/** Where the actions were meant to happen, when it is one place. */
const placeOf = (entries) => {
  const places = new Set(entries.map(({ what }) => PLACES.find(([pattern]) => pattern.test(what))?.[1] ?? ''));
  return places.size === 1 ? [...places][0] : '';
};
/** Where one kind of card does several things, the closing word by what it was to do. */
const BY_WHAT = { 'Send this fault to the developer': 'Fault sent to the developer', 'Send this report to the developer': 'Report sent to the developer', 'Withdraw invite': 'Invite withdrawn' };
/** What an invite did, as its result tells it. */
const DID = { invited: 'Invited', added: 'Added', nothing: 'Nothing changed' };
/** Whether all a card set out to do was so already. */
const idle = (item) => item.results?.[0]?.did === 'nothing';
/**
 * What the one action of a card did. An invite says whether it invited anybody or only added them to teams: by its result,
 * and before that is told by what the card was to do.
 */
const wordOf = (item) => {
  const did = item.results?.[0]?.did;
  if (did !== undefined) return DID[did];
  // A question says to how many it was sent, a reminder whether it went or waits.
  if ((item.kind === 'ask_people' || item.kind === 'remind_task') && item.results?.[0]?.state === 'done') return item.results[0].sentence?.replace(/\.$/, '') ?? DONE.ask_people;
  const part = item.parts?.[0];
  const acts = [part, ...(part?.facts ?? [])].map((said) => said?.act).filter((act) => act !== undefined);
  if (item.kind === 'linear_invite' && acts.length > 0) return acts.includes('invite') ? 'Invited' : 'Added';
  return BY_WHAT[part?.what] ?? DONE[item.kind] ?? '1 action done';
};
/** "Malika, Rustam and Timur"; of more than three, the first two and how many more. */
const namesOf = (names) => {
  const said = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  return said.length < 2 ? said.join('') : `${said.slice(0, -1).join(', ')} and ${said.at(-1)}`;
};
/** The line of new tasks that were all made. The parts of one task for several people are one task; alone, it says whom it is for. */
const tasksMade = (made) => {
  const parts = made.filter((entry) => entry.person !== undefined);
  const tasks = made.length - parts.length + new Set(parts.map((entry) => entry.card)).size;
  if (tasks === 1 && parts.length > 0) return `Task created for ${namesOf(parts.map((entry) => entry.person))}`;
  return `${tasks} task${tasks === 1 ? '' : 's'} created in Linear`;
};
/** The actions of an ended card: as the server tells them, else the steps it was to run, under the state of the card. */
const outcomesOf = (item) => {
  const state = item.state === 'done' ? 'done' : item.state === 'skipped' || item.state === 'left' ? 'skipped' : item.state === 'unconfirmed' ? 'unconfirmed' : UNTOUCHED.has(item.state) ? item.state : 'failed';
  const done = wordOf(item);
  if (item.results !== undefined && state !== 'skipped') return item.results.map((result) => ({ ...result, kind: item.kind, done, card: item.id }));
  return item.parts.filter((part) => part.leftOut !== true && item.out?.includes(part.step) !== true).map((part) => ({ what: part.what, title: part.title, state, kind: item.kind, done }));
};

/** The one line of a turn's ended cards: its mark, its words, and the results it opens, where the server told them. */
export function doneLine(items) {
  /** When a saved routine comes next, where the server said it. */
  const nextOf = (results) => {
    const due = results.length === 1 ? berlin(results[0].next) : null;
    return due === null ? [] : [`next ${due.day} ${due.time}`];
  };
  // What was taken back is not counted; alone, the line says that it is back.
  const back = items.filter((item) => item.undone === true);
  const rest = items.filter((item) => item.undone !== true);
  if (rest.length === 0) return { mark: 'done', text: back.reduce((count, item) => count + (item.results?.length ?? 1), 0) > 1 ? 'Tasks restored' : 'Task restored', results: [] };
  // A card that found everything so already is neither done nor missed: it is not counted.
  const acted = rest.filter((item) => !idle(item));
  const all = acted.flatMap(outcomesOf);
  const tried = all.filter((entry) => TRIED.has(entry.state));
  const made = tried.filter((entry) => entry.state === 'done');
  const bad = tried.filter((entry) => entry.state !== 'done');
  const untouched = acted.filter((item) => UNTOUCHED.has(item.state));
  /** A card about somebody's Linear access says under its result what became of each place. */
  const placed = (item) => {
    const facts = item.results === undefined ? null : placeResults(item, item.parts[0]);
    // A deleted task that was taken back is done and still has words about it.
    if (item.kind === 'delete_tasks') return item.results?.map((result) => ({ ...result, told: true }));
    return facts === null ? item.results : [{ ...item.results[0], kind: item.kind, facts }];
  };
  const results = rest.flatMap((item) => (item.state === 'skipped' || item.state === 'left' ? [] : (placed(item) ?? [])));
  const line = (mark, text) => {
    if (rest.some((item) => item.restored === 'part')) return { mark: 'failed', text: RESTORED_PART, results };
    return rest.some((item) => item.undoFailed === true) ? { mark: 'failed', text: 'Couldn’t restore', results } : { mark, text, results };
  };
  if (acted.length === 0) return line(items.every((item) => item.state === 'done') ? 'done' : 'changed', DID.nothing);
  if (tried.length === 0) {
    // What a cancelled routine card asked for may have been saved in the app beside it, so it does not say that nothing changed.
    if (untouched.length === 0 && items.every((item) => item.kind === 'save_routine')) return line('dropped', 'Closed');
    if (untouched.length === 0) return line('dropped', all.length > 1 ? `${all.length} skipped, nothing changed` : 'Skipped, nothing changed');
    return line('changed', items.length === 1 ? sentenceOf(items[0])[0] : tallyOf(items));
  }
  // A list made in part, without its results, cannot be counted.
  if (items.some((item) => item.state === 'partly' && item.results === undefined)) return line('failed', items.length === 1 ? `Partly done${placeOf(tried)}` : tallyOf(items));
  const unsure = bad.length > 0 && bad.every((entry) => entry.state === 'unconfirmed');
  const count = (noun, end) => (bad.length > 0 ? `${made.length} of ${tried.length} ${noun}s ${end}` : `${made.length} ${noun}${made.length === 1 ? '' : 's'} ${end}`);
  let text;
  if (unsure && made.length === 0) text = `Not confirmed${placeOf(bad)}`;
  else if (tried.length === 1 && bad.length > 0) text = `${items.some((item) => item.state === 'partly') ? 'Partly done' : 'Not done'}${placeOf(bad)}`;
  else if (tried.every((entry) => entry.what === 'New task in Linear')) text = bad.length > 0 ? count('task', 'created in Linear') : tasksMade(made);
  else if (tried.length > 1 && tried.every((entry) => entry.kind === 'delete_tasks')) text = count('task', 'deleted');
  else if (tried.length === 1) text = [tried[0].done, ...nextOf(results)].join(', ');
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
 * leave(id, step), choose(id, step, choice), seen(id), change(id, text, step), typing(id, has), giveBack(text) and
 * askAgain(id). `leave` takes or gives back one step of a list card, or without `step` the whole card; `choose` marks a
 * step 'go' or 'out'. What the cards change by themselves goes through `moved`, by which the list makes room, or
 * `inPlace`, by which it also stays under the finger. A row the person opens is brought into view by `intoView`.
 */
export function cardsView({ doc, reduced, say, inPlace, moved, intoView, act }) {
  const records = new Map();
  const tools = kit(doc, reduced);
  const { make, words, icon, chev, star, fade, reshape, unfold } = tools;
  const { detail, factList, titled, field } = itemNodes(tools);
  /** Routine cards saved in the form: each says so from then on, also before the next check brings its end. */
  const inForm = new Set();
  const lineOfDeck = (items) => (items.every((item) => inForm.has(item.id)) ? { mark: 'done', text: 'Routine saved', results: [] } : doneLine(items));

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
  /** The card as it stands apart from the words in its own fields; a change on its way still counts. */
  const untyped = (item) => (item.changing === 'typed' ? { ...item, changing: undefined } : item);
  /** The actions Do would run. Words typed in a field switch it off and leave its count. */
  const runnable = (record) => entriesOf(listed(record.deck)).filter((entry) => entry.card.state === 'waiting' && !isOut(entry) && pressable(untyped(entry.card)));
  /** What Cancel skips: every card still open, also one left out and one that asks first. */
  const cancellable = (deck) => deck.items.filter((item) => (item.state === 'waiting' || item.state === 'left') && item.pending === undefined);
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

  /** Whether a card still says what it did not hold, as its message in Telegram does: while it is open or a press brought no answer, and once it ran. */
  const keepsNote = (item) => OPEN.has(item.state) || RAN.has(item.state) || item.results !== undefined || item.lost === true;
  /** What was asked for and is not on a card, as a quiet line. */
  const noteText = (item) => (keepsNote(item) ? (item.notIncluded ?? '') : '');
  const noteOf = (item) => (noteText(item) === '' ? [] : [words('p', { class: 'notin' }, `Not included: ${noteText(item)}`)]);

  // The carousel

  const busyOf = (item) => item.pending !== undefined || item.state === 'running';
  /** The press a card is under, also between two checks of one at work. */
  const pressOf = (item) => item.pending ?? (item.state === 'running' ? item.ask : undefined);
  /** The buttons of a routine card: it is saved as it stands, changed in the form of the app, or dropped. */
  const routineButtons = (item, key, busy, skipping) => {
    const press = (cls, name, text, spinning) => off(button(cls, `${name}-${key}`, spinning ? { 'aria-busy': 'true' } : {}, doc.createTextNode(text)), busy);
    return make(
      'div',
      { class: 'btns three' },
      press('yes', 'yes', 'Save', busy && !skipping),
      ...(item.routine === undefined ? [] : [press('no edit', 'edit', 'Edit', false)]),
      press('no', 'no', 'Cancel', skipping),
    );
  };
  const answer = (record, entry) => {
    const { card: item, key } = entry;
    const busy = busyOf(item);
    const skipping = pressOf(item) === 'skip';
    // Saved in the form: the card gives way at once.
    if (inForm.has(item.id)) return [outcome('done', 'done', 'Saved', '')];
    if (item.undone === true) return [outcome('done', 'done', 'Restored', '')];
    if (item.restored === 'part') return [outcome('failed', markOf('failed'), RESTORED_PART, ''), ...(item.undo === true ? [undoButton(item)] : [])];
    // Deleted tasks may be taken back for a minute.
    if (item.undo === true) return [outcome(item.state === 'done' ? 'done' : 'failed', markOf(item.state), item.state === 'done' ? 'Deleted' : sentenceOf(item)[0], ''), undoButton(item)];
    if (item.state === 'waiting' || item.state === 'running' || item.state === 'left') {
      if (item.state === 'left' && !stepped(item)) return [stood(item, 'Left out', '', button('no bring', `bring-${key}`, {}, doc.createTextNode('Bring back')))];
      const chosen = (name) => (goes(entry) || isOut(entry) ? { 'aria-pressed': String(name === (goes(entry) ? 'yes' : 'no')) } : {});
      const danger = yesOf(item.kind, entry.part);
      const tick = (name) => (chosen(name)['aria-pressed'] === 'true' ? [svg('done', '16', '2.4', 'tick')] : []);
      const yes = off(button(`yes${danger === undefined ? '' : ' danger'}`, `yes-${key}`, { ...chosen('yes'), ...(!skipping && busy ? { 'aria-busy': 'true' } : {}) }, ...tick('yes'), doc.createTextNode(sayOf(item.kind, entry.part))), busy);
      const no = off(button('no', `no-${key}`, { ...chosen('no'), ...(skipping ? { 'aria-busy': 'true' } : {}) }, ...tick('no'), doc.createTextNode(item.kind === 'delete_tasks' ? 'Cancel' : 'Skip')), busy);
      const told = item.notSkipped === true ? [words('p', { class: 'unskipped' }, `${NOT_SKIPPED}. ${SENTENCES.again[1]}.`)] : [];
      if (item.kind === 'save_routine') return [...told, routineButtons(item, key, busy, skipping)];
      return [...told, field(key, busy), make('div', { class: 'btns' }, yes, no), ...(stepped(item) ? [button('yes sendmarks', `marks-${key}`, {})] : [])];
    }
    if (isOut(entry)) return [outcome('skipped', 'dropped', 'Left out', '')];
    if (item.state === 'done' && item.invite !== undefined) return [outcome('done', 'done', DONE[item.kind], ''), shareButton(item)];
    if (item.state === 'done' || item.state === 'skipped') return [outcome(item.state, markOf(item.state), item.state === 'done' ? (ACCESS_DONE[item.kind] ?? 'Done') : item.kind === 'save_routine' ? 'Closed' : 'Skipped', '')];
    const [word, small] = sentenceOf(item);
    if (item.state === 'failed' && item.again === true) return [stood(item, word, small, off(button('yes again1', `again-${key}`, {}, doc.createTextNode('Try again')), item.pending !== undefined))];
    if (item.state === 'failed' && item.asked !== true) return [stood(item, word, small, button('no ask-again', `ask-${key}`, {}, doc.createTextNode('Ask Rais again')))];
    return [outcome(item.state, markOf(item.state), word, small)];
  };
  /** Opens the share sheet for an invite a press of this visit made. The link is held in memory and stands in no node. */
  const shareButton = (item) => make('div', { class: 'btns' }, button('yes share', `share-${item.id}`, { 'data-id': item.id }, doc.createTextNode('Share link')));
  const undoButton = (item) =>
    make('div', { class: 'btns' }, off(button('no takeback', `undo-${item.id}`, { 'data-id': item.id, ...(item.undoing === true ? { 'aria-busy': 'true' } : {}) }, svg('undo', '16', '2'), doc.createTextNode('Undo')), item.undoing === true));
  const outcome = (state, mark, word, small) =>
    make('div', { class: `outcome ${state}` }, make('span', { class: 'tile' }, svg(mark, '20')), make('span', {}, words('b', {}, word), ...(small === '' ? [] : [words('small', {}, small)])));
  const stood = (item, word, small, control) => make('div', { class: 'stood' }, outcome(item.state === 'left' ? 'skipped' : 'failed', markOf(item.state), word, small), control);

  /** What an answer block shows. A card sent and a card at work look the same, and so do two checks of one at work. */
  const phaseOf = (item) => (busyOf(item) && (item.state === 'waiting' || item.state === 'running') ? `busy ${pressOf(item) === 'skip'}` : `${item.state} ${item.pending ?? ''}`);
  const answerSig = (entry) => `${phaseOf(entry.card)} ${entry.card.undo === true} ${entry.card.undoing === true} ${entry.card.undone === true} ${entry.card.restored} ${entry.card.again === true} ${entry.card.asked === true} ${entry.card.notSkipped === true} ${isOut(entry)} ${goes(entry)}`;

  /** The clock line of a routine card: its days and time, what they were before a change, and whether it speaks always. */
  const whenOfCard = (card, part) => {
    const fact = (label) => part.facts.find((one) => one.label === label);
    const now = card.routine === undefined ? (fact('When')?.value ?? '') : whenOf(card.routine.days, card.routine.time);
    const before = fact('When')?.before?.replace(/\b0(?=\d:)/, '');
    const quiet = fact('Only when it matters');
    const rule = quiet?.value === 'Yes' ? 'Only when it matters' : quiet?.before === 'Yes' ? 'Every time' : null;
    const times = before === undefined ? [words('b', {}, now)] : [words('s', {}, before), words('span', { class: 'vh' }, ' to '), words('b', {}, now)];
    return [
      make('p', { class: 'when' }, svg('clock', '16', '2'), make('span', {}, ...times)),
      ...(rule === null ? [] : [words('p', { class: 'rule' }, rule)]),
    ];
  };

  /** Builds the cards one by one once for their set; a change of one redraws its own answer block only. */
  const carousel = (record, fresh) => {
    const entries = slideItems(record);
    const many = entries.length > 1;
    const frame = `${record.shown} ${[...record.full].join()} ${JSON.stringify(entries.map(({ key, part, card }) => [key, part.what, part.title, part.text, part.facts, card.question !== undefined]))} ${JSON.stringify(entries.map(({ card }) => noteText(card)))}`;
    if (fresh || record.frame !== frame) {
      record.frame = frame;
      record.slides = entries.map(({ card, part, key }) => {
        const box = make('div', { class: 'answer' });
        const routine = card.kind === 'save_routine';
        // A routine card says when it runs under its words, in place of the facts of other cards.
        // A question card can still be changed in whom it asks and its files, in place of its facts.
        const question = card.question !== undefined && act.questionBody !== undefined;
        const head = question
          ? [act.questionKind(), titled('h3', { class: part.title.length > 140 ? 'qcardtitle long' : 'qcardtitle' }, card.kind, part.title)]
          : [...(routine && !part.what.startsWith('Change') ? [] : [words('p', { class: 'where' }, part.what)]), titled('h3', {}, card.kind, part.title)];
        const told = question ? [act.questionBody(card)] : detail(card.kind, routine ? { ...part, facts: [] } : part, key, record.full.has(key));
        const node = make('div', { class: routine ? 'slide routine' : 'slide', role: 'group', tabindex: '-1' }, ...head, ...told, ...(routine ? whenOfCard(card, part) : []), ...noteOf(card), box);
        return { node, box, sig: '', placed: '' };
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
      if (entry.card.question !== undefined) act.questionBody?.(entry.card, state !== 'waiting' || busyOf(entry.card));
      // Only the facts are drawn anew, so that a field in use on another card stays.
      const results = placeResults(entry.card, entry.part);
      const placed = results === null ? '' : JSON.stringify(results);
      if (slide.placed !== placed) {
        slide.placed = placed;
        const list = slide.node.querySelector('.facts');
        const next = factList(entry.card.kind, results ?? entry.part.facts);
        slide.node.insertBefore(next, list);
        list.remove();
        fade(next, 200);
      }
      slide.node.setAttribute('aria-label', `${many ? `${at + 1} of ${entries.length}, ` : ''}${entry.part.title}${state === 'waiting' ? '' : `, ${WORDS[state]}`}`);
      if (at === record.at) slide.node.removeAttribute('inert');
      else slide.node.setAttribute('inert', '');
      const sig = answerSig(entry);
      if (slide.sig === sig) return;
      const changed = slide.sig !== '';
      slide.sig = sig;
      slide.box.replaceChildren(...answer(record, entry));
      slide.box.classList.toggle('told', slide.box.querySelector('.unskipped') !== null);
      const input = slide.box.querySelector('input[data-part]');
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
    const input = root.querySelector('input[data-part]');
    if (input === null) return;
    const typed = input.value.trim() !== '';
    root.querySelector('.snd').hidden = !typed;
    const yes = root.querySelector('.yes');
    // Words in one step's field hold back the list as a whole, not the mark of another step: that one has its own field.
    const held = stepped(item) && typedOn(record, item.id);
    const free = held ? untyped(item) : item;
    // A list card left out whole is taken back by Do it on one of its steps.
    if (yes !== null) yes.disabled = typed || !(pressable(free) || (stepped(item) && item.state === 'left' && item.pending === undefined && free.changing === undefined));
    const no = root.querySelector('.no');
    if (no !== null) no.disabled = busyOf(item) || fixed(item);
    const marks = root.querySelector('.sendmarks');
    if (marks === null) return;
    // It stands as long as the hold does, so that words typed or deleted never move the field and the buttons over it.
    marks.hidden = !unsent(item) || record.marking;
    marks.disabled = held || !pressable(item);
    marks.textContent = `Confirm ${going(item)}`;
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
    // The rows of the card, whose part is missing among them, are not shown in the list.
    const more = item.again === true && item.half !== undefined ? `Missing: ${item.half.missing.join(', ')}` : small;
    const part = make('div', { class: 'whyt' }, words('p', {}, more === '' ? `${word}.` : `${word}. ${more}.`));
    if (item.state === 'failed' && item.again !== true && item.asked !== true) part.firstElementChild.appendChild(button('ask-again link', `${prefix}ask-${key}`, { 'data-id': item.id }, doc.createTextNode('Ask Rais again')));
    const results = placeResults(item, item.parts[0]);
    // As on the card itself: each workspace first, then what became of the whole and the way to ask again.
    if (results !== null) part.insertBefore(factList(item.kind, results), part.firstElementChild);
    part.hidden = !shown;
    return part;
  };

  /** One row: its line is built anew, what stands under it only when it changes, so that a field in use stays. */
  const rowOf = (record, entry, running, current) => {
    const { card: item, part, key } = entry;
    const out = isOut(entry);
    const told = TOLD.has(item.state) && item.pending === undefined && !out;
    const idle = item.state === 'waiting' && !pressable(untyped(item));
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
      make('span', { class: 'tx' }, titled('span', { class: 'rt' }, item.kind, part.title), small, ...(state === 'waiting' || state === 'left' ? [] : [words('span', { class: 'vh' }, `, ${state === 'queued' ? 'waiting' : WORDS[state]}`)])));
    const end = toggles
      ? off(button('rdrop', `x-${key}`, { 'data-part': key, 'aria-label': `${state === 'left' ? 'Bring back' : 'Leave out'}: ${part.title}` }, state === 'left' ? svg('undo', '18', '2') : svg('x', '18', '2')), fixed(item))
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
      const input = row.body.querySelector('input[data-part]');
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
    // Until a skip is answered the foot stands as before the press.
    const skipping = deck.items.some((item) => item.pending === 'skip');
    const before = skipping ? { ...deck, items: deck.items.map((item) => (item.pending === 'skip' ? { ...item, pending: undefined } : item)) } : deck;
    const open = runnable({ deck: before }).length;
    const undone = undecided(before.items).length;
    const failed = retryRows(before).length;
    const left = entriesOf(before.items).some((entry) => leftOut(entry) && OPEN.has(entry.card.state));
    const typed = typedAny(record);
    // Nothing can be pressed while the only cards left wait for their new version, and the buttons keep their places.
    const held = open === 0 ? listed(before).filter((item) => item.state === 'waiting' && item.changing === 'sent') : [];
    const one = (cls) => off(button(`${cls} one`, 'one', {}, doc.createTextNode('Check each')), running || skipping || typed || held.length > 0);
    const press = (cls, key, name, text, disabled) => off(button(cls, key, record.run?.by === name || (name === 'cancel' && skipping) ? { 'aria-busy': 'true' } : {}, doc.createTextNode(text)), disabled || running || skipping);
    const gone = listed(before).filter((item) => item.state === 'left');
    const onlyLeft = !running && open === 0 && gone.length > 0 && undecided(before.items).every(allOut);
    const all = entriesOf(listed(deck)).length;
    const doIt = () => {
      const count = running ? record.run.label : held.length > 0 ? entriesOf(held).filter((entry) => !isOut(entry)).length : open;
      return press(`yes do`, 'do', 'do', count === all && all === entries.length ? 'Confirm all' : `Confirm ${count}`, open === 0 || typed);
    };
    const retry = () => press('yes retry', 'retry', 'retry', 'Try again', typed);
    const nothing = open === 0 && held.length === 0 && !onlyLeft && !running;
    const toCancel = cancellable(before);
    const cancel = () => (running || toCancel.length === 0 ? [] : [press('no wide cancel', 'cancel', 'cancel', 'Cancel', toCancel.some(fixed))]);
    const buttons = running ? record.run.buttons : failed > 0 && (open > 0 || held.length > 0) ? 'both' : failed > 0 ? 'again' : undone > 0 || left ? 'pick' : 'none';
    const foot = {
      both: () => [make('div', { class: 'btns' }, doIt(), retry()), one('no wide'), ...cancel()],
      again: () => [make('div', { class: 'btns' }, retry(), one('no')), ...cancel()],
      pick: () => (onlyLeft ? cancel() : [nothing ? one('yes wide') : make('div', { class: 'btns' }, doIt(), one('no')), ...cancel()]),
      none: () => (deck.items.every((item) => item.state === 'expired') ? [words('p', { class: 'untouched' }, 'Not confirmed in time. Nothing was changed.')] : []),
    }[buttons]();
    record.buttons = buttons;

    if (record.frame !== 'list') {
      record.frame = 'list';
      record.rows.clear();
      record.head = make('div', { class: 'bhead' });
      record.list = make('ol', { class: 'rows', 'aria-label': 'Actions' });
      record.notes = make('div', { class: 'bnote' });
      record.foot = make('div', { class: 'bfoot' });
      record.card.replaceChildren(record.head, record.list, record.notes, record.foot);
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
    record.notes.replaceChildren(...deck.items.flatMap(noteOf));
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
  const resultRow = ({ title, state, url, sentence, kind = '', facts, told = false }) => {
    const done = state === 'done';
    const body = [
      slot(svg(done ? 'done' : state === 'unconfirmed' ? 'alert' : 'failed', '16', '2.2')),
      make('span', { class: 'tx' }, titled('span', {}, kind, title), words('span', { class: 'vh' }, `, ${WORDS[state]}`), ...(facts !== undefined ? [factList(kind, facts)] : (!done || told) && sentence !== undefined ? [words('small', {}, sentence)] : [])),
    ];
    const link = done && webAddress(url) !== null;
    return make('li', { 'data-st': state }, link ? make('a', { class: 'dres', ...linkAttributes(url) }, ...body, svg('out', '16', '2')) : make('div', { class: 'dres' }, ...body));
  };
  const closed = (record) => {
    const { items } = record.deck;
    const { mark, text, results } = lineOfDeck(items);
    const head = [slot(svg(mark, '16', mark === 'changed' || mark === 'dropped' ? '2' : '2.2')), words('span', { class: 'sum' }, text)];
    const bad = mark === 'failed' || mark === 'alert' ? { 'data-worst': 'failed' } : {};
    if (results.length === 0) record.card.replaceChildren(make('div', { class: 'line', ...bad }, ...head));
    else {
      const done = make('ul', { class: 'done-list', 'aria-label': 'Results' }, ...results.map(resultRow));
      done.hidden = !record.listOpen;
      record.card.replaceChildren(button('phead', 'closed', { 'aria-expanded': String(record.listOpen), ...bad }, ...head, chev()), done);
    }
    record.card.append(...items.filter((item) => item.invite !== undefined).map(shareButton), ...items.filter((item) => item.undo === true).map(undoButton), ...items.flatMap(noteOf));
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
    const { text } = lineOfDeck(items);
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
    // A card that joins the deck moves what stands there: a tap meant for what was there before never answers it.
    if (record.states.size > 0 && deck.items.some((item) => !record.states.has(item.id))) record.moving = Math.max(record.moving, Date.now() + MOVING_MS);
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
      sayEnd(record, closedDeck(deck) ? lineOfDeck(deck.items).text : tallyOf(deck.items));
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
    if (has('share')) act.share(record.deck.items.find((one) => one.id === id).invite);
    else if (has('takeback')) act.undo(id);
    else if (has('phead')) {
      record.listOpen = inPlace(() => unfold(target, target.nextElementSibling));
      record.sig = signature(record);
    } else if (has('ask-again')) act.askAgain(id ?? item.id);
    else if (has('one')) {
      // With nothing left that runs at once, the cards that ask first are the ones to go through.
      show(record, undecided(listed(record.deck)).length === 0 && undecided(apart(record.deck)).length > 0 ? 'own' : 'cards');
    }
    else if (has('edit')) act.editRoutine(item);
    else if (has('tolist')) show(record, 'list');
    else if (has('do')) {
      const rows = runnable(record);
      runList(record, [...new Set(rows.map((one) => one.card))], 'do', rows.length);
    } else if (has('cancel')) skip(record, cancellable(record.deck).map((one) => one.id));
    else if (has('retry')) runList(record, retryRows(record.deck), 'retry', runnable(record).length);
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
      const { li, body } = record.rows.get(key);
      const shut = body.hidden;
      record.opened = record.opened === key ? null : key;
      inPlace(() => draw(record));
      // A row whose field holds words stood open already.
      if (shut && !body.hidden) intoView(li);
      return;
    }
    const shown = record.why.delete(key);
    if (!shown) record.why.add(key);
    inPlace(() => draw(record));
    if (shown) act.seen(cardOf(key));
    else intoView(record.rows.get(key).li);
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
    if (value === '') return;
    // The card may be drawn anew as the words go, with a new field in the place of this one.
    record.drafts.delete(entry.key);
    if (!act.change(entry.card.id, changeText(entry, value), entry.step)) {
      record.drafts.set(entry.key, input.value);
      return;
    }
    input.value = '';
    act.typing(entry.card.id, typedOn(record, entry.card.id));
    const root = input.closest('.open') ?? input.closest('.slide');
    if (root !== null) sync(record, root, record.deck.items.find((one) => one.id === entry.card.id));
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
    /** The form saved what a routine card asked for. */
    formSaved: (id) => void inForm.add(id),
    /** Gives the focus back to the Edit button of the turned card that holds this routine, else the card. */
    refocus(id) {
      for (const record of records.values()) {
        if (!record.deck?.items.some((item) => item.id === id)) continue;
        const slide = inTurn(record.shown) ? record.slides[record.at]?.node : null;
        (slide?.querySelector('.edit:not(:disabled)') ?? record.card).focus({ preventScroll: true });
        return;
      }
    },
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
