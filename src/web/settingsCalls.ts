import type { AnswerTurnDeps } from '../bot/answerTurn';
import { addDays, berlinDate, type IsoDate } from '../clock';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError } from '../logger';
import type { People } from '../people';
import { findRecipient } from '../reminders/directory';
import type { LinearUsers } from '../reminders/dueReads';
import { isOpen, listAssigned, orderTasks, snapshotOf } from '../reminders/issues';
import { briefState } from '../skills/briefRoutine';
import { clockTime } from '../skills/due';
import type { ChatOutcome } from './chat';
import { admitted } from './noteCalls';
import { briefHourOf } from './routineCalls';

/** What finds the open Linear tasks of a person. */
export interface TaskReads {
  linear: LinearClient;
  users: Pick<LinearUsers, 'read'>;
  people: People;
  /** A task in the state of this name is no longer open. */
  doneStateName: string;
}

export interface SettingsCallDeps {
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'logger' | 'clock' | 'brief' | 'briefRecipients' | 'briefHour' | 'tasks'>;
  /** Counts one call of this kind by this person; false over the limit. */
  mayCall: (action: SettingsAction, userId: number) => boolean;
}

export const SETTINGS_ACTIONS = ['settings', 'tasks'] as const;
export type SettingsAction = (typeof SETTINGS_ACTIONS)[number];
export const isSettingsAction = (action: string): action is SettingsAction => (SETTINGS_ACTIONS as readonly string[]).includes(action);

/** Most tasks one answer lists. */
export const TASKS_SHOWN_MAX = 50;
/** "This week" is today and the days after it, this many in all. */
const WEEK_DAYS = 7;

type TaskGroup = 'late' | 'week' | 'later' | 'none';

/** The heading a task stands under on `today`, a Berlin day. In the order of `orderTasks` each group is one run. */
function groupOf(dueDate: IsoDate | null, today: IsoDate): TaskGroup {
  if (dueDate === null) return 'none';
  if (dueDate < today) return 'late';
  return dueDate < addDays(today, WEEK_DAYS) ? 'week' : 'later';
}

/** The open tasks of the person with this Telegram id, soonest first; null for somebody who is nobody in Linear. Fails when a workspace does not answer. */
async function openTasksOf({ store, tasks }: Pick<AnswerTurnDeps, 'store' | 'tasks'>, userId: number): Promise<LinearIssue[] | null> {
  const { linear, users, people, doneStateName } = tasks;
  const owner = await findRecipient({ store, people, users: await users.read() }, userId);
  if (owner === null) return null;
  return orderTasks((await listAssigned(linear, owner.assigneeEmail)).filter((issue) => isOpen(issue, doneStateName)));
}

/** The calls of the Settings page. Each answers about the signed-in person only and reads nothing from the body. */
export function settingsCalls({ answer, mayCall }: SettingsCallDeps): Record<SettingsAction, (userId: number) => Promise<ChatOutcome>> {
  const { access, store, clock, logger } = answer;

  return {
    /** The state of every row but "My tasks", which waits for Linear and has its own call. What a person does not have is left out. */
    settings: (userId) =>
      admitted(access, userId, async (rank) => {
        if (!mayCall('settings', userId)) return { kind: 'limited' };
        const hour = briefHourOf(answer, { userId, rank });
        const [brief, routines, reminders, { enabled, notes }, skills] = await Promise.all([
          hour === undefined ? undefined : briefState(store, userId, hour, clock()),
          rank === 'exec' ? store.routines.list(userId) : undefined,
          store.privateReminders(userId),
          store.notes.list(userId),
          store.skills.list(userId),
        ]);
        return {
          kind: 'ok',
          body: {
            ...(brief === undefined ? {} : { brief: { on: brief.on, days: brief.days, time: clockTime(brief.minuteOfDay) } }),
            ...(routines === undefined ? {} : { routines: routines.filter((routine) => routine.enabled).length }),
            reminders: reminders.filter(({ status }) => status === 'active').length,
            notes: { enabled, count: notes.length },
            skills: skills.length,
          },
        };
      }),

    /** The person's open tasks in every workspace. A read that failed anywhere is `down`, never a shorter list. */
    tasks: (userId) =>
      admitted(access, userId, async () => {
        if (!mayCall('tasks', userId)) return { kind: 'limited' };
        let open: LinearIssue[] | null;
        try {
          open = await openTasksOf(answer, userId);
        } catch (error) {
          logError(logger, error, 'tasks_fetch_failed');
          return { kind: 'ok', body: { state: 'down' } };
        }
        if (open === null) return { kind: 'ok', body: { state: 'none' } };
        const today = berlinDate(clock());
        const shown = open.slice(0, TASKS_SHOWN_MAX).map((issue) => {
          const { title, teamName, url } = snapshotOf(issue);
          return { title, team: teamName, due: issue.dueDate, url, group: groupOf(issue.dueDate, today) };
        });
        const late = open.filter(({ dueDate }) => groupOf(dueDate, today) === 'late').length;
        return { kind: 'ok', count: open.length, body: { state: 'ok', open: open.length, late, tasks: shown, more: open.length - shown.length } };
      }),
  };
}
