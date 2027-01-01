import { createHash } from 'node:crypto';
import type { ClaimLookups } from '../accessRegister';
import type { AnswerTurnDeps } from '../bot/answerTurn';
import { berlinDate, type IsoDate } from '../clock';
import { commentBody, shownComments, shownName } from '../linear/comments';
import { workspaceCountry, workspaceName } from '../linear/country';
import { LinearError, type LinearIssue, type LinearState } from '../linear/types';
import { emailId } from '../linear/workspaces';
import { logError, type Logger } from '../logger';
import { workspaceOf } from '../reminders/departments';
import { addressName, PERSON_ISSUE_LIMIT, isAssignedTo, isDoneState, isOpen, isRemoved, orderTasks, snapshotOf } from '../reminders/issues';
import { personByTelegramId } from '../reminders/directory';
import { parseWhen } from '../nudges/rules';
import { nudgeCopy, when } from '../nudges/words';
import { taskOwner } from '../reminders/ownTask';
import { partHolders, shownPeople, withoutMainTasks } from '../reminders/sharedTasks';
import type { People } from '../people';
import type { AnswerRank } from '../store/types';
import { truncate } from '../text';
import { partText } from '../tools/actions';
import { boardColumns, type Boards } from './boards';
import type { ChatOutcome } from './chat';
import { admitted, isId } from './noteCalls';
import { inTeamNow, openTask, stillOpenTask, type OpenTask } from './openTask';

export const TASK_ACTIONS = ['tasks', 'task', 'task_state', 'task_comment', 'task_choices', 'task_change', 'task_undo', 'task_delete', 'task_teams', 'task_create', 'task_remind', 'task_unremind', 'board_teams', 'board'] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];
export const isTaskAction = (action: string): action is TaskAction => (TASK_ACTIONS as readonly string[]).includes(action);
export type TaskCall = (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>;
/** The calls of the list, of one task's page, its state and a comment on it; the others are in `taskEdits.ts` and `boardCalls.ts`. */
type ReadAction = 'tasks' | 'task' | 'task_state' | 'task_comment' | 'task_remind' | 'task_unremind';

/** Most comments one task shows. */
const COMMENTS_SHOWN_MAX = 50;
/** Longest description or comment text one answer carries. */
export const TASK_TEXT_MAX = 10_000;
const COMMENT_MAX = 4000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ID_MAX = 200;
export const REFUSED: ChatOutcome = { kind: 'refused' };

type TaskStatus = 'progress' | 'review' | 'todo' | 'backlog' | 'done';
/** The groups of the My tasks page, in the order they stand. */
const OPEN_TASK_GROUPS: readonly TaskStatus[] = ['progress', 'review', 'todo', 'backlog'];

/** The group a state stands in; null for canceled. */
export function statusOfState(state: LinearState, doneStateName: string): TaskStatus | null {
  if (isDoneState({ state }, doneStateName)) return 'review';
  switch (state.type) {
    case 'started':
      return 'progress';
    case 'unstarted':
      return 'todo';
    case 'backlog':
    case 'triage':
      return 'backlog';
    case 'completed':
      return 'done';
    case 'canceled':
      return null;
    default:
      return 'backlog';
  }
}

/** Which tasks this person may delete when they are theirs: an exec those of the workspaces whose country they lead, the register's owner every one. */
export const deletesTasks = async (access: Pick<AnswerTurnDeps['access'], 'leadership'>, userId: number, rank: AnswerRank, lookups: ClaimLookups = { fresh: false }): Promise<(issueId: string) => boolean> => {
  if (rank !== 'exec') return () => false;
  const leads = await access.leadership(userId, lookups);
  return (issueId) => leads(workspaceCountry(workspaceOf(issueId)));
};

/** `deletesTasks` for one task. */
export const deletesTask = async (access: Pick<AnswerTurnDeps['access'], 'leadership'>, userId: number, rank: AnswerRank, issueId: string): Promise<boolean> =>
  (await deletesTasks(access, userId, rank))(issueId);

/** Whether this person may delete this task here: their own, or the main task they asked for several people, which is nobody's. */
export const mayDeleteTask = async ({ access, store }: Pick<AnswerTurnDeps, 'access' | 'store'>, userId: number, rank: AnswerRank, { issue, mine }: Pick<OpenTask, 'issue' | 'mine'>): Promise<boolean> =>
  (mine || (issue.assigneeId === null && (await store.getSharedTask(issue.id))?.askerId === userId)) && (await deletesTask(access, userId, rank, issue.id));

interface ShownTask {
  id: string;
  title: string;
  team: string;
  due: IsoDate | null;
  late: number;
  status: TaskStatus;
  urgent: boolean;
}

/** Days from a due date to today, both Berlin dates. */
function daysLate(due: IsoDate, today: IsoDate): number {
  return Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / DAY_MS));
}

export function shownTask(issue: LinearIssue, today: IsoDate, status: TaskStatus): ShownTask {
  const { title, teamName } = snapshotOf(issue);
  return {
    id: issue.id,
    title,
    team: teamName,
    due: issue.dueDate,
    late: issue.dueDate === null ? 0 : daysLate(issue.dueDate, today),
    status,
    urgent: issue.priority === 1,
  };
}

/** A task as the list holds it, with what it is filtered and sorted by. */
function listedTask(issue: LinearIssue, today: IsoDate, status: TaskStatus, mayDelete: boolean) {
  return {
    ...shownTask(issue, today, status),
    workspace: workspaceName(workspaceOf(issue.id)),
    priority: issue.priority ?? 0,
    updatedAt: issue.updatedAt,
    identifier: issue.identifier,
    // For Copy link, Open in Linear and Ask Rais from the list's menu.
    url: issue.url,
    ...(mayDelete ? { mayDelete } : {}),
  };
}

/** Most open tasks one answer lists. */
const TASKS_SHOWN_MAX = 500;
/** Most finished tasks one answer lists, from the last this many days. */
const DONE_SHOWN_MAX = 10;
const DONE_DAYS = 14;
/** Completed tasks read for the done group: enough for the newest ten of the last 14 days. */
const DONE_READ_LIMIT = 50;

/** The person's assigned tasks: the open ones and the completed ones read for the done group; null for somebody who is nobody in Linear. Fails when a workspace does not answer. */
async function assignedTasksOf({ store, tasks }: Pick<AnswerTurnDeps, 'store' | 'tasks'>, userId: number): Promise<{ email: string; open: LinearIssue[]; completed: LinearIssue[] } | null> {
  const { linear, doneStateName } = tasks;
  const owner = await taskOwner({ store, tasks }, userId);
  if (owner === null) return null;
  const [openIssues, completedIssues] = await Promise.all([
    linear.listIssues({ assigneeId: emailId(owner.assigneeEmail), openOnly: true, limit: PERSON_ISSUE_LIMIT }),
    linear.listIssues({ assigneeId: emailId(owner.assigneeEmail), openOnly: true, stateTypes: ['completed'], limit: DONE_READ_LIMIT }),
  ]);
  const listed = new Set((await withoutMainTasks({ store, linear, doneStateName }, [...openIssues, ...completedIssues])).map((issue) => issue.id));
  const own = (issues: readonly LinearIssue[]): LinearIssue[] => issues.filter((issue) => listed.has(issue.id) && !isRemoved(issue) && isAssignedTo(issue, owner.assigneeEmail));
  return {
    email: owner.assigneeEmail.toLowerCase(),
    open: own(openIssues).filter((issue) => isOpen(issue, doneStateName) || isDoneState(issue, doneStateName)),
    completed: own(completedIssues).filter((issue) => statusOfState(issue.state, doneStateName) === 'done'),
  };
}

/**
 * For each part of a task for several people among these: how many of the other people are done, how many there are,
 * and whether everything else the reader holds of it is; no counts for a part in a team that is not theirs. All parts are read at once, not one task after another. A read
 * that fails leaves the list without its counts.
 */
async function sharedCounts(
  { store, tasks, logger, teamAccess }: Pick<AnswerTurnDeps, 'store' | 'tasks' | 'logger' | 'teamAccess'>,
  { userId, email }: { userId: number; email: string },
  listed: readonly LinearIssue[],
): Promise<Map<string, { others: number; total: number; rest: boolean }>> {
  const { linear, doneStateName, people } = tasks;
  const counts = new Map<string, { others: number; total: number; rest: boolean }>();
  try {
    const teams = [...new Set(listed.map((issue) => issue.team.id))];
    const own = await Promise.all(teams.map((teamId) => teamAccess.inTeam(userId, teamId)));
    const issues = listed.filter((issue) => own[teams.indexOf(issue.team.id)]);
    const rows = await store.findSharedTasks([...new Set(issues.flatMap((issue) => issue.parentId ?? []))]);
    if (rows.length === 0) return counts;
    const mains = new Set(rows.map((row) => row.issueId));
    const parts = await linear.listPartsOf([...mains]);
    for (const { id, parentId } of issues) {
      if (parentId == null || !mains.has(parentId)) continue;
      const holders = partHolders(parts.filter((part) => part.parentId === parentId), doneStateName, people);
      const shown = shownPeople(holders, doneStateName, { email, partId: id });
      const mine = shown.find((person) => person.mine);
      counts.set(id, { others: shown.filter((person) => !person.mine && person.done).length, total: shown.length, rest: mine?.rest ?? false });
    }
  } catch (error) {
    logError(logger, error, 'shared_counts_failed');
  }
  return counts;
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

/** The states a task of this team may be moved to, in board order: every state but canceled and triage. */
export function statesForChoice(states: readonly LinearState[], doneStateName: string): { id: string; name: string; key: TaskStatus }[] {
  return [...states]
    .filter((state) => state.type !== 'canceled' && state.type !== 'triage')
    .sort((a, b) => a.position - b.position)
    .flatMap((state) => {
      const key = statusOfState(state, doneStateName);
      return key === null ? [] : [{ id: state.id, name: state.name, key }];
    });
}

/** The labels on a task, by name; none when Linear did not give every name. */
export function taskLabels({ labelIds = [], labels = [] }: LinearIssue): { id: string; name: string }[] {
  return labelIds.flatMap((id, at) => (labels[at] === undefined ? [] : [{ id, name: labels[at] }]));
}

/** How a Linear account is named: as in config/people.json, else as Linear names it, never by its address. */
export const personName = (people: Pick<People, 'byEmail'>, { name, email }: { name: string; email: string }): string => people.byEmail(email)?.name ?? (shownName(name) || addressName(email));

export function isTaskId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= ID_MAX;
}

/** What the title and text of a task are now: a text written on an older one is not saved over them. Nothing else of the task counts. */
export function textVersion({ title, description }: Pick<LinearIssue, 'title' | 'description'>): string {
  return createHash('sha256').update(JSON.stringify([title, description ?? ''])).digest('base64url');
}

export function failure(logger: Logger, error: unknown): ChatOutcome {
  if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') return REFUSED;
  logError(logger, error, 'task_failed');
  return { kind: 'ok', body: { state: error instanceof LinearError && error.mayHaveWritten ? 'unsure' : 'down' } };
}

export interface TaskCallDeps {
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'logger' | 'clock' | 'tasks' | 'createRights' | 'createByPerson' | 'taskChanged' | 'teamAccess' | 'nudges' | 'lock'>;
  /** Counts one call of this kind by this person; false over the limit. */
  mayCall: (action: TaskAction, userId: number) => boolean;
  /** Told of a status that was moved here, with the task as the last read before the write found it: no older undo brings back what stood before, and a new one is given. */
  stateMoved?: (userId: number, issue: LinearIssue, stateId: string) => string | undefined;
  /** The boards held in memory, which a change here ends. */
  boards?: Pick<Boards, 'changed'>;
}

/**
 * The calls of My tasks and of one task: its page, its state and a comment on it. The list holds the signed-in person's
 * own tasks only; the others take every task `openTask` finds, those of their Linear teams too.
 */
export function taskCalls({ answer, mayCall, stateMoved, boards }: TaskCallDeps): Record<ReadAction, TaskCall> {
  const { access, logger, clock } = answer;
  const { linear, doneStateName, people } = answer.tasks;

  /** Whoever asked for a task of several people, by first name, and `you` for the reader; absent where nobody is known. */
  const askedBy = async (userId: number, askerId: number): Promise<{ askedBy?: string }> => {
    if (askerId === userId) return { askedBy: 'you' };
    const name = (await personByTelegramId({ store: answer.store, people }, askerId))?.name.trim().split(/\s+/)[0];
    return name ? { askedBy: name } : {};
  };

  /**
   * What the page of a task for several people shows of it, on a part and on the main task; nothing for any other task. The
   * other people are shown to a member of its team alone, and to somebody who neither asked nor has a part only those of
   * the parts that are open to them.
   */
  const sharedView = async (userId: number, { issue: { id, parentId, assigneeId, description }, mine, email, inTeam, reaches }: OpenTask) => {
    const { store } = answer;
    const holdersOf = async (mainId: string, all: boolean) => {
      const parts = await linear.listParts(mainId);
      const open = all ? parts : (await Promise.all(parts.map(async (part) => ((await reaches(part.team.id)) ? [part] : [])))).flat();
      return partHolders(open, doneStateName, people);
    };
    const main = assigneeId === null ? await store.getSharedTask(id) : null;
    if (main !== null) return { ...(await askedBy(userId, main.askerId)), people: shownPeople(await holdersOf(id, main.askerId === userId), doneStateName) };
    const row = parentId == null ? null : await store.getSharedTask(parentId);
    if (row === null) return {};
    const [isOpen, whole] = await Promise.all([inTeam(), linear.getIssue(row.issueId)]);
    // Its text goes to whoever has a part; to a colleague of theirs only while its own team is open to them too.
    if (!mine && (whole === null || !(await answer.teamAccess.inTeam(userId, whole.team.id, { fresh: true })))) return {};
    const holders = isOpen ? await holdersOf(row.issueId, mine || row.askerId === userId) : null;
    const text = partText(description, whole?.description ?? null);
    return {
      ...(await askedBy(userId, row.askerId)),
      ...(holders === null ? {} : { people: shownPeople(holders, doneStateName, mine && email !== null ? { email, partId: id } : undefined) }),
      ...(text.trim() === '' ? {} : { sharedText: truncate(text, TASK_TEXT_MAX) }),
    };
  };

  const commentsOf = async (issueId: string) =>
    shownComments(await linear.listComments(issueId, COMMENTS_SHOWN_MAX)).map((comment) => ({ ...comment, text: truncate(comment.text, TASK_TEXT_MAX) }));

  /** Whether the menu of a task of others offers a reminder, and whether one waits; nothing where neither is so. */
  const reminding = async (userId: number, issue: LinearIssue): Promise<{ mayRemind?: true; remindWaiting?: true }> => {
    const offer = await answer.nudges?.()?.offer(userId, issue);
    return { ...(offer?.may ? { mayRemind: true as const } : {}), ...(offer !== undefined && offer.waiting.length > 0 ? { remindWaiting: true as const } : {}) };
  };

  return {
    /** The person's tasks in every workspace: open ones in their groups and what they finished lately. A read that failed anywhere is `down`, never a shorter list. */
    tasks: (userId) =>
      admitted(access, userId, async (rank) => {
        if (!mayCall('tasks', userId)) return { kind: 'limited' };
        let listed: Awaited<ReturnType<typeof assignedTasksOf>>;
        try {
          listed = await assignedTasksOf(answer, userId);
        } catch (error) {
          logError(logger, error, 'tasks_fetch_failed');
          return { kind: 'ok', body: { state: 'down' } };
        }
        if (listed === null) return { kind: 'ok', body: { state: 'none' } };
        const now = clock();
        const today = berlinDate(now);
        const nowMs = now.getTime();
        const { email, open } = listed;
        const ordered = orderTasks(open);
        const shownOpen = ordered.slice(0, TASKS_SHOWN_MAX);
        const finished = listed.completed
          .filter((issue) => {
            const at = Date.parse(issue.updatedAt);
            return Number.isFinite(at) && at <= nowMs && nowMs - at <= DONE_DAYS * DAY_MS;
          })
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.identifier.localeCompare(b.identifier, 'en', { numeric: true }))
          .slice(0, DONE_SHOWN_MAX);
        const counts = await sharedCounts(answer, { userId, email }, [...shownOpen, ...finished]);
        const deletes = await deletesTasks(access, userId, rank);
        const rowOf = (issue: LinearIssue, status: TaskStatus) => {
          const shared = counts.get(issue.id);
          return { ...listedTask(issue, today, status, deletes(issue.id)), ...(shared === undefined ? {} : { shared }) };
        };
        const groups: { key: TaskStatus; tasks: ReturnType<typeof rowOf>[] }[] = [];
        for (const key of OPEN_TASK_GROUPS) {
          const tasks = shownOpen.filter((issue) => statusOfState(issue.state, doneStateName) === key).map((issue) => rowOf(issue, key));
          if (tasks.length > 0) groups.push({ key, tasks });
        }
        const doneTasks = finished.map((issue) => rowOf(issue, 'done'));
        if (doneTasks.length > 0) groups.push({ key: 'done', tasks: doneTasks });
        const late = open.filter((issue) => issue.dueDate !== null && issue.dueDate < today).length;
        return {
          kind: 'ok',
          count: open.length,
          body: {
            state: 'ok',
            open: open.length,
            late,
            first: firstOpen(open, today),
            groups,
            done: doneTasks.length,
            total: open.length + doneTasks.length,
          },
        };
      }),

    task: (userId, { id }) =>
      admitted(access, userId, async (rank) => {
        if (!mayCall('task', userId)) return { kind: 'limited' };
        if (!isTaskId(id)) return REFUSED;
        try {
          const found = await openTask(answer, userId, id);
          if (found === null) return REFUSED;
          const { issue, mine } = found;
          const status = statusOfState(issue.state, doneStateName);
          if (status === null) return REFUSED;
          // The reminders are for whoever has a task of others.
          const [states, comments, shared, reminders] = await Promise.all([linear.listTeamStates(issue.team.id), commentsOf(issue.id), sharedView(userId, found), mine ? {} : reminding(userId, issue)]);
          const today = berlinDate(clock());
          return {
            kind: 'ok',
            body: {
              state: 'ok',
              task: {
                ...shownTask(issue, today, status),
                text: issue.description === null ? null : truncate(issue.description, TASK_TEXT_MAX),
                // Cut here, so it cannot be changed in the app.
                ...((issue.description?.length ?? 0) > TASK_TEXT_MAX ? { long: true } : {}),
                url: issue.url,
                priority: issue.priority ?? 0,
                labels: taskLabels(issue),
                mine,
                assignee: mine ? found.name : issue.assigneeId === null ? null : personName(people, { name: issue.assigneeName ?? '', email: issue.assigneeEmail ?? '' }),
                version: textVersion(issue),
                states: statesForChoice(states, doneStateName),
                stateId: issue.state.id,
                ...((await mayDeleteTask(answer, userId, rank, found)) ? { mayDelete: true } : {}),
                comments,
                ...shared,
                ...reminders,
              },
            },
          };
        } catch (error) {
          return failure(logger, error);
        }
      }),

    task_state: (userId, { id, stateId }) =>
      admitted(access, userId, async () => {
        if (!mayCall('task_state', userId)) return { kind: 'limited' };
        if (!isTaskId(id)) return REFUSED;
        if (typeof stateId !== 'string' || stateId.length === 0) return REFUSED;
        try {
          const found = await openTask(answer, userId, id);
          if (found === null) return REFUSED;
          const { issue } = found;
          const states = await linear.listTeamStates(issue.team.id);
          const allowed: { id: string }[] = (await inTeamNow(found, logger)) ? boardColumns(states) : statesForChoice(states, doneStateName);
          if (!allowed.some((state) => state.id === stateId)) return REFUSED;
          if (issue.state.id === stateId) return { kind: 'ok', body: { state: 'ok' } };
          try {
            // The state is one of this team, so a task that moved to another is left alone.
            let before = issue;
            const sameTeam = (fresh: OpenTask): boolean => {
              before = fresh.issue;
              return before.team.id === issue.team.id;
            };
            await linear.updateIssue(issue.id, { stateId }, stillOpenTask(answer, userId, found, sameTeam));
            const undo = stateMoved?.(userId, before, stateId);
            await answer.taskChanged?.(issue.parentId ?? issue.id);
            logger.info({ event: 'task_state_set' }, 'task state set');
            return { kind: 'ok', body: { state: 'ok', ...(undo === undefined ? {} : { undo }) } };
          } finally {
            boards?.changed(issue.team.id);
          }
        } catch (error) {
          return failure(logger, error);
        }
      }),

    /** Reminds whoever a task is for: `now`, `tomorrow` or a time on the person's clock. A repeat under the same key sets nothing more. */
    task_remind: (userId, { id, when: asked, key }) =>
      admitted(access, userId, async () => {
        if (!mayCall('task_remind', userId)) return { kind: 'limited' };
        if (!isTaskId(id)) return REFUSED;
        if (typeof key !== 'string' || !isId(key) || typeof asked !== 'string') return { kind: 'bad_request' };
        const nudges = answer.nudges?.() ?? null;
        if (nudges === null) return REFUSED;
        try {
          const zone = await nudges.zone(userId);
          const time = parseWhen(asked, zone, clock());
          if (time === null) return { kind: 'bad_request' };
          const made = await nudges.create(userId, { issueId: id, userIds: null, at: time.at }, key, null);
          if ('refused' in made) return { kind: 'ok', body: { state: 'not', line: made.refused } };
          const waiting = made.rows.find((row) => row.state === 'waiting');
          const sent = made.rows.some((row) => row.state === 'sent');
          if (waiting === undefined && !sent) return { kind: 'ok', body: { state: 'not', line: nudgeCopy.notSet } };
          const line = waiting === undefined ? nudgeCopy.reminded : nudgeCopy.set(when(waiting.dueAt, clock(), zone));
          return { kind: 'ok', body: { state: 'ok', line: [line, ...made.notes].join(' ') } };
        } catch (error) {
          return failure(logger, error);
        }
      }),

    /** Takes back the person's own reminders that wait for this task or its parts. */
    task_unremind: (userId, { id }) =>
      admitted(access, userId, async () => {
        if (!mayCall('task_unremind', userId)) return { kind: 'limited' };
        if (!isTaskId(id)) return REFUSED;
        const nudges = answer.nudges?.() ?? null;
        if (nudges === null) return REFUSED;
        try {
          const issue = await linear.getIssue(id);
          // The same words for a task that is not there and for one that is not open to them.
          const { waiting } = issue === null ? { waiting: [] } : await nudges.offer(userId, issue);
          let taken = 0;
          for (const row of waiting) taken += (await nudges.takeBack(userId, { id: row.id })).length;
          return { kind: 'ok', body: { state: 'ok', line: taken === 0 ? nudgeCopy.nothingToTakeBack : nudgeCopy.takenBack } };
        } catch (error) {
          return failure(logger, error);
        }
      }),

    task_comment: (userId, { id, key, text }) =>
      admitted(access, userId, async () => {
        if (!mayCall('task_comment', userId)) return { kind: 'limited' };
        if (!isTaskId(id)) return REFUSED;
        if (typeof key !== 'string' || !isId(key) || typeof text !== 'string') return { kind: 'bad_request' };
        const trimmed = text.trim();
        if (trimmed.length === 0 || trimmed.length > COMMENT_MAX) return { kind: 'bad_request' };
        try {
          const found = await openTask(answer, userId, id);
          if (found === null) return REFUSED;
          await linear.addComment(found.issue.id, commentBody(found.name, trimmed), stillOpenTask(answer, userId, found), key).finally(() => boards?.changed(found.issue.team.id));
          logger.info({ event: 'task_comment_added' }, 'task comment added');
          return { kind: 'ok', body: { state: 'ok' } };
        } catch (error) {
          return failure(logger, error);
        }
      }),
  };
}
