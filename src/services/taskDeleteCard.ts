import type { Access } from '../access';
import type { Clock } from '../clock';
import type { KeyedLock } from '../keyedLock';
import type { TeamAccess } from '../linear/teamAccess';
import { LinearError, type LinearClient, type LinearIssue } from '../linear/types';
import { emailId } from '../linear/workspaces';
import { logError, type Logger } from '../logger';
import { workspaceOf } from '../reminders/departments';
import { isAssignedTo, isRemoved, PERSON_ISSUE_LIMIT } from '../reminders/issues';
import { taskOwner, type TaskReads } from '../reminders/ownTask';
import { UNDO_MS } from '../reminders/sharedTasks';
import type { Store } from '../store/types';
import { singleLine, truncate } from '../text';
import type { DeleteTarget, DeletionOutcome } from '../tools/actions';
import type { ChatOutcome } from '../web/chat';
import { DELETE_PARTS_HIDDEN, taskDeletion, type HeldDeletion } from '../web/taskDelete';

// Deleting a task asked for by writing to Rais: which tasks the words mean, what the card holds, the press and the Undo.
// The deleting itself, with its right, daily limit, line in Linear and taking back, is the app's (`web/taskDelete`).

export const DELETE_PRIVATE_ONLY = '🗑 I delete tasks only in our private chat or in the app. Ask me there.';
export const DELETE_NOT_ALLOWED = 'You cannot delete this task, ask your executive.';
export const DELETE_NOT_OWN = 'Only your own tasks can be deleted here, ask your executive about this one.';
export const DELETE_UNLINKED = 'Not proposed: this person has no Linear account connected, so they have no task to delete. Nothing was proposed.';
export const DELETE_NOT_ASKED = 'Not proposed: a task is deleted only when the person asks in their own words. Nothing was proposed.';
export const DELETE_MEANT_CANCEL =
  'Not proposed: they said cancel, which in Linear is the state canceled (set_state), not deleting. Propose canceling the task, or ask whether they want it canceled or deleted for good. Nothing was proposed.';

/** Most tasks one title search reads of each kind. */
const SEARCH_LIMIT = PERSON_ISSUE_LIMIT;
const TITLE_MAX = 200;
/** A Linear key as a person or a lookup writes it, with or without the workspace before it. */
const KEY = /^(?:[A-Za-z0-9_]+:)?[A-Za-z0-9]+-\d+$/;

const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const plain = (text: string): string => wordsOf(text).join(' ');

export interface ChatDeletionDeps {
  access: Access;
  store: Store;
  tasks: TaskReads;
  clock: Clock;
  logger: Logger;
  taskChanged?: (issueId: string) => Promise<void>;
  /** What the person sees of Linear, and whether a main task they asked for is still theirs to change. */
  teamAccess: TeamAccess;
  /** Shared with the app, so that the deletions of one person run one after another wherever they were asked for. */
  lock: KeyedLock;
}

/** What the person asked to delete, and how: `said` are their own words, `answering` that Rais had asked them back. */
export interface DeleteAsked {
  tasks: readonly string[];
  said: string;
  answering: boolean;
}

/** The tasks of the card, or why there is none; `line` is the whole reply, else the words are for the model. */
export type DeleteDraft = { tasks: DeleteTarget[] } | { refused: string; reason: string; line?: true };

/** A card that ran and may still be taken back, as far as its message and its Undo need it. */
export interface DeletedCard {
  id: string;
  userId: number;
  chatId: number;
  messageId: number;
  targets: readonly DeleteTarget[];
  outcomes: DeletionOutcome[];
}

interface KeptCard extends DeletedCard {
  at: number;
  /** The held deletions left to take back, each with the task it is of. */
  undos: { id: string; at: number }[];
}

type Outcome = { state: string; failed?: string[]; undo?: string };

const outcomeOf = (result: ChatOutcome): Outcome => (result.kind === 'ok' ? (result.body as Outcome) : { state: 'refused' });

export function chatDeletion(deps: ChatDeletionDeps) {
  const { access, store, clock, logger, lock } = deps;
  const { linear } = deps.tasks;
  const holds = new Map<string, HeldDeletion>();
  const cards = new Map<string, KeptCard>();
  let kept = 0;

  const service = taskDeletion(deps, {
    find: (userId, issueId) => {
      for (const [undo, held] of holds) if (held.userId === userId && held.issueId === issueId) return { undo, held, over: clock().getTime() - held.at > UNDO_MS };
      return null;
    },
    keep: (deleted) => {
      for (const [id, held] of holds) if (held.issueId === deleted.issueId || clock().getTime() - held.at > UNDO_MS) holds.delete(id);
      const id = `${deleted.writeId}:${++kept}`;
      holds.set(id, deleted);
      return id;
    },
    drop: (undo) => void holds.delete(undo),
  });

  /** One at a time for a person, the app's deletions included. */
  const inTurn = <T>(userId: number, run: () => Promise<T>): Promise<T> => lock.run(`delete:${userId}`, run);

  /** The person's own tasks, and the main tasks they asked for several people, whose title holds all of these words. */
  const titled = async (seen: LinearClient, userId: number, email: string, words: string[]): Promise<LinearIssue[]> => {
    const [assigned, unowned] = await Promise.all([
      seen.listIssues({ assigneeId: emailId(email), words, openOnly: false, limit: SEARCH_LIMIT }),
      seen.listIssues({ unassigned: true, words, openOnly: false, limit: SEARCH_LIMIT }),
    ]);
    const asked = await Promise.all(unowned.map(async (issue) => ((await store.getSharedTask(issue.id))?.askerId === userId ? [issue] : [])));
    return [...assigned.filter((issue) => isAssignedTo(issue, email)), ...asked.flat()].filter((issue) => !isRemoved(issue) && words.every((word) => issue.title.toLowerCase().includes(word)));
  };

  /** Asks which one is meant, naming each. */
  const whichOne = async (issues: readonly LinearIssue[]): Promise<DeleteDraft> => {
    const repeated = (identifier: string): boolean => issues.filter((issue) => issue.identifier === identifier).length > 1;
    const listed = await Promise.all(
      issues.slice(0, 10).map(async (issue) => {
        const key = repeated(issue.identifier) ? `${workspaceOf(issue.id) ?? '?'}:${issue.identifier}` : issue.identifier;
        const whole = (await store.getSharedTask(issue.id)) === null ? '' : ', the whole task with everybody’s parts';
        return `${key} "${truncate(singleLine(issue.title), TITLE_MAX)}" (${issue.state.name}${whole})`;
      }),
    );
    return { reason: 'several', refused: `Not proposed: ${issues.length} of their tasks match. Ask which one they mean, naming each by its key: ${listed.join('; ')}. Never pick one yourself. Nothing was proposed.` };
  };

  const notFound = (ref: string): DeleteDraft => ({
    reason: 'not_found',
    refused: `Not proposed: no task of theirs matches "${truncate(singleLine(ref), TITLE_MAX)}". It may be deleted already, or be somebody else's. Say so in one line, or look for it with list_issues. Nothing was proposed.`,
  });

  /** Which tasks the call means and what the card says of them. Reads only; every right is read fresh. */
  const draft = async (userId: number, { tasks, said, answering }: DeleteAsked): Promise<DeleteDraft> => {
    // Asked before anything is looked up, so that somebody without the right learns nothing of any task.
    const leads = await access.leadership(userId, { fresh: true });
    if (!(['DE', 'UK'] as const).some(leads)) return { reason: 'not_allowed', refused: DELETE_NOT_ALLOWED, line: true };
    const owner = await taskOwner(deps, userId);
    if (owner === null) return { reason: 'unlinked', refused: DELETE_UNLINKED };

    const { linear: seen } = await deps.teamAccess.linearFor(userId, userId, { fresh: true });
    const found = new Map<string, LinearIssue>();
    /** Named by a key the person did not write themselves. */
    const picked: LinearIssue[] = [];
    for (const ref of tasks) {
      if (KEY.test(ref.trim())) {
        const issue = await seen.getIssue(ref.trim());
        if (issue === null) return notFound(ref);
        if ((await service.ownOrRemoved(userId, issue.id)) === null) return { reason: 'not_own', refused: DELETE_NOT_OWN, line: true };
        found.set(issue.id, issue);
        if (!said.toLowerCase().includes(issue.identifier.toLowerCase())) picked.push(issue);
        continue;
      }
      const words = wordsOf(ref);
      const matches = words.length === 0 ? [] : await titled(seen, userId, owner.assigneeEmail, words);
      const exact = matches.filter((issue) => plain(issue.title) === plain(ref));
      const hits = exact.length > 0 ? exact : matches;
      if (hits.length === 0) return notFound(ref);
      if (hits.length > 1) return whichOne(hits);
      found.set(hits[0]!.id, hits[0]!);
    }
    // A key the model chose must not stand for one of several tasks of the same name, unless the person was asked which.
    if (!answering) {
      for (const issue of picked) {
        const twins = (await titled(seen, userId, owner.assigneeEmail, wordsOf(issue.title))).filter((twin) => plain(twin.title) === plain(issue.title));
        if (twins.some((twin) => !found.has(twin.id))) return whichOne(twins);
      }
    }

    const targets: DeleteTarget[] = [];
    for (const issue of found.values()) {
      if (!(await service.mayDeleteNow(userId, issue.id))) return { reason: 'not_allowed', refused: DELETE_NOT_ALLOWED, line: true };
      if (!(await service.reachesParts(userId, issue.id))) return { reason: 'parts_hidden', refused: DELETE_PARTS_HIDDEN, line: true };
      const [{ count }, parts] = await Promise.all([linear.subIssues(issue.id), service.partNames(issue.id)]);
      targets.push({ issueId: issue.id, identifier: issue.identifier, title: truncate(singleLine(issue.title), TITLE_MAX), url: issue.url, subTasks: count, ...(parts === null ? {} : { parts }) });
    }
    return { tasks: targets };
  };

  /** Deletes one task of a card, only while it is as the card showed it. */
  const deleteOne = async (userId: number, { issueId, subTasks, parts }: DeleteTarget): Promise<Outcome> => {
    try {
      const found = await service.ownOrRemoved(userId, issueId);
      if (found === null) return { state: (await linear.getIssueOrRemoved(issueId)) === null ? 'gone' : 'changed' };
      if (!(await service.mayDeleteNow(userId, issueId))) return { state: 'refused' };
      if (!(await service.reachesParts(userId, issueId))) return { state: 'hidden' };
      // Somebody else's task is never taken along unnamed. In the trash already, the service says so.
      if (parts !== undefined && found.issue.trashed !== true) {
        const now = await service.partNames(issueId);
        if (JSON.stringify([...(now ?? [])].sort()) !== JSON.stringify([...parts].sort())) return { state: 'changed' };
      }
      return outcomeOf(await service.remove(userId, issueId, subTasks));
    } catch (error) {
      logError(logger, error, 'task_delete_failed');
      return { state: 'failed' };
    }
  };

  const STATES: Readonly<Record<string, DeletionOutcome['state']>> = { ok: 'done', parts: 'parts', gone: 'gone', subtasks: 'changed', changed: 'changed', limit: 'limit', down: 'failed', failed: 'failed', unsure: 'unsure', refused: 'refused', hidden: 'hidden' };

  /** The press on a card: its tasks one after another, each counted alone. Returns what became of each, in order. */
  const run = (card: Omit<DeletedCard, 'outcomes'>): Promise<DeletionOutcome[]> =>
    inTurn(card.userId, async () => {
      const outcomes: DeletionOutcome[] = [];
      const undos: KeptCard['undos'] = [];
      for (const [at, target] of card.targets.entries()) {
        const { state, failed, undo } = await deleteOne(card.userId, target);
        outcomes.push({ state: STATES[state] ?? 'failed', ...(failed === undefined ? {} : { failed }) });
        if (undo !== undefined) undos.push({ id: undo, at });
      }
      if (undos.length > 0) cards.set(card.id, { ...card, outcomes, undos, at: clock().getTime() });
      return outcomes;
    });

  const over = (card: KeptCard): boolean => clock().getTime() - card.at > UNDO_MS;

  const undoable = (cardId: string): boolean => {
    const card = cards.get(cardId);
    return card !== undefined && !over(card);
  };

  /**
   * Takes back what a card deleted, once, within its minute. Null when there is nothing to take back. What may be asked
   * again is held on, as the app holds it.
   */
  const restore = (userId: number, cardId: string): Promise<DeletedCard | null> =>
    inTurn(userId, async () => {
      const card = cards.get(cardId);
      if (card === undefined || card.userId !== userId || over(card)) return null;
      // Taken before the first read, so a second press finds nothing.
      cards.delete(cardId);
      const outcomes = [...card.outcomes];
      const left: KeptCard['undos'] = [];
      let again = false;
      for (const undo of card.undos) {
        const held = holds.get(undo.id);
        if (held === undefined) continue;
        // A try that fails takes nothing back from what an earlier one brought.
        const before = outcomes[undo.at]!;
        const unrestored: DeletionOutcome = before.state === 'restored_parts' ? before : { state: 'kept' };
        try {
          const { state, failed } = outcomeOf(await service.restore(userId, held));
          if (state === 'ok') {
            outcomes[undo.at] = { state: 'restored' };
            holds.delete(undo.id);
            logger.info({ event: 'task_change_undone', change: 'deleted' }, 'task change undone');
          } else if (state === 'parts') {
            outcomes[undo.at] = { state: 'restored_parts', ...(failed === undefined ? {} : { failed }) };
            held.at = clock().getTime();
            left.push(undo);
            again = true;
          } else outcomes[undo.at] = unrestored;
        } catch (error) {
          logError(logger, error, 'task_restore_failed');
          outcomes[undo.at] = unrestored;
          if (error instanceof LinearError && error.code !== 'ACCESS_LAPSED') left.push(undo);
        }
      }
      if (left.length > 0) cards.set(cardId, { ...card, outcomes, undos: left, at: again ? clock().getTime() : card.at });
      return { ...card, outcomes };
    });

  /** The cards whose minute has passed, each given once, so that its Undo button can be taken away. */
  const lapsed = (): DeletedCard[] => {
    const gone = [...cards.values()].filter(over);
    for (const card of gone) cards.delete(card.id);
    return gone;
  };

  return { draft, run, undoable, restore, lapsed };
}

export type ChatDeletion = ReturnType<typeof chatDeletion>;
