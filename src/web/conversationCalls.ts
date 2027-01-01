import type { AnswerTurnDeps } from '../bot/answerTurn';
import { chosenTitle } from '../conversationTitle';
import { UNDO_MS } from '../memory/constants';
import { newDecision } from '../pages/pageAccess';
import { taskOwner } from '../reminders/ownTask';
import type { Conversation } from '../store/types';
import type { ChatOutcome } from './chat';
import { isMessageId, LIST_MAX, parseConversation, type Conversations } from './conversations';

export interface ConversationCallDeps {
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'memory' | 'notionView' | 'logger' | 'tasks' | 'questionDesk' | 'teamAccess'>;
  conversations: Conversations;
  now: () => Date;
  /** Whether feedback is on, for the menu of the page. */
  feedback: boolean;
  /** Whether one of these texts holds the access key of a case. */
  holdsKey: (texts: readonly string[]) => Promise<boolean>;
  /** Told the ids of messages just removed, so nothing still held in memory shows them. */
  removed: (userId: number, messageIds: readonly number[]) => void;
  /** The send that started each conversation of this person not long ago, and whether its turn still runs, by conversation. */
  startedBy: (userId: number) => ReadonlyMap<string, { clientId: string; running: boolean }>;
}

export type ConversationAction = 'conversations' | 'rename' | 'delete' | 'restore' | 'remove';

/** How long a list of conversations waits for Linear before it goes without the My tasks row. */
const TASKS_WAIT_MS = 1500;
/** The most people kept as found in Linear; the oldest goes first. */
const FOUND_MAX = 1000;

/** What names a conversation to its page; on a thread also the answer it started from and where that is. */
export function conversationName(row: Conversation): Record<string, unknown> {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    ...(row.parentConversationId === null ? {} : { parent: row.parentConversationId }),
    ...(row.originPageId === null ? {} : { pageId: row.originPageId }),
    ...(row.originMessageId === null ? {} : { messageId: row.originMessageId }),
  };
}

/**
 * The calls that keep a person's conversations: the list, a new title, delete and its undo, and the removal of one
 * message. Each acts on the signed-in person's own rows only and answers every other id with the one refusal. None
 * waits for a running turn (see the locks in the store): the turn finds its conversation or its question gone and
 * stores nothing.
 */
export function conversationCalls({ answer, conversations, now, feedback, holdsKey, removed, startedBy }: ConversationCallDeps): Record<ConversationAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { store, access } = answer;
  const found = new Set<number>();

  /**
   * Whether the list carries the My tasks flag: for whoever has tasks of their own in Linear, and for whoever has no
   * linked account, who finds there how to be linked. The users of Linear are cached, but reading them anew can take long:
   * who was found last time is told at once and checked behind the answer, anybody else waits only shortly. The flag
   * only shows a row; the `tasks` call makes its own check.
   */
  const hasTasks = (userId: number): Promise<boolean> => {
    const { teamAccess } = answer;
    // The same rule as `board_teams` answers `nolink` by.
    const unlinked = async (): Promise<boolean> => (await teamAccess.teamsOf(userId)) !== null && !(await teamAccess.hasAccount(userId));
    const checked = taskOwner({ store, tasks: answer.tasks }, userId).then(async (owner) => owner !== null || (await unlinked())).then(
      (shown) => {
        found.delete(userId);
        if (!shown) return false;
        found.add(userId);
        if (found.size > FOUND_MAX) found.delete(found.values().next().value as number);
        return true;
      },
      (error: unknown) => {
        answer.logger.warn({ event: 'tasks_check_failed', err: { name: (error as Error).name } }, 'tasks check failed');
        return found.has(userId);
      },
    );
    if (found.has(userId)) return Promise.resolve(true);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(resolve, TASKS_WAIT_MS, false);
    });
    return Promise.race([checked, late]).finally(() => clearTimeout(timer));
  };

  /** The separate conversation a call names, whatever became of the answer it started from, for a person with a tier. */
  const named = async (userId: number, body: Record<string, unknown>): Promise<string | ChatOutcome> => {
    const tier = await access.provenTier(userId, { fresh: true });
    if (tier === null) return { kind: 'busy' };
    if (tier.kind === 'none') return { kind: 'refused' };
    return (await conversations.find(userId, body.conversation))?.id ?? { kind: 'refused' };
  };

  return {
    // The tier may come from the cache, as for the checks of an open chat: a list asks Telegram nothing of its own.
    async conversations(userId) {
      const tier = await access.provenTier(userId);
      if (tier === null) return { kind: 'busy' };
      if (tier.kind === 'none') return { kind: 'refused' };
      const rows = await store.listConversations(userId, LIST_MAX);
      const starts = startedBy(userId);
      // Whether the menu has its Notion pages row: the register alone says it, Notion is not asked. A failed check leaves the row out.
      const pages = await answer.notionView?.reads(userId).catch((error: unknown) => {
        answer.logger.warn({ event: 'pages_check_failed', err: { name: (error as Error).name } }, 'pages check failed');
        return false;
      });
      const tasks = await hasTasks(userId);
      // The Questions row: for everybody who may ask or be asked, and for anybody else who has a question.
      const holds = answer.questionDesk !== undefined && (tier.kind !== 'member' || (await store.questions.countAsked(userId, new Date(0))) > 0);
      // The open questions to this person, for the number on the row. A read that fails leaves a row that stands anyway
      // without its number; where the row hangs on that read, the list fails as a whole and is asked again.
      const open =
        answer.questionDesk === undefined
          ? null
          : await store.questions.listOpenFor(userId).catch((error: unknown) => {
              if (!holds) throw error;
              answer.logger.warn({ event: 'questions_check_failed', err: { name: (error as Error).name } }, 'questions check failed');
              return null;
            });
      const questions = holds || (open?.length ?? 0) > 0;
      // Only what waits for this person's answer counts.
      const toAnswer = open?.filter((view) => view.people[0]?.answeredAt == null).length;
      const threads = rows.filter((row) => row.kind === 'thread').map((row) => row.id);
      const messages = threads.length === 0 ? new Map<string, number>() : await store.countConversationMessages(userId, threads);
      return {
        kind: 'ok',
        count: rows.length,
        body: {
          ...(feedback ? { feedback } : {}),
          ...(pages ? { pages } : {}),
          ...(tasks ? { tasks } : {}),
          ...(questions ? { questions, ...(toAnswer === undefined ? {} : { toAnswer }) } : {}),
          conversations: rows.map((row) => ({
            ...conversationName(row),
            at: row.lastMessageAt.toISOString(),
            // Nothing is answered yet while the question that started it runs.
            unread: starts.get(row.id)?.running !== true && (row.seenAt === null || row.seenAt < row.lastMessageAt),
            ...(row.kind === 'thread' ? { messages: messages.get(row.id) ?? 0 } : {}),
            ...(starts.has(row.id) ? { startedBy: starts.get(row.id)?.clientId } : {}),
          })),
        },
      };
    },

    async rename(userId, body) {
      const title = chosenTitle(body.title);
      if (title === null) return { kind: 'bad_request' };
      const id = await named(userId, body);
      if (typeof id !== 'string') return id;
      if (await holdsKey([title])) return { kind: 'refused' };
      return (await store.renameConversation(userId, id, title)) ? { kind: 'ok', body: { conversation: id, title } } : { kind: 'refused' };
    },

    async delete(userId, body) {
      const id = await named(userId, body);
      if (typeof id !== 'string') return id;
      return (await store.deleteConversation(userId, id, now())) ? { kind: 'ok', body: { state: 'deleted' } } : { kind: 'refused' };
    },

    async restore(userId, body) {
      const tier = await access.provenTier(userId, { fresh: true });
      if (tier === null) return { kind: 'busy' };
      const id = parseConversation(body.conversation);
      if (tier.kind === 'none' || typeof id !== 'string') return { kind: 'refused' };
      return (await store.restoreConversation(userId, id, new Date(now().getTime() - UNDO_MS))) ? { kind: 'ok', body: { state: 'restored' } } : { kind: 'refused' };
    },

    async remove(userId, body) {
      const { message } = body;
      if (!isMessageId(message)) return { kind: 'bad_request' };
      const decision = newDecision(answer);
      const tier = await decision.access.provenTier(userId, { fresh: true });
      if (tier === null) return { kind: 'busy' };
      if (tier.kind === 'none') return { kind: 'refused' };
      const target = await conversations.open(userId, body.conversation, decision);
      if ('kind' in target) return target;
      const own = (await conversations.ownQuestion(userId, target.id, message)) !== null;
      if (!own && (await conversations.shownAnswer(userId, target.id, tier.kind, message)) === null) return { kind: 'refused' };
      const ids = await store.removeChatMessage(userId, target.id, message, now());
      if (ids === null) return { kind: 'refused' };
      removed(userId, ids);
      return { kind: 'ok', count: ids.length, body: { removed: ids } };
    },
  };
}
