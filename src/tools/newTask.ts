import type { Clock } from '../clock';
import type { LinearClient, LinearLabel, LinearState } from '../linear/types';
import { logError, type Logger } from '../logger';
import { STATE_CHOICES, type StateChoice } from './definitions';

/** What a new task gets when nobody says it: its column, and the labels Rais may choose by itself. */

/** The team's workflow state for a choice, by type and the usual names; null when there is none. */
export function resolveState(states: readonly LinearState[], choice: StateChoice): LinearState | null {
  const ordered = [...states].sort((a, b) => a.position - b.position);
  const ofType = (type: string) => ordered.filter((s) => s.type === type);
  const named = (list: LinearState[], pattern: RegExp) => list.find((s) => pattern.test(s.name));
  switch (choice) {
    case 'todo': {
      const list = ofType('unstarted');
      return named(list, /^to ?do$/i) ?? list[0] ?? null;
    }
    case 'in_progress': {
      const list = ofType('started');
      return named(list, /^in progress$/i) ?? list.find((s) => !/review/i.test(s.name)) ?? null;
    }
    case 'in_review':
      return named(ofType('started'), /review/i) ?? null;
    case 'done': {
      const list = ofType('completed');
      return named(list, /^done$/i) ?? list[0] ?? null;
    }
    case 'canceled': {
      const list = ofType('canceled');
      return named(list, /^cancel+ed$/i) ?? list[0] ?? null;
    }
  }
}

/** The column a person named: a state of that name, else todo, backlog or another state word. */
export function namedColumn(states: readonly LinearState[], word: string): LinearState | null {
  const wanted = word.trim().toLowerCase();
  const exact = states.find((state) => state.name.trim().toLowerCase() === wanted);
  if (exact) return exact;
  if (wanted === 'backlog') return [...states].sort((a, b) => a.position - b.position).find((state) => state.type === 'backlog') ?? null;
  const choice = /^to ?do$/.test(wanted) ? 'todo' : STATE_CHOICES.find((known) => known === wanted.replace(/ /g, '_'));
  return choice === undefined ? null : resolveState(states, choice);
}

/** A team really uses its backlog from this many open tasks in it, when they are also half of its open tasks. */
const USED_BACKLOG_TASKS = 10;
const OPEN_TYPES = ['backlog', 'unstarted', 'started', 'triage'];
const MAX_OPEN_READ = 500;
const COLUMN_TTL_MS = 60 * 60_000;

/** The column of a new task nobody named one for, per team, read live and kept for an hour. */
export class NewTaskColumns {
  private readonly kept = new Map<string, { at: number; column: LinearState }>();

  constructor(
    private readonly linear: LinearClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  /**
   * The team's to-do column, unless its own default is already an unstarted one or it really uses its backlog; the
   * default too when the team has no unstarted column. Null when the columns cannot be read or there is none to name.
   * A failed read of the default or of the open tasks gives the to-do column and is not kept.
   */
  async for(teamId: string): Promise<LinearState | null> {
    const now = this.clock().getTime();
    const kept = this.kept.get(teamId);
    if (kept && now - kept.at < COLUMN_TTL_MS) return kept.column;
    let todo: LinearState | null = null;
    try {
      const states = await this.linear.listTeamStates(teamId);
      todo = resolveState(states, 'todo');
      const defaultId = await this.linear.teamDefaultStateId(teamId);
      const own = states.find((state) => state.id === defaultId) ?? null;
      const column = own?.type === 'unstarted' || todo === null || (own !== null && (await this.usesBacklog(teamId, states))) ? own : todo;
      if (column !== null) this.kept.set(teamId, { at: now, column });
      return column;
    } catch (error) {
      logError(this.logger, error, 'new_task_column_unread');
      return todo;
    }
  }

  private async usesBacklog(teamId: string, states: readonly LinearState[]): Promise<boolean> {
    if (!states.some((state) => state.type === 'backlog')) return false;
    const open = await this.linear.listIssues({ teamId, openOnly: true, stateTypes: OPEN_TYPES, limit: MAX_OPEN_READ });
    const waiting = open.filter((issue) => issue.state.type === 'backlog').length;
    return waiting >= USED_BACKLOG_TASKS && waiting * 2 >= open.length;
  }
}

/** Labels that state how things stand: only the person may ask for one. */
const STATE_LABEL = /^(blocked( \(old\))?|approval needed|flag|merge-order-.*)$/i;

export const proposableLabels = (labels: readonly LinearLabel[]): LinearLabel[] =>
  labels.filter((label) => label.retired !== true && !STATE_LABEL.test(label.name.trim()) && label.group?.name.trim().toLowerCase() !== 'flag');

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Which of these label names a new task of the team can carry, taking them in order. */
export interface FittedLabels {
  fit: LinearLabel[];
  /** Names the team has no label for, retired ones included. */
  unknown: string[];
  /** Labels left out because `kept`, of the same group, stands and the group takes one. */
  clashes: { kept: LinearLabel; dropped: LinearLabel }[];
}

export function fitLabels(available: readonly LinearLabel[], names: readonly string[]): FittedLabels {
  const fitted: FittedLabels = { fit: [], unknown: [], clashes: [] };
  for (const name of names) {
    const label = available.find((candidate) => candidate.retired !== true && sameName(candidate.name, name));
    if (!label) {
      fitted.unknown.push(name);
      continue;
    }
    if (fitted.fit.some((known) => known.id === label.id)) continue;
    const kept = fitted.fit.find((known) => label.group?.single === true && known.group?.id === label.group.id);
    if (kept) fitted.clashes.push({ kept, dropped: label });
    else fitted.fit.push(label);
  }
  return fitted;
}

/** The most label names one team is listed with. */
const MAX_LABELS_LISTED = 40;

/** A new task that lacks a priority, labels or both; `step` is its number on a list, absent for a single task. */
export interface Lacking {
  step?: number;
  teamId: string;
  /** The team as the note names it, with its workspace when there are several. */
  team: string;
  priority: boolean;
  labels: boolean;
  /** Why labels it was given cannot stand on it; they count as missing. */
  unfit: string[];
}

/** What the model is told when new tasks lack a priority or labels: one answer for all of them, never shown to a person. */
export function detailsNote(lacking: readonly Lacking[], teamLabels: ReadonlyMap<string, readonly LinearLabel[]>): string {
  const where = (of: readonly Lacking[]): string => (of.some((task) => task.step === undefined) ? '' : ` on step ${of.map((task) => task.step).join(', ')}`);
  const noPriority = lacking.filter((task) => task.priority);
  const noLabels = lacking.filter((task) => task.labels);
  const unfit = lacking.filter((task) => task.unfit.length > 0);
  const lists = [...new Map([...noLabels, ...unfit].map((task) => [task.teamId, task.team]))].map(([teamId, team]) => {
    const names = (teamLabels.get(teamId) ?? [])
      .map((label) => (label.group ? `${label.name} (group ${label.group.name}${label.group.single ? ', one of it' : ''})` : label.name))
      .sort((a, b) => a.localeCompare(b));
    const more = names.length > MAX_LABELS_LISTED ? ` (+${names.length - MAX_LABELS_LISTED} more)` : '';
    return names.length === 0 ? `${team} has no labels to choose.` : `Labels of ${team}: ${names.slice(0, MAX_LABELS_LISTED).join(', ')}${more}.`;
  });
  return [
    'No card yet. Choose these yourself from the subject and call again now with every step; do not ask the person.',
    ...(noPriority.length === 0 ? [] : [`priority is missing${where(noPriority)}: urgent, high, medium or low; none only when the person said they want none.`]),
    ...(noLabels.length === 0 ? [] : [`labels are missing${where(noLabels)}: one to three that clearly fit, or no_labels true when none fits or the person wants none.`]),
    ...unfit.map((task) => `labels cannot be used${where([task])}: ${task.unfit.join('; ')}. They count as missing: give names from the list, or no_labels true.`),
    ...lists,
  ].join(' ');
}
