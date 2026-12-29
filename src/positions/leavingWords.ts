import { cardDateTime } from '../clock';
import { workspaceShown } from '../tools/peopleCards';
import { escapeHtml, singleLine } from '../text';
import { BACK_FOR_MS, type Departure, type LinearPlace } from './departures';
import type { GroupsLeft } from './leaving';
import { COUNTRY_NAMES, firstName, placeWords } from './words';
import type { PositionCountry, TitledPlace } from './types';

// Every word of the card of somebody who leaves: before the press, on the way, and after it. Plain text; whoever sends it escapes it.

export const leavingCopy = {
  header: 'Left UzSU',
  cancel: 'Cancel',
  back: 'Take back',
  again: 'Try again',
  failed: '⚠️ Not done. Ask again.',
  /** Why a press ended nothing. */
  rejected: {
    left_refused: '⚠️ Not done. Only somebody above can do this.',
    left_unknown: '⚠️ Not done. Telegram did not answer. Try again.',
    left_last: '⚠️ Not done. Nobody else leads this branch. Only the owner can do this.',
    left_gone: '⚠️ Not done. No position here any more.',
  },
  toastLate: 'The 24 hours are over',
  toastRefused: 'Only somebody above can do this',
  toastUnknown: 'Telegram did not answer. Try again.',
  toastGone: 'This changed. Look again.',
  toastLast: 'Only the owner can do this',
  toastGoing: 'Already under way',
} as const;

/** Why a press on the card ended nothing. */
export type LeftNote = keyof typeof leavingCopy.rejected;

export interface Fact {
  label: string;
  value: string;
}

/** Of an account in one workspace, before the press. `ends`: found, and it will be suspended. `unknown`: Linear did not answer. */
export interface LinearFound {
  workspace: string;
  state: 'ends' | 'already' | 'none' | 'by_hand' | 'unknown';
  /** Open tasks there, null when they are not known. */
  tasks: number | null;
}

/** The groups the person is still in, by name. */
export type GroupsFound = Omit<GroupsLeft, 'groups'> & { titles: readonly string[] };

export const removeLabel = (name: string): string => `Remove ${firstName(name)}`;
export const placesWords = (places: readonly TitledPlace[]): string => places.map(placeWords).join(', ');

const tasksWords = (count: number | null, name: string): string => (count === null ? 'Not known' : count === 0 ? 'None' : `${count > 50 ? '50+' : count}, ${count === 1 ? 'stays' : 'stay'} with ${firstName(name)} for now`);

/** What removing them from the groups does; the access of a leading position ends with the position. */
const ACCESS_WORDS: Record<GroupsLeft['access'], string> = { none: '', plain: ' (ends plain access to Rais)', all: ' (ends access to Rais)', stays: ' (access to Rais stays through other groups)' };

/** What somebody has to do themselves. */
function byHand(workspaces: readonly string[], { titles, unsure, access }: GroupsFound): string {
  const groups = titles.length > 0 ? [`remove from Telegram ${titles.length === 1 ? 'group' : 'groups'} ${titles.map(singleLine).join(', ')}${ACCESS_WORDS[access]}`] : [];
  return ['Notion', ...workspaces.map((workspace) => `Linear ${workspaceShown(workspace)}`), ...groups, ...(unsure ? ['not every Telegram group could be checked'] : [])].join('; ');
}

const FOUND_WORDS: Record<LinearFound['state'], string> = { ends: 'Found', already: 'Already suspended', none: 'No account', by_hand: 'Not sure whose account', unknown: 'Not checked' };

/** What the card says before the press. `stays`: the places in other countries, with which everything but the position and the Linear of this country stays. */
export function beforeFacts({ name, stays, linear, groups }: { name: string; stays: readonly TitledPlace[]; linear: readonly LinearFound[]; groups: GroupsFound }): Fact[] {
  const ending = linear.filter(({ state }) => state === 'ends' || state === 'unknown');
  const ends = ['Position', ...(stays.length > 0 ? [] : ['reminders', 'routines', 'open questions']), 'open invites', ...(ending.length === 0 ? [] : ['Linear account'])];
  const tasks = ending.reduce<number | null>((sum, place) => (sum === null || place.tasks === null ? null : sum + place.tasks), linear.some(({ state }) => state === 'by_hand' || state === 'already') ? null : 0);
  return [
    { label: 'Ends', value: ends.join(', ') },
    ...(stays.length === 0 ? [] : [{ label: 'Stays', value: `${placesWords(stays)}, with reminders and routines` }]),
    ...(linear.length === 0 ? [] : [{ label: 'Linear', value: linear.map(({ workspace, state }) => `${workspaceShown(workspace)}: ${FOUND_WORDS[state]}`).join('; ') }]),
    { label: 'Open tasks', value: tasksWords(tasks, name) },
    { label: 'By hand', value: byHand(linear.filter(({ state }) => state === 'by_hand').map(({ workspace }) => workspace), groups) },
    { label: 'Undo', value: '24 hours. Invites and questions stay closed.' },
  ];
}

/** How a card stands after the press, for Telegram and the app alike. */
export interface LeavingShown {
  name: string;
  place: string;
  status: string;
  /** What somebody should know beside the status. */
  note: string | null;
  facts: Fact[];
  /** It goes on by itself. */
  going: boolean;
  back: boolean;
  again: boolean;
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
const linearWords = (places: readonly LinearPlace[]): string => places.map(({ workspace, outcome }) => `${workspaceShown(workspace)}: ${LINEAR_WORDS[outcome]}`).join('; ');

/** Whether the day of taking back is over. */
export const isLate = ({ createdAt }: Pick<Departure, 'createdAt'>, now: Date): boolean => now.getTime() >= createdAt.getTime() + BACK_FOR_MS;

export function shownLeaving(departure: Departure, { name, places, groups, now }: { name: string; places: readonly TitledPlace[]; groups: GroupsFound; now: Date }): LeavingShown {
  const { state, stopped, steps, backSteps, country, createdAt } = departure;
  const back = state === 'returning' || state === 'returned';
  const on = (state === 'leaving' || state === 'returning') && stopped === null;
  const doneWord = (step: { state: string } | undefined, words: Record<string, string>): string => words[step?.state ?? 'open'] ?? (on ? 'In progress' : 'Not done');
  const linear = (back ? backSteps : steps).linear?.places ?? [];
  const linearFact = linear.length > 0 ? [{ label: 'Linear', value: linearWords(linear) }] : (back ? backSteps : steps).linear === undefined && !(state === 'left' || state === 'returned') ? [{ label: 'Linear', value: on ? 'In progress' : 'Not done' }] : [];
  const suspended = (steps.linear?.places ?? []).filter(({ outcome }) => outcome === 'suspended');
  const counts = suspended.map(({ tasksLeft }) => tasksLeft ?? null);
  const total = counts.reduce<number | null>((sum, one) => (sum === null || one === null ? null : sum + one), 0);
  const left = (backSteps.reminders?.stayedOff ?? []).length;
  const facts: Fact[] = back
    ? [
        { label: 'Position', value: (backSteps.position?.positions ?? []).length > 0 ? 'Back' : 'Has another one by now' },
        { label: 'Reminders and routines', value: steps.reminders?.state === 'kept' ? 'Stayed on' : left > 0 && backSteps.reminders?.state === 'done' ? `On again, ${left} ${left === 1 ? 'stays' : 'stay'} off` : doneWord(backSteps.reminders, { done: 'On again' }) },
        ...linearFact,
        { label: 'Stay closed', value: 'Invites and questions' },
      ]
    : [
        { label: 'Position', value: 'Ended' },
        { label: 'Reminders and routines', value: doneWord(steps.reminders, { done: 'Off', kept: 'Stay on' }) },
        ...(steps.invites?.linkLeft === true && !on ? [{ label: 'Invites', value: 'A group link still works' }] : []),
        ...linearFact,
        ...(suspended.length === 0 ? [] : [{ label: 'Open tasks', value: tasksWords(total, name) }]),
        { label: 'By hand', value: byHand(linear.filter(({ outcome }) => outcome === 'by_hand').map(({ workspace }) => workspace), groups) },
      ];
  const takeBack = !back && !isLate(departure, now);
  const why = stopped === 'refused' ? 'You can’t do this any more. Somebody above can finish it.' : stopped === 'failed' ? 'Something did not work. What is done stays done.' : null;
  const till = takeBack ? `Take back until ${cardDateTime(new Date(createdAt.getTime() + BACK_FOR_MS))}` : null;
  return {
    name,
    place: places.length === 0 ? COUNTRY_NAMES[country] : placesWords(places),
    status: stopped !== null ? 'Stopped' : { leaving: 'Being removed', left: 'Left UzSU', returning: 'Coming back', returned: 'Back in UzSU' }[state],
    note: [why, till].filter((words) => words !== null).join(' ') || null,
    facts,
    going: on,
    back: takeBack,
    again: stopped !== null,
  };
}

/** The card after the press, as Telegram shows it. */
export function leavingText({ name, place, status, note, facts }: LeavingShown): string {
  const rows = facts.map(({ label, value }) => `${label}: ${escapeHtml(value)}`);
  return [`<b>${escapeHtml(singleLine(name))}</b>`, escapeHtml(place), '', `<b>${status}</b>`, ...rows, ...(note === null ? [] : ['', escapeHtml(note)])].join('\n');
}

/** The line of who left a country, for the tool that reads it. */
export const leftWords = (places: readonly TitledPlace[], country: PositionCountry): string => (places.length === 0 ? COUNTRY_NAMES[country] : placesWords(places));
