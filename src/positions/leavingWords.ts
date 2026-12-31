import { cardDateTime } from '../clock';
import { workspaceShown } from '../tools/peopleCards';
import { escapeHtml, singleLine } from '../text';
import { againOf, BACK_FOR_MS, type Again, type Departure, type LinearInvitePlace, type LinearPlace, type StepRow } from './departures';
import type { GroupsLeft } from './leaving';
import type { OpenTasks } from './leavingTasks';
import { COUNTRY_NAMES, firstName, placeWords } from './words';
import type { PositionCountry, TitledPlace } from './types';

// Every word of the card of somebody who leaves: before the press, on the way, and after it. Plain text; whoever sends it escapes it.

export const leavingCopy = {
  /** With no place left in another country; with one, the branch is named: `leftTitle`. */
  left: 'Left UzSU',
  backIn: 'Back in UzSU',
  cancel: 'Cancel',
  back: 'Take back',
  again: 'Try again',
  failed: 'Not done. Ask again.',
  /** Why a press ended nothing. */
  rejected: {
    left_refused: 'Not done. Only somebody above can do this.',
    left_unknown: 'Not done. Telegram did not answer. Try again.',
    left_last: 'Not done. Nobody else leads this branch. Only the owner can do this.',
    left_gone: 'Not done. No position here any more.',
    left_late: 'Not done. The 24 hours are over.',
    left_changed: 'Not done. Ask again.',
  },
  /** How the card stands in the app when it ended without a press that ran. */
  cancelled: 'Cancelled. Nothing ended.',
  expired: 'Expired. Nothing ended.',
  toastLate: 'The 24 hours are over',
  toastRefused: 'Only somebody above can do this',
  toastUnknown: 'Telegram did not answer. Try again.',
  toastGone: 'This changed. Look again.',
  toastLast: 'Only the owner can do this',
  toastGoing: 'Already under way',
} as const;

/** Why a press on the card ended nothing. */
export type LeftNote = keyof typeof leavingCopy.rejected;

/** One row of a card. `ends`: what stops, listed side by side. `undo`: the small line under the buttons. */
export interface Fact {
  label: string;
  items: string[];
  as?: 'ends' | 'undo';
}

const fact = (label: string, ...items: string[]): Fact => ({ label, items });
/** A row as one line, as Telegram writes it. */
export const factText = ({ items, as }: Fact): string => items.join(as === 'ends' ? ', ' : '; ');
export const leftTitle = (country: PositionCountry, stays: boolean): string => (stays ? `Left ${COUNTRY_NAMES[country]}` : leavingCopy.left);

/** Of an account in one workspace, before the press. `ends`: found, and it will be suspended. `unknown`: Linear did not answer. */
export interface LinearFound {
  workspace: string;
  state: 'ends' | 'already' | 'none' | 'by_hand' | 'unknown';
  /** Open tasks there, null when they are not known. */
  tasks: number | null;
  /** An open invite there: cancelled by the press, or for somebody by hand. */
  invite?: 'ends' | 'stays';
}

/** The groups the person is still in, by name. */
export type GroupsFound = Omit<GroupsLeft, 'groups'> & { titles: readonly string[] };

export const removeLabel = (name: string): string => `Remove ${firstName(name)}`;
export const placesWords = (places: readonly TitledPlace[]): string => places.map(placeWords).join(', ');

/** `all`: counted over every team, as for the owner alone. For anybody else none says so of their teams, and thereby nothing of the others. */
const tasksWords = (count: number | null, name: string, all: boolean): string => (count === null ? 'Not known' : count === 0 ? (all ? 'None' : 'No open tasks in your teams') : `${count > 50 ? '50+' : count}${all ? '' : ' in your teams'}, ${count === 1 ? 'stays' : 'stay'} with ${firstName(name)} for now`);

/** What removing them from the groups does; the access of a leading position ends with the position. */
const ACCESS_WORDS: Record<GroupsLeft['access'], string> = { none: '', plain: ' (ends plain access to Rais)', all: ' (ends access to Rais)', stays: ' (access to Rais stays through other groups)' };

/** What somebody has to do themselves: `workspaces` with an account, and `invited` those with an open invite. */
function byHand(workspaces: readonly string[], invited: readonly string[], { titles, unsure, access }: GroupsFound): string[] {
  const groups = titles.length > 0 ? [`remove from Telegram ${titles.length === 1 ? 'group' : 'groups'} ${titles.map(singleLine).join(', ')}${ACCESS_WORDS[access]}`] : [];
  return ['Notion', ...workspaces.map((workspace) => `Linear ${workspaceShown(workspace)}`), ...invited.map((workspace) => `Linear ${workspaceShown(workspace)}: Invite still open`), ...groups, ...(unsure ? ['not every Telegram group could be checked'] : [])];
}

const FOUND_WORDS: Record<LinearFound['state'], string> = { ends: 'Found', already: 'Already suspended', none: 'No account', by_hand: 'Not sure whose account', unknown: 'Not checked' };
/** What stays ended after the way back. */
const closedWords = (linearInvite: boolean): string => (linearInvite ? 'Invites, Linear invites and questions' : 'Invites and questions');
const foundWords = ({ state, invite }: LinearFound): string => (invite === undefined ? FOUND_WORDS[state] : state === 'none' ? 'Open invite' : `${FOUND_WORDS[state]}, open invite`);

/** What the card says before the press. `stays`: the places in other countries, with which everything but the position and the Linear of this country stays. */
export function beforeFacts({ name, stays, linear, groups, all }: { name: string; stays: readonly TitledPlace[]; linear: readonly LinearFound[]; groups: GroupsFound; all: boolean }): Fact[] {
  const ending = linear.filter(({ state }) => state === 'ends' || state === 'unknown');
  const uninvites = linear.some(({ invite }) => invite === 'ends');
  const ends = ['Position', ...(stays.length > 0 ? [] : ['reminders', 'routines', 'open questions']), 'open invites', ...(uninvites ? ['Linear invite'] : []), ...(ending.length === 0 ? [] : ['Linear account'])];
  const tasks = ending.reduce<number | null>((sum, place) => (sum === null || place.tasks === null ? null : sum + place.tasks), linear.some(({ state }) => state === 'by_hand' || state === 'already') ? null : 0);
  return [
    { label: 'Ends', items: ends, as: 'ends' },
    ...(stays.length === 0 ? [] : [fact('Stays', `${placesWords(stays)}, with reminders and routines`)]),
    ...(linear.length === 0 ? [] : [fact('Linear', ...linear.map((found) => `${workspaceShown(found.workspace)}: ${foundWords(found)}`))]),
    fact('Open tasks', tasksWords(tasks, name, all)),
    fact('By hand', ...byHand(linear.filter(({ state }) => state === 'by_hand').map(({ workspace }) => workspace), linear.filter(({ invite }) => invite === 'stays').map(({ workspace }) => workspace), groups)),
    { label: 'Undo', items: [`24 hours. ${closedWords(uninvites)} stay closed.`], as: 'undo' },
  ];
}

/** How a card stands after the press, for Telegram and the app alike. */
export interface LeavingShown {
  name: string;
  place: string;
  status: string;
  /** Somebody is gone, or it stopped on the way. */
  alarm: boolean;
  /** What somebody should know beside the status. */
  note: string | null;
  facts: Fact[];
  /** It goes on by itself. */
  going: boolean;
  back: boolean;
  again: Again | null;
  /** Open tasks that can be handed over, null when Linear did not say; absent where nothing is handed over. */
  tasks?: number | null;
}

/** The button that opens the list of their open tasks. */
export const handLabel = (count: number | null): string => (count === null ? 'Hand over tasks' : `Hand over ${count > 50 ? '50+' : count} ${count === 1 ? 'task' : 'tasks'}`);

/** Everybody but the owner reads it on every card, with or without such tasks, so it tells nobody that there are any. */
const OUTSIDE_TEAMS = 'Tasks outside your teams stay with the owner.';

/** To the owner alone, once for each departure: how many open tasks lie outside the teams of whoever hands them over. */
export const ownerTasksText = (name: string, country: PositionCountry, count: number): string =>
  `${escapeHtml(singleLine(name))} left ${COUNTRY_NAMES[country]}. ${count > 50 ? '50+ open tasks wait' : count === 1 ? '1 open task waits' : `${count} open tasks wait`} for you to hand over.`;

/** The card with the open tasks as they are now for its reader. */
export function withOpenTasks(shown: LeavingShown, open: OpenTasks | null): LeavingShown {
  if (open === null) return { ...shown, tasks: null };
  const { count, outside } = open;
  const counted = shown.facts.some(({ label }) => label === 'Open tasks');
  // Nothing was said of tasks, and there is nothing to say.
  if (count === 0 && outside === null && !counted) return { ...shown, tasks: count };
  const row = fact('Open tasks', tasksWords(count, shown.name, outside === null), ...(outside === null ? [] : [OUTSIDE_TEAMS]));
  const at = shown.facts.findIndex(({ label }) => label === (counted ? 'Open tasks' : 'By hand'));
  return { ...shown, tasks: count, facts: at < 0 ? [...shown.facts, row] : shown.facts.toSpliced(at, counted ? 1 : 0, row) };
}

const LINEAR_WORDS: Record<LinearPlace['outcome'], string> = {
  open: 'In progress',
  sending: 'In progress',
  suspended: 'Suspended',
  active: 'Active again',
  already: 'Was suspended before',
  none: 'No account',
  by_hand: 'By hand',
  failed: 'Not done',
  unsure: 'Not confirmed',
};
const linearWords = (places: readonly LinearPlace[]): string[] => places.map(({ workspace, outcome }) => `${workspaceShown(workspace)}: ${LINEAR_WORDS[outcome]}`);

/** Of the open invites; what waits for somebody by hand is said there. */
const INVITE_WORDS: Partial<Record<LinearInvitePlace['outcome'], string>> = { sending: 'In progress', cancelled: 'Cancelled', closed: 'No longer open', failed: 'Not done', unsure: 'Not confirmed' };
function inviteFact(invites: readonly LinearInvitePlace[]): Fact[] {
  const items = invites.flatMap(({ workspace, outcome }) => (INVITE_WORDS[outcome] === undefined ? [] : [`${workspaceShown(workspace)}: ${INVITE_WORDS[outcome]}`]));
  return items.length === 0 ? [] : [fact('Linear invite', ...items)];
}

/** How many of those whose question closed did not hear of it, once nothing more is sent. */
function untoldFact(questions: StepRow | undefined, on: boolean): Fact[] {
  if (on && questions?.state !== 'done') return [];
  const count = new Set((questions?.tells ?? []).filter(({ told, sent }) => told && sent !== true).map(({ to }) => to)).size;
  return count === 0 ? [] : [fact('Questions', `${count} ${count === 1 ? 'person' : 'people'} not told`)];
}

/** Whether the day of taking back is over. */
export const isLate = ({ createdAt }: Pick<Departure, 'createdAt'>, now: Date): boolean => now.getTime() >= createdAt.getTime() + BACK_FOR_MS;

export function shownLeaving(departure: Departure, { name, places, stays, groups, now }: { name: string; places: readonly TitledPlace[]; stays: boolean; groups: GroupsFound; now: Date }): LeavingShown {
  const { state, stopped, steps, backSteps, country, createdAt } = departure;
  const back = state === 'returning' || state === 'returned';
  const on = (state === 'leaving' || state === 'returning') && stopped === null;
  const doneWord = (step: { state: string } | undefined, words: Record<string, string>): string => words[step?.state ?? 'open'] ?? (on ? 'In progress' : 'Not done');
  const linear = (back ? backSteps : steps).linear?.places ?? [];
  const linearFact = linear.length > 0 ? [fact('Linear', ...linearWords(linear))] : (back ? backSteps : steps).linear === undefined && !(state === 'left' || state === 'returned') ? [fact('Linear', on ? 'In progress' : 'Not done')] : [];
  const linearInvites = steps.linear?.linearInvites ?? [];
  const suspended = (steps.linear?.places ?? []).filter(({ outcome }) => outcome === 'suspended');
  const left = (backSteps.reminders?.stayedOff ?? []).length;
  const facts: Fact[] = back
    ? [
        fact('Position', (backSteps.position?.positions ?? []).length > 0 ? 'Back' : 'Has another one by now'),
        fact('Reminders and routines', steps.reminders?.state === 'kept' ? 'Stayed on' : left > 0 && backSteps.reminders?.state === 'done' ? `On again, ${left} ${left === 1 ? 'stays' : 'stay'} off` : doneWord(backSteps.reminders, { done: 'On again' })),
        ...linearFact,
        ...untoldFact(steps.questions, on),
        fact('Stay closed', closedWords(linearInvites.some(({ outcome }) => outcome === 'cancelled' || outcome === 'closed'))),
      ]
    : [
        fact('Position', 'Ended'),
        fact('Reminders and routines', doneWord(steps.reminders, { done: 'Off', kept: 'Stay on' })),
        ...(steps.invites?.linkLeft === true && !on ? [fact('Invites', 'A group link still works')] : []),
        ...untoldFact(steps.questions, on),
        ...inviteFact(linearInvites),
        ...linearFact,
        ...(suspended.length === 0 ? [] : [fact('Open tasks', tasksWords(null, name, false))]),
        fact('By hand', ...byHand(linear.filter(({ outcome }) => outcome === 'by_hand').map(({ workspace }) => workspace), linearInvites.filter(({ outcome }) => outcome === 'by_hand').map(({ workspace }) => workspace), groups)),
      ];
  const takeBack = !back && !isLate(departure, now);
  const why = stopped === 'refused' ? 'You can’t do this any more. Somebody above can finish it.' : stopped === 'failed' ? 'Something did not work. What is done stays done.' : null;
  const till = takeBack ? `Take back until ${cardDateTime(new Date(createdAt.getTime() + BACK_FOR_MS))}` : null;
  return {
    name,
    place: places.length === 0 ? COUNTRY_NAMES[country] : placesWords(places),
    status: stopped !== null ? 'Stopped' : { leaving: 'Being removed', left: leftTitle(country, stays), returning: 'Coming back', returned: stays ? `Back in ${COUNTRY_NAMES[country]}` : leavingCopy.backIn }[state],
    alarm: stopped !== null || state === 'left',
    note: [why, till].filter((words) => words !== null).join(' ') || null,
    facts,
    going: on,
    back: takeBack,
    again: stopped === null ? null : againOf(departure),
  };
}

/** The card after the press, as Telegram shows it. */
export function leavingText({ name, place, status, note, facts }: LeavingShown): string {
  const rows = facts.map((row) => `${row.label}: ${escapeHtml(factText(row))}`);
  return [`<b>${escapeHtml(singleLine(name))}</b>`, escapeHtml(place), '', `<b>${status}</b>`, ...rows, ...(note === null ? [] : ['', escapeHtml(note)])].join('\n');
}

/** What the press on a card that waits does: end what they hold, go on with a leaving that stopped, or take one back. */
export type LeavingPress = 'remove' | 'again' | 'back';
type Pressed = { again?: string | undefined; back?: string | undefined };
export const pressOf = ({ again, back }: Pressed): LeavingPress => (back !== undefined ? 'back' : again !== undefined ? 'again' : 'remove');
/** What its button says. */
export const beforeLabel = (card: Pressed & { name: string }): string => ({ remove: removeLabel(card.name), again: leavingCopy.again, back: leavingCopy.back })[pressOf(card)];

export type LeavingButton = 'remove' | 'cancel' | 'back' | Again | 'hand';

/** The card as the app draws it, before the press and after it. */
export interface LeavingView {
  name: string;
  place: string;
  pill: string;
  alarm: boolean;
  facts: Fact[];
  note: string | null;
  buttons: { press: LeavingButton; label: string }[];
  going: boolean;
  /** Of a card that waits: what its press does, which the page sends with it. */
  does?: LeavingPress;
}

/** The card that waits for its press; `again` is a leaving that stopped and is gone on with, `back` one that is taken back. */
export function viewBefore(card: Pressed & { name: string; place: string; title: string; facts: Fact[] }): LeavingView {
  const { name, place, title, facts } = card;
  return { name, place, pill: title, alarm: true, facts, note: null, buttons: [{ press: 'remove', label: beforeLabel(card) }, { press: 'cancel', label: leavingCopy.cancel }], going: false, does: pressOf(card) };
}

export function viewAfter({ name, place, status, alarm, note, facts, going, back, again, tasks }: LeavingShown): LeavingView {
  const buttons: LeavingView['buttons'] = [
    ...(again === null ? [] : [{ press: again, label: leavingCopy.again }]),
    ...(back ? [{ press: 'back' as const, label: leavingCopy.back }] : []),
    ...(tasks === undefined || tasks === 0 ? [] : [{ press: 'hand' as const, label: handLabel(tasks) }]),
  ];
  return { name, place, pill: status, alarm, facts, note, buttons, going };
}

/** The line of who left a country, for the tool that reads it. */
export const leftWords = (places: readonly TitledPlace[], country: PositionCountry): string => (places.length === 0 ? COUNTRY_NAMES[country] : placesWords(places));
