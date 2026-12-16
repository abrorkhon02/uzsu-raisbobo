import type { Access } from '../access';
import type { GroupKind } from '../accessRegister';
import { berlinDate, type Clock } from '../clock';
import { tokenize } from '../knowledge/index';
import { logError, type Logger } from '../logger';
import type { ChatMessageRecord, SavedFact, Store } from '../store/types';
import { truncate } from '../text';
import { MemoryAccess, type AccessCheck, type MemoryAsker } from './memoryAccess';

// Discussion memory: the chat messages RaisBobo keeps for 90 days, who may
// recall which of them, who may make it forget one, and the daily purge.

/** How long a chat message is kept and can be recalled. */
export const MEMORY_DAYS = 90;
export const MEMORY_MS = MEMORY_DAYS * 24 * 60 * 60 * 1000;
/** The most messages one recall returns. */
export const RECALL_LIMIT = 20;
/** The longest text of one recalled message, in characters. */
export const RECALL_TEXT_MAX = 500;
/** The most saved facts one knowledge search returns. */
export const SAVED_FACT_LIMIT = 5;
/** How far back the short-term window reaches. */
export const WINDOW_DAYS = 7;
export const WINDOW_MS = WINDOW_DAYS * 24 * 60 * 60 * 1000;
/** The most characters of exchanges the window hands the model: about 25k tokens at 4 characters a token. */
export const WINDOW_MAX_CHARS = 100_000;
/** The most of the bot's rows one window read fetches. */
const WINDOW_ROWS = 500;
/** Marks a confirmation card among the bot's lines of an exchange. */
export const CARD_PREFIX = '[card] ';
/** The sender name stored with the bot's own rows. */
export const BOT_NAME = 'RaisBobo';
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
  /** The stored text, cut to RECALL_TEXT_MAX characters. */
  text: string;
}

export interface RecallQuery {
  query: string;
  /** Earliest date to search; never earlier than MEMORY_DAYS ago. */
  from?: Date;
  /** Latest date to search. */
  to?: Date;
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

/** Where the short-term window is read: one asker's exchanges in one chat and thread, in one tier's key space. */
export interface WindowKey {
  chatId: number;
  threadId: number | null;
  askerId: number;
  tier: 'exec' | 'member';
  /** The message being answered right now; its own exchange is left out. */
  messageId: number;
}

/** One exchange of the window: the asker's message and everything the bot sent in reply. */
export interface WindowExchange {
  question: string;
  answer: string;
}

/** One thing the bot sent to answer an asker: where it went, its plain text and the question it answers. */
export interface AnswerRow {
  chatId: number;
  threadId: number | null;
  messageId: number;
  chatTitle: string | null;
  text: string;
  /** The id of the asker's message it answers. */
  replyTo: number;
  askerId: number;
  tier: 'exec' | 'member';
  card?: boolean;
}

export type ForgetResult = 'forgotten' | 'not_found';

export interface ChatMemoryOptions {
  store: Store;
  access: Access;
  clock: Clock;
  logger: Logger;
  /** The door's member chat, searched like a configured group. */
  doorChatId?: number;
}

export class ChatMemory {
  /** The one access policy every read, store and forget goes through. */
  private readonly policy: MemoryAccess;

  constructor(private readonly options: ChatMemoryOptions) {
    this.policy = new MemoryAccess({
      access: options.access,
      ...(options.doorChatId === undefined ? {} : { doorChatId: options.doorChatId }),
    });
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
    await this.options.store.recordChatMessage(message);
  }

  /**
   * Stores one of the bot's own answers, tied to the exchange it belongs to,
   * only while the asker may read the chat it went to at the tier it was
   * answered in: an answer to the member tier in an exec group is never
   * stored. Never throws.
   */
  recordAnswer(row: AnswerRow): Promise<void> {
    return this.inOrder(row.chatId, row.messageId, async () => {
      const chats = await this.policy.readableChats({ id: row.askerId, tier: row.tier }, row.chatId, { fresh: false });
      if (!chats.includes(row.chatId)) return;
      await this.insert({
        chatId: row.chatId,
        threadId: row.threadId,
        messageId: row.messageId,
        senderId: null,
        senderName: BOT_NAME,
        chatTitle: row.chatTitle,
        date: this.options.clock(),
        text: row.text,
        answer: { replyTo: row.replyTo, askerId: row.askerId, tier: row.tier, card: row.card ?? false },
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
  recordEdit(chatId: number, messageId: number, text: string): Promise<void> {
    return this.inOrder(chatId, messageId, async () => {
      if (!(await this.policy.storable(chatId))) return;
      await this.options.store.editChatMessage(chatId, messageId, text.trim() === '' ? '' : text);
    });
  }

  /**
   * The asker's exchanges with the bot in this chat and thread over the last WINDOW_DAYS days, oldest first, read
   * from the stored messages: the asker's message and the bot's replies to it (card lines marked). The newest
   * exchanges are kept while the total stays within WINDOW_MAX_CHARS. A chat the asker may not read at the key's
   * tier has no window: an excluded chat, and the member tier in an exec group. The bot's rows stored under the exec
   * tier are left out unless the scope allows exec rows. A failed read is logged and gives an empty window, so an
   * answer never waits on it.
   */
  async window(key: WindowKey): Promise<WindowExchange[]> {
    const { store, clock, logger } = this.options;
    let rows;
    try {
      const { chats, execRows } = await this.policy.scope({ id: key.askerId, tier: key.tier }, key.chatId, { fresh: false });
      if (!chats.includes(key.chatId)) return [];
      rows = await store.chatWindow({
        chatId: key.chatId,
        threadId: key.threadId,
        askerId: key.askerId,
        tier: key.tier,
        since: new Date(clock().getTime() - WINDOW_MS),
        excludeMessageId: key.messageId,
        limit: WINDOW_ROWS,
        includeExecRows: execRows,
      });
    } catch (error) {
      logError(logger, error, 'memory_window_failed');
      return [];
    }
    const exchanges = new Map<number, { question: string; lines: { id: number; text: string }[] }>();
    for (const row of rows) {
      const exchange = exchanges.get(row.questionId) ?? { question: row.question, lines: [] };
      exchange.lines.push({ id: row.answerId, text: row.card ? `${CARD_PREFIX}${row.answer}` : row.answer });
      exchanges.set(row.questionId, exchange);
    }
    const newestFirst = [...exchanges.entries()].sort((a, b) => b[0] - a[0]);
    const kept: WindowExchange[] = [];
    let size = 0;
    for (const [, exchange] of newestFirst) {
      const answer = exchange.lines.sort((a, b) => a.id - b.id).map((line) => line.text).join('\n');
      size += exchange.question.length + answer.length;
      if (size > WINDOW_MAX_CHARS) break;
      kept.unshift({ question: exchange.question, answer });
    }
    return kept;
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
   * RECALL_LIMIT, newest first, none older than MEMORY_DAYS. The bot's rows
   * answering the exec tier are left out unless the request and the live
   * tier are both exec. Every term must match; when that finds nothing, any
   * term may. A query without a usable term finds nothing, and a message
   * whose text was edited away is never recalled.
   */
  async recall(asker: MemoryAsker, askedIn: number, query: RecallQuery): Promise<RecalledMessage[]> {
    const terms = [...new Set(tokenize(query.query))].slice(0, MAX_TERMS);
    if (terms.length === 0) return [];
    const { chats, execRows } = await this.policy.scope(asker, askedIn, { fresh: false });
    if (chats.length === 0) return [];
    const floor = new Date(this.options.clock().getTime() - MEMORY_MS);
    const since = query.from !== undefined && query.from > floor ? query.from : floor;
    if (query.to !== undefined && query.to < since) return [];
    const base = {
      chatIds: chats,
      terms,
      since,
      limit: RECALL_LIMIT,
      includeExecRows: execRows,
      ...(query.to === undefined ? {} : { until: query.to }),
    };
    let rows = await this.options.store.searchChatMessages({ ...base, match: 'all' });
    if (rows.length === 0 && terms.length > 1) rows = await this.options.store.searchChatMessages({ ...base, match: 'any' });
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
        senderName: row.senderName,
        text: truncate(row.text, RECALL_TEXT_MAX),
      }));
  }

  /**
   * One stored message the asker may recall, asked in `askedIn`: its chat is
   * in the asker's scope right now, it is not one of the bot's rows stored
   * under the exec tier unless the scope allows exec rows, and it is younger
   * than MEMORY_DAYS. Null otherwise, and for a message that is not stored.
   */
  async readable(asker: MemoryAsker, askedIn: number, chatId: number, messageId: number, opts: AccessCheck = { fresh: false }): Promise<ChatMessageRecord | null> {
    const { chats, execRows } = await this.policy.scope(asker, askedIn, opts);
    if (!chats.includes(chatId)) return null;
    const row = await this.options.store.getChatMessage(chatId, messageId);
    if (!row || (row.answerTier === 'exec' && !execRows)) return null;
    if (row.date < new Date(this.options.clock().getTime() - MEMORY_MS)) return null;
    return row;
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
   * From a private chat, only the asker's own. The message's chat must be in
   * the asker's scope right now, own message or not, and one of the bot's
   * rows stored under the exec tier needs a scope that allows exec rows. The
   * member tier never reaches an exec group, asked there or named from
   * elsewhere, and forgets only its own messages. Then `mayForget` decides.
   * Checks that refuse need no store call come first.
   */
  async forgettable(asker: MemoryAsker, askedIn: number, chatId: number, messageId: number, opts: AccessCheck = { fresh: false }): Promise<ChatMessageRecord | null> {
    const { store, access } = this.options;
    if (askedIn < 0 ? chatId !== askedIn : askedIn !== asker.id) return null;
    if (asker.tier === 'member' && (this.policy.isExecGroup(askedIn) || this.policy.isExecGroup(chatId))) return null;
    const { chats, execRows } = await this.policy.scope(asker, askedIn, opts);
    if (!chats.includes(chatId)) return null;
    const message = await store.getChatMessage(chatId, messageId);
    if (!message || (message.answerTier === 'exec' && !execRows)) return null;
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
  async forget(asker: MemoryAsker, askedIn: number, chatId: number, messageId: number, opts: AccessCheck = { fresh: false }): Promise<ForgetResult> {
    if (!(await this.forgettable(asker, askedIn, chatId, messageId, opts))) return 'not_found';
    return (await this.options.store.deleteChatMessage(chatId, messageId)) ? 'forgotten' : 'not_found';
  }

  /**
   * The daily purge: deletes every message older than MEMORY_DAYS, once per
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
      const count = await store.purgeChatMessages(new Date(now.getTime() - MEMORY_MS));
      await store.finishJobRun(key, now);
      logger.info({ event: 'memory_purged', count }, 'chat memory purged');
      return count;
    } catch (error) {
      await store.failJobRun(key).catch((failError: unknown) => logError(logger, failError, 'memory_purge_failed'));
      logError(logger, error, 'memory_purge_failed');
      return null;
    }
  }
}
