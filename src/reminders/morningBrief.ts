import { briefDueOn, briefJobKey, briefTimes, tasksOpenKey } from '../brief/schedule';
import type { LinearClient, LinearIssue } from '../linear/types';
import type { People } from '../people';
import type { Store } from '../store/types';
import { addDays, berlinDate, berlinMinutesOfDay } from './dates';
import { stateNames, type Recipient } from './directory';
import { isAssignedTo, isRemoved } from './issues';
import type { IsoDate } from './types';

/** How long the brief may take from its time on before the reminder goes out in its place. */
const BRIEF_HEAD_START_MINUTES = 30;

/**
 * Whose morning it is for a person who has the brief: `brief` when it brought
 * their tasks, `wait` while the brief may still be on its way, `beside` when the
 * reminder brings them and no brief stands in its way (a later one still comes),
 * `instead` when the reminder takes the place of a brief that did not go out.
 */
export type Morning = 'brief' | 'wait' | 'beside' | 'instead';

/** Decides without changing anything. `takeOver` must follow before a reminder is sent `instead`. */
export async function morningOf(store: Store, recipientId: number, now: Date, hours: { brief: number; reminder: number }): Promise<Morning> {
  const date = berlinDate(now);
  if ((await store.jobRunStatus(tasksOpenKey(date, recipientId))) === 'finished') return 'beside';
  const status = await store.jobRunStatus(briefJobKey(date, recipientId));
  if (status === 'finished') return 'brief';
  if (status === 'running') return 'wait';
  const { on, plan } = await store.routines.brief(recipientId);
  const times = briefTimes(plan, hours.brief);
  const later = plan !== null && plan.minuteOfDay > hours.reminder * 60 + BRIEF_HEAD_START_MINUTES;
  if (!on || later || briefDueOn(times, date) === null) return 'beside';
  return berlinMinutesOfDay(now) < times.minuteOfDay + BRIEF_HEAD_START_MINUTES ? 'wait' : 'instead';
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

/** More than the register will hold; the read is one query. */
const REGISTER_LIMIT = 5000;

/** Remembers that a task of a person reached them nowhere in the run of a day; `personId` is the register's for someone without an email. */
export async function noteUnreached(store: Store, date: IsoDate, personId: string, now: Date): Promise<void> {
  await store.pruneJobRuns(UNREACHED_PREFIX, new Date(now.getTime() - UNREACHED_TTL_MS));
  await store.finishJobRuns([unreachedKey(date, personId)], now);
}

/** Takes the note of a day back, for a person who is tried again. */
export async function forgetUnreached(store: Store, date: IsoDate, personId: string, now: Date): Promise<void> {
  await store.pruneJobRuns(unreachedKey(date, personId), new Date(now.getTime() + 1));
}

/** The names of those noted as not reached in the last run: today's once it has run, else yesterday's. */
export async function unreachedNames(store: Store, people: People, now: Date): Promise<string[]> {
  const today = berlinDate(now);
  const ran = await store.jobRunStatus(runKey(today));
  const date = ran === 'finished' || ran === 'failed' ? today : addDays(today, -1);
  const missed = async <T extends { id: string }>(persons: readonly T[]): Promise<T[]> => {
    const noted = await Promise.all(persons.map(async (person) => (await store.jobRunStatus(unreachedKey(date, person.id))) !== null));
    return persons.filter((_, index) => noted[index]);
  };
  const emails = (await missed(await store.listPeople())).map((person) => person.email);
  const noEmail = await missed((await store.findRegisterPeople({ limit: REGISTER_LIMIT })).filter((person) => person.email === null));
  const names = emails.length === 0 ? [] : await stateNames({ store, people }, emails);
  return [...names, ...noEmail.map((person) => person.name)].sort((a, b) => a.localeCompare(b, 'en'));
}

/** The tasks the recipient put off until today with the Tomorrow button, as they are in Linear now. */
export async function snoozedForToday(deps: { store: Store; linear: LinearClient }, { entry, assigneeEmail }: Recipient, now: Date): Promise<LinearIssue[]> {
  const { store, linear } = deps;
  const person = await store.findPersonByEmail(entry.linearEmail);
  if (person === null) return [];
  const today = berlinDate(now);
  const muted = await store.mutedIssueIds(person.id);
  const due = (await store.listSnoozes(person.id, today)).filter((snooze) => snooze.sendOn === today && !muted.has(snooze.issueId));
  const issues = await Promise.all(due.map((snooze) => linear.getIssue(snooze.issueId)));
  return issues.filter((issue): issue is LinearIssue => issue !== null && !isRemoved(issue) && isAssignedTo(issue, assigneeEmail));
}
