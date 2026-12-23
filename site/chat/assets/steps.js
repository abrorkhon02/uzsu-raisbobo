// The steps of a list card: how they are numbered, which of them go or are left out, and what of that a new version of
// the card keeps. Pure: a card comes in and a card, a step or an answer goes out.

/**
 * The items of a card, each read by `read` and numbered by its place from 1. Null when one of them cannot be read: such
 * a card gives no choice of steps, as a number told to the server could mean another step than the one on the page.
 */
export function numbered(items, read) {
  const parts = items.map((item, index) => {
    const part = read(item);
    return part === null ? null : { ...part, step: index + 1 };
  });
  return parts.includes(null) ? null : parts;
}

/** Whether the person may choose among the actions of a card. */
export const stepped = (card) => card.parts.length > 1;

/**
 * The actions of these cards, one per step of a list card. A key names one: the card's id, and after '#' the step's
 * number where the card has more than one.
 */
export const entriesOf = (cards) =>
  cards.flatMap((card) => card.parts.map((part) => ({ card, part, step: part.step, key: stepped(card) ? `${card.id}#${part.step}` : card.id })));
export const cardOf = (key) => key.split('#')[0];

export const isOut = ({ card, part, step }) => stepped(card) && (part.leftOut === true || card.out?.includes(step) === true);
export const goes = ({ card, step }) => stepped(card) && card.go?.includes(step) === true;
export const leftOut = (entry) => entry.card.state === 'left' || isOut(entry);
/** Still to be decided: the card waits, and no step of it was marked or left out. */
export const toDecide = (entry) => entry.card.state === 'waiting' && entry.card.pending === undefined && !isOut(entry) && !goes(entry);
export const allOut = (card) => entriesOf([card]).every(isOut);
/** Every step was marked and at least one goes, but the card was not sent. */
export const unsent = (card) => stepped(card) && card.state === 'waiting' && card.pending === undefined && !allOut(card) && !entriesOf([card]).some(toDecide);
/**
 * Where one by one goes on from the entry at `at`: to the step whose words hold back the same list card, else to the next
 * entry still to be decided, else to a list card whose marks were not sent. -1 when the shown one stays. `typed` tells
 * whether words stand in the field of an entry.
 */
export function nextAt(entries, at, typed) {
  const { card } = entries[at];
  const holding = (entry) => unsent(entry.card) && typed(entry);
  const own = entries.findIndex((entry) => entry.card.id === card.id && holding(entry));
  if (own >= 0) return own;
  const after = entries.findIndex((entry, index) => index > at && toDecide(entry));
  const next = after >= 0 ? after : entries.findIndex(toDecide);
  if (next >= 0 || unsent(card)) return next;
  const held = entries.findIndex(holding);
  return held >= 0 ? held : entries.findIndex((entry) => unsent(entry.card));
}

/** How many steps of a card are to run. */
export const going = (card) => entriesOf([card]).filter((entry) => !isOut(entry)).length;

/** A change of this list card is on its way: its steps stay as the change was sent with them, and none is marked. */
export const fixed = (card) => stepped(card) && card.changing === 'sent';

const open = (item) => item.pending === undefined && (item.state === 'waiting' || item.state === 'left');

/**
 * The card after the person's choice for one step: it goes, it is left out, or with 'back' it is open again. A card with
 * every step left out is left out as a whole. A card under way stays as it is, and
 * so does one a change is on its way for.
 */
export const chooseStep = (item, step, choice) => (open(item) && !fixed(item) ? marked(item, step, choice) : item);
/** The card once the person changes one of its steps: they want that step, so it is no longer left out. */
export const wantStep = (item, step) => (open(item) && item.out?.includes(step) === true ? marked(item, step, 'back') : item);
function marked(item, step, choice) {
  const { lost: _, notSkipped: __, ...rest } = item;
  const steps = (list, wanted) => [...(list ?? []).filter((one) => one !== step), ...(wanted ? [step] : [])].sort((a, b) => a - b);
  const out = steps(item.out, choice === 'out');
  return { ...rest, out, go: steps(item.go, choice === 'go'), state: out.length === item.parts.length ? 'left' : 'waiting' };
}

/** The card after x or its undo, on one step or, without `step`, on the card as a whole. */
export function leaveCard(item, step) {
  if (step !== undefined) return chooseStep(item, step, item.out?.includes(step) ? 'back' : 'out');
  if (!open(item)) return item;
  const { lost: _, notSkipped: __, out: ___, go: ____, ...rest } = item;
  return { ...rest, state: item.state === 'left' ? 'waiting' : 'left' };
}

/**
 * The new version of a card with what the person left out of the old one. A card of one action left out stays left out as
 * a whole. Of a list, a step is left out where exactly one step of the new version is the same action. No mark to go is
 * kept: the new version needs its own yes.
 */
export function keepOut(old, card) {
  if (card.state !== 'waiting') return card;
  const out = (steps) => steps.reduce((next, step) => chooseStep(next, step, 'out'), card);
  if (!stepped(old) && old.state === 'left') return stepped(card) ? out(card.parts.map((part) => part.step)) : leaveCard(card);
  if (!stepped(card)) return card;
  const same = (step) => {
    const was = old.parts.find((part) => part.step === step);
    const now = card.parts.filter((part) => part.what === was?.what && part.title === was.title);
    return now.length === 1 ? [now[0].step] : [];
  };
  return out([...new Set((old.out ?? []).flatMap(same))]);
}

/**
 * The words of a change as Rais gets them: under the title of the step they are for, and with every other step the
 * person left out, so that the new version comes without it.
 */
export function changeText({ card, part, step }, words) {
  const left = entriesOf([card]).filter((entry) => entry.step !== step && isOut(entry));
  return [card.kind === 'linear_batch' ? `${part.title}: ${words}` : words, ...left.map((entry) => `Leave out: ${entry.part.title}`)].join('\n');
}
