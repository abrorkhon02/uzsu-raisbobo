import type { AnswerTurnDeps } from '../bot/answerTurn';
import type { Authorize, LinearIssue } from '../linear/types';
import { findRecipient, type Recipient } from '../reminders/directory';
import { isAssignedTo } from '../reminders/issues';

type OwnTaskDeps = Pick<AnswerTurnDeps, 'store' | 'tasks' | 'access'>;

/** Who the signed-in person is in Linear; null for nobody, and for an entry that only a username ties to the Telegram id. */
export async function taskOwner({ store, tasks }: Pick<OwnTaskDeps, 'store' | 'tasks'>, userId: number): Promise<Recipient | null> {
  const { users, people } = tasks;
  return findRecipient({ store, people, users: await users.read() }, userId);
}

/**
 * The task with this id when it is assigned to the signed-in person now, read from Linear at this moment. Null for every
 * other one alike (somebody else's, unassigned, deleted, archived, unknown), so an answer never tells that it exists.
 */
export async function ownTask(deps: Pick<OwnTaskDeps, 'store' | 'tasks'>, userId: number, issueId: string): Promise<{ issue: LinearIssue; owner: Recipient } | null> {
  const owner = await taskOwner(deps, userId);
  if (owner === null) return null;
  const issue = await deps.tasks.linear.getIssue(issueId);
  if (issue === null || issue.trashed === true || (issue.archivedAt ?? null) !== null) return null;
  return isAssignedTo(issue, owner.assigneeEmail) ? { issue, owner } : null;
}

/** Asked right before a write: the person still has access and the task is still theirs. */
export function stillOwnTask(deps: OwnTaskDeps, userId: number, issueId: string): Authorize {
  return async () => {
    const tier = await deps.access.provenTier(userId, { fresh: true });
    if (tier === null || tier.kind === 'none') return false;
    return (await ownTask(deps, userId, issueId)) !== null;
  };
}
