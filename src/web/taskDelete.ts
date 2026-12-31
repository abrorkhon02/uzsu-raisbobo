import { randomUUID } from 'node:crypto';
import { berlinDate, berlinDayStart, readableDate } from '../clock';
import { LinearError, type Authorize, type LinearIssue, type SubIssues } from '../linear/types';
import { logError } from '../logger';
import { assigneeLabel, isAssignedTo, isRemoved } from '../reminders/issues';
import { taskOwner } from '../reminders/ownTask';
import { UNDO_MS } from '../reminders/sharedTasks';
import type { ActionOutcome } from '../store/types';
import type { ChatOutcome } from './chat';
import { deletesTasks, REFUSED, type TaskCallDeps } from './taskCalls';

/** Most tasks one person deletes in a Berlin day; one taken back is not counted. */
const DELETES_PER_DAY = 10;

const said = (state: string, body: Record<string, unknown> = {}): ChatOutcome => ({ kind: 'ok', body: { state, ...body } });
/** The same whatever the parts are and however many. */
export const DELETE_PARTS_HIDDEN = 'This task has parts you cannot see, so it cannot be deleted here.';
const HIDDEN = said('hidden', { line: DELETE_PARTS_HIDDEN });
const GONE = said('gone');
const UNSURE = said('unsure');

/** A deletion that may be taken back. */
export interface HeldDeletion {
  kind: 'deleted';
  /** Names its audit row. */
  writeId: string;
  userId: number;
  issueId: string;
  /** The sub-tasks that were in the trash before, which Linear brings back with the task. */
  trashed: readonly string[];
  at: number;
  /** Whether the task went to the trash is not known yet, and the person has no undo of it. */
  unsure?: boolean;
  /** Set once Linear may have brought the task back without an answer that says so. */
  restoring?: boolean;
  /** Set once the line about the restore stands, so that a second press for a part adds no other. */
  lined?: boolean;
}

/** The deletions held for taking back: at most one of a task. */
interface Holds {
  /** The one this person made of the task; `over` when its minute has passed. */
  find(userId: number, issueId: string): { undo: string; held: HeldDeletion; over: boolean } | null;
  /** Holds one in the place of every older one of the same task, and names its undo. */
  keep(deleted: HeldDeletion): string;
  drop(undo: string): void;
}

/**
 * Deletes an own task into Linear's trash and takes it back. A line in Linear and an audit row stand before the delete,
 * so that no deletion is without its name and none is missing from the count of the day after a restart. The caller runs
 * the calls of one person one after another. The main task of a task for several people goes with its parts; it is
 * nobody's, so whoever asked for it deletes it, with the same right as an own task, while its team is
 * still open to them. A task goes, and comes back, only with parts that are all open to the person.
 */
export function taskDeletion(answer: Pick<TaskCallDeps['answer'], 'access' | 'store' | 'tasks' | 'clock' | 'logger' | 'taskChanged' | 'teamAccess'>, holds: Holds) {
  const { access, store, clock, logger, teamAccess } = answer;
  const { linear, people } = answer.tasks;

  /** The right to delete this task as it is now, past every cache. */
  const mayDeleteNow = async (userId: number, issueId: string): Promise<boolean> => {
    // Who leads is asked first and read last, so that a position that ended during the other lookups counts.
    const deletes = await deletesTasks(access, userId, 'exec', { fresh: true });
    const tier = await access.provenTier(userId, { fresh: true });
    return tier?.kind === 'exec' && deletes(issueId);
  };

  const isShared = async (issueId: string): Promise<boolean> => (await store.getSharedTask(issueId)) !== null;

  /** The person's own task, or the main task they asked for several people, one in the trash included; null for every other. */
  const ownOrRemoved = async (userId: number, id: string): Promise<{ issue: LinearIssue; name: string } | null> => {
    const owner = await taskOwner(answer, userId);
    if (owner === null) return null;
    const issue = await linear.getIssueOrRemoved(id);
    if (issue === null) return null;
    const askedFor = async (): Promise<boolean> => issue.assigneeId === null && (await store.getSharedTask(issue.id))?.askerId === userId && (await teamAccess.mayChange(userId, userId, { issueId: issue.id }));
    const theirs = isAssignedTo(issue, owner.assigneeEmail) || (await askedFor());
    return theirs ? { issue, name: owner.entry.name } : null;
  };

  /** What stands below this task now; null while some of it is not open to the person. */
  const partsBelow = (userId: number, issueId: string): Promise<SubIssues | null> => teamAccess.partsBelow(userId, userId, issueId);

  /** Whether this task, or the one part of it that is written on its own, may go or come back now: the task is still theirs, so is the right, and what is written is open to them with all below it. */
  const stillMayDelete = async (userId: number, issueId: string, partId = issueId): Promise<boolean> =>
    (await ownOrRemoved(userId, issueId)) !== null && (await mayDeleteNow(userId, partId)) && (await teamAccess.partsBelow(userId, userId, partId, { itself: partId !== issueId })) !== null;

  /** The parts of the main task of a task for several people, those in the trash included; none for any other task. */
  const partsOf = async (issueId: string): Promise<LinearIssue[]> => ((await isShared(issueId)) ? linear.listParts(issueId) : []);

  /** Whose parts a delete takes along, a name for each part; null for any other task. */
  const partNames = async (issueId: string): Promise<string[] | null> =>
    (await isShared(issueId)) ? (await linear.listParts(issueId)).filter((part) => part.trashed !== true).map((part) => assigneeLabel(part, people)) : null;

  /** Writes each part on its own, so that one that fails holds up no other. Returns the names of those that failed. */
  const eachPart = async (parts: readonly LinearIssue[], write: (partId: string) => Promise<void>): Promise<string[]> => {
    const failed: string[] = [];
    for (const part of parts) {
      try {
        await write(part.id);
      } catch (error) {
        logError(logger, error, 'task_part_failed');
        failed.push(assigneeLabel(part, people));
      }
    }
    return failed;
  };

  /** Moves to the trash what Linear did not take there with the main task. */
  const deleteParts = async (userId: number, issueId: string): Promise<{ tried: number; failed: string[] }> => {
    const left = (await partsOf(issueId)).filter((part) => part.trashed !== true);
    return { tried: left.length, failed: await eachPart(left, (id) => linear.deleteIssue(id, () => stillMayDelete(userId, issueId, id))) };
  };

  /** Brings back what did not come back with the main task; a part that was in the trash before the delete stays there. */
  const restoreParts = async (userId: number, issueId: string, before: readonly string[]): Promise<string[]> => {
    const left = (await partsOf(issueId)).filter((part) => part.trashed === true && !before.includes(part.id));
    return eachPart(left, (id) => linear.restoreIssue(id, () => stillMayDelete(userId, issueId, id)));
  };

  /** The answer of a delete, naming the parts that did not go. */
  const withParts = (failed: readonly string[], undo: { undo?: string; left?: number }): ChatOutcome => (failed.length === 0 ? said('ok', undo) : said('parts', { failed, ...undo }));

  /** What the question before a delete says of a main task that is not the person's own, the refusal alone while a part of it is not open to them; null for every other task. */
  const question = async (userId: number, id: string): Promise<{ subTasks: number; parts: string[] } | { refusal: string } | null> => {
    const found = await ownOrRemoved(userId, id);
    // In the trash it is asked about only while a part did not go with it.
    if (found === null || (isRemoved(found.issue) && found.issue.trashed !== true)) return null;
    if (!(await isShared(found.issue.id))) return null;
    const below = await partsBelow(userId, found.issue.id);
    if (below === null) return { refusal: DELETE_PARTS_HIDDEN };
    const parts = await partNames(found.issue.id);
    if (parts === null || (found.issue.trashed === true && parts.length === 0)) return null;
    return { subTasks: below.count, parts };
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

  /** Deletes the task when it has exactly `subTasks` sub-tasks. */
  const remove = async (userId: number, id: string, subTasks: number): Promise<ChatOutcome> => {
    let found: Awaited<ReturnType<typeof ownOrRemoved>>;
    try {
      found = await ownOrRemoved(userId, id);
    } catch (error) {
      if (holds.find(userId, id)?.held.unsure !== true) throw error;
      return UNSURE;
    }
    if (found === null) return REFUSED;
    const { issue, name } = found;
    const shown = await partsBelow(userId, issue.id);
    if (shown === null) return HIDDEN;
    const now = clock();
    const before = holds.find(userId, issue.id);
    if (issue.trashed === true) {
      const held = before === null || before.over ? null : before;
      if (held?.held.unsure === true) {
        held.held.unsure = false;
        await settle(userId, held.held.writeId, 'done');
      }
      // A part that did not go with its main task goes now, and only that.
      const { tried, failed } = await deleteParts(userId, issue.id);
      if (tried === 0 && held === null) return GONE;
      if (tried > 0) await answer.taskChanged?.(issue.id);
      // Its minute runs from the press that deleted it, so what is `left` of it goes along.
      return withParts(failed, held === null ? {} : { undo: held.undo, left: held.held.at + UNDO_MS - now.getTime() });
    }
    if (isRemoved(issue)) return REFUSED;
    if (before?.held.unsure === true) {
      holds.drop(before.undo);
      await settle(userId, before.held.writeId, 'failed');
    }

    if (shown.count !== subTasks) return said('subtasks', { count: shown.count });
    let { trashed } = shown;
    const today = berlinDate(now);
    if ((await store.countChanges({ telegramUserId: userId, since: berlinDayStart(today), kinds: ['delete_issue'], countRunning: false })) >= DELETES_PER_DAY) return said('limit');

    const writeId = randomUUID();
    await store.logAction({ at: now, telegramUserId: userId, kind: 'delete_issue', linearIdentifier: issue.identifier, outcome: 'unconfirmed', writeId });

    /** What the last question before a write found instead of what the person confirmed. */
    let instead = REFUSED;
    const stillSo: Authorize = async () => {
      instead = REFUSED;
      const fresh = await ownOrRemoved(userId, issue.id);
      if (fresh?.issue.trashed === true) instead = GONE;
      if (fresh === null || isRemoved(fresh.issue)) return false;
      if (!(await mayDeleteNow(userId, issue.id))) return false;
      // The last read before the send: what it finds is judged and counted at once.
      const below = await partsBelow(userId, issue.id);
      if (below?.count !== subTasks) {
        instead = below === null ? HIDDEN : said('subtasks', { count: below.count });
        return false;
      }
      ({ trashed } = below);
      return true;
    };
    const notDeleted = async (error: unknown, lineStands: boolean): Promise<ChatOutcome> => {
      await settle(userId, writeId, 'failed');
      if (lineStands) await addLine(issue.id, 'Not deleted');
      if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') return instead;
      logError(logger, error, 'task_delete_failed');
      return said('down');
    };
    const held = (at: Date): HeldDeletion => ({ kind: 'deleted', writeId, userId, issueId: issue.id, trashed, at: at.getTime() });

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
        holds.keep({ ...held(now), unsure: true });
        logError(logger, error, 'task_delete_unsure');
        return UNSURE;
      }
      if (after.trashed !== true) return notDeleted(error, true);
    }
    await settle(userId, writeId, 'done');
    logger.info({ event: 'task_deleted', subTasks }, 'task deleted');
    // Linear takes the parts along; should the read fail, they are looked at again by the next press.
    const { failed } = await deleteParts(userId, issue.id).catch((error: unknown) => {
      logError(logger, error, 'task_parts_unread');
      return { failed: [] };
    });
    const undo = holds.keep(held(clock()));
    await answer.taskChanged?.(issue.parentId ?? issue.id);
    return withParts(failed, { undo });
  };

  /** Whether this sub-task stands below that task now, on whatever level. */
  const standsBelow = async (partId: string, issueId: string): Promise<boolean> => {
    const seen = new Set<string>();
    for (let at: string | null = partId; at !== null && !seen.has(at); ) {
      seen.add(at);
      at = (await linear.getIssueOrRemoved(at))?.parentId ?? null;
      if (at === issueId) return true;
    }
    return false;
  };

  /** Puts back in the trash what was there before the deletion and still stands below the task. The task is back already, so a failure is only logged. */
  const trashAgain = async (userId: number, issueId: string, ids: readonly string[]): Promise<void> => {
    for (const id of ids) {
      try {
        await linear.deleteIssue(id, async () => (await standsBelow(id, issueId)) && (await stillMayDelete(userId, issueId, id)));
      } catch (error) {
        logError(logger, error, 'task_trash_again_failed');
      }
    }
  };

  /** Brings a deleted task back as it was. Rejects with the LinearError of a restore that failed. */
  const restore = async (userId: number, deleted: HeldDeletion): Promise<ChatOutcome> => {
    const { issueId, writeId } = deleted;
    const found = await ownOrRemoved(userId, issueId);
    if (found === null || (await partsBelow(userId, issueId)) === null || !(await mayDeleteNow(userId, issueId))) return REFUSED;
    if (found.issue.trashed === true) {
      try {
        await linear.restoreIssue(issueId, () => stillMayDelete(userId, issueId));
      } catch (error) {
        if (!(error instanceof LinearError) || !error.mayHaveWritten) throw error;
        const after = await readAgain(issueId);
        deleted.restoring = after === null;
        if (after === null) throw error;
        if (after.trashed === true) throw new LinearError(error.message, error.code);
      }
      deleted.restoring = true;
    }
    // A task somebody brought back in Linear stays as they left it.
    if (deleted.restoring === true) {
      const failed = await restoreParts(userId, issueId, deleted.trashed);
      await trashAgain(userId, issueId, deleted.trashed);
      if (deleted.lined !== true) await addLine(issueId, `Restored by ${found.name} through Rais`);
      deleted.lined = true;
      if (failed.length > 0) {
        await answer.taskChanged?.(issueId);
        return said('parts', { failed });
      }
    }
    await settle(userId, writeId, 'cancelled');
    await answer.taskChanged?.(found.issue.parentId ?? issueId);
    return said('ok');
  };

  // `ownOrRemoved`, `partsBelow` and `mayDeleteNow` are what the card of a delete asked for in the chat judges by too.
  return { remove, restore, question, partNames, ownOrRemoved, partsBelow, mayDeleteNow };
}
