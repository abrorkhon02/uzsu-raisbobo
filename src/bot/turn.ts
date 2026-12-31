import type { Placement } from '../services/actions';
import { logError } from '../logger';
import type { StatusAudience, StatusReply } from '../statusRound';
import type { AnswerRank } from '../store/types';
import type { TurnFacts } from '../tools/runner';
import { joinOrigins, type BoundTo } from '../pages/pageAccess';
import type { DeliveryPlacement, DeliveryResult, OriginAudience, PrivateAudience } from './answerDelivery';
import type { SummaryFollowUp } from './answerTurn';
import type { Candidate } from './attachments';
import type { ChatTurnFiles } from './chatFiles';
import type { BotContext } from './context';
import { keepAnswer, type KeepDeps, type KeepRow } from './keepAnswer';
import type { Exchange, MessageHandlerOptions, VoiceItem } from './messages';

// One Telegram turn, and what every sender of its replies shares: whom a reply is for, where it goes and how what went
// out is kept.

/** One addressed message and where its answer goes. */
export interface Turn {
  ctx: BotContext;
  options: MessageHandlerOptions;
  placement: Placement;
  key: string;
  text: string;
  /** The web addresses the asker linked in their own messages of the turn; the answer may show them clickable. */
  askerLinks: ReadonlySet<string>;
  isPrivate: boolean;
  chat: { id: number; type: string };
  /** Who asked and in which tier: the key space the answer is stored under. */
  asker: { id: number; tier: 'exec' | 'member'; rank: AnswerRank };
  replyContext: string | null;
  /** What a page of the answer stores as its question in place of the turn's text, which holds the words of a sent file. */
  pageQuestion?: string;
  /** The asker only named the bot under somebody else's message or a forward. */
  tagged?: boolean;
  facts: TurnFacts;
  /** The turn's question, answers and cards being stored; the turn ends only when they are done, so the next turn's window holds them. */
  stored: Promise<void>[];
  /** The files the question carries or replies to, before they are downloaded; one for a single message, several for an album. */
  candidates: Candidate[];
  /** The files the turn may open besides; undefined in a group. */
  files: ChatTurnFiles | undefined;
  /** The recordings the question carries or replies to, before they are downloaded. */
  voices: VoiceItem[];
  /** The files and recordings left out because one request takes BURST_MAX_FILES. */
  filesNotRead: number;
  /** The forwarded texts of the burst, labelled as data. */
  forwarded: string[];
  /** The burst began while an earlier turn of this person was running. */
  followUp: boolean;
  /** The answered exchanges of the conversations, shared by all turns. */
  exchanges: Map<string, Exchange>;
  /** The question and answer of the turn this follow-up is compared with; set when the turn runs. */
  prior?: Exchange | undefined;
  /** The summary page the question follows, checked for the asker; the answer is then kept as a summary of the same chats. */
  followed?: SummaryFollowUp | undefined;
  /** What the turn's model answer showed, part by part. */
  answered: string[];
  /** The status ask reply context of the turn, read when the turn is answered; null when it does not reply to an ask. */
  statusReply: (audience: () => Promise<StatusAudience>) => Promise<StatusReply>;
}

/** What is kept of the turn's answers: pages go to the store, rows to the chat memory. */
export function keepDeps(turn: Turn): KeepDeps {
  const { options } = turn;
  return { store: options.store, memory: options.memory, logger: options.logger, clock: options.clock };
}

/** The exchange the turn's answer rows belong to. */
export function keepRow(turn: Turn): KeepRow {
  const { placement, asker, facts } = turn;
  return { chatId: placement.chatId, conversationId: null, threadId: placement.threadId ?? null, chatTitle: facts.chatTitle, replyTo: facts.messageId, askerId: asker.id };
}

/**
 * Stores a sent answer's row beside the reply, so a slow database never holds the next part; the turn waits for it
 * before it ends. Never throws.
 */
export function storeRow(turn: Turn, work: Promise<unknown>): void {
  turn.stored.push(work.then(() => undefined).catch((error: unknown) => logError(turn.options.logger, error, 'memory_record_failed')));
}

/** Who a turn's replies are for: the asker in their private chat, or the group the turn came from, at the rank the turn was admitted under. */
export function audienceOf(turn: Turn): PrivateAudience | OriginAudience {
  const { asker, chat } = turn;
  return turn.isPrivate ? { kind: 'private', userId: asker.id, rank: asker.rank } : { kind: 'origin', askerId: asker.id, chatId: chat.id, rank: asker.rank };
}

/** What the turn's answer is bound to: the chats whose files the turn holds, and those of the answer it quotes. */
export const boundTo = (turn: Turn): BoundTo => joinOrigins({ sourceChatIds: turn.files?.sourceChats() }, turn.facts.quoted);

/** `boundTo` as the delivery judges it before every message. */
export function sourced(turn: Turn): Pick<PrivateAudience, 'sourceChats' | 'originChatId'> {
  const { sourceChatIds, originChatId } = boundTo(turn);
  return { ...(sourceChatIds === undefined ? {} : { sourceChats: sourceChatIds }), ...(originChatId === undefined ? {} : { originChatId }) };
}

export function placementOf(turn: Turn): DeliveryPlacement {
  const { threadId, replyTo } = turn.placement;
  return { ...(threadId === undefined ? {} : { threadId }), ...(replyTo === undefined ? {} : { replyTo }) };
}

/** A send Telegram failed is rethrown after what did go out is recorded, as a thrown send always was. */
export function rethrow(result: DeliveryResult): void {
  if (result.error === undefined) return;
  throw result.error instanceof Error ? result.error : new Error('telegram send failed');
}

/** Sends a reply in parts, each through the delivery authority; null sends nothing. A canned line is sent with `record` false and is not stored. */
export function sender(turn: Turn, record = true): (reply: string | null) => Promise<void> {
  return async (reply) => {
    if (reply === null) return;
    const kept = await keepAnswer(keepDeps(turn), { tier: turn.asker.tier, rank: turn.asker.rank, page: null, row: record ? keepRow(turn) : null });
    const result = await turn.options.delivery.deliver({ audience: audienceOf(turn), payload: { kind: 'text', text: reply }, placement: placementOf(turn) });
    for (const { messageId, text } of result.acknowledged) {
      if (!turn.isPrivate) turn.options.answers?.add(turn.placement.chatId, messageId);
      storeRow(turn, kept.record(messageId, text, { page: false, sources: false }));
    }
    rethrow(result);
  };
}
