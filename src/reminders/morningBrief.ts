import { briefJobKey, tasksOpenKey } from '../brief/schedule';
import type { LinearClient, LinearIssue } from '../linear/types';
import type { People } from '../people';
import type { Store } from '../store/types';
import { addDays, berlinDate, berlinMinutesOfDay } from './dates';
import { stateNames } from './directory';
import { isAssignedTo, isRemoved } from './issues';
import type { IsoDate } from './types';

/** How long the brief may take from its hour on before the reminder goes out in its place. */
const BRIEF_HEAD_START_MINUTES = 30;

/**
 * Whose morning it is for a person who has the brief: `brief` when it brought
 * their tasks, `reminder` when the reminder brings them, `wait` while the brief
 * may still be on its way.
 */
export type Morning = 'brief' | 'reminder' | 'wait';

/** Decides without changing anything. `takeOver` must follow before a `reminder` is sent. */
export async function morningOf(store: Store, recipientId: number, now: Date, briefHour: number): Promise<Morning> {
  const date = berlinDate(now);
  if ((await store.jobRunStatus(tasksOpenKey(date, recipientId))) === 'finished') return 'reminder';
  const status = await store.jobRunStatus(briefJobKey(date, recipientId));
  if (status === 'finished') return 'brief';
  if (status === 'running' || berlinMinutesOfDay(now) < briefHour * 60 + BRIEF_HEAD_START_MINUTES) return 'wait';
  return 'reminder';
}

/**
 * Takes the morning from a brief that did not go out, so it cannot follow the
 * reminder. False when the brief is being sent after all. The brief's row is
 * finished before the reminder's own mark is written: a crash in between loses
 * the message of that day rather than sending both.
 */
export async function takeOver(store: Store, recipientId: number, now: Date): Promise<boolean> {
  const date = berlinDate(now);
  if ((await store.jobRunStatus(tasksOpenKey(date, recipientId))) === 'finished') return true;
  const key = briefJobKey(date, recipientId);
  if (!(await store.claimJobRun(key, now)) && !(await store.retryJobRun(key, now))) return false;
  await store.finishJobRun(key, now);
  await store.finishJobRuns([tasksOpenKey(date, recipientId)], now);
  return true;
}

/** The job-run key of one day's reminder run. */
export const runKey = (date: IsoDate): string => `reminders:${date}`;

const UNREACHED_PREFIX = 'reminder-unreached:';
const UNREACHED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const unreachedKey = (date: IsoDate, personId: string): string => `${UNREACHED_PREFIX}${date}:${personId}`;

/** Remembers that a person got nothing at all in the run of a day. */
export async function noteUnreached(store: Store, date: IsoDate, personId: string, now: Date): Promise<void> {
  await store.pruneJobRuns(UNREACHED_PREFIX, new Date(now.getTime() - UNREACHED_TTL_MS));
  await store.finishJobRuns([unreachedKey(date, personId)], now);
}

/** The names of those who got nothing at all in the last run: today's once it has run, else yesterday's. */
export async function unreachedNames(store: Store, people: People, now: Date): Promise<string[]> {
  const today = berlinDate(now);
  const ran = await store.jobRunStatus(runKey(today));
  const date = ran === 'finished' || ran === 'failed' ? today : addDays(today, -1);
  const persons = await store.listPeople();
  const missed = await Promise.all(persons.map(async (person) => (await store.jobRunStatus(unreachedKey(date, person.id))) !== null));
  const emails = persons.filter((_, index) => missed[index]).map((person) => person.email);
  return emails.length === 0 ? [] : stateNames({ store, people }, emails);
}

/** The tasks the recipient put off until today with the Tomorrow button, as they are in Linear now. */
export async function snoozedForToday(deps: { store: Store; linear: LinearClient }, email: string, now: Date): Promise<LinearIssue[]> {
  const { store, linear } = deps;
  const person = await store.findPersonByEmail(email);
  if (person === null) return [];
  const today = berlinDate(now);
  const muted = await store.mutedIssueIds(person.id);
  const due = (await store.listSnoozes(person.id, today)).filter((snooze) => snooze.sendOn === today && !muted.has(snooze.issueId));
  const issues = await Promise.all(due.map((snooze) => linear.getIssue(snooze.issueId)));
  return issues.filter((issue): issue is LinearIssue => issue !== null && !isRemoved(issue) && isAssignedTo(issue, email));
}
