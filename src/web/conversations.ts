import { createHash } from 'node:crypto';
import { TIER_RANK, type Tier } from '../access';
import type { AnswerTurnDeps, ConversationStart, FollowUpContext } from '../bot/answerTurn';
import { MEMORY_MS } from '../memory/constants';
import { isPageId, pageExpired } from '../pages/answerPages';
import { openAnswerPage } from '../pages/pageAccess';
import type { AnswerRank, ChatContextRow, ChatMessageRecord, Conversation, ConversationId } from '../store/types';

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

/** A conversation to start with a question; its title comes from that question. */
export interface NewConversationTarget {
  id: string;
  start: Omit<ConversationStart, 'title'>;
  origin?: FollowUpContext;
}

/** Why an answer does not open: proven gone or closed to the person, or a lookup that failed. */
type Shut = 'closed' | 'unknown';

/** One of the bot's own answers as its person's history shows it. */
interface ShownAnswer {
  record: ChatMessageRecord;
  row: ChatContextRow;
  answerTier: 'exec' | 'member';
  /** Its access rank; a row stored before ranks counts as officer, or exec when it was stored as an exec answer. */
  rank: AnswerRank;
}

/** Which conversation a web chat request reaches, checked against the signed-in person at every call. */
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
  async open(userId: number, value: unknown): Promise<OpenConversation | Closed> {
    const named = await this.find(userId, value);
    if (named === null) return { kind: 'refused' };
    if (named.row?.kind !== 'thread') return named;
    const origin = await this.origin(userId, named.row);
    if (typeof origin === 'object') return { ...named, origin };
    if (origin === 'unknown') return { kind: 'busy' };
    const tier = await this.answer.access.provenTier(userId, { fresh: true });
    return { kind: tier === null ? 'busy' : tier.kind === 'none' ? 'refused' : 'removed' };
  }

  /**
   * The conversation a first question starts: a chat, or a thread from an answer named by its page, its message or both.
   * A page must open for the person now, whoever asked for it; an answer named by its message must be their own. The id follows from the person, the client id and what is started,
   * so a send repeated at any time comes back to the conversation it started.
   */
  async begin(userId: number, clientId: string, body: Record<string, unknown>): Promise<NewConversationTarget | Closed | { kind: 'bad_request' }> {
    const { new: kind, conversation, pageId, messageId } = body;
    const idOf = (...origin: unknown[]): string => conversationIdOf([userId, clientId, kind, ...origin]);
    if (kind === 'chat') {
      if (conversation !== undefined || pageId !== undefined || messageId !== undefined) return { kind: 'bad_request' };
      return { id: idOf(), start: { kind, originPageId: null, originMessageId: null, parentConversationId: null } };
    }
    if (kind !== 'thread' || (pageId === undefined && messageId === undefined)) return { kind: 'bad_request' };
    if (pageId !== undefined && (typeof pageId !== 'string' || !isPageId(pageId))) return { kind: 'bad_request' };
    if (messageId !== undefined && !isMessageId(messageId)) return { kind: 'bad_request' };
    const parent = await this.open(userId, conversation);
    if ('kind' in parent) return parent;
    let originPageId = pageId ?? null;
    if (messageId !== undefined) {
      const shown = await this.ownAnswer(userId, parent.id, messageId);
      if (shown === 'unknown') return { kind: 'busy' };
      if (shown === 'closed' || (pageId !== undefined && shown.row.pageId !== pageId)) return { kind: 'refused' };
      originPageId = shown.row.pageId ?? null;
    }
    const start = { kind, originPageId, originMessageId: messageId ?? null, parentConversationId: parent.id } as const;
    const origin = await this.origin(userId, start);
    if (typeof origin === 'string') return { kind: origin === 'unknown' ? 'busy' : 'refused' };
    return { id: idOf(pageId ?? null, messageId ?? null, parent.id), start, origin };
  }

  /** The page a follow-up names as its context, while it exists, has not expired and the user may open it; null otherwise. */
  async pageContext(userId: number, pageId: string): Promise<FollowUpContext | null> {
    const context = await this.pageOrigin(userId, pageId);
    return typeof context === 'string' ? null : context;
  }

  /** The page as the context of a question, or why it does not open for this person now. */
  private async pageOrigin(userId: number, pageId: string): Promise<FollowUpContext | Shut> {
    const { store, access, memory } = this.answer;
    const opening = await openAnswerPage(store, access, userId, pageId, this.now, memory);
    if (opening.kind !== 'open') return opening.kind === 'refused' && opening.unproven ? 'unknown' : 'closed';
    const { page } = opening;
    return {
      question: page.question,
      markdown: page.markdown,
      requiredTier: page.requiredTier,
      ...(page.sourceChatIds === undefined ? {} : { sourceChatIds: page.sourceChatIds }),
      stillOpen: async () => typeof (await this.pageOrigin(userId, pageId)) === 'object',
      expired: () => pageExpired(page, this.now()),
    };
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

  /** `shownAnswer` for the tier the person holds on a fresh read, which must be the answer's own at least. */
  private async ownAnswer(userId: number, conversationId: ConversationId, messageId: number): Promise<ShownAnswer | Shut> {
    const tier = await this.answer.access.provenTier(userId, { fresh: true });
    if (tier === null) return 'unknown';
    if (tier.kind === 'none') return 'closed';
    const shown = await this.shownAnswer(userId, conversationId, tier.kind, messageId);
    return shown !== null && holds(tier.kind, shown.rank) ? shown : 'closed';
  }

  /**
   * The answer a thread started from, read through its own access rule. A page decides by itself, for
   * whoever may read it now: a group's reader too, not only the person who asked. A short answer has no page to carry the chats it was drawn from, so the conversation it is in must open too:
   * inside another thread it closes with that thread's answer.
   */
  private async origin(userId: number, thread: Pick<Conversation, 'originPageId' | 'originMessageId' | 'parentConversationId'>): Promise<FollowUpContext | Shut> {
    const { originPageId, originMessageId, parentConversationId } = thread;
    if (originPageId !== null) return this.pageOrigin(userId, originPageId);
    if (originMessageId === null) return 'closed';
    const parent = await this.open(userId, parentConversationId ?? undefined);
    if ('kind' in parent) return parent.kind === 'busy' ? 'unknown' : 'closed';
    const shown = await this.ownAnswer(userId, parent.id, originMessageId);
    if (typeof shown === 'string') return shown;
    const { record, row, rank } = shown;
    const sourceChatIds = parent.origin?.sourceChatIds;
    return {
      markdown: row.text,
      requiredTier: rank,
      ...(sourceChatIds === undefined ? {} : { sourceChatIds }),
      stillOpen: async () => typeof (await this.origin(userId, thread)) === 'object',
      // A message of the main chat goes by its own age, one of a conversation with the conversation.
      expired: () => (parent.id === null && this.now().getTime() - record.date.getTime() > MEMORY_MS) || parent.origin?.expired() === true,
    };
  }
}

/** A UUID (version 8) made from what identifies a start. */
function conversationIdOf(parts: readonly unknown[]): string {
  const hex = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
