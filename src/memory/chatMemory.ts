import { createHash } from 'node:crypto';
import { TIER_RANK, type Access, type LookupLog, type Tier } from '../access';
import type { GroupKind } from '../accessRegister';
import { berlinDate, type Clock } from '../clock';
import { isReaction } from '../format/reactions';
import { tokenize } from '../knowledge/index';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { AnswerRank, ChatContextRow, ChatMessageRecord, ChatRowCursor, ConversationId, ConversationSummary, NewConversation, PurgedConversations, SavedFact, Store, StoredSource, SummaryClaim } from '../store/types';
import { STATUS_ASK_RETENTION_DAYS } from '../statusRoundRules';
import { truncate } from '../text';
import { BOT_LABEL, BOT_NAME, FILE_MARKER_PATTERN, HISTORY_MAX_ROWS, MEMORY_DAYS, MEMORY_MS, OLDER_MESSAGES, RECENT_MAX_CHARS, RECENT_MESSAGES, SUMMARY_CLAIM_MS, SUMMARY_STEP_CHARS, SUMMARY_STEP_ROWS, UNDO_MS, WINDOW_DAYS, WINDOW_MAX_CHARS, WINDOW_MS } from './constants';
import { cutHistory, isBefore, uncachedCut } from './history';
import { cardMark, contextLine, senderLabel, transcript, type ContextLine } from './lines';
import { higherRank, MemoryAccess, rankReaches, type AccessCheck, type MemoryAsker, type ReadScope } from './memoryAccess';
import type { PageReads } from '../pages/pageAccess';
import { summaryEvidence } from '../summaries/summaryAccess';
import { isSummaryLine } from '../summaries/summaryPage';

export { MEMORY_DAYS, MEMORY_MS, OLDER_MESSAGES, RECENT_MAX_CHARS, RECENT_MESSAGES, WINDOW_DAYS, WINDOW_MAX_CHARS, WINDOW_MS };

// Discussion memory: the chat messages RaisBobo keeps for MEMORY_DAYS days, who may
// recall which of them, who may make it forget one, and the daily purge.

/** The most messages one recall returns. */
export const RECALL_LIMIT = 20;
/** The longest text of one recalled message, in characters. */
export const RECALL_TEXT_MAX = 500;
const FILE_MARKER = new RegExp(FILE_MARKER_PATTERN);

/** Whether the file of a stored message can be opened: Telegram holds the message (a web chat message has a negative id) and it carries a marker. */
export const noteCarriesFile = (row: { messageId: number; text: string }): boolean => row.messageId > 0 && FILE_MARKER.test(row.text);
/** The most saved facts one knowledge search returns. */
export const SAVED_FACT_LIMIT = 5;
/** The most rows one context read fetches: both parts of the window. */
const CONTEXT_ROWS = RECENT_MESSAGES + OLDER_MESSAGES;
/** The most rows one ask_chat_history "recent" read fetches: the whole short-term window. */
const WINDOW_ROWS = 2000;
/** The most characters of chat text one ask_chat_history call hands the history model: about 100k tokens. */
export const DEEP_MAX_CHARS = 400_000;
/** The most rows one deep history read fetches. */
const DEEP_ROWS = 10_000;
export { BOT_LABEL, BOT_NAME };
export { contextLine, indentLaterLines, OWN_MARK, senderLabel, transcript, type ContextLine } from './lines';
/** Search terms beyond this many are ignored. */
const MAX_TERMS = 12;

/** One recalled message, newest first in a recall. */
export interface RecalledMessage {
  /** `<chatId>:<messageId>`: how a person or the model names this message to forget or save it. */
  ref: string;
  chatId: number;
  messageId: number;
  date: Date;
  chatTitle: string | null;
  senderName: string;
  /** The person asking wrote it. */
  own?: true;
  /** The stored text, cut to RECALL_TEXT_MAX characters. */
  text: string;
  /** The message carries a photo, an image or a document that can be opened. */
  file?: true;
}

export interface RecallQuery {
  query: string;
  /** Only messages that carry a file; an empty query then matches every one of them. */
  filesOnly?: boolean;
  /** Earliest date to search; never earlier than MEMORY_DAYS ago. */
  from?: Date;
  /** Latest date to search. */
  to?: Date;
  /** Messages never returned, such as the one being answered and those already given word for word; left out before the any-word fallback decides, and they never shorten the result. */
  exclude?: ReadonlySet<string>;
  /** Tops the every-word matches up with any-word matches, newest first, instead of falling back only when none match. */
  fill?: boolean;
  /** Asked from a message sent in the group: the sender is proven to be in that configured group. */
  inChat?: boolean;
}

/** The facts the forget rule decides on, gathered by `ChatMemory.forget` at the time of the request. */
export interface ForgetFacts {
  askerId: number;
  message: Pick<ChatMessageRecord, 'chatId' | 'senderId'>;
  /** The kind of the configured group the message is in; undefined for a private chat or an unknown chat. */
  chatKind: GroupKind | undefined;
  /** The exec rule allows the asker in the message's chat right now (Access.execIn). */
  execInChat: boolean;
  /** The asker is a member of the message's chat right now; for a private chat, it is the asker's own. */
  memberOfChat: boolean;
}

/**
 * The forget rule. Anyone may make RaisBobo forget their own message. An exec
 * may make it forget any stored message of an exec group they are in right
 * now, and of their own private chat with the bot. Nothing else.
 */
export function mayForget(facts: ForgetFacts): boolean {
  const { askerId, message } = facts;
  if (message.senderId !== null && message.senderId === askerId) return true;
  if (message.chatId > 0) return message.chatId === askerId && facts.execInChat;
  return facts.chatKind === 'exec' && facts.execInChat && facts.memberOfChat;
}

/** Where the short-term window is read: one chat, conversation and thread, for one asker at one tier. */
export interface WindowKey {
  chatId: number;
  conversationId: ConversationId;
  threadId: number | null;
  askerId: number;
  tier: 'exec' | 'member';
  /** A member-tier turn on the officer path: the bot's officer answers are in the window while the asker is an officer or an exec. */
  officer?: boolean;
  /** The message being answered right now; it is left out. */
  messageId: number;
  /** The other messages of the same turn, as for an album; they are left out too. */
  siblingIds?: readonly number[];
  /** The turn is a message sent in this group: its sender is in that configured group. */
  inChat?: boolean;
}

/** The short-term window split in two, each part oldest first. */
export interface ChatContext {
  /** The newest RECENT_MESSAGES messages, newest kept first within RECENT_MAX_CHARS. */
  recent: ContextLine[];
  /** The OLDER_MESSAGES messages before those, newest kept first within WINDOW_MAX_CHARS. */
  older: ContextLine[];
}

/** A private conversation as one turn reads it, each part oldest first. */
export interface ConversationHistory {
  /** The rows sent word for word, from the start mark on. */
  history: ContextLine[];
  /** What left the history within WINDOW_DAYS, as `leaving` keeps it. */
  older: ContextLine[];
  /** The start mark moved in this turn. */
  moved: boolean;
  /** Where the history starts; null while there is no row. */
  start: ChatRowCursor | null;
  /** The running summary as this reader may have it, null without one. */
  summary: ConversationSummary | null;
}

/** Writes the running summary anew from the one so far and the messages after it, oldest first; null when it can not. */
export type SummaryWriter = (earlier: string | null, messages: readonly ContextLine[]) => Promise<string | null>;

/** Whether the summary covers everything before the start of the history. */
export const reachesStart = (summary: ConversationSummary | null, start: ChatRowCursor | null): boolean => start === null || (summary !== null && !isBefore(summary.to, start));

/** A summary holds for a reader who may read all it was made from and for whom nothing was left out of it. */
const summaryFor = (summary: ConversationSummary | null, reader: AnswerRank): ConversationSummary | null =>
  summary !== null && rankReaches(reader, summary.rank) && rankReaches(summary.view, reader) ? summary : null;

/** What the summary may take from a row: nothing of an answer bound to a group but the title line of a summary page. */
const mayCondense = (row: ChatContextRow): boolean => row.groupBound !== true || isSummaryLine(row.text);

/**
 * What is still told of the rows that left the history, oldest first: the newest OLDER_MESSAGES within WINDOW_MAX_CHARS. The
 * context brief condenses those the running summary does not reach.
 */
function leaving(rows: readonly ContextLine[]): ContextLine[] {
  return newestWithin(rows.slice(-OLDER_MESSAGES).reverse(), WINDOW_MAX_CHARS);
}

/** How far back ask_chat_history reads: the short-term window, or the whole kept memory of the chat. */
export type HistoryRange = 'recent' | 'deep';

/** The newest lines first, as many as fit in `max` characters of transcript; returned oldest first. */
function newestWithin(newestFirst: readonly ContextLine[], max: number): ContextLine[] {
  const kept: ContextLine[] = [];
  let size = 0;
  for (const line of newestFirst) {
    size += contextLine(line).length + 1;
    if (size > max) break;
    kept.push(line);
  }
  return kept.reverse();
}

/** One thing the bot sent to answer an asker: where it went, its plain text and the question it answers. */
export interface AnswerRow {
  chatId: number;
  conversationId: ConversationId;
  threadId: number | null;
  messageId: number;
  chatTitle: string | null;
  text: string;
  /** The id of the asker's message it answers; null when that message is in another chat, and the row then stands alone. */
  replyTo: number | null;
  askerId: number;
  tier: 'exec' | 'member';
  /** The access rank of the answer: who may still read or post it. */
  rank: AnswerRank;
  card?: boolean;
  /** The answer page the answer was shown on, when it was. */
  pageId?: string;
  /** The group whose page the answer was drawn from, as `PageOrigin.originChatId`. */
  originChatId?: number;
  /** The sources the answer lists; judged for each reader when they are read. */
  sources?: readonly StoredSource[];
}

/** How many rows one page of private chat history holds unless the caller asks for fewer or more. */
export const DM_HISTORY_PAGE = 50;
/** The most rows one catch-up of an open web chat reads. */
export const DM_CATCH_UP_ROWS = 1000;

export type ForgetResult = 'forgotten' | 'not_found';

export interface ChatMemoryOptions {
  store: Store;
  access: Access;
  clock: Clock;
  logger: Logger;
  /** The people register: names a sender by register name in transcripts and finds a person's messages in a recall. */
  people: People;
  /** The door's member chat, searched like a configured group. */
  doorChatId?: number;
}

export class ChatMemory {
  /** The one access policy every read, store and forget goes through. */
  private readonly policy: MemoryAccess;

  constructor(private readonly options: ChatMemoryOptions) {
    this.policy = this.policyOn(options.access);
  }

  private policyOn(access: Access): MemoryAccess {
    const { doorChatId } = this.options;
    return new MemoryAccess({ access, ...(doorChatId === undefined ? {} : { doorChatId }) });
  }

  private personOf(senderId: number | null): string | undefined {
    return senderId === null ? undefined : this.options.people.byTelegramId(senderId)?.name;
  }

  private toLine(row: ChatContextRow): ContextLine {
    const person = row.bot ? undefined : this.personOf(row.senderId);
    return {
      messageId: row.messageId,
      date: row.date,
      senderId: row.senderId,
      senderName: row.senderName,
      ...(person === undefined ? {} : { person }),
      text: row.text,
      bot: row.bot,
      card: row.card,
      ...(row.cardState === undefined ? {} : { cardState: row.cardState }),
      ...(row.cardEndedAt === undefined ? {} : { cardEndedAt: row.cardEndedAt }),
      ...(row.bot && isReaction(row.reaction) ? { reaction: row.reaction } : {}),
    };
  }

  /** The people-register names a query names: a token or two adjacent tokens equal to a register name, or an @username. */
  private namedPeople(query: string): number[] {
    const { people } = this.options;
    const words = query.split(/[^\p{L}\p{N}_@]+/u).filter((word) => word !== '');
    const found = new Set<number>();
    const add = (id: number | undefined): void => {
      if (id !== undefined) found.add(id);
    };
    words.forEach((word, index) => {
      if (word.startsWith('@')) {
        const handle = word.slice(1).toLowerCase();
        add(people.all.find((p) => p.telegramUsername?.replace(/^@/, '').toLowerCase() === handle)?.telegramId);
        return;
      }
      add(people.byPersonName(word)?.telegramId);
      const next = words[index + 1];
      if (next !== undefined && !next.startsWith('@')) add(people.byPersonName(`${word} ${next}`)?.telegramId);
    });
    return [...found];
  }

  /** The last queued write of each `chatId:messageId`, removed once it settles and nothing is queued behind it. */
  private readonly writes = new Map<string, Promise<void>>();

  /**
   * Runs one write of a message after every write queued before it for the
   * same message, so an edit never overtakes the insert it changes. The
   * returned promise settles when this write is done and never rejects.
   */
  private inOrder(chatId: number, messageId: number, work: () => Promise<void>): Promise<void> {
    const key = `${chatId}:${messageId}`;
    const run = async (): Promise<void> => {
      try {
        await work();
      } catch (error) {
        logError(this.options.logger, error, 'memory_record_failed');
      }
    };
    const tail = (this.writes.get(key) ?? Promise.resolve()).then(run);
    this.writes.set(key, tail);
    void tail.then(() => {
      if (this.writes.get(key) === tail) this.writes.delete(key);
    });
    return tail;
  }

  /** Settles when every write queued so far for this message is done, so a check never reads ahead of its insert. Never rejects. */
  settled(chatId: number, messageId: number): Promise<void> {
    return this.writes.get(`${chatId}:${messageId}`) ?? Promise.resolve();
  }

  /** Stores a received message or a sent answer. Never throws: a failure is logged and the answer goes on. */
  record(message: ChatMessageRecord): Promise<void> {
    return this.inOrder(message.chatId, message.messageId, () => this.insert(message));
  }

  private async insert(message: ChatMessageRecord): Promise<void> {
    if (message.text.trim() === '') return;
    if (!(await this.policy.storable(message.chatId))) return;
    const { store } = this.options;
    await store.recordChatMessage(message);
    if (message.conversationId !== null) await store.touchConversation(message.chatId, message.conversationId, message.date);
  }

  /**
   * Stores a conversation together with the question it starts with, so none is ever there without a message. False,
   * with nothing stored, when the person's private chat may not be stored now or the conversation is deleted. Unlike
   * `record` a failure throws: without its question there is no conversation to answer in.
   */
  async startConversation(conversation: NewConversation, question: ChatMessageRecord): Promise<boolean> {
    if (!(await this.policy.storable(question.chatId))) return false;
    return this.options.store.createConversation(conversation, question);
  }

  /**
   * Stores one of the bot's own answers, tied to the exchange it belongs to,
   * only while the asker may read the chat it went to at the tier it was
   * answered in: an answer to the member tier in an exec group is never
   * stored. Never throws.
   */
  recordAnswer(row: AnswerRow): Promise<void> {
    return this.inOrder(row.chatId, row.messageId, async () => {
      const chats = await this.policy.readableChats({ id: row.askerId, tier: row.tier }, row.chatId, {
        fresh: false,
        ...(row.chatId < 0 ? { inChat: true } : {}),
      });
      if (!chats.includes(row.chatId)) return;
      await this.insert({
        chatId: row.chatId,
        conversationId: row.conversationId,
        threadId: row.threadId,
        messageId: row.messageId,
        senderId: null,
        senderName: BOT_NAME,
        chatTitle: row.chatTitle,
        date: this.options.clock(),
        text: row.text,
        answer: {
          // A row whose question is gone is hidden; one that never had a question in its chat names itself.
          replyTo: row.replyTo ?? row.messageId,
          askerId: row.askerId,
          tier: row.tier,
          rank: row.rank,
          card: row.card ?? false,
          ...(row.pageId === undefined ? {} : { pageId: row.pageId }),
          ...(row.originChatId === undefined ? {} : { originChatId: row.originChatId }),
          ...(row.sources === undefined || row.sources.length === 0 ? {} : { sources: row.sources }),
        },
      });
    });
  }

  /**
   * Updates the stored text after an edit, once every earlier write of the
   * message is done; an edit to empty text (a removed caption) is stored as
   * ''. Never stores a message that is not stored, and never changes one of a
   * chat that may not be stored now (a private chat of someone without a
   * tier). Never throws.
   */
  recordEdit(chatId: number, conversationId: ConversationId, messageId: number, text: string): Promise<void> {
    return this.inOrder(chatId, messageId, async () => {
      if (!(await this.policy.storable(chatId))) return;
      await this.options.store.editChatMessage(chatId, conversationId, messageId, text.trim() === '' ? '' : text);
    });
  }

  /**
   * The short-term window of a turn: the stored messages of this chat, conversation and thread from every participant, people
   * and the bot, over the last WINDOW_DAYS days, without the message being answered. The newest RECENT_MESSAGES,
   * newest kept first within RECENT_MAX_CHARS, are `recent`; the next OLDER_MESSAGES, newest kept first within WINDOW_MAX_CHARS, are `older`; nothing
   * further back is returned. A chat the asker may not read
   * at the key's tier has no window: an excluded chat, and the member tier in an exec group. The bot's rows stored
   * under the exec tier are left out unless the scope allows exec rows. A failed read is logged and gives an empty
   * window, so an answer never waits on it.
   */
  async context(key: WindowKey): Promise<ChatContext> {
    const rows = await this.rows(key, this.ago(WINDOW_MS), CONTEXT_ROWS);
    if (rows === null) return { recent: [], older: [] };
    const lines = rows.map((row) => this.toLine(row));
    return {
      recent: newestWithin(lines.slice(0, RECENT_MESSAGES), RECENT_MAX_CHARS),
      older: newestWithin(lines.slice(RECENT_MESSAGES, RECENT_MESSAGES + OLDER_MESSAGES), WINDOW_MAX_CHARS),
    };
  }

  /**
   * The history of a private conversation, under the same access rule as the window: every row from its start mark on,
   * however old, and what left it in the last WINDOW_DAYS days. A conversation without a mark starts with the rows of those
   * days. The mark is stored when it is first set and when it moves (`cutHistory`); one that cannot be stored is
   * worked out again next time. With `short`, for a turn that can not read the cache, only the newest
   * HISTORY_KEPT_TOKENS of it are given, and the mark moves no further than it would for any turn. Null when the mark can not
   * be read: the turn takes the window (`context`) instead. A failed read of the rows is logged and gives an empty history.
   */
  async conversation(key: WindowKey, short = false): Promise<ConversationHistory | null> {
    const { store, clock, logger } = this.options;
    const none: ConversationHistory = { history: [], older: [], moved: false, start: null, summary: null };
    const now = clock();
    let mark: ChatRowCursor | null;
    try {
      mark = await store.historyStart(key.chatId, key.conversationId);
    } catch (error) {
      logError(logger, error, 'history_start_failed');
      return null;
    }
    const since = new Date(now.getTime() - WINDOW_MS);
    // One row past the cap tells a history over it; the rest is for what left.
    // From the mark itself, not a length of time: the clock has moved on by the time of the read, and the first row would be lost.
    const rows = await this.rows(key, mark !== null && mark.date < since ? mark.date : since, HISTORY_MAX_ROWS + 1 + OLDER_MESSAGES);
    if (rows === null) return none;
    const { history, left, start, moved } = cutHistory(rows.map((row) => this.toLine(row)).reverse(), mark, now, since);
    if (start !== null && start !== mark) {
      try {
        await store.setHistoryStart(key.chatId, key.conversationId, start, now);
      } catch (error) {
        logError(logger, error, 'history_start_failed');
      }
    }
    const cut = short ? uncachedCut(history, now) : 0;
    let summary: ConversationSummary | null = null;
    try {
      summary = summaryFor(await store.conversationSummary(key.chatId, key.conversationId), await this.readerRank(key));
    } catch (error) {
      logError(logger, error, 'conversation_summary_unread');
    }
    return { history: history.slice(cut), older: leaving([...left, ...history.slice(0, cut)].filter((line) => line.date >= since)), moved, start, summary };
  }

  /** The highest rank of the bot's rows this turn may read, by the rule `rows` reads them under. */
  private async readerRank(key: WindowKey): Promise<AnswerRank> {
    const { execRows, officerRows } = await this.policy.scope(askerOf(key), key.chatId, { fresh: false });
    return execRows ? 'exec' : officerRows ? 'officer' : 'member';
  }

  /**
   * One step of the running summary: takes in the messages between its end and the stored start of the history, at most
   * SUMMARY_STEP_CHARS of them, and stores it. A stored summary this reader may not have, or that left out rows they may
   * read, is thrown away first and made again from the oldest message. The rows are read as for the history, after the
   * claim, so what is forgotten meanwhile ends it. Null when it was not written: another question is writing it, the writer
   * failed, or a message it covers was forgotten. Never rejects.
   */
  async fillSummary(key: WindowKey, write: SummaryWriter): Promise<ConversationSummary | null> {
    const { store, clock, logger } = this.options;
    const { chatId, conversationId } = key;
    let claim: SummaryClaim | null = null;
    let next: ConversationSummary | null = null;
    let stored = false;
    let taken = 0;
    try {
      const view = await this.readerRank(key);
      const before = await store.conversationSummary(chatId, conversationId);
      const at = clock();
      claim = await store.claimSummary(chatId, conversationId, { at, staleBefore: new Date(at.getTime() - SUMMARY_CLAIM_MS), discard: before !== null && summaryFor(before, view) === null });
      if (claim === null) return null;
      const { start } = claim;
      const earlier = summaryFor(claim.summary, view);
      if (earlier !== null && reachesStart(earlier, start)) {
        next = earlier;
      } else {
        // The question itself is no exception here: its own row can stand before the start.
        const found = await this.rows({ ...key, messageId: 0, siblingIds: [] }, earlier?.to.date ?? new Date(0), SUMMARY_STEP_ROWS, true);
        if (found !== null) {
          const ahead = found.filter((row) => earlier === null || !isBefore(row, earlier.to));
          let size = 0;
          const step = ahead.filter((row) => isBefore(row, start)).filter((row, index) => {
            size += row.text.length;
            return index === 0 || size <= SUMMARY_STEP_CHARS;
          });
          const used = step.filter(mayCondense);
          taken = used.length;
          const text = used.length === 0 ? (earlier?.text ?? null) : await write(earlier?.text ?? null, used.map((row) => this.toLine({ ...row, text: truncate(row.text, SUMMARY_STEP_CHARS) })));
          if (used.length === 0 || text !== null) {
            // Rows left over, by the size of the step or by the limit of the read, are for the next question.
            const last = step.at(-1);
            const more = found.length >= SUMMARY_STEP_ROWS || (ahead[step.length] !== undefined && isBefore(ahead[step.length]!, start));
            const to = more && last !== undefined ? { date: last.date, messageId: last.messageId + 1 } : start;
            // An answer from before ranks was readable at this rank, which is all that is known of it.
            const rank = used.reduce<AnswerRank>((highest, row) => (row.bot ? higherRank(highest, row.rank ?? view) : highest), earlier?.rank ?? 'member');
            next = { text, rank: text === null ? 'member' : rank, view, to };
          }
        }
      }
    } catch (error) {
      logError(logger, error, 'conversation_summary_not_filled');
      next = null;
    }
    if (claim === null) return null;
    try {
      stored = await store.settleSummary(chatId, conversationId, claim.epoch, next);
    } catch (error) {
      logError(logger, error, 'conversation_summary_not_stored');
    }
    logger.info({ event: 'conversation_summary', rows: taken, outcome: next === null ? 'failed' : stored ? 'stored' : 'overtaken' }, 'conversation summary step ended');
    return stored ? next : null;
  }

  /**
   * The messages ask_chat_history hands the history model, oldest first, under the same access rule as the window.
   * `recent` reads the short-term window, `deep` every message of the chat, conversation and thread kept for MEMORY_DAYS. Both
   * keep at most DEEP_MAX_CHARS of transcript. When the chat holds more, the messages a recall of `question` finds
   * in this chat and thread go in first, then the newest messages up to the cap. A failed read gives nothing.
   */
  async history(key: WindowKey, range: HistoryRange, question: string): Promise<ContextLine[]> {
    const rows = await this.rows(key, this.ago(range === 'deep' ? MEMORY_MS : WINDOW_MS), range === 'deep' ? DEEP_ROWS : WINDOW_ROWS);
    if (rows === null || rows.length === 0) return [];
    const lines = rows.map((row) => this.toLine(row));
    if (transcript(lines).length <= DEEP_MAX_CHARS) return lines.reverse();
    let found: RecalledMessage[] = [];
    try {
      found = await this.recall(askerOf(key), key.chatId, key.conversationId, { query: question, ...(key.inChat === true ? { inChat: true } : {}) });
    } catch (error) {
      logError(this.options.logger, error, 'memory_window_failed');
    }
    const byId = new Map(lines.map((line) => [line.messageId, line]));
    const picked = new Map<number, ContextLine>();
    let size = 0;
    const add = (line: ContextLine): boolean => {
      if (picked.has(line.messageId)) return true;
      const length = contextLine(line).length + 1;
      if (size + length > DEEP_MAX_CHARS) return false;
      size += length;
      picked.set(line.messageId, line);
      return true;
    };
    for (const hit of found) {
      const line = hit.chatId === key.chatId ? byId.get(hit.messageId) : undefined;
      if (line) add(line);
    }
    for (const line of lines) if (!add(line)) break;
    return [...picked.values()].sort((a, b) => a.date.getTime() - b.date.getTime() || a.messageId - b.messageId);
  }

  /**
   * One page of one conversation of the user's private chat with the bot, oldest first: every stored row of it outside a topic,
   * whether it came through Telegram or the web chat, for as long as it is kept. The page holds the newest `limit` rows
   * after `before` in the newest-first order (the oldest row of the previous page), or the newest rows without it.
   * The rows are scoped by the user's own tier as the access cache holds it now (a route that must be current reads
   * the tier fresh first, which refreshes the cache), never by the tier the caller passes: `upTo` can only narrow it.
   * The bot's exec rows come back only to an exec, its officer answers only to an officer or an exec, and rows written
   * before ranks by the tier they were stored under. No tier or an excluded chat gives nothing. A failed read throws.
   */
  async dmHistory(userId: number, conversationId: ConversationId, upTo: Exclude<Tier['kind'], 'none'>, before?: ChatRowCursor, limit = DM_HISTORY_PAGE): Promise<ChatContextRow[]> {
    return this.dmRows(userId, conversationId, upTo, this.keptSince(conversationId), limit, before);
  }

  /**
   * Every row `dmHistory` would page through down to and including the place `from`, oldest first: what an open chat
   * holds, read again in one go. `more` says that the newest DM_CATCH_UP_ROWS rows did not reach that far.
   */
  async dmHistoryFrom(userId: number, conversationId: ConversationId, upTo: Exclude<Tier['kind'], 'none'>, from: ChatRowCursor): Promise<{ rows: ChatContextRow[]; more: boolean }> {
    const since = new Date(Math.max(from.date.getTime(), this.keptSince(conversationId).getTime()));
    const rows = await this.dmRows(userId, conversationId, upTo, since, DM_CATCH_UP_ROWS + 1);
    const more = rows.length > DM_CATCH_UP_ROWS;
    const newest = more ? rows.slice(1) : rows;
    return { rows: newest.filter((row) => row.date.getTime() !== from.date.getTime() || row.messageId >= from.messageId), more };
  }

  /** The oldest date its person still reads: MEMORY_DAYS back in the main chat, everything in a conversation, which is kept or goes as a whole. */
  private keptSince(conversationId: ConversationId): Date {
    return new Date(conversationId === null ? this.options.clock().getTime() - MEMORY_MS : 0);
  }

  /** The newest row of one conversation of the user's private chat whoever may read it, for the turn's own checks and never to be shown. */
  async newestRow(userId: number, conversationId: ConversationId): Promise<ChatContextRow | undefined> {
    if (this.policy.excluded(userId)) return undefined;
    const rows = await this.options.store.chatContext({ chatId: userId, conversationId, threadId: null, since: this.keptSince(conversationId), excludeMessageId: null, limit: 1, includeExecRows: true, includeOfficerRows: true });
    return rows[0];
  }

  private async dmRows(
    userId: number,
    conversationId: ConversationId,
    upTo: Exclude<Tier['kind'], 'none'>,
    since: Date,
    limit: number,
    before?: ChatRowCursor,
  ): Promise<ChatContextRow[]> {
    const { store, access } = this.options;
    if (this.policy.excluded(userId)) return [];
    const rank = Math.min(TIER_RANK[upTo], TIER_RANK[(await access.tier(userId, {})).kind]);
    if (rank === TIER_RANK.none) return [];
    const rows = await store.chatContext({
      chatId: userId,
      conversationId,
      threadId: null,
      since,
      excludeMessageId: null,
      limit,
      includeExecRows: rank >= TIER_RANK.exec,
      includeOfficerRows: rank >= TIER_RANK.officer,
      ...(before === undefined ? {} : { before }),
    });
    return rows.reverse();
  }

  /**
   * An opaque mark of the newest state of one conversation of the user's private chat as someone of `tier` reads it: it changes whenever a
   * `dmHistory` read may. A failed read throws.
   */
  async dmMark(userId: number, conversationId: ConversationId, tier: Exclude<Tier['kind'], 'none'>): Promise<string> {
    const { store } = this.options;
    const rows = this.policy.excluded(userId) ? '' : await store.chatMark(userId, conversationId, this.keptSince(conversationId));
    return createHash('sha256').update(`${tier}:${rows}`).digest('base64url').slice(0, 22);
  }

  private ago(ms: number): Date {
    return new Date(this.options.clock().getTime() - ms);
  }

  /** The rows of the key's chat, conversation and thread dated `since` or later, newest first, or null when the asker may not read them or the read failed. */
  private async rows(key: WindowKey, since: Date, limit: number, forSummary = false): Promise<ChatContextRow[] | null> {
    const { store, logger } = this.options;
    try {
      const { chats, execRows, officerRows } = await this.policy.scope(askerOf(key), key.chatId, {
        fresh: false,
        ...(key.inChat === true ? { inChat: true } : {}),
      });
      if (!chats.includes(key.chatId)) return null;
      const siblings = new Set(key.siblingIds ?? []);
      const found = await store.chatContext({
        chatId: key.chatId,
        conversationId: key.conversationId,
        threadId: key.threadId,
        since,
        excludeMessageId: key.messageId,
        limit: limit + siblings.size,
        includeExecRows: execRows,
        includeOfficerRows: officerRows,
        ...(forSummary ? { forSummary: true as const } : {}),
      });
      return siblings.size === 0 ? found : found.filter((row) => !siblings.has(row.messageId)).slice(0, limit);
    } catch (error) {
      logError(logger, error, 'memory_window_failed');
      return null;
    }
  }

  /** Whether the chat is excluded from memory: nothing of it is stored or read. */
  excluded(chatId: number): boolean {
    return this.policy.excluded(chatId);
  }

  /** `summaryEvidence`: whether this person may summarise every one of these chats right now, on fresh lookups. */
  summarisesAll(personId: number, chatIds: readonly number[], log?: LookupLog): Promise<boolean> {
    return this.readsOn(this.options.access).summarisesAll(personId, chatIds, log);
  }

  /** `MemoryAccess.readsAll`: whether an answer that drew from these chats may be shown to this person now. */
  readsAll(personId: number, rank: AnswerRank, chatIds: readonly number[], log?: LookupLog): Promise<boolean> {
    return this.policy.readsAll(personId, rank, chatIds, log);
  }

  /** `readsAll` and `summarisesAll` on the lookups of one decision, `access` being its `Access.forDecision`. */
  readsOn(access: Access): PageReads {
    const policy = this.policyOn(access);
    return {
      readsAll: (personId, rank, chatIds, log) => policy.readsAll(personId, rank, chatIds, log),
      summarisesAll: async (personId, chatIds, log) => (await summaryEvidence({ ...this.options, access }, personId, chatIds, new Map(), log))(),
    };
  }

  /**
   * The chats the asker may recall from, asked in `askedIn`: MemoryAccess.readableChats. Left, kicked and failed
   * membership checks count as not a member; excluded chats never count.
   */
  async visibleChats(asker: MemoryAsker, askedIn: number, opts: AccessCheck = { fresh: false }): Promise<number[]> {
    return this.policy.readableChats(asker, askedIn, opts);
  }

  /**
   * Messages matching the query from the chats the asker may recall, at most
   * RECALL_LIMIT, newest first, none older than MEMORY_DAYS; of the asker's
   * private chat, only the conversation the recall is asked in. The bot's rows
   * answering the exec tier are left out unless the request and the live
   * tier are both exec. Every term must match; when that finds nothing, any
   * term may. A query without a usable term finds nothing, and a message
   * whose text was edited away is never recalled. When the query names a
   * registered person (by name or @username), that person's newest messages in
   * the same chats and range follow the text matches, whatever their words.
   */
  async recall(asker: MemoryAsker, askedIn: number, conversationId: ConversationId, query: RecallQuery): Promise<RecalledMessage[]> {
    const terms = [...new Set(tokenize(query.query))].slice(0, MAX_TERMS);
    const named = this.namedPeople(query.query);
    const everyFile = query.filesOnly === true && query.query.trim() === '';
    if (terms.length === 0 && named.length === 0 && !everyFile) return [];
    const { chats, execRows, officerRows } = await this.policy.scope(asker, askedIn, { fresh: false, ...(query.inChat === true ? { inChat: true } : {}) });
    if (chats.length === 0) return [];
    const floor = new Date(this.options.clock().getTime() - MEMORY_MS);
    const since = query.from !== undefined && query.from > floor ? query.from : floor;
    if (query.to !== undefined && query.to < since) return [];
    const base = {
      chatIds: chats,
      conversationId,
      terms,
      since,
      // Excluded rows can take slots of the limit, so each query reads that many more and the result is still full.
      limit: RECALL_LIMIT + (query.exclude?.size ?? 0),
      includeExecRows: execRows,
      includeOfficerRows: officerRows,
      ...(query.filesOnly === true ? { filesOnly: true } : {}),
      ...(query.to === undefined ? {} : { until: query.to }),
    };
    const kept = (found: ChatMessageRecord[]): ChatMessageRecord[] =>
      query.exclude === undefined ? found : found.filter((row) => !query.exclude!.has(`${row.chatId}:${row.messageId}`));
    let rows = terms.length === 0 && !everyFile ? [] : kept(await this.options.store.searchChatMessages({ ...base, match: 'all' }));
    if (terms.length > 1 && (rows.length === 0 || (query.fill === true && rows.length < RECALL_LIMIT))) {
      const seen = new Set(rows.map((row) => `${row.chatId}:${row.messageId}`));
      const more = kept(await this.options.store.searchChatMessages({ ...base, match: 'any' })).filter((row) => !seen.has(`${row.chatId}:${row.messageId}`));
      rows = [...rows, ...more];
    }
    if (named.length > 0 && rows.length < RECALL_LIMIT) {
      const seen = new Set(rows.map((row) => `${row.chatId}:${row.messageId}`));
      const theirs = kept(await this.options.store.searchChatMessages({ ...base, terms: [], match: 'all', senderIds: named })).filter(
        (row) => !seen.has(`${row.chatId}:${row.messageId}`),
      );
      rows = [...rows, ...theirs];
    }
    const allowed = new Set(chats);
    return rows
      .filter((row) => allowed.has(row.chatId) && row.date >= floor && row.text.trim() !== '')
      .slice(0, RECALL_LIMIT)
      .map((row) => ({
        ref: `${row.chatId}:${row.messageId}`,
        chatId: row.chatId,
        messageId: row.messageId,
        date: row.date,
        chatTitle: row.chatTitle,
        senderName: senderLabel({ bot: row.bot === true, person: row.bot === true ? undefined : this.personOf(row.senderId), senderName: row.senderName }),
        ...(row.bot !== true && row.senderId === asker.id ? { own: true as const } : {}),
        // A card says what became of it wherever it is read, a search of the memory included.
        text: `${row.card === true ? cardMark(row.cardState) : ''}${truncate(row.text, RECALL_TEXT_MAX)}`,
        ...(row.bot !== true && noteCarriesFile(row) ? { file: true as const } : {}),
      }));
  }

  /**
   * One stored message the asker may recall, asked in `askedIn` and its
   * conversation: its chat is in the asker's scope right now, a message of the
   * private chat is in that same conversation, it is not one of the bot's rows stored
   * under the exec tier unless the scope allows exec rows, and it is younger
   * than MEMORY_DAYS. Null otherwise, and for a message that is not stored.
   */
  async readable(
    asker: MemoryAsker,
    askedIn: number,
    conversationId: ConversationId,
    chatId: number,
    messageId: number,
    opts: AccessCheck = { fresh: false },
  ): Promise<ChatMessageRecord | null> {
    return (await this.readableAll(asker, askedIn, conversationId, [{ chatId, messageId }], opts))[0] ?? null;
  }

  /** `readable` for several messages, in their order, on one check of the asker's scope. */
  async readableAll(
    asker: MemoryAsker,
    askedIn: number,
    conversationId: ConversationId,
    messages: readonly { chatId: number; messageId: number }[],
    opts: AccessCheck,
  ): Promise<(ChatMessageRecord | null)[]> {
    const scope = await this.policy.scope(asker, askedIn, opts);
    const floor = new Date(this.options.clock().getTime() - MEMORY_MS);
    return Promise.all(
      messages.map(async ({ chatId, messageId }) => {
        if (!scope.chats.includes(chatId)) return null;
        const row = await this.options.store.getChatMessage(chatId, conversationId, messageId);
        return row && rankReadable(row, scope) && row.date >= floor ? row : null;
      }),
    );
  }

  /**
   * Saved facts matching the query, at most SAVED_FACT_LIMIT, newest source
   * first; with `membersOnly`, only the facts saved for members too. Every
   * term must match; when that finds nothing, any term may.
   */
  async savedFacts(query: string, membersOnly: boolean): Promise<SavedFact[]> {
    const terms = [...new Set(tokenize(query))].slice(0, MAX_TERMS);
    if (terms.length === 0) return [];
    const base = { terms, membersOnly, limit: SAVED_FACT_LIMIT };
    let rows = await this.options.store.searchSavedFacts({ ...base, match: 'all' });
    if (rows.length === 0 && terms.length > 1) rows = await this.options.store.searchSavedFacts({ ...base, match: 'any' });
    return rows.filter((row) => !membersOnly || row.visibility === 'members').slice(0, SAVED_FACT_LIMIT);
  }

  /**
   * The stored message when the asker may make the bot forget it, asked in
   * `askedIn`; null otherwise. From a group, only a message of that group.
   * From a private chat, only the asker's own, and of its messages only those
   * of the conversation asked from. The message's chat must be in
   * the asker's scope right now, own message or not, and one of the bot's
   * rows stored under the exec tier needs a scope that allows exec rows. The
   * member tier never reaches an exec group, asked there or named from
   * elsewhere, and forgets only its own messages. Then `mayForget` decides.
   * Checks that refuse need no store call come first.
   */
  async forgettable(
    asker: MemoryAsker,
    askedIn: number,
    conversationId: ConversationId,
    chatId: number,
    messageId: number,
    opts: AccessCheck = { fresh: false },
  ): Promise<ChatMessageRecord | null> {
    const { store, access } = this.options;
    if (askedIn < 0 ? chatId !== askedIn : askedIn !== asker.id) return null;
    if (asker.tier === 'member' && (this.policy.isExecGroup(askedIn) || this.policy.isExecGroup(chatId))) return null;
    const scope = await this.policy.scope(asker, askedIn, opts);
    if (!scope.chats.includes(chatId)) return null;
    const message = await store.getChatMessage(chatId, conversationId, messageId);
    if (!message || !rankReadable(message, scope)) return null;
    const own = message.senderId !== null && message.senderId === asker.id;
    if (asker.tier === 'member' && !own) return null;
    const options = { fresh: opts.fresh };
    const facts: ForgetFacts = own
      ? { askerId: asker.id, message, chatKind: undefined, execInChat: false, memberOfChat: false }
      : {
          askerId: asker.id,
          message,
          chatKind: access.group(chatId)?.kind,
          execInChat: (await access.execIn(asker.id, chatId, options)) !== null,
          memberOfChat: chatId > 0 ? chatId === asker.id : await access.inGroup(asker.id, chatId, options),
        };
    return mayForget(facts) ? message : null;
  }

  /**
   * Deletes one stored message when `forgettable` allows it. A missing
   * message and a refused one give the same answer, so a refusal never tells
   * whether the message exists.
   */
  async forget(
    asker: MemoryAsker,
    askedIn: number,
    conversationId: ConversationId,
    chatId: number,
    messageId: number,
    opts: AccessCheck = { fresh: false },
  ): Promise<ForgetResult> {
    if (!(await this.forgettable(asker, askedIn, conversationId, chatId, messageId, opts))) return 'not_found';
    return (await this.options.store.deleteChatMessage(chatId, conversationId, messageId)) ? 'forgotten' : 'not_found';
  }

  /**
   * The minute's sweep: removes for good what was deleted UNDO_MS ago or longer. Never throws; logs counts only.
   */
  async sweepDeleted(): Promise<PurgedConversations | null> {
    const { store, logger, clock } = this.options;
    const now = clock();
    try {
      const purged = await store.purgeConversations({ deletedUpTo: new Date(now.getTime() - UNDO_MS), now });
      if (purged.conversations > 0) logger.info({ event: 'conversations_swept', ...purged }, 'deleted conversations removed');
      return purged;
    } catch (error) {
      logError(logger, error, 'conversation_sweep_failed');
      return null;
    }
  }

  /**
   * The daily purge: deletes every message of the main chat and of groups older than MEMORY_DAYS, and every conversation
   * whose last message is MEMORY_DAYS old, with its messages and pages, once per
   * Berlin day under the JobRun key `memory-purge:<date>`. A failed run is
   * retried by a later tick of the same day. Returns the count deleted, or
   * null when this tick did not run it. Never throws.
   */
  async purge(): Promise<number | null> {
    const { store, logger } = this.options;
    const now = this.options.clock();
    const key = `memory-purge:${berlinDate(now)}`;
    try {
      if (!(await store.claimJobRun(key, now)) && !(await store.retryJobRun(key, now))) return null;
    } catch (error) {
      logError(logger, error, 'memory_purge_failed');
      return null;
    }
    try {
      const before = new Date(now.getTime() - MEMORY_MS);
      const count = await store.purgeChatMessages(before);
      const { conversations, messages, pages } = await store.purgeConversations({ deletedUpTo: new Date(now.getTime() - UNDO_MS), idleUpTo: before, now });
      // Polls and their votes follow the same retention as the messages.
      const polls = await store.purgePolls(before);
      const reminders = await store.purgeChatReminders(before);
      const ideas = await store.purgeIdeas(before);
      const statusAsks = await store.purgeStatusAsks(new Date(now.getTime() - STATUS_ASK_RETENTION_DAYS * 24 * 60 * 60 * 1000));
      await store.finishJobRun(key, now);
      logger.info({ event: 'memory_purged', count, conversations, conversationMessages: messages, conversationPages: pages, polls, reminders, ideas, statusAsks }, 'chat memory purged');
      return count;
    } catch (error) {
      await store.failJobRun(key).catch((failError: unknown) => logError(logger, failError, 'memory_purge_failed'));
      logError(logger, error, 'memory_purge_failed');
      return null;
    }
  }
}

/** The asker a window key reads as. */
function askerOf(key: WindowKey): MemoryAsker {
  return { id: key.askerId, tier: key.tier, ...(key.officer === true ? { officer: true } : {}) };
}

/** Whether a stored row passes the rank filter of a read scope: exec rows need exec rows allowed, officer answers officer rows. */
function rankReadable(row: ChatMessageRecord, scope: ReadScope): boolean {
  if ((row.answerTier === 'exec' || row.answerRank === 'exec') && !scope.execRows) return false;
  return !(row.answerRank === 'officer' && !scope.officerRows);
}
