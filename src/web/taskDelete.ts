import { randomUUID } from 'node:crypto';
import { berlinDate, berlinDayStart, readableDate } from '../clock';
import { LinearError, type Authorize, type LinearIssue } from '../linear/types';
import { logError } from '../logger';
import { isAssignedTo, isRemoved } from '../reminders/issues';
import { taskOwner } from '../reminders/ownTask';
import type { ActionOutcome } from '../store/types';
import type { ChatOutcome } from './chat';
import { deletesTasks, REFUSED, type TaskCallDeps } from './taskCalls';

/** Most tasks one person deletes in a Berlin day; one taken back is not counted. */
const DELETES_PER_DAY = 10;
/** How long a deletion whose end is not known still counts as this person's when the task is then found in the trash. */
const UNSURE_MS = 60_000;
const UNSURE_MAX = 500;

const said = (state: string, body: Record<string, unknown> = {}): ChatOutcome => ({ kind: 'ok', body: { state, ...body } });
const GONE = said('gone');
const UNSURE = said('unsure');

/** The task in Linear's trash and the id of its audit row, or what the person is told instead. */
type Removal = { issue: LinearIssue; writeId: string } | { outcome: ChatOutcome };

/**
 * Deletes an own task into Linear's trash and takes it back. A line in Linear and an audit row stand before the delete,
 * so that no deletion is without its name and none is missing from the count of the day after a restart. The caller runs
 * the calls of one person one after another.
 */
export function taskDeletion(answer: Pick<TaskCallDeps['answer'], 'access' | 'store' | 'tasks' | 'clock' | 'logger'>) {
  const { access, store, clock, logger } = answer;
  const { linear } = answer.tasks;
  /** Deletions whose end is not known, by person and task. */
  const unsure = new Map<string, { writeId: string; at: number }>();

  /** The right as it is now, past every cache. */
  const mayDeleteNow = async (userId: number): Promise<boolean> => {
    const tier = await access.provenTier(userId, { fresh: true });
    return tier !== null && tier.kind !== 'none' && deletesTasks(access, userId, tier.kind);
  };

  /** The person's own task, one in the trash included; null for every other. */
  const ownOrRemoved = async (userId: number, id: string): Promise<{ issue: LinearIssue; name: string } | null> => {
    const owner = await taskOwner(answer, userId);
    if (owner === null) return null;
    const issue = await linear.getIssueOrRemoved(id);
    return issue !== null && isAssignedTo(issue, owner.assigneeEmail) ? { issue, name: owner.entry.name } : null;
  };

  /** A row that cannot be settled stays `unconfirmed`, which counts. */
  const settle = async (telegramUserId: number, writeId: string, outcome: ActionOutcome): Promise<void> => {
    try {
      await store.settleAction({ telegramUserId, writeId, outcome });
    } catch (error) {
      logError(logger, error, 'action_log_failed');
    }
  };

  /** A line in Linear about what is already so; the answer does not depend on it. */
  const addLine = async (issueId: string, line: string): Promise<void> => {
    try {
      await linear.addComment(issueId, line, undefined, randomUUID());
    } catch (error) {
      logError(logger, error, 'task_line_failed');
    }
  };

  const readAgain = async (issueId: string): Promise<LinearIssue | null> => {
    try {
      return await linear.getIssueOrRemoved(issueId);
    } catch {
      return null;
    }
  };

  /** Deletes the task when it has exactly `subTasks` sub-tasks. `heldUndo` gives the undo of a deletion this person made just now. */
  const remove = async (userId: number, id: string, subTasks: number, heldUndo: (issueId: string) => string | undefined): Promise<Removal> => {
    let found: Awaited<ReturnType<typeof ownOrRemoved>>;
    try {
      found = await ownOrRemoved(userId, id);
    } catch (error) {
      if (!unsure.has(`${userId}:${id}`)) throw error;
      return { outcome: UNSURE };
    }
    if (found === null) return { outcome: REFUSED };
    const { issue, name } = found;
    const now = clock();
    const key = `${userId}:${issue.id}`;
    const open = unsure.get(key);
    unsure.delete(key);
    if (issue.trashed === true) {
      const undo = heldUndo(issue.id);
      if (undo !== undefined) return { outcome: said('ok', { undo }) };
      if (open === undefined || now.getTime() - open.at > UNSURE_MS) return { outcome: GONE };
      await settle(userId, open.writeId, 'done');
      return { issue, writeId: open.writeId };
    }
    if (isRemoved(issue)) return { outcome: REFUSED };
    if (open !== undefined) await settle(userId, open.writeId, 'failed');

    const count = await linear.countSubIssues(issue.id);
    if (count !== subTasks) return { outcome: said('subtasks', { count }) };
    const today = berlinDate(now);
    if ((await store.countChanges({ telegramUserId: userId, since: berlinDayStart(today), kinds: ['delete_issue'], countRunning: false })) >= DELETES_PER_DAY) return { outcome: said('limit') };

    const writeId = randomUUID();
    await store.logAction({ at: now, telegramUserId: userId, kind: 'delete_issue', linearIdentifier: issue.identifier, outcome: 'unconfirmed', writeId });

    /** What the last question before a write found instead of what the person confirmed. */
    let instead = REFUSED;
    const stillSo: Authorize = async () => {
      instead = REFUSED;
      const fresh = await ownOrRemoved(userId, issue.id);
      if (fresh?.issue.trashed === true) instead = GONE;
      if (fresh === null || isRemoved(fresh.issue)) return false;
      const below = await linear.countSubIssues(issue.id);
      if (below !== subTasks) {
        instead = said('subtasks', { count: below });
        return false;
      }
      return mayDeleteNow(userId);
    };
    const notDeleted = async (error: unknown, lineStands: boolean): Promise<Removal> => {
      await settle(userId, writeId, 'failed');
      if (lineStands) await addLine(issue.id, 'Not deleted');
      if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') return { outcome: instead };
      logError(logger, error, 'task_delete_failed');
      return { outcome: said('down') };
    };

    try {
      await linear.addComment(issue.id, `Deleted by ${name} through Rais, ${readableDate(today)}`, stillSo, randomUUID());
    } catch (error) {
      return notDeleted(error, error instanceof LinearError && error.mayHaveWritten);
    }
    try {
      await linear.deleteIssue(issue.id, stillSo);
    } catch (error) {
      if (!(error instanceof LinearError) || !error.mayHaveWritten) return notDeleted(error, true);
      const after = await readAgain(issue.id);
      if (after === null) {
        if (unsure.size >= UNSURE_MAX) unsure.delete(unsure.keys().next().value!);
        unsure.set(key, { writeId, at: now.getTime() });
        logError(logger, error, 'task_delete_unsure');
        return { outcome: UNSURE };
      }
      if (after.trashed !== true) return notDeleted(error, true);
    }
    await settle(userId, writeId, 'done');
    logger.info({ event: 'task_deleted', subTasks }, 'task deleted');
    return { issue, writeId };
  };

  /** Brings a deleted task back as it was. Rejects with the LinearError of a restore that failed. */
  const restore = async (userId: number, { issueId, writeId }: { issueId: string; writeId: string }): Promise<ChatOutcome> => {
    const found = await ownOrRemoved(userId, issueId);
    if (found === null || !(await mayDeleteNow(userId))) return REFUSED;
    if (found.issue.trashed === true) {
      try {
        await linear.restoreIssue(issueId, async () => (await ownOrRemoved(userId, issueId)) !== null && (await mayDeleteNow(userId)));
      } catch (error) {
        if (!(error instanceof LinearError) || !error.mayHaveWritten) throw error;
        const after = await readAgain(issueId);
        if (after === null) throw error;
        if (after.trashed === true) throw new LinearError(error.message, error.code);
      }
      await addLine(issueId, `Restored by ${found.name} through Rais`);
    }
    await settle(userId, writeId, 'cancelled');
    return said('ok');
  };

  return { remove, restore };
}
