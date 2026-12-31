import { berlinDate } from '../clock';
import { LinearError, type BoardCard } from '../linear/types';
import { orderTasks } from '../reminders/issues';
import type { ChatOutcome } from './chat';
import { boardColumns, type Boards } from './boards';
import { admitted } from './noteCalls';
import { failure, isTaskId, personName, REFUSED, type TaskAction, type TaskCall, type TaskCallDeps } from './taskCalls';

type BoardAction = Extract<TaskAction, 'board_teams' | 'board'>;

const ok = (body: Record<string, unknown>): ChatOutcome => ({ kind: 'ok', body: { state: 'ok', ...body } });

/** Whether Linear, or the composite client, says that there is no such team. */
const isUnknownTeam = (error: unknown): boolean => error instanceof LinearError && (error.code === 'NOT_FOUND' || error.code === 'unknown_workspace');

/** The boards of the Linear teams somebody is a member of, whatever their rank; a team that is not theirs is answered as one that does not exist. */
export function boardCalls({ answer, mayCall, boards }: Pick<TaskCallDeps, 'answer' | 'mayCall'> & { boards: Boards }): Record<BoardAction, TaskCall> {
  const { access, logger, clock, teamAccess } = answer;
  const { linear, people } = answer.tasks;

  return {
    board_teams: (userId) =>
      admitted(access, userId, async () => {
        if (!mayCall('board_teams', userId)) return { kind: 'limited' };
        try {
          const teamIds = await teamAccess.teamsOf(userId);
          if (teamIds !== null && !(await teamAccess.hasAccount(userId))) return { kind: 'ok', body: { state: 'nolink' } };
          const teams = (await linear.listTeams()).filter(({ id }) => teamIds === null || teamIds.has(id));
          return ok({ teams: teams.map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)) });
        } catch (error) {
          return failure(logger, error);
        }
      }),

    board: (userId, { teamId, fresh }) =>
      admitted(access, userId, async () => {
        if (!mayCall('board', userId)) return { kind: 'limited' };
        if (!isTaskId(teamId)) return REFUSED;
        try {
          if (!(await teamAccess.inTeam(userId, teamId))) return REFUSED;
          // By what is kept of them, so that a look at a copy asks Linear nothing.
          const own = await teamAccess.accountOf(userId, userId);
          const [{ at, board }, account] = await Promise.all([boards.read(teamId, fresh === true), own === null ? null : linear.findUserInWorkspace(own.email, teamId)]);
          const today = berlinDate(clock());
          const columns = boardColumns(board.states);
          const shown = new Set(columns.map(({ id }) => id));
          const isLate = ({ dueDate }: BoardCard): boolean => dueDate !== null && dueDate < today;
          const taskOf = (card: BoardCard, late: boolean) => ({
            id: card.id,
            ref: card.identifier,
            title: card.title,
            stateId: card.stateId,
            assignee: card.assignee === null ? null : { id: card.assignee.id, name: personName(people, card.assignee) },
            ...(account !== null && card.assignee?.id === account.id ? { mine: true } : {}),
            due: card.dueDate,
            ...(late ? { late: true } : {}),
            priority: card.priority,
            labels: card.labels,
            ...(card.comments ? { comments: card.comments } : {}),
            ...(card.parts !== undefined && card.parts.total > 0 ? { parts: card.parts } : {}),
            updatedAt: card.updatedAt,
          });
          const open = orderTasks(board.open.filter(({ stateId }) => shown.has(stateId)));
          const done = board.done.filter(({ stateId }) => shown.has(stateId)).sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));
          if (board.cut) logger.warn({ event: 'board_cut', open: open.length }, 'board cut');
          return {
            ...ok({
              team: { id: board.team.id, name: board.team.name },
              at: at.toISOString(),
              me: account?.id ?? null,
              columns: columns.map(({ id, name, type }) => ({ id, name, type })),
              tasks: [...open.map((card) => taskOf(card, isLate(card))), ...done.map((card) => taskOf(card, false))],
              done: { more: board.moreDone },
              open: open.length,
              late: open.filter(isLate).length,
              nobody: open.filter(({ assignee }) => assignee === null).length,
              ...(board.cut ? { cut: true } : {}),
            }),
            count: open.length,
          };
        } catch (error) {
          return isUnknownTeam(error) ? REFUSED : failure(logger, error);
        }
      }),
  };
}
