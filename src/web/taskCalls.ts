import type { AnswerTurnDeps } from '../bot/answerTurn';
import { berlinDate, type IsoDate } from '../clock';
import { commentPrefix } from '../copy';
import { LinearError, type LinearComment, type LinearIssue, type LinearState } from '../linear/types';
import { logError, type Logger } from '../logger';
import { isDoneState, snapshotOf } from '../reminders/issues';
import { commentBody } from '../tools/actions';
import type { ChatOutcome } from './chat';
import { admitted, isId } from './noteCalls';
import { ownTask, stillOwnTask } from './ownTask';

export const TASK_ACTIONS = ['task', 'task_state', 'task_comment'] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];
export const isTaskAction = (action: string): action is TaskAction => (TASK_ACTIONS as readonly string[]).includes(action);

/** Most comments one task shows. */
export const COMMENTS_SHOWN_MAX = 50;
/** Longest description or comment text one answer carries. */
export const TASK_TEXT_MAX = 10_000;
const COMMENT_MAX = 4000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ID_MAX = 200;
const REFUSED: ChatOutcome = { kind: 'refused' };

export type TaskStatus = 'progress' | 'review' | 'todo' | 'backlog' | 'done';
/** The groups of the My tasks page, in the order they stand. */
export const OPEN_TASK_GROUPS: readonly TaskStatus[] = ['progress', 'review', 'todo', 'backlog'];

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

export interface ShownTask {
  id: string;
  title: string;
  team: string;
  due: IsoDate | null;
  late: number;
  status: TaskStatus;
  urgent: boolean;
}

/** Days from a due date to today, both Berlin dates. */
export function daysLate(due: IsoDate, today: IsoDate): number {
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

function cut(text: string): string {
  return text.length > TASK_TEXT_MAX ? text.slice(0, TASK_TEXT_MAX) : text;
}

export interface ShownComment {
  id: string;
  name: string | null;
  at: string;
  text: string;
}

/** The line Rais puts over a comment written for somebody, with that person's name. */
const WRITTEN_FOR = new RegExp(`^${commentPrefix('(.+)')}\\n\\n?`);

/** A comment under the name it is shown by: one Rais wrote for somebody under that name without the line over it, his other ones under Rais, the rest under their author. */
export function shownComments(comments: readonly LinearComment[]): ShownComment[] {
  return comments.map(({ id, body, createdAt, authorName, own }) => {
    const writer = own ? WRITTEN_FOR.exec(body) : null;
    return { id, name: own ? (writer?.[1] ?? 'Rais') : authorName?.includes('@') === true ? null : authorName, at: createdAt, text: cut(writer === null ? body : body.slice(writer[0].length)) };
  });
}

/** The states a task of this team may be moved to, in board order: every state but canceled and triage. */
function statesForChoice(states: readonly LinearState[], doneStateName: string): { id: string; name: string; key: TaskStatus }[] {
  return [...states]
    .filter((state) => state.type !== 'canceled' && state.type !== 'triage')
    .sort((a, b) => a.position - b.position)
    .flatMap((state) => {
      const key = statusOfState(state, doneStateName);
      return key === null ? [] : [{ id: state.id, name: state.name, key }];
    });
}

function isTaskId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= ID_MAX;
}

function failure(logger: Logger, error: unknown): ChatOutcome {
  if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') return REFUSED;
  logError(logger, error, 'task_failed');
  return { kind: 'ok', body: { state: error instanceof LinearError && error.mayHaveWritten ? 'unsure' : 'down' } };
}

export interface TaskCallDeps {
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'logger' | 'clock' | 'tasks'>;
  /** Counts one call of this kind by this person; false over the limit. */
  mayCall: (action: TaskAction, userId: number) => boolean;
}

/** The calls of one task: its page, its state and a comment on it. Every one is for the signed-in person's own task only. */
export function taskCalls({ answer, mayCall }: TaskCallDeps): Record<TaskAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { access, logger, tasks } = answer;
  const { linear, doneStateName } = tasks;

  return {
    task: (userId, { id }) =>
      admitted(access, userId, async () => {
        if (!mayCall('task', userId)) return { kind: 'limited' };
        if (!isTaskId(id)) return REFUSED;
        try {
          const found = await ownTask(answer, userId, id);
          if (found === null) return REFUSED;
          const { issue } = found;
          const [states, comments] = await Promise.all([linear.listTeamStates(issue.team.id), linear.listComments(issue.id, COMMENTS_SHOWN_MAX)]);
          const status = statusOfState(issue.state, doneStateName);
          if (status === null) return REFUSED;
          const today = berlinDate(answer.clock());
          return {
            kind: 'ok',
            body: {
              state: 'ok',
              task: {
                ...shownTask(issue, today, status),
                text: issue.description === null ? null : cut(issue.description),
                url: issue.url,
                priority: issue.priority ?? 0,
                states: statesForChoice(states, doneStateName),
                stateId: issue.state.id,
                comments: shownComments(comments),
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
          const found = await ownTask(answer, userId, id);
          if (found === null) return REFUSED;
          const allowed = statesForChoice(await linear.listTeamStates(found.issue.team.id), doneStateName);
          if (!allowed.some((state) => state.id === stateId)) return REFUSED;
          if (found.issue.state.id === stateId) return { kind: 'ok', body: { state: 'ok' } };
          await linear.updateIssue(found.issue.id, { stateId }, stillOwnTask(answer, userId, found.issue.id));
          logger.info({ event: 'task_state_set' }, 'task state set');
          return { kind: 'ok', body: { state: 'ok' } };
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
          const found = await ownTask(answer, userId, id);
          if (found === null) return REFUSED;
          await linear.addComment(found.issue.id, commentBody(found.owner.entry.name, trimmed), stillOwnTask(answer, userId, found.issue.id), key);
          logger.info({ event: 'task_comment_added' }, 'task comment added');
          return { kind: 'ok', body: { state: 'ok' } };
        } catch (error) {
          return failure(logger, error);
        }
      }),
  };
}
