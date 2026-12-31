import type { AnswerTurnDeps } from '../bot/answerTurn';
import { LinearError, type Authorize, type LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import { isAssignedTo, isRemoved } from '../reminders/issues';
import { taskOwner } from '../reminders/ownTask';

export type OpenTaskDeps = Pick<AnswerTurnDeps, 'store' | 'access' | 'tasks' | 'teamAccess' | 'createRights'>;

/** A task the signed-in person may see and change in the app, as Linear has it now. */
export interface OpenTask {
  issue: LinearIssue;
  /** Assigned to them. */
  mine: boolean;
  /** Their name, as a comment and a log line of theirs carry it. */
  name: string;
  /** The lower-case address their own tasks are under; null for somebody without an account. */
  email: string | null;
  /** Whether the task lies in a team of theirs, which an own task need not. Rejects when that cannot be read. */
  inTeam: () => Promise<boolean>;
  /** The same for any other team, by the same read. */
  reaches: (teamId: string) => Promise<boolean>;
}

/**
 * The one way in to a single task: one assigned to the signed-in person, wherever it lies, or one of a Linear team that
 * `TeamAccess` gives them, both read at this moment. Null for every other one alike (another team's, deleted, archived,
 * unknown), and a membership that cannot be read rejects for an unknown task too, so no answer tells that one exists.
 * `teamsFirst` reads the teams beside the task, so that before a write nothing is read after the task itself.
 */
export async function openTask(deps: OpenTaskDeps, userId: number, issueId: string, { teamsFirst = false }: { teamsFirst?: boolean } = {}): Promise<OpenTask | null> {
  let read: ReturnType<OpenTaskDeps['teamAccess']['teamsOf']> | undefined;
  const teams = () => (read ??= deps.teamAccess.teamsOf(userId, { fresh: true }));
  const owner = await taskOwner(deps, userId);
  // An own task does not depend on them, so a failure counts only where they are asked for.
  if (teamsFirst) await teams().catch(() => undefined);
  const found = await deps.tasks.linear.getIssue(issueId).catch((error: unknown) => {
    // A key without its workspace that two of them have: said aloud, it would tell of a team that is not theirs.
    if (error instanceof LinearError && error.code === 'ambiguous_team_key') return null;
    throw error;
  });
  const issue = found === null || isRemoved(found) ? null : found;
  const reaches = async (teamId: string): Promise<boolean> => (await teams())?.has(teamId) ?? true;
  // The teams are read for an unknown task too.
  const inTeam = (): Promise<boolean> => reaches(issue?.team.id ?? '').then((open) => open && issue !== null);
  const mine = issue !== null && owner !== null && isAssignedTo(issue, owner.assigneeEmail);
  if (!mine && !(await inTeam())) return null;
  const name = owner?.entry.name ?? (await deps.createRights(userId))?.askerName;
  return issue === null || name === undefined ? null : { issue, mine, name, email: owner?.assigneeEmail.toLowerCase() ?? null, inTeam, reaches };
}

/** `inTeam` for what an own task shows or offers beside itself: a membership that cannot be read gives none of it, and the task stays. */
export const inTeamNow = ({ inTeam }: OpenTask, logger: Logger): Promise<boolean> =>
  inTeam().catch((error: unknown) => {
    logError(logger, error, 'task_members_failed');
    return false;
  });

/**
 * Asked right before a write: the person still has access and the task is still open to them. `holds` judges the task as
 * this last read found it, so a write that rests on a value of it is not sent when that value changed.
 */
export function stillOpenTask(deps: OpenTaskDeps, userId: number, { issue, mine }: Pick<OpenTask, 'issue' | 'mine'>, holds: (found: OpenTask) => boolean | Promise<boolean> = () => true): Authorize {
  return async () => {
    const tier = await deps.access.provenTier(userId, { fresh: true });
    if (tier === null || tier.kind === 'none') return false;
    const found = await openTask(deps, userId, issue.id, { teamsFirst: !mine });
    return found !== null && (await holds(found));
  };
}
