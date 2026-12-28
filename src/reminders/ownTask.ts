import type { Access } from '../access';
import type { OfficerScopes } from '../linear/officerScope';
import type { Authorize, LinearClient, LinearIssue } from '../linear/types';
import type { People } from '../people';
import type { AnswerRank, Store } from '../store/types';
import { findRecipient, type Recipient } from './directory';
import type { LinearUsers } from './dueReads';
import { isAssignedTo, isRemoved } from './issues';

/** What finds the Linear tasks of a person. */
export interface TaskReads {
  linear: LinearClient;
  users: Pick<LinearUsers, 'read'>;
  people: People;
  /** A task in the state of this name is no longer open. */
  doneStateName: string;
}

interface OwnTaskDeps {
  store: Pick<Store, 'findRegisterPeople'>;
  tasks: Pick<TaskReads, 'linear' | 'users' | 'people'>;
  access: Pick<Access, 'provenTier'>;
}

/** Who the signed-in person is in Linear; null for nobody, and for an entry that only a username ties to the Telegram id. */
export async function taskOwner({ store, tasks }: Pick<OwnTaskDeps, 'store' | 'tasks'>, userId: number): Promise<Recipient | null> {
  const { users, people } = tasks;
  return findRecipient({ store, people, users: await users.read() }, userId);
}

/**
 * The task with this id when it is assigned to the signed-in person now, read from Linear at this moment. Null for every
 * other one alike (somebody else's, unassigned, deleted, archived, unknown), so an answer never tells that it exists.
 * `ownerNow` gives the `taskOwner` of this person when one call reads several tasks.
 */
export async function ownTask(
  deps: Pick<OwnTaskDeps, 'store' | 'tasks'>,
  userId: number,
  issueId: string,
  ownerNow: () => Promise<Recipient | null> = () => taskOwner(deps, userId),
): Promise<{ issue: LinearIssue; owner: Recipient } | null> {
  const owner = await ownerNow();
  if (owner === null) return null;
  const issue = await deps.tasks.linear.getIssue(issueId);
  if (issue === null || isRemoved(issue)) return null;
  return isAssignedTo(issue, owner.assigneeEmail) ? { issue, owner } : null;
}

/**
 * The main task of a task for several people when the signed-in person asked for it, to read only, and could read it by
 * today's rules: an exec by the rank they hold now, an officer while its team is theirs. It is nobody's, so one that
 * somebody took by hand is theirs alone. Null for every other task alike.
 */
export async function askedTask(
  { store, tasks, officers }: { store: Pick<Store, 'getSharedTask'>; tasks: Pick<TaskReads, 'linear'>; officers?: Pick<OfficerScopes, 'forTelegram'> | undefined },
  userId: number,
  rank: AnswerRank,
  issueId: string,
): Promise<LinearIssue | null> {
  if (rank === 'member') return null;
  const issue = await tasks.linear.getIssue(issueId);
  if (issue === null || isRemoved(issue) || issue.assigneeId !== null) return null;
  if ((await store.getSharedTask(issue.id))?.askerId !== userId) return null;
  if (rank === 'exec') return issue;
  return (await officers?.forTelegram(userId, { fresh: true }))?.teamIds.has(issue.team.id) === true ? issue : null;
}

/**
 * Asked right before a write: the person still has access and the task is still theirs. `holds` judges the task as this
 * last read found it, so a write that rests on a value of it is not sent when that value changed.
 */
export function stillOwnTask(deps: OwnTaskDeps, userId: number, issueId: string, holds: (issue: LinearIssue) => boolean = () => true): Authorize {
  return async () => {
    const tier = await deps.access.provenTier(userId, { fresh: true });
    if (tier === null || tier.kind === 'none') return false;
    const found = await ownTask(deps, userId, issueId);
    return found !== null && holds(found.issue);
  };
}
