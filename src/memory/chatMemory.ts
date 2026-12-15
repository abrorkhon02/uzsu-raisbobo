import type { Access } from '../access';
import type { GroupKind } from '../accessRegister';
import { berlinDate, type Clock } from '../clock';
import { tokenize } from '../knowledge/index';
import { logError, type Logger } from '../logger';
import type { ChatMessageRecord, SavedFact, Store } from '../store/types';
import { truncate } from '../text';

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
  constructor(private readonly options: ChatMemoryOptions) {}

  /** Chats whose messages are never stored or recalled. */
  private get excluded(): ReadonlySet<number> {
    return new Set(this.options.access.register.memory?.exclude ?? []);
  }

  /** The configured groups and the door chat, each once. */
  private knownGroups(): number[] {
    const ids = this.options.access.register.groups.map((group) => group.chatId);
    if (this.options.doorChatId !== undefined) ids.push(this.options.doorChatId);
    return [...new Set(ids)];
  }

  /**
   * Whether a message of this chat may be stored: never for an excluded chat;
   * a group only when it is configured; a private chat only when the person
   * has a tier right now.
   */
  private async storable(chatId: number): Promise<boolean> {
    if (this.excluded.has(chatId)) return false;
    if (chatId < 0) return this.knownGroups().includes(chatId);
    return (await this.options.access.tier(chatId)).kind !== 'none';
  }

  /** Stores a received message or a sent answer. Never throws: a failure is logged and the answer goes on. */
  async record(message: ChatMessageRecord): Promise<void> {
    try {
      if (message.text.trim() === '') return;
      if (!(await this.storable(message.chatId))) return;
      await this.options.store.recordChatMessage(message);
    } catch (error) {
      logError(this.options.logger, error, 'memory_record_failed');
    }
  }

  /** Stores one of the bot's own answers, tied to the exchange it belongs to. Never throws. */
  async recordAnswer(row: AnswerRow): Promise<void> {
    await this.record({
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
  }

  /** Updates the stored text after an edit; never stores a message that is not stored. Never throws. */
  async recordEdit(chatId: number, messageId: number, text: string): Promise<void> {
    try {
      if (this.excluded.has(chatId) || text.trim() === '') return;
      await this.options.store.editChatMessage(chatId, messageId, text);
    } catch (error) {
      logError(this.options.logger, error, 'memory_record_failed');
    }
  }

  /**
   * The asker's exchanges with the bot in this chat and thread over the last WINDOW_DAYS days, oldest first, read
   * from the stored messages: the asker's message and the bot's replies to it (card lines marked). The newest
   * exchanges are kept while the total stays within WINDOW_MAX_CHARS. A chat in `memory.exclude` has no window.
   * A failed read is logged and gives an empty window, so an answer never waits on it.
   */
  async window(key: WindowKey): Promise<WindowExchange[]> {
    const { store, clock, logger } = this.options;
    if (this.excluded.has(key.chatId)) return [];
    let rows;
    try {
      rows = await store.chatWindow({
        chatId: key.chatId,
        threadId: key.threadId,
        askerId: key.askerId,
        tier: key.tier,
        since: new Date(clock().getTime() - WINDOW_MS),
        excludeMessageId: key.messageId,
        limit: WINDOW_ROWS,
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
   * The chats the asker may recall from, asked in `chatId`. In a group: that
   * group alone, while the asker is a member of it. In the asker's own
   * private chat, for a person with a tier: that chat plus every configured
   * group the asker is a member of right now. Left, kicked and failed
   * membership checks count as not a member; excluded chats never count.
   */
  async visibleChats(askerId: number, chatId: number): Promise<number[]> {
    const { access } = this.options;
    const excluded = this.excluded;
    if (chatId < 0) {
      if (excluded.has(chatId) || !this.knownGroups().includes(chatId)) return [];
      return (await access.inGroup(askerId, chatId)) ? [chatId] : [];
    }
    if (chatId !== askerId) return [];
    if ((await access.tier(askerId)).kind === 'none') return [];
    const groups = this.knownGroups().filter((id) => !excluded.has(id));
    const member = await Promise.all(groups.map((id) => access.inGroup(askerId, id)));
    return [...(excluded.has(askerId) ? [] : [askerId]), ...groups.filter((_, index) => member[index])];
  }

  /**
   * Messages matching the query from the chats the asker may recall, at most
   * RECALL_LIMIT, newest first, none older than MEMORY_DAYS. Every term must
   * match; when that finds nothing, any term may.
   */
  async recall(askerId: number, chatId: number, query: RecallQuery): Promise<RecalledMessage[]> {
    const chats = await this.visibleChats(askerId, chatId);
    if (chats.length === 0) return [];
    const floor = new Date(this.options.clock().getTime() - MEMORY_MS);
    const since = query.from !== undefined && query.from > floor ? query.from : floor;
    if (query.to !== undefined && query.to < since) return [];
    const terms = [...new Set(tokenize(query.query))].slice(0, MAX_TERMS);
    const base = { chatIds: chats, terms, since, limit: RECALL_LIMIT, ...(query.to === undefined ? {} : { until: query.to }) };
    let rows = await this.options.store.searchChatMessages({ ...base, match: 'all' });
    if (rows.length === 0 && terms.length > 1) rows = await this.options.store.searchChatMessages({ ...base, match: 'any' });
    const allowed = new Set(chats);
    return rows
      .filter((row) => allowed.has(row.chatId) && row.date >= floor)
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
   * one of `visibleChats` right now and it is younger than MEMORY_DAYS.
   * Null otherwise, and for a message that is not stored.
   */
  async readable(askerId: number, askedIn: number, chatId: number, messageId: number): Promise<ChatMessageRecord | null> {
    if (!(await this.visibleChats(askerId, askedIn)).includes(chatId)) return null;
    const row = await this.options.store.getChatMessage(chatId, messageId);
    if (!row || row.date < new Date(this.options.clock().getTime() - MEMORY_MS)) return null;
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
   * Deletes one stored message when `mayForget` allows the asker. A missing
   * message and a refused one give the same answer, so a refusal never tells
   * whether the message exists. `ownOnly` refuses every message the asker
   * did not send.
   */
  async forget(askerId: number, chatId: number, messageId: number, ownOnly = false): Promise<ForgetResult> {
    const { store, access } = this.options;
    const message = await store.getChatMessage(chatId, messageId);
    if (!message) return 'not_found';
    const own = message.senderId !== null && message.senderId === askerId;
    // The member tier forgets only its own messages, whatever the exec rule would allow elsewhere.
    if (ownOnly && !own) return 'not_found';
    const facts: ForgetFacts = own
      ? { askerId, message, chatKind: undefined, execInChat: false, memberOfChat: false }
      : {
          askerId,
          message,
          chatKind: access.group(chatId)?.kind,
          execInChat: (await access.execIn(askerId, chatId)) !== null,
          memberOfChat: chatId > 0 ? chatId === askerId : await access.inGroup(askerId, chatId),
        };
    if (!mayForget(facts)) return 'not_found';
    return (await store.deleteChatMessage(chatId, messageId)) ? 'forgotten' : 'not_found';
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
