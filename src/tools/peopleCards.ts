import { peopleReason, peopleStatus } from '../copy';
import { workspaceCountry } from '../linear/country';
import { withShownLabels } from '../linear/identifier';
import type { PeopleRefusal } from '../linear/peopleRights';
import { sentence, shown } from '../services/updateIssues';
import { escapeHtml } from '../text';
import type { CardFact } from './actions';
import { MAX_COUNTED_TASKS, type OpenTasks, type PeopleCardKind, type PeoplePayload, type PeoplePlaceStep } from './peopleSchemas';

// The cards that take a person out of a Linear team or workspace, let them back in, or cancel an open invite: what a card
// says, and what it says once pressed. One card is about one person and one address, with a line per place.

/** Why a place of a pressed card was not done. */
export type PlaceReason =
  | PeopleRefusal
  /** The account has another address, or the membership another team, than the card showed. */
  | 'changed'
  /** The person was to leave the last team, which suspends, and is in another one by now. */
  | 'other_team'
  /** The asker's own access ended while the card ran. */
  | 'lapsed'
  | 'by_linear'
  /** A read or a send failed with nothing written. */
  | 'unchecked'
  /** A restart stopped the card before it got to this place. */
  | 'not_reached';

/** What became of one place of a pressed card, in the order of its places. */
export interface PeoplePlaceResult {
  target: 'place';
  /** The workspace label. */
  name: string;
  outcome: 'done' | 'already' | 'failed' | 'unconfirmed';
  reason?: PlaceReason;
  /** The open tasks still with the person after it, of those the asker may see; absent when they could not be counted. */
  tasksLeft?: number;
}

export const workspaceShown = (workspace: string): string => shown(withShownLabels(workspace), 32);

export const PEOPLE_HEADERS: Readonly<Record<PeopleCardKind, string>> = {
  linear_remove: 'Remove from a Linear team',
  linear_suspend: 'Suspend in Linear',
  linear_reactivate: 'Let back into Linear',
  linear_cancel_invite: 'Cancel a Linear invite',
};

const countShown = (count: number): string => (count > MAX_COUNTED_TASKS ? `${MAX_COUNTED_TASKS}+ open tasks` : `${count} open ${count === 1 ? 'task' : 'tasks'}`);

/** How many titles of open tasks a place shows. */
const TITLES_SHOWN = 2;

/** `said` holds the title lists already on the card: a list stands once, and a later place that has it says the count alone. */
function tasksLine({ count, titles, all }: OpenTasks, said: Set<string>): string {
  // The same whether or not there are tasks outside the teams of the asker.
  if (count === 0) return all === true ? 'No open tasks.' : 'No open tasks in your teams.';
  const stays = `${countShown(count)}${all === true ? '' : ' in your teams'} ${count === 1 ? 'stays' : 'stay'} with them`;
  const listed = titles.slice(0, TITLES_SHOWN);
  const names = listed.map((title) => `"${shown(title, 60)}"`).join(', ');
  if (said.has(names)) return `${stays}.`;
  said.add(names);
  const more = count - listed.length;
  return `${stays}: ${names}${more > 0 ? ` and ${count > MAX_COUNTED_TASKS ? `${MAX_COUNTED_TASKS - listed.length}+` : more} more` : ''}.`;
}

/** A sentence about the person: without them it opens with the verb, as the title above has their name. */
const about = (person: string | null, words: string): string => sentence(person === null ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : `${person} ${words}`);

/** What a press does at one place, naming what the person loses; plain text without the workspace. */
function placeText(person: string | null, place: PeoplePlaceStep, said: Set<string>): string {
  switch (place.do) {
    case 'remove':
      return `${about(person, `loses access to team ${shown(place.teamName)}`)} ${tasksLine(place.tasks, said)}`;
    case 'suspend': {
      const last = place.lastTeams?.map(({ name }) => shown(name)).join(', ');
      return `${last === undefined ? '' : `Nobody can leave their last team (${last}), so this suspends. `}${about(person, 'loses access to the whole workspace')} ${tasksLine(place.tasks, said)}`;
    }
    case 'reactivate':
      // The same whether or not they are in teams outside those of the asker.
      return `${about(person, `gets access back${place.teamNames.length === 0 ? '' : `, in ${place.teamNames.map((team) => shown(team)).join(', ')}`}`)}${place.all === true ? '' : ' Only your teams are named, others may stay.'}`;
    case 'cancel_invite':
      return 'The open invite stops working.';
  }
}

/** The name a line needs: null when every place has the person under the name in the title, so only several names are told apart. */
function nameAt({ places }: PeoplePayload, place: PeoplePlaceStep): string | null {
  if (place.do === 'cancel_invite') return null;
  const names = new Set(places.flatMap((one) => (one.do === 'cancel_invite' ? [] : [one.person])));
  return names.size > 1 ? shown(place.person) : null;
}

const registerFacts = ({ registerName }: PeoplePayload): { label: string; value: string }[] => (registerName === undefined ? [] : [{ label: 'In the register', value: shown(registerName) }]);

const factLine = ({ label, value }: { label: string; value: string }): string => `${label}: ${value}`;

/** The name in the register when it is another one, then each place with its workspace, as the app shows them; plain text. */
export function peoplePlaceFacts(payload: PeoplePayload): CardFact[] {
  const said = new Set<string>();
  return [...registerFacts(payload), ...payload.places.map((place) => ({ label: workspaceShown(place.workspace), value: placeText(nameAt(payload, place), place, said), act: place.do }))];
}

/** The lines of the card under the person; plain text. */
export function peopleCardLines(payload: PeoplePayload): string[] {
  return [...peoplePlaceFacts(payload).map(factLine), ...(payload.notes ?? [])];
}

/** Why nobody or somebody else may do this at a place, as a part of a sentence; plain text. */
export function reasonShown(reason: PlaceReason, person: string | null, workspace: string): string {
  return peopleReason(reason, person, workspaceCountry(workspace));
}

function doneText(person: string | null, place: PeoplePlaceStep, tasksLeft: number | undefined): string {
  const all = 'tasks' in place && place.tasks.all === true;
  const none = all ? '' : ' No open tasks in your teams.';
  const left = tasksLeft === undefined ? '' : tasksLeft === 0 ? none : ` ${countShown(tasksLeft)}${all ? '' : ' in your teams'} ${tasksLeft === 1 ? 'is' : 'are'} still with them.`;
  switch (place.do) {
    case 'remove':
      return `${sentence(person === null ? `Out of team ${shown(place.teamName)}` : `${person} is out of team ${shown(place.teamName)}`)}${left}`;
    case 'suspend':
      return `${person === null ? 'Suspended' : `${person} is suspended`}.${left}`;
    case 'reactivate':
      return about(person, 'has access again');
    case 'cancel_invite':
      return 'The invite is canceled.';
  }
}

function resultText(person: string | null, place: PeoplePlaceStep, { outcome, reason, tasksLeft }: PeoplePlaceResult): string {
  if (outcome === 'done') return doneText(person, place, tasksLeft);
  if (outcome === 'already') {
    if (place.do === 'reactivate') return person === null ? 'Already has access.' : `${person} already has access.`;
    return person === null ? 'Already suspended.' : `${person} is already suspended.`;
  }
  if (outcome === 'unconfirmed') return peopleStatus.unconfirmed;
  if (reason === 'by_linear') return peopleStatus.refused;
  return sentence(`Not done, ${reasonShown(reason ?? 'unchecked', person, place.workspace)}`);
}

/**
 * The result lines of a pressed card: the name in the register when it is another one, one line per place, each led by
 * its workspace, and how a change is undone; HTML.
 */
export function peopleResultLines(payload: PeoplePayload, results: readonly PeoplePlaceResult[]): string[] {
  const lines = payload.places.flatMap((place, index) => {
    const result = results[index];
    return result === undefined ? [] : [`${workspaceShown(place.workspace)}: ${resultText(nameAt(payload, place), place, result)}`];
  });
  lines.unshift(...registerFacts(payload).map(factLine));
  const did = new Set(payload.places.filter((_place, index) => results[index]?.outcome === 'done').map((place) => place.do));
  if (did.has('suspend')) lines.push(peopleStatus.undoSuspend);
  if (did.has('reactivate')) lines.push(peopleStatus.undoReactivate);
  return lines.map(escapeHtml);
}
