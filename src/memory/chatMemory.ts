import { createHash } from 'node:crypto';
import { TIER_RANK, type Access, type LookupLog, type Tier } from '../access';
import type { GroupKind } from '../accessRegister';
import { berlinDate, type Clock } from '../clock';
import { isReaction } from '../format/reactions';
import { tokenize } from '../knowledge/index';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { AnswerRank, ChatContextRow, ChatMessageQuery, ChatMessageRecord, ChatRowCursor, ConversationId, ConversationSummary, NewConversation, PrivateRows, PurgedConversations, SavedFact, Store, StoredSource } from '../store/types';
import { STATUS_ASK_RETENTION_DAYS } from '../statusRoundRules';
import { singleLine, truncate } from '../text';
import { BOT_LABEL, BOT_NAME, FILE_MARKER_PATTERN, HISTORY_MAX_ROWS, MEMORY_DAYS, MEMORY_MS, OLDER_MESSAGES, RECENT_MAX_CHARS, RECENT_MESSAGES, SUMMARY_STEP_ROWS, UNDO_MS, WINDOW_DAYS, WINDOW_MAX_CHARS, WINDOW_MS } from './constants';
import { ConversationSummaries, type RowReader } from './conversationSummary';
import { cutHistory, estimateTokens, uncachedCut } from './history';
import { cardMark, contextLine, senderLabel, transcript, type ContextLine } from './lines';
import { registerName } from './names';
import { MemoryAccess, type AccessCheck, type MemoryAsker, type ReadScope } from './memoryAccess';
import { typedBy } from '../notes/said';
import { CLOSED_ANSWER_LINE, drawnFromChats, newDecision, originsJudge, type AnswerOrigins, type OriginsJudge, type PageReads } from '../pages/pageAccess';
import { summaryEvidence } from '../summaries/summaryAccess';
import { isSummaryLine } from '../summaries/summaryPage';

export { MEMORY_DAYS, MEMORY_MS, OLDER_MESSAGES, RECENT_MAX_CHARS, RECENT_MESSAGES, WINDOW_DAYS, WINDOW_MAX_CHARS, WINDOW_MS };

// Discussion memory: the chat messages RaisBobo keeps for MEMORY_DAYS days, who may
// recall which of them, who may make it forget one, and the daily purge.

/** The most messages one recall returns. */
export const RECALL_LIMIT = 20;
/** The longest text of one recalled message, in characters. */
export const RECALL_TEXT_MAX = 500;
/** The most other separate chats a private turn is told of, and the most estimated tokens of their lines. */
export const OTHER_CHATS_MAX = 8;
export const OTHER_CHATS_MAX_TOKENS = 200;
/** The most conversations read for them: threads stand among the chats. */
const OTHER_CHATS_READ = 200;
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

/** A conversation title as the models read it: in quotes on one line, so no title can end its own label. */
const quotedTitle = (title: string): string => JSON.stringify(singleLine(title));

/** How a conversation of the person asking is named beside a message of it: their main chat, a separate chat or a thread. */
function conversationLabel(conversation: ChatMessageRecord['conversation']): string {
  if (conversation === undefined) return 'your main chat';
  return `your ${conversation.kind} ${quotedTitle(conversation.title)}`;
}

/** Whether a `conversationLabel` names a thread. */
export const isThreadLabel = (label: string): boolean => label.startsWith('your thread ');

/** One recalled message, newest first in a recall. */
export interface RecalledMessage {
  /** `<chatId>:<messageId>`: how a person or the model names this message to forget or save it. */
  ref: string;
  chatId: number;
  messageId: number;
  date: Date;
  chatTitle: string | null;
  /** On a message of another conversation of the asker's private chat than the one asked from: which one, as `conversationLabel` words it. */
  elsewhere?: string;
  senderName: string;
  /** The person asking wrote it: no forward they passed on (`typedBy`). */
  own?: true;
  /** The stored text, cut to RECALL_TEXT_MAX characters. */
  text: string;
  /** The message carries a photo, an image or a document that can be opened. */
  file?: true;
}

/** One row of a search, with the `elsewhere` of its recalled message. */
interface FoundRow {
  row: ChatMessageRecord;
  elsewhere?: string;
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
  /** The highest rank of the bot's rows this turn may read, by the lookup the rows were read under. */
  rank: AnswerRank;
}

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
  /** What the Mini App shows the asker instead of a redacted card text; only for a card in a private chat. */
  shownText?: string;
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
  /** The chats whose files the answer was drawn from, or a summary's chats. */
  sourceChatIds?: readonly number[];
  /** The sources the answer lists; judged for each reader when they are read. */
  sources?: readonly StoredSource[];
}

/** What the rows of a context read and the stored messages were drawn from. The row of a summary is told by its neutral line. */
export const rowOrigins = ({ text, rank, sourceChatIds, originChatId }: Pick<ChatContextRow, 'text' | 'rank' | 'sourceChatIds' | 'originChatId'>): AnswerOrigins => ({ ...(isSummaryLine(text) ? { kind: 'summary' } : {}), rank: rank ?? null, sourceChatIds, originChatId });
export const messageOrigins = (row: ChatMessageRecord): AnswerOrigins =>
  ({ ...(isSummaryLine(row.text) ? { kind: 'summary' } : {}), rank: row.answerRank ?? null, sourceChatIds: row.answerSourceChatIds, originChatId: row.answerOriginChatId });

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
  /** The running summaries of the private conversations. */
  readonly summaries: ConversationSummaries;

  constructor(private readonly options: ChatMemoryOptions) {
    const { store, clock, logger } = options;
    this.policy = this.policyOn(options.access);
    this.summaries = new ConversationSummaries({
      store,
      clock,
      logger,
      // The question itself is no exception here: its own row can stand before the start.
      reader: (key) => this.reader({ ...key, messageId: 0, siblingIds: [] }, true),
      toLines: (rows) => this.toLines(rows),
    });
  }

  private policyOn(access: Access): MemoryAccess {
    const { doorChatId } = this.options;
    return new MemoryAccess({ access, ...(doorChatId === undefined ? {} : { doorChatId }) });
  }

  /**
   * The names of these senders by Telegram id: people.json first, then the register, whose names nobody checked are
   * left out. It names a sender and gives no access. A failed register read costs those names only.
   */
  private async namesOf(senderIds: readonly (number | null)[]): Promise<(senderId: number | null) => string | undefined> {
    const { people, store, logger } = this.options;
    const unlisted = [...new Set(senderIds.filter((id): id is number => id !== null && people.byTelegramId(id) === undefined))];
    let registered = new Map<number, string>();
    try {
      if (unlisted.length > 0) registered = await store.registerNamesByTelegramId(unlisted, { confirmed: true });
    } catch (error) {
      logError(logger, error, 'memory_names_failed');
    }
    return (senderId) => {
      if (senderId === null) return undefined;
      return people.byTelegramId(senderId)?.name ?? registerName(registered.get(senderId));
    };
  }

  private async toLines(rows: readonly ChatContextRow[]): Promise<ContextLine[]> {
    const nameOf = await this.namesOf(rows.map((row) => (row.bot ? null : row.senderId)));
    return rows.map((row) => this.toLine(row, row.bot ? undefined : nameOf(row.senderId)));
  }

  private toLine(row: ChatContextRow, person: string | undefined): ContextLine {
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
      ...(row.cardAskerId === undefined ? {} : { cardAskerId: row.cardAskerId }),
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

  private async insert(message: ChatMessageRecord, shownText: string | null = null, stored?: () => void): Promise<void> {
    if (message.text.trim() === '') return;
    if (!(await this.policy.storable(message.chatId))) return;
    const { store } = this.options;
    await store.recordChatMessage(message, shownText);
    stored?.();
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
    return this.writeAnswer(row).then(() => undefined);
  }

  /** `recordAnswer`, giving back whether the row was written. */
  writeAnswer(row: AnswerRow): Promise<boolean> {
    let written = false;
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
          ...(row.sourceChatIds === undefined || row.sourceChatIds.length === 0 ? {} : { sourceChatIds: row.sourceChatIds }),
          ...(row.sources === undefined || row.sources.length === 0 ? {} : { sources: row.sources }),
        },
      }, row.shownText ?? null, () => (written = true));
    }).then(() => written);
  }

  /**
   * Updates the stored text after an edit, once every earlier write of the
   * message is done; an edit to empty text (a removed caption) is stored as
   * ''. Never stores a message that is not stored, and never changes one of a
   * chat that may not be stored now (a private chat of someone without a
   * tier). Never throws.
   */
  recordEdit(chatId: number, conversationId: ConversationId, messageId: number, text: string, shownText: string | null = null): Promise<void> {
    return this.inOrder(chatId, messageId, async () => {
      if (!(await this.policy.storable(chatId))) return;
      await this.options.store.editChatMessage(chatId, conversationId, messageId, text.trim() === '' ? '' : text, shownText);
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
    const read = await this.rows(key, this.ago(WINDOW_MS), CONTEXT_ROWS);
    if (read === null) return { recent: [], older: [] };
    const lines = await this.toLines(read.rows);
    return {
      recent: newestWithin(lines.slice(0, RECENT_MESSAGES), RECENT_MAX_CHARS),
      older: newestWithin(lines.slice(RECENT_MESSAGES, RECENT_MESSAGES + OLDER_MESSAGES), WINDOW_MAX_CHARS),
    };
  }

  /**
   * These lines of the window as they stand now: without the messages deleted since they were read, or closed to the asker,
   * and an edited one in its new words. A failed read gives nothing.
   */
  async stillStored(key: WindowKey, lines: readonly ContextLine[]): Promise<ContextLine[] | null> {
    if (lines.length === 0) return [];
    const since = new Date(Math.min(...lines.map((line) => line.date.getTime())));
    const read = await this.rows(key, since, HISTORY_MAX_ROWS + 1 + OLDER_MESSAGES);
    if (read === null) return null;
    const now = new Map((await this.toLines(read.rows)).map((line) => [line.messageId, line]));
    return lines.flatMap((line) => {
      const found = now.get(line.messageId);
      return found === undefined || found.text === '' ? [] : [found];
    });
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
    const none: ConversationHistory = { history: [], older: [], moved: false, start: null, summary: null, rank: 'member' };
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
    const read = await this.rows(key, mark !== null && mark.date < since ? mark.date : since, HISTORY_MAX_ROWS + 1 + OLDER_MESSAGES);
    if (read === null) return none;
    const { rows, rank } = read;
    const { history, left, start, moved } = cutHistory((await this.toLines(rows)).reverse(), mark, now, since);
    if (start !== null && start !== mark) {
      try {
        await store.setHistoryStart(key.chatId, key.conversationId, start, now);
      } catch (error) {
        logError(logger, error, 'history_start_failed');
      }
    }
    const cut = short ? uncachedCut(history, now) : 0;
    const summary = await this.summaries.stored(key, rank);
    return { history: history.slice(cut), older: leaving([...left, ...history.slice(0, cut)].filter((line) => line.date >= since)), moved, start, summary, rank };
  }

  /**
   * The messages ask_chat_history hands the history model, oldest first, under the same access rule as the window.
   * `recent` reads the short-term window, `deep` every message of the chat, conversation and thread kept for MEMORY_DAYS. Both
   * keep at most DEEP_MAX_CHARS of transcript. When the chat holds more, the messages a recall of `question` finds
   * in this chat and thread, or in another conversation of the person, go in first, then the newest messages up to the
   * cap. A failed read gives nothing.
   */
  async history(key: WindowKey, range: HistoryRange, question: string): Promise<ContextLine[]> {
    const judge = this.judgeFor(askerOf(key).id);
    const since = this.ago(range === 'deep' ? MEMORY_MS : WINDOW_MS);
    const read = await this.rows(key, since, range === 'deep' ? DEEP_ROWS : WINDOW_ROWS, judge);
    if (read === null || read.rows.length === 0) return [];
    const lines = await this.toLines(read.rows);
    if (transcript(lines).length <= DEEP_MAX_CHARS) return lines.reverse();
    let found: FoundRow[] = [];
    try {
      found = await this.search(askerOf(key), key.chatId, key.conversationId, { query: question, from: since, ...(key.inChat === true ? { inChat: true } : {}) }, judge);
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
    const nameOf = await this.namesOf(found.map(({ row }) => (row.bot === true ? null : row.senderId)));
    for (const { row, elsewhere } of found) {
      const own = row.chatId === key.chatId ? byId.get(row.messageId) : undefined;
      const line = elsewhere === undefined ? own : { ...this.toLine({ ...row, bot: row.bot === true, card: row.card === true }, row.bot === true ? undefined : nameOf(row.senderId)), elsewhere };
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

  /** The rows of one conversation dated `since` or later, for words made of them: oldest first, not judged, and `groupBound` on an answer whose text may not be used. */
  async dmForSummary(userId: number, conversationId: ConversationId, upTo: Exclude<Tier['kind'], 'none'>, since: Date): Promise<ChatContextRow[]> {
    return this.dmRows(userId, conversationId, upTo, since, SUMMARY_STEP_ROWS, undefined, true);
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
    forSummary = false,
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
      ...(forSummary ? { forSummary: true as const } : {}),
    });
    return forSummary ? rows : rows.reverse();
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

  /** Judges the answers of one read for one person, on one decision that is made only once an answer was drawn from other chats. */
  private judgeFor(personId: number): OriginsJudge {
    return originsJudge(() => newDecision({ access: this.options.access, memory: this }), personId);
  }

  /** The rows as their reader may have them: an answer that is not proven open to them keeps its place with a neutral line and nothing of its own. */
  private async withoutClosed(rows: readonly ChatContextRow[], judge: OriginsJudge): Promise<ChatContextRow[]> {
    return Promise.all(
      rows.map(async (row) => {
        if ((await judge(rowOrigins(row))) === 'open') return row;
        const { pageId: _page, sources: _sources, ...rest } = row;
        return { ...rest, text: CLOSED_ANSWER_LINE };
      }),
    );
  }

  /** The rows of the key's chat, conversation and thread dated `since` or later, newest first, with the rank they were read at, or null when the asker may not read them or the read failed. */
  private async rows(key: WindowKey, since: Date, limit: number, judge = this.judgeFor(askerOf(key).id)): Promise<{ rows: ChatContextRow[]; rank: AnswerRank } | null> {
    try {
      const reader = await this.reader(key);
      return reader === null ? null : { rows: await this.withoutClosed(await reader.rows(since, limit), judge), rank: reader.rank };
    } catch (error) {
      logError(this.options.logger, error, 'memory_window_failed');
      return null;
    }
  }

  /**
   * What the asker may read of the key's chat, decided by one lookup of their access; null when that is nothing. Its rows are
   * not judged by what they were drawn from: `rows` does that, and the running summary takes nothing of such an answer at all.
   */
  private async reader(key: WindowKey, forSummary = false): Promise<RowReader | null> {
    const { chats, execRows, officerRows } = await this.policy.scope(askerOf(key), key.chatId, {
      fresh: false,
      ...(key.inChat === true ? { inChat: true } : {}),
    });
    if (!chats.includes(key.chatId)) return null;
    const siblings = new Set(key.siblingIds ?? []);
    return {
      rank: execRows ? 'exec' : officerRows ? 'officer' : 'member',
      rows: async (since, limit) => {
        const found = await this.options.store.chatContext({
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
      },
    };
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
   * the same chats and range follow the text matches, whatever their words. An
   * answer drawn from other chats is found only while the asker may read them
   * (`judgeOrigins`), and takes no place of the limit otherwise. Asked in the main chat or a separate chat, every
   * conversation of the asker's private chat is searched, each row under the same rank and origin rules, but for answers
   * drawn from other chats, which only their own conversation finds; asked in a thread, of the private chat that thread
   * alone.
   */
  async recall(asker: MemoryAsker, askedIn: number, conversationId: ConversationId, query: RecallQuery): Promise<RecalledMessage[]> {
    const found = await this.search(asker, askedIn, conversationId, query, this.judgeFor(asker.id));
    const nameOf = await this.namesOf(found.map(({ row }) => (row.bot === true ? null : row.senderId)));
    return found.map(({ row, elsewhere }) => ({
      ref: `${row.chatId}:${row.messageId}`,
      chatId: row.chatId,
      messageId: row.messageId,
      date: row.date,
      chatTitle: row.chatTitle,
      ...(elsewhere === undefined ? {} : { elsewhere }),
      senderName: senderLabel({ bot: row.bot === true, person: row.bot === true ? undefined : nameOf(row.senderId), senderName: row.senderName }),
      ...(typedBy(row, asker.id) ? { own: true as const } : {}),
      // A card says what became of it wherever it is read, a search of the memory included.
      text: `${row.card === true ? cardMark(row.cardState) : ''}${truncate(row.text, RECALL_TEXT_MAX)}`,
      ...(row.bot !== true && noteCarriesFile(row) ? { file: true as const } : {}),
    }));
  }

  /** Which conversations of the asker's private chat a search asked from this one reads. One that is not theirs, or gone, is no way to the others. */
  private async privateRows(asker: MemoryAsker, askedIn: number, conversationId: ConversationId): Promise<PrivateRows> {
    if (askedIn !== asker.id) return { only: null };
    if (conversationId === null) return 'all';
    return (await this.options.store.getConversation(asker.id, conversationId))?.kind === 'chat' ? 'all' : { only: conversationId };
  }

  /** The rows of a `recall`. */
  private async search(asker: MemoryAsker, askedIn: number, conversationId: ConversationId, query: RecallQuery, judge: OriginsJudge): Promise<FoundRow[]> {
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
      privateRows: await this.privateRows(asker, askedIn, conversationId),
      terms,
      since,
      // Excluded rows can take slots of the limit, so each query reads that many more and the result is still full.
      limit: RECALL_LIMIT + (query.exclude?.size ?? 0),
      includeExecRows: execRows,
      includeOfficerRows: officerRows,
      ...(query.filesOnly === true ? { filesOnly: true } : {}),
      ...(query.to === undefined ? {} : { until: query.to }),
    };
    const isElsewhere = (row: ChatMessageRecord): boolean => row.chatId > 0 && row.conversationId !== conversationId;
    // Answers closed to the asker take slots of the limit too, and how many is known only once they are judged: then more is read.
    const search = async (wanted: Pick<ChatMessageQuery, 'match' | 'senderIds'> & { terms?: string[] }): Promise<ChatMessageRecord[]> => {
      for (let limit = base.limit; ; limit *= 4) {
        const found = await this.options.store.searchChatMessages({ ...base, ...wanted, limit });
        const kept = found.filter((row) => query.exclude?.has(`${row.chatId}:${row.messageId}`) !== true);
        const verdicts = await Promise.all(kept.map((row) => judge(messageOrigins(row))));
        // The answer that uses a recalled one is not bound to its chats, so one of another conversation stays where its bound holds.
        const open = kept.filter((row, index) => verdicts[index] === 'open' && !(isElsewhere(row) && drawnFromChats(messageOrigins(row))));
        if (open.length >= RECALL_LIMIT || found.length < limit) return open;
      }
    };
    let rows = terms.length === 0 && !everyFile ? [] : await search({ match: 'all' });
    if (terms.length > 1 && (rows.length === 0 || (query.fill === true && rows.length < RECALL_LIMIT))) {
      const seen = new Set(rows.map((row) => `${row.chatId}:${row.messageId}`));
      const more = (await search({ match: 'any' })).filter((row) => !seen.has(`${row.chatId}:${row.messageId}`));
      rows = [...rows, ...more];
    }
    if (named.length > 0 && rows.length < RECALL_LIMIT) {
      const seen = new Set(rows.map((row) => `${row.chatId}:${row.messageId}`));
      const theirs = (await search({ terms: [], match: 'all', senderIds: named })).filter(
        (row) => !seen.has(`${row.chatId}:${row.messageId}`),
      );
      rows = [...rows, ...theirs];
    }
    const allowed = new Set(chats);
    return rows
      .filter((row) => allowed.has(row.chatId) && row.date >= floor && row.text.trim() !== '')
      .slice(0, RECALL_LIMIT)
      .map((row) => (isElsewhere(row) ? { row, elsewhere: conversationLabel(row.conversation) } : { row }));
  }

  /**
   * The other separate chats of the person, newest first, one line each: the title in quotes and the Berlin date of the
   * last message. None in a group, in a thread and for an excluded chat. A failed read throws.
   */
  async otherChats({ chatId, conversationId, askerId }: Pick<WindowKey, 'chatId' | 'conversationId' | 'askerId'>): Promise<string[]> {
    if (chatId !== askerId || this.policy.excluded(chatId)) return [];
    const chats = (await this.options.store.listConversations(askerId, OTHER_CHATS_READ)).filter((row) => row.kind === 'chat');
    if (conversationId !== null && !chats.some((row) => row.id === conversationId)) return [];
    const lines: string[] = [];
    let tokens = 0;
    for (const { title, lastMessageAt } of chats.filter((row) => row.id !== conversationId).slice(0, OTHER_CHATS_MAX)) {
      const line = `${quotedTitle(title)}, ${berlinDate(lastMessageAt)}`;
      tokens += estimateTokens(line);
      if (tokens > OTHER_CHATS_MAX_TOKENS) break;
      lines.push(line);
    }
    return lines;
  }

  /**
   * One stored message the asker may recall, asked in `askedIn` and its
   * conversation: its chat is in the asker's scope right now, a message of the
   * private chat is in that same conversation, it is not one of the bot's rows stored
   * under the exec tier unless the scope allows exec rows, and it is younger
   * than MEMORY_DAYS. Null otherwise, for a message that is not stored, and
   * for an answer drawn from other chats that is not proven open to the asker.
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
    const judge = this.judgeFor(asker.id);
    return Promise.all(
      messages.map(async ({ chatId, messageId }) => {
        if (!scope.chats.includes(chatId)) return null;
        const row = await this.options.store.getChatMessage(chatId, conversationId, messageId);
        return row && rankReadable(row, scope) && row.date >= floor && (await judge(messageOrigins(row))) === 'open' ? row : null;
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
   * Checks that refuse need no store call come first. An answer drawn from
   * other chats that is not proven open to the asker may be forgotten still;
   * it comes back with the neutral line for its text.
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
    const options = { fresh: opts.fresh, ...(opts.log === undefined ? {} : { log: opts.log }) };
    const facts: ForgetFacts = own
      ? { askerId: asker.id, message, chatKind: undefined, execInChat: false, memberOfChat: false }
      : {
          askerId: asker.id,
          message,
          chatKind: access.group(chatId)?.kind,
          execInChat: (await access.execIn(asker.id, chatId, options)) !== null,
          memberOfChat: chatId > 0 ? chatId === asker.id : await access.inGroup(asker.id, chatId, options),
        };
    if (!mayForget(facts)) return null;
    return (await this.judgeFor(asker.id)(messageOrigins(message))) === 'open' ? message : { ...message, text: CLOSED_ANSWER_LINE };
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
      const changes = await store.notes.sweep(now);
      if (changes > 0) logger.info({ event: 'note_changes_swept', changes }, 'ended note changes cleared');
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
      // Tasks for several people, counted from when their main task was closed.
      const sharedTasks = await store.purgeSharedTasks(before);
      const statusAsks = await store.purgeStatusAsks(new Date(now.getTime() - STATUS_ASK_RETENTION_DAYS * 24 * 60 * 60 * 1000));
      await store.finishJobRun(key, now);
      logger.info({ event: 'memory_purged', count, conversations, conversationMessages: messages, conversationPages: pages, polls, reminders, ideas, statusAsks, sharedTasks }, 'chat memory purged');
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
