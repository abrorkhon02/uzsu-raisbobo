import type { AnswerTurnDeps } from '../bot/answerTurn';
import { addDays, berlinDate, type IsoDate } from '../clock';
import type { LinearClient, LinearIssue } from '../linear/types';
import { emailId } from '../linear/workspaces';
import { logError } from '../logger';
import type { People } from '../people';
import { findRecipient } from '../reminders/directory';
import type { LinearUsers } from '../reminders/dueReads';
import { PERSON_ISSUE_LIMIT, isAssignedTo, isDoneState, isOpen, isRemoved, orderTasks, snapshotOf } from '../reminders/issues';
import { briefState } from '../skills/briefRoutine';
import { clockTime } from '../skills/due';
import type { ChatOutcome } from './chat';
import { admitted } from './noteCalls';
import { briefHourOf } from './routineCalls';
import { OPEN_TASK_GROUPS, shownTask, statusOfState, type ShownTask, type TaskStatus } from './taskCalls';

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

/** Most open tasks one answer lists. */
export const TASKS_SHOWN_MAX = 50;
/** Most finished tasks one answer lists, from the last this many days. */
const DONE_SHOWN_MAX = 10;
const DONE_DAYS = 14;
/** Completed tasks read for the done group: enough for the newest ten of the last 14 days. */
const DONE_READ_LIMIT = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
/** "This week" is today and the days after it, this many in all. */
const WEEK_DAYS = 7;

type TaskGroup = 'late' | 'week' | 'later' | 'none';

/** The heading a task stands under on `today`, a Berlin day. In the order of `orderTasks` each group is one run. */
function groupOf(dueDate: IsoDate | null, today: IsoDate): TaskGroup {
  if (dueDate === null) return 'none';
  if (dueDate < today) return 'late';
  return dueDate < addDays(today, WEEK_DAYS) ? 'week' : 'later';
}

/** The person's assigned tasks: the open ones and the completed ones read for the done group; null for somebody who is nobody in Linear. Fails when a workspace does not answer. */
async function assignedTasksOf({ store, tasks }: Pick<AnswerTurnDeps, 'store' | 'tasks'>, userId: number): Promise<{ open: LinearIssue[]; completed: LinearIssue[] } | null> {
  const { linear, users, people, doneStateName } = tasks;
  const owner = await findRecipient({ store, people, users: await users.read() }, userId);
  if (owner === null) return null;
  const [openIssues, completedIssues] = await Promise.all([
    linear.listIssues({ assigneeId: emailId(owner.assigneeEmail), openOnly: true, limit: PERSON_ISSUE_LIMIT }),
    linear.listIssues({ assigneeId: emailId(owner.assigneeEmail), openOnly: true, stateTypes: ['completed'], limit: DONE_READ_LIMIT }),
  ]);
  const own = (issues: readonly LinearIssue[]): LinearIssue[] => issues.filter((issue) => !isRemoved(issue) && isAssignedTo(issue, owner.assigneeEmail));
  return {
    open: own(openIssues).filter((issue) => isOpen(issue, doneStateName) || isDoneState(issue, doneStateName)),
    completed: own(completedIssues).filter((issue) => statusOfState(issue.state, doneStateName) === 'done'),
  };
}

/** The most pressing open task: the longest overdue, an urgent one before the others, else one due today, else an urgent one; null when none is. */
function firstOpen(open: readonly LinearIssue[], today: IsoDate): string | null {
  const overdue = orderTasks(open.filter((issue) => issue.dueDate !== null && issue.dueDate < today));
  if (overdue.length > 0) return (overdue.find((issue) => issue.priority === 1) ?? overdue[0]!).id;
  const dueToday = orderTasks(open.filter((issue) => issue.dueDate === today));
  if (dueToday.length > 0) return dueToday[0]!.id;
  const urgent = orderTasks(open.filter((issue) => issue.priority === 1));
  return urgent[0]?.id ?? null;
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

    /** The person's tasks in every workspace: open ones in their groups and what they finished lately. A read that failed anywhere is `down`, never a shorter list. */
    tasks: (userId) =>
      admitted(access, userId, async () => {
        if (!mayCall('tasks', userId)) return { kind: 'limited' };
        let listed: { open: LinearIssue[]; completed: LinearIssue[] } | null;
        try {
          listed = await assignedTasksOf(answer, userId);
        } catch (error) {
          logError(logger, error, 'tasks_fetch_failed');
          return { kind: 'ok', body: { state: 'down' } };
        }
        if (listed === null) return { kind: 'ok', body: { state: 'none' } };
        const { doneStateName } = answer.tasks;
        const now = clock();
        const today = berlinDate(now);
        const nowMs = now.getTime();
        const { open } = listed;
        const ordered = orderTasks(open);
        const shownOpen = ordered.slice(0, TASKS_SHOWN_MAX);
        const groups: { key: TaskStatus; tasks: ShownTask[] }[] = [];
        for (const key of OPEN_TASK_GROUPS) {
          const tasks = shownOpen.filter((issue) => statusOfState(issue.state, doneStateName) === key).map((issue) => shownTask(issue, today, key));
          if (tasks.length > 0) groups.push({ key, tasks });
        }
        const doneTasks = listed.completed
          .filter((issue) => {
            const at = Date.parse(issue.updatedAt);
            return Number.isFinite(at) && at <= nowMs && nowMs - at <= DONE_DAYS * DAY_MS;
          })
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.identifier.localeCompare(b.identifier, 'en', { numeric: true }))
          .slice(0, DONE_SHOWN_MAX)
          .map((issue) => shownTask(issue, today, 'done'));
        if (doneTasks.length > 0) groups.push({ key: 'done', tasks: doneTasks });
        // The old fields stay until the stage B page is replaced, beside the new ones.
        const tasks = shownOpen.map((issue) => {
          const { title, teamName, url } = snapshotOf(issue);
          return { title, team: teamName, due: issue.dueDate, url, group: groupOf(issue.dueDate, today) };
        });
        const late = open.filter((issue) => issue.dueDate !== null && issue.dueDate < today).length;
        return {
          kind: 'ok',
          count: open.length,
          body: {
            state: 'ok',
            open: open.length,
            late,
            tasks,
            more: open.length - shownOpen.length,
            first: firstOpen(open, today),
            groups,
            done: doneTasks.length,
            total: shownOpen.length + doneTasks.length,
          },
        };
      }),
  };
}
