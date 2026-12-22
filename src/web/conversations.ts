import { createHash } from 'node:crypto';
import { TIER_RANK, type LookupLog, type Tier } from '../access';
import { openFollowUp, type AnswerTurnDeps, type ConversationStart, type FollowUpContext, type Shut } from '../bot/answerTurn';
import { conversationTitle, titleOfStored } from '../conversationTitle';
import { MEMORY_MS } from '../memory/constants';
import { isPageId } from '../pages/answerPages';
import { inOriginGroup, newDecision, type Decision } from '../pages/pageAccess';
import type { AnswerRank, ChatContextRow, ChatMessageRecord, Conversation, ConversationId } from '../store/types';

/** The most conversations one list holds. */
export const LIST_MAX = 200;

/** Message ids are stored as 32-bit integers; the visibility read looks one id past the answer. */
const MIN_MESSAGE_ID = -2147483648;
const MAX_MESSAGE_ID = 2147483646;
/** One spelling per conversation, as the database gives it: a second one would be a second lock and replay key. */
const CONVERSATION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export const isMessageId = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= MIN_MESSAGE_ID && value <= MAX_MESSAGE_ID;

/** Whether someone holding `now` may see again an answer given at `rank`. */
export const holds = (now: Tier['kind'], rank: AnswerRank): boolean => TIER_RANK[now] >= TIER_RANK[rank];

/** The conversation a request names: the main chat when it names none, undefined for anything but a UUID as stored. */
export function parseConversation(value: unknown): ConversationId | undefined {
  if (value === undefined) return null;
  return typeof value === 'string' && CONVERSATION_ID.test(value) ? value : undefined;
}

/** Why a conversation does not open: not the person's own, the answer its thread started from no longer opens, or a lookup that failed. */
export type Closed = { kind: 'refused' } | { kind: 'removed' } | { kind: 'busy' };

/** The main chat (`id` null, no `row`) or a separate conversation of the person. */
export interface NamedConversation {
  id: ConversationId;
  row?: Conversation;
}

/** A conversation the person may read and write now. */
export interface OpenConversation extends NamedConversation {
  /** On a thread: the answer it started from, which every question of it carries. */
  origin?: FollowUpContext;
}

/** A conversation to start with a question; its title comes from that question unless `title` is set. */
export interface NewConversationTarget {
  id: string;
  start: Omit<ConversationStart, 'title'>;
  origin?: FollowUpContext;
  /** On a thread: the question its answer replied to, shortened; unset when there is none, and under a summary page. */
  title?: string;
  /** The thread of this page the person has already: the question goes into it, under the title it has. */
  joined?: true;
}

/** One of the bot's own answers as its person's history shows it. */
interface ShownAnswer {
  record: ChatMessageRecord;
  row: ChatContextRow;
  answerTier: 'exec' | 'member';
  /** Its access rank; a row stored before ranks counts as officer, or exec when it was stored as an exec answer. */
  rank: AnswerRank;
}

/**
 * Which conversation a web chat request reaches, checked against the signed-in person at every call. A thread may stand
 * under others: every level of one check is judged on the lookups of one decision, the caller's when it passes its own.
 */
export class Conversations {
  constructor(
    private readonly answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'memory'>,
    private readonly now: () => Date,
  ) {}

  /** The conversation a request names, when it is the main chat or stands and is this person's own; null for every other value alike. */
  async find(userId: number, value: unknown): Promise<NamedConversation | null> {
    const id = parseConversation(value);
    if (id === undefined) return null;
    if (id === null) return { id };
    const row = await this.answer.store.getConversation(userId, id);
    return row === null ? null : { id: row.id, row };
  }

  /**
   * `find`, and for a thread also the answer it started from, under that answer's own access rule read fresh: a thread
   * whose answer is proven gone or closed is `removed` to its person, and `busy` while a lookup of it fails.
   */
  async open(userId: number, value: unknown, decision = this.decide()): Promise<OpenConversation | Closed> {
    const named = await this.find(userId, value);
    if (named === null) return { kind: 'refused' };
    if (named.row?.kind !== 'thread') return named;
    const origin = await this.origin(userId, named.row, decision);
    if (typeof origin === 'object') return { ...named, origin };
    if (origin === 'unknown') return { kind: 'busy' };
    const tier = await decision.access.provenTier(userId, { fresh: true });
    return { kind: tier === null ? 'busy' : tier.kind === 'none' ? 'refused' : 'removed' };
  }

  /**
   * The conversation a first question starts: a chat, or a thread from an answer named by its page, its message or both.
   * A page must open for the person now, whoever asked for it; an answer named by its message must be their own. The id follows from the person, the client id and what is started,
   * so a send repeated at any time comes back to the conversation it started. A person has one thread per page: after all
   * of these checks a first question for a page that has one goes into it. Two first questions under way at once can
   * still start two.
   */
  async begin(userId: number, clientId: string, body: Record<string, unknown>, decision = this.decide()): Promise<NewConversationTarget | Closed | { kind: 'bad_request' }> {
    const { new: kind, conversation, pageId, messageId } = body;
    const idOf = (...origin: unknown[]): string => conversationIdOf([userId, clientId, kind, ...origin]);
    if (kind === 'chat') {
      if (conversation !== undefined || pageId !== undefined || messageId !== undefined) return { kind: 'bad_request' };
      return { id: idOf(), start: { kind, originPageId: null, originMessageId: null, parentConversationId: null } };
    }
    if (kind !== 'thread' || (pageId === undefined && messageId === undefined)) return { kind: 'bad_request' };
    if (pageId !== undefined && (typeof pageId !== 'string' || !isPageId(pageId))) return { kind: 'bad_request' };
    if (messageId !== undefined && !isMessageId(messageId)) return { kind: 'bad_request' };
    const parent = await this.open(userId, conversation, decision);
    if ('kind' in parent) return parent;
    let originPageId = pageId ?? null;
    let replyTo: number | undefined;
    if (messageId !== undefined) {
      const shown = await this.ownAnswer(userId, parent.id, messageId, decision);
      if (shown === 'unknown') return { kind: 'busy' };
      if (shown === 'closed' || (pageId !== undefined && shown.row.pageId !== pageId)) return { kind: 'refused' };
      originPageId = shown.row.pageId ?? null;
      replyTo = shown.record.answerReplyTo;
    }
    const start = { kind, originPageId, originMessageId: messageId ?? null, parentConversationId: parent.id } as const;
    const origin = await this.origin(userId, start, decision);
    if (typeof origin === 'string') return { kind: origin === 'unknown' ? 'busy' : 'refused' };
    // Checked again as the thread is stored; here a refusal comes before a request slot and the model call.
    if (originPageId !== null && !(await this.answer.store.answerPageIn(userId, originPageId, parent.id))) return { kind: 'refused' };
    // The title stays in the list when the answer closes, so only the person's own question may name the thread.
    let title: string | undefined;
    if (originPageId !== null) title = origin.kind === 'summary' || origin.ownQuestion !== true || origin.question === undefined ? undefined : conversationTitle(origin.question);
    else if (replyTo !== undefined) {
      const asked = await this.ownQuestion(userId, parent.id, replyTo);
      title = asked === null ? undefined : titleOfStored(asked.text);
    }
    const id = idOf(pageId ?? null, messageId ?? null, parent.id);
    const standing = originPageId === null ? undefined : await this.threadOfPage(userId, originPageId, id);
    if (standing !== undefined) return { id: standing.id, start, origin, title: standing.title, joined: true };
    return { id, start, origin, ...(title === undefined ? {} : { title }) };
  }

  /**
   * The person's thread of this page for a send whose own id is `ownId` to join. None when that id stands or is deleted:
   * the send is then a repeat of the one that started it.
   */
  private async threadOfPage(userId: number, pageId: string, ownId: string): Promise<Conversation | undefined> {
    const { store } = this.answer;
    if ((await store.getConversation(userId, ownId)) !== null || (await store.conversationDeleted(userId, ownId))) return undefined;
    return (await store.listConversations(userId, LIST_MAX)).find((row) => row.kind === 'thread' && row.originPageId === pageId);
  }

  /**
   * One of the user's own Rais answers in a conversation as its history shows it to a holder of `kind`, never a card.
   * Null for anything else.
   */
  async shownAnswer(userId: number, conversationId: ConversationId, kind: Exclude<Tier['kind'], 'none'>, messageId: number): Promise<ShownAnswer | null> {
    const { store, memory } = this.answer;
    const record = await store.getChatMessage(userId, conversationId, messageId);
    if (record === null || record.threadId !== null || record.answerTier === undefined) return null;
    const [row] = await memory.dmHistory(userId, conversationId, kind, { date: record.date, messageId: messageId + 1 }, 1);
    if (row === undefined || row.messageId !== messageId || !row.bot || row.card) return null;
    return { record, row, answerTier: record.answerTier, rank: record.answerRank ?? (record.answerTier === 'exec' ? 'exec' : 'officer') };
  }

  /** One of the user's own messages in a conversation; null for anything else. */
  async ownQuestion(userId: number, conversationId: ConversationId, messageId: number): Promise<ChatMessageRecord | null> {
    const record = await this.answer.store.getChatMessage(userId, conversationId, messageId);
    return record !== null && record.threadId === null && record.answerTier === undefined && record.senderId === userId ? record : null;
  }

  private decide(): Decision {
    return newDecision(this.answer);
  }

  /**
   * `shownAnswer` for the tier the person holds on a fresh read, which must be the answer's own at least, while they are
   * in the group whose page the answer was drawn from.
   */
  private async ownAnswer(userId: number, conversationId: ConversationId, messageId: number, { access }: Decision): Promise<ShownAnswer | Shut> {
    const tier = await access.provenTier(userId, { fresh: true });
    if (tier === null) return 'unknown';
    if (tier.kind === 'none') return 'closed';
    const shown = await this.shownAnswer(userId, conversationId, tier.kind, messageId);
    if (shown === null || !holds(tier.kind, shown.rank)) return 'closed';
    const log: LookupLog = { failed: false };
    if (await inOriginGroup(access, userId, shown.record.answerOriginChatId, { log })) return shown;
    return log.failed ? 'unknown' : 'closed';
  }

  /**
   * The answer a thread started from, read through its own access rule. A page decides by itself, for
   * whoever may read it now: a group's reader too, not only the person who asked. A short answer has no page to carry the chats it was drawn from, so the conversation it is in must open too:
   * inside another thread it closes with that thread's answer.
   */
  private async origin(userId: number, thread: Pick<Conversation, 'originPageId' | 'originMessageId' | 'parentConversationId'>, decision = this.decide()): Promise<FollowUpContext | Shut> {
    const { originPageId, originMessageId, parentConversationId } = thread;
    if (originPageId !== null) return openFollowUp(this.answer, userId, originPageId, this.now, decision);
    if (originMessageId === null) return 'closed';
    const parent = await this.open(userId, parentConversationId ?? undefined, decision);
    if ('kind' in parent) return parent.kind === 'busy' ? 'unknown' : 'closed';
    const shown = await this.ownAnswer(userId, parent.id, originMessageId, decision);
    if (typeof shown === 'string') return shown;
    const { record, row, rank } = shown;
    const { origin } = parent;
    const originChatId = record.answerOriginChatId ?? origin?.originChatId;
    return {
      // Inside a thread the answer was drawn from what the thread's own answer was: a summary stays one.
      ...(origin?.kind === 'summary' ? { kind: origin.kind, sourceChatIds: origin.sourceChatIds } : origin?.sourceChatIds === undefined ? {} : { sourceChatIds: origin.sourceChatIds }),
      ...(originChatId === undefined ? {} : { originChatId }),
      markdown: row.text,
      ...(row.sources === undefined ? {} : { sources: row.sources }),
      requiredTier: rank,
      stillOpen: async () => typeof (await this.origin(userId, thread)) === 'object',
      // A message of the main chat goes by its own age, one of a conversation with the conversation.
      expired: () => (parent.id === null && this.now().getTime() - record.date.getTime() > MEMORY_MS) || origin?.expired() === true,
    };
  }
}

/** A UUID (version 8) made from what identifies a start. */
function conversationIdOf(parts: readonly unknown[]): string {
  const hex = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
