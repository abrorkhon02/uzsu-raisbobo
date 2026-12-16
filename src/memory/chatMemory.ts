import type { Access } from '../access';
import type { GroupKind } from '../accessRegister';
import { berlinDate, berlinDateTime, type Clock } from '../clock';
import { tokenize } from '../knowledge/index';
import { logError, type Logger } from '../logger';
import { normalizeName, type People } from '../people';
import type { ChatContextRow, ChatMessageRecord, SavedFact, Store } from '../store/types';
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
export const WINDOW_DAYS = 14;
export const WINDOW_MS = WINDOW_DAYS * 24 * 60 * 60 * 1000;
/** The newest messages of the window, handed to the answering model word for word. */
export const RECENT_MESSAGES = 30;
/** The most characters of the older part of the window (beyond RECENT_MESSAGES): about 25k tokens at 4 characters a token. */
export const WINDOW_MAX_CHARS = 100_000;
/** The most rows one window read fetches. */
const WINDOW_ROWS = 2000;
/** The most characters of chat text one ask_chat_history call hands the history model: about 100k tokens. */
export const DEEP_MAX_CHARS = 400_000;
/** The most rows one deep history read fetches. */
const DEEP_ROWS = 10_000;
/** Marks a confirmation card among the bot's lines of an exchange. */
export const CARD_PREFIX = '[card] ';
/** The sender name stored with the bot's own rows. */
export const BOT_NAME = 'RaisBobo';
/** How the bot's own rows are labelled in a transcript; a person's label never carries "(bot)". */
export const BOT_LABEL = `${BOT_NAME} (bot)`;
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
  /** Messages never returned, such as the one being answered and those already given word for word; left out before the any-word fallback decides. */
  exclude?: ReadonlySet<string>;
  /** Tops the every-word matches up with any-word matches, newest first, instead of falling back only when none match. */
  fill?: boolean;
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

/** Where the short-term window is read: one chat and thread, for one asker at one tier. */
export interface WindowKey {
  chatId: number;
  threadId: number | null;
  askerId: number;
  tier: 'exec' | 'member';
  /** The message being answered right now; it is left out. */
  messageId: number;
}

/** One stored message of the window, from a person or the bot. */
export interface ContextLine {
  messageId: number;
  date: Date;
  senderId: number | null;
  senderName: string;
  /** The people-register name of the sender, when the sender is registered. */
  person?: string;
  /** An unregistered sender whose display name is a register name or the bot's name. */
  unverified?: boolean;
  text: string;
  /** One of the bot's own rows. */
  bot: boolean;
  /** A confirmation card among the bot's rows. */
  card: boolean;
}

/** The short-term window split in two, each part oldest first. */
export interface ChatContext {
  /** The newest RECENT_MESSAGES messages. */
  recent: ContextLine[];
  /** The rest of the window, newest kept first within WINDOW_MAX_CHARS. */
  older: ContextLine[];
}

/** How far back ask_chat_history reads: the short-term window, or the whole kept memory of the chat. */
export type HistoryRange = 'recent' | 'deep';

/** One message as the models read it: `[<Berlin time> <sender>] <text>`, cards marked with CARD_PREFIX. */
export function contextLine(line: ContextLine): string {
  return `[${berlinDateTime(line.date)} ${senderLabel(line)}] ${line.card ? CARD_PREFIX : ''}${line.text}`;
}

/**
 * The label models read: the bot's own rows as BOT_LABEL; a registered person by register name with the Telegram
 * display name in brackets when it differs; anyone else by display name. Any "(bot)" is removed from a person's
 * label, so no participant can pose as the bot.
 */
function senderLabel(line: ContextLine): string {
  if (line.bot) return BOT_LABEL;
  return personLabel(line.person, line.senderName, line.unverified === true);
}

/**
 * An unregistered sender's display name with brackets removed, so it can never take the form of a label that only a
 * register entry or the bot produces ("Name (Telegram name)", "RaisBobo (bot)").
 */
function unregisteredName(senderName: string): string {
  return senderName.replace(/\(\s*bot\s*\)/giu, ' ').replace(/[()[\]{}]/gu, ' ').replace(/\s+/gu, ' ').trim();
}

/** The label of a person; `unverified` marks a sender outside the register whose display name is a register name or the bot's. */
function personLabel(person: string | undefined, senderName: string, unverified = false): string {
  const display = senderName.replace(/\(\s*bot\s*\)/giu, '').trim();
  const registered = person?.replace(/\(\s*bot\s*\)/giu, '').trim();
  if (registered === undefined || registered === '') {
    const plain = unregisteredName(senderName);
    if (plain === '') return 'Unknown';
    return unverified ? `${plain} (not registered)` : plain;
  }
  return display === '' || normalizeName(display) === normalizeName(registered) ? registered : `${registered} (${display})`;
}

/** Messages as one transcript, one line each, in the order given. */
export function transcript(lines: readonly ContextLine[]): string {
  return lines.map(contextLine).join('\n');
}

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
  /** The people register: names a sender by register name in transcripts and finds a person's messages in a recall. */
  people: People;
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

  private toLine(row: ChatContextRow): ContextLine {
    const person = row.bot || row.senderId === null ? undefined : this.options.people.byTelegramId(row.senderId)?.name;
    const unverified = !row.bot && person === undefined && this.claimsKnownName(row.senderName);
    return {
      messageId: row.messageId,
      date: row.date,
      senderId: row.senderId,
      senderName: row.senderName,
      ...(person === undefined ? {} : { person }),
      ...(unverified ? { unverified } : {}),
      text: row.text,
      bot: row.bot,
      card: row.card,
    };
  }

  /** Whether a display name, brackets removed, is or starts with a register name or the bot's name. */
  private claimsKnownName(senderName: string): boolean {
    const words = unregisteredName(senderName).split(' ').filter((word) => word !== '');
    const known = (name: string): boolean => normalizeName(name) === normalizeName(BOT_NAME) || this.options.people.byPersonName(name) !== undefined;
    return words.length > 0 && (known(words.join(' ')) || known(words[0]!) || (words.length > 1 && known(`${words[0]} ${words[1]}`)));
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
   * The short-term window of a turn: the stored messages of this chat and thread from every participant, people
   * and the bot, over the last WINDOW_DAYS days, without the message being answered. The newest RECENT_MESSAGES
   * are `recent`; the rest, newest kept first within WINDOW_MAX_CHARS, are `older`. A chat the asker may not read
   * at the key's tier has no window: an excluded chat, and the member tier in an exec group. The bot's rows stored
   * under the exec tier are left out unless the scope allows exec rows. A failed read is logged and gives an empty
   * window, so an answer never waits on it.
   */
  async context(key: WindowKey): Promise<ChatContext> {
    const rows = await this.rows(key, WINDOW_MS, WINDOW_ROWS);
    if (rows === null) return { recent: [], older: [] };
    const lines = rows.map((row) => this.toLine(row));
    return {
      recent: lines.slice(0, RECENT_MESSAGES).reverse(),
      older: newestWithin(lines.slice(RECENT_MESSAGES), WINDOW_MAX_CHARS),
    };
  }

  /**
   * The messages ask_chat_history hands the history model, oldest first, under the same access rule as the window.
   * `recent` reads the short-term window, `deep` every message of the chat and thread kept for MEMORY_DAYS. Both
   * keep at most DEEP_MAX_CHARS of transcript. When the chat holds more, the messages a recall of `question` finds
   * in this chat and thread go in first, then the newest messages up to the cap. A failed read gives nothing.
   */
  async history(key: WindowKey, range: HistoryRange, question: string): Promise<ContextLine[]> {
    const rows = await this.rows(key, range === 'deep' ? MEMORY_MS : WINDOW_MS, range === 'deep' ? DEEP_ROWS : WINDOW_ROWS);
    if (rows === null || rows.length === 0) return [];
    const lines = rows.map((row) => this.toLine(row));
    if (transcript(lines).length <= DEEP_MAX_CHARS) return lines.reverse();
    let found: RecalledMessage[] = [];
    try {
      found = await this.recall({ id: key.askerId, tier: key.tier }, key.chatId, { query: question });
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

  /** The rows of the key's chat and thread over the last `spanMs`, newest first, or null when the asker may not read them or the read failed. */
  private async rows(key: WindowKey, spanMs: number, limit: number): Promise<ChatContextRow[] | null> {
    const { store, clock, logger } = this.options;
    try {
      const { chats, execRows } = await this.policy.scope({ id: key.askerId, tier: key.tier }, key.chatId, { fresh: false });
      if (!chats.includes(key.chatId)) return null;
      return await store.chatContext({
        chatId: key.chatId,
        threadId: key.threadId,
        since: new Date(clock().getTime() - spanMs),
        excludeMessageId: key.messageId,
        limit,
        includeExecRows: execRows,
      });
    } catch (error) {
      logError(logger, error, 'memory_window_failed');
      return null;
    }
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
   * whose text was edited away is never recalled. When the query names a
   * registered person (by name or @username), that person's newest messages in
   * the same chats and range follow the text matches, whatever their words.
   */
  async recall(asker: MemoryAsker, askedIn: number, query: RecallQuery): Promise<RecalledMessage[]> {
    const terms = [...new Set(tokenize(query.query))].slice(0, MAX_TERMS);
    const named = this.namedPeople(query.query);
    if (terms.length === 0 && named.length === 0) return [];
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
    const kept = (found: ChatMessageRecord[]): ChatMessageRecord[] =>
      query.exclude === undefined ? found : found.filter((row) => !query.exclude!.has(`${row.chatId}:${row.messageId}`));
    let rows = terms.length === 0 ? [] : kept(await this.options.store.searchChatMessages({ ...base, match: 'all' }));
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
        senderName: this.recallLabel(row),
        text: truncate(row.text, RECALL_TEXT_MAX),
      }));
  }

  /** A recall hit's sender: the bot's own row (no sender, the bot's name) as BOT_LABEL, anyone else as in a transcript. */
  private recallLabel(row: ChatMessageRecord): string {
    if (row.senderId === null && row.senderName === BOT_NAME) return BOT_LABEL;
    const person = row.senderId === null ? undefined : this.options.people.byTelegramId(row.senderId)?.name;
    return personLabel(person, row.senderName, person === undefined && this.claimsKnownName(row.senderName));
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
