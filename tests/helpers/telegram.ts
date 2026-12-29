import { InputFile, type Transformer } from 'grammy';
import type { ChatMember, MessageEntity, Update, User, UserFromGetMe } from 'grammy/types';
import { TELEGRAM_MAX_TEXT } from '../../src/text';

// Offline stand-in for the Telegram Bot API. The transformer answers every
// call itself and never calls the next transformer, so no request leaves
// the process.

export const BOT_INFO: UserFromGetMe = {
  id: 4242,
  is_bot: true,
  first_name: 'RaisBobo Test',
  username: 'raisbobo_test_bot',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  can_manage_bots: false,
} as UserFromGetMe;

export const BOT_MENTION = `@${BOT_INFO.username}`;

export const TEST_TOKEN = '123456:TEST-TOKEN-NOT-A-REAL-TELEGRAM-TOKEN';

/** Tags the door may use in HTML parse mode. */
const ALLOWED_TAG = /^<(\/?)(b|i|code|pre|blockquote|tg-spoiler)>$|^<blockquote expandable>$|^<a href="(?:https?:\/\/[^"<>]+|tg:\/\/user\?id=\d+)">$|^<\/a>$/;

/**
 * Checks text as Telegram's HTML parser would for the subset the door uses:
 * only b, i, code, pre, tg-spoiler, blockquote (expandable too, never nested), https links and tg://user mentions, balanced, and no bare "<", ">" or "&".
 * Returns a description of the first problem, or null.
 */
export function htmlProblem(text: string): string | null {
  const stack: string[] = [];
  const tokens = text.match(/<[^>]*>|&[^;\s]*;?|[<>]/g) ?? [];
  for (const token of tokens) {
    if (token.startsWith('&')) {
      if (!/^&(amp|lt|gt|quot);$/.test(token)) return `bad entity ${token}`;
      continue;
    }
    if (token === '<' || token === '>') return 'bare angle bracket';
    const match = ALLOWED_TAG.exec(token);
    if (!match) return `tag not allowed ${token}`;
    const name = token.startsWith('<a') || token === '</a>' ? 'a' : token === '<blockquote expandable>' ? 'blockquote' : match[2]!;
    const closing = token.startsWith('</');
    if (name === 'blockquote' && !closing && stack.includes('blockquote')) return 'nested blockquote';
    if (!closing) stack.push(name);
    else if (stack.pop() !== name) return `unbalanced ${token}`;
  }
  return stack.length > 0 ? 'unclosed tag' : null;
}

/** Text as the reader sees it: tags removed and entities decoded. */
export function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

export interface ApiCall {
  method: string;
  payload: Record<string, unknown>;
  /** The stub answered this call with an error. */
  failed: boolean;
  /** message_id returned for a successful sendMessage. */
  messageId?: number;
}

export interface ShownButton {
  text: string;
  data?: string;
  url?: string;
  /** The address a Mini App button opens. */
  webApp?: string;
}

/** A message as the chat shows it now: last text and current inline buttons. */
export interface ShownMessage {
  chatId: number;
  messageId: number;
  /** The text as the reader sees it: for an HTML message, tags removed and entities decoded. */
  text: string;
  /** The text as sent. */
  html: string;
  buttons: ShownButton[];
  /** The topic the message is in, for a group message. */
  threadId?: number;
}

function inlineButtons(markup: unknown): ShownButton[] {
  const rows = (markup as { inline_keyboard?: { text: string; callback_data?: string; url?: string; web_app?: { url: string } }[][] } | undefined)?.inline_keyboard;
  return rows
    ? rows.flat().map((b) => ({
        text: b.text,
        ...(b.callback_data === undefined ? {} : { data: b.callback_data }),
        ...(b.url === undefined ? {} : { url: b.url }),
        ...(b.web_app === undefined ? {} : { webApp: b.web_app.url }),
      }))
    : [];
}

export type MemberStatus = 'creator' | 'administrator' | 'member' | 'left' | 'kicked' | 'restricted-in' | 'restricted-out';

/** How long after sending a bot may still delete a group message. */
const TELEGRAM_DELETE_WINDOW_MS = 48 * 60 * 60 * 1000;

/** The chat as Telegram keeps it. A restarted bot gets a new stub on the same world, so messages survive the restart. */
export class TelegramWorld {
  /** Messages by "<chatId>:<messageId>", as the chat currently shows them. */
  readonly shown = new Map<string, ShownMessage>();
  /** Messages deleted by someone else; editing or deleting one fails like in Telegram. */
  readonly gone = new Set<string>();
  readonly deleted = new Set<string>();
  readonly sentAt = new Map<string, number>();
  nextMessageId = 5000;
}

export class TelegramStub {
  /** Every call, in order. */
  readonly calls: ApiCall[] = [];
  /** Messages by "<chatId>:<messageId>", as the chat currently shows them. */
  readonly shown: Map<string, ShownMessage>;
  private readonly gone: Set<string>;
  private readonly deleted: Set<string>;
  private readonly sentAt: Map<string, number>;

  constructor(readonly world: TelegramWorld = new TelegramWorld()) {
    this.shown = world.shown;
    this.gone = world.gone;
    this.deleted = world.deleted;
    this.sentAt = world.sentAt;
  }

  /** Problems with sent payloads; tests expect this to stay empty. */
  readonly payloadErrors: string[] = [];
  /** Edits that changed nothing, which Telegram refuses; tests expect this to stay empty. */
  readonly notModified: string[] = [];
  /** The test clock; when set, a message can only be deleted within 48 hours of when it was sent, as in Telegram. */
  clock: (() => Date) | null = null;
  /** What getChatMemberCount answers by chat id, bots included. */
  readonly memberCounts = new Map<number, number>();

  /** Basic groups that became a supergroup: old chat id to new. */
  readonly movedGroups = new Map<number, number>();
  /** The chats whose administrators may not delete messages. */
  readonly cannotDelete = new Set<number>();
  /** The chats where an administrator may make links. */
  readonly mayInvite = new Set<number>();
  /** The members, by "<chatId>:<userId>", about whom getChatMember fails to answer. */
  readonly silent = new Set<string>();
  /** What accounts show of themselves, as getChatMember and getChat answer it; anybody else is 'Someone' without a username. */
  readonly accounts = new Map<number, { first_name: string; last_name?: string; username?: string }>();
  /** Membership statuses by "<chatId>:<userId>", as getChatMember answers them. */
  private readonly statuses = new Map<string, MemberStatus>();
  /** Answers for the next getChatMember calls by "<chatId>:<userId>", one per call, before `statuses` applies. */
  private readonly scripted = new Map<string, MemberStatus[]>();
  private readonly failures: { method: string; code: number; description: string; chatId?: number; retryAfter?: number; after?: number }[] = [];
  private readonly throws: string[] = [];
  /** Command menus by scope (the type, or chat:<id> for a chat), as setMyCommands wrote them. */
  readonly commands: Record<string, { command: string; description: string }[]> = {};
  /** True for the reminder features: an edit that changes nothing is refused as not modified, as in Telegram (HTML messages of the door always are). */
  allowHtml = false;

  /** Files Telegram holds, by file id: the bytes and the size getFile reports (the byte length unless set). */
  private readonly files = new Map<string, { bytes: Uint8Array; reportedSize: number | undefined }>();
  /** Paths of every file the bot downloaded, in order. */
  readonly downloads: string[] = [];
  /** Downloads fail while this is set. */
  failDownloads = false;

  /** Messages of people that can be forwarded, by "<chatId>:<messageId>". */
  private readonly held = new Map<string, Record<string, unknown>>();
  /** Chats that forbid forwarding. */
  readonly protectedChats = new Set<number>();

  /** Telegram holds this message of a person, so forwardMessage can copy it. */
  holdMessage(message: { chat: { id: number }; message_id: number }): void {
    this.held.set(`${message.chat.id}:${message.message_id}`, structuredClone(message));
  }

  /** Why Telegram refuses to forward this message, or null. */
  private forwardProblem(payload: Record<string, unknown>): string | null {
    const from = payload.from_chat_id as number;
    const key = `${from}:${payload.message_id as number}`;
    if (this.isGone(key) || !this.held.has(key)) return 'Bad Request: message to forward not found';
    return this.protectedChats.has(from) ? "Bad Request: message can't be forwarded" : null;
  }

  /** Makes a file available to getFile and the download. */
  addFile(fileId: string, bytes: Uint8Array | string, reportedSize?: number): void {
    this.files.set(fileId, { bytes: typeof bytes === 'string' ? Buffer.from(bytes, 'latin1') : bytes, reportedSize });
  }

  /** The stand-in for the Telegram file server: the bytes behind a path getFile gave. */
  readonly fetchFile = (path: string): Promise<Uint8Array> => {
    this.downloads.push(path);
    if (this.failDownloads) return Promise.reject(new Error('file server down'));
    const file = this.files.get(path.replace(/^files\//, ''));
    return file ? Promise.resolve(file.bytes) : Promise.reject(new Error('no such file'));
  };

  /** Files the bot sent as bytes, in order. */
  readonly uploads: { chatId: number; name: string; bytes: Buffer }[] = [];

  /** People who never pressed Start or blocked the bot: every private message to them is refused with 403. */
  readonly notStarted = new Set<number>();

  /** The next call of `method` (to `chatId`, when given) fails with a Bot API error, once `after` of them went through. */
  failNext(method: string, code: number, description: string, chatId?: number, after = 0): void {
    this.failures.push({ method, code, description, after, ...(chatId === undefined ? {} : { chatId }) });
  }

  /** The next `times` calls of `method` are refused by flood control: 429 with `retry_after` seconds. */
  rateLimitNext(method: string, retryAfter: number, times = 1): void {
    for (let i = 0; i < times; i += 1) {
      this.failures.push({ method, code: 429, description: `Too Many Requests: retry after ${retryAfter}`, retryAfter });
    }
  }

  /** The message no longer exists in the chat (deleted by someone else); editing and deleting it fail like in Telegram. */
  markGone(chatId: number, messageId: number): void {
    this.gone.add(`${chatId}:${messageId}`);
  }

  /** The next sent message gets an id above `id`; a second stub on a shared store (a restart) uses another range, so ids never collide. */
  startMessageIdsAt(id: number): void {
    this.world.nextMessageId = id;
  }

  /** Messages the chat shows now: sent, not deleted, not removed by someone else. */
  visible(chatId: number): ShownMessage[] {
    return [...this.shown.entries()].filter(([key]) => !this.isGone(key) && key.startsWith(`${chatId}:`)).map(([, message]) => message);
  }

  /** Whether the bot deleted this message successfully. */
  isDeleted(chatId: number, messageId: number): boolean {
    return this.deleted.has(`${chatId}:${messageId}`);
  }

  private isGone(key: string): boolean {
    return this.gone.has(key) || this.deleted.has(key);
  }

  private fail(call: ApiCall, code: number, description: string): Promise<never> {
    call.failed = true;
    return Promise.resolve({ ok: false, error_code: code, description } as never);
  }

  /** Drops every failure that no call has met yet. */
  clearFailures(): void {
    this.failures.length = 0;
  }

  /** The next call of `method` fails before any answer, like a network error. */
  throwNext(method: string): void {
    this.throws.push(method);
  }

  /** What getChatMember answers for this person; people never set are 'left'. */
  setStatus(chatId: number, userId: number, status: MemberStatus): void {
    this.statuses.set(`${chatId}:${userId}`, status);
  }

  /** The next getChatMember calls for this person in this chat answer these statuses, one per call; then `setStatus` applies again. */
  scriptStatus(chatId: number, userId: number, statuses: readonly MemberStatus[]): void {
    this.scripted.set(`${chatId}:${userId}`, [...statuses]);
  }

  /** Whether a status was ever set for this person in this chat. */
  hasStatus(chatId: number, userId: number): boolean {
    return this.statuses.has(`${chatId}:${userId}`);
  }

  /**
   * Called at the start of every call, before it is answered; tests use it to
   * change the world mid-flow. A returned promise holds the call until it settles.
   */
  onCall: ((method: string) => void | Promise<void>) | null = null;

  readonly transformer: Transformer = (_prev, method, payload) => {
    const held = this.onCall?.(method);
    return held ? held.then(() => this.answer(method, payload)) : this.answer(method, payload);
  };

  private answer(method: string, payload: unknown): Promise<never> {
    // An upload cannot be written as JSON: it is kept aside, and the call names the file.
    const sent = { ...(payload as Record<string, unknown> | undefined) };
    for (const [field, value] of Object.entries(sent)) {
      if (!(value instanceof InputFile)) continue;
      const { fileData } = value as unknown as { fileData: Uint8Array };
      this.uploads.push({ chatId: sent.chat_id as number, name: value.filename ?? '', bytes: Buffer.from(fileData) });
      sent[field] = { upload: value.filename };
    }
    const plain = JSON.parse(JSON.stringify(sent)) as Record<string, unknown>;
    const call: ApiCall = { method, payload: plain, failed: false };
    this.calls.push(call);
    const throwIndex = this.throws.indexOf(method);
    if (throwIndex >= 0) {
      this.throws.splice(throwIndex, 1);
      call.failed = true;
      return Promise.reject(new Error('network down'));
    }
    if (method === 'getChatMember' && this.silent.has(`${String(plain.chat_id)}:${String(plain.user_id)}`)) {
      call.failed = true;
      return Promise.resolve({ ok: false, error_code: 500, description: 'Internal Server Error' } as never);
    }
    const movedTo = this.movedGroups.get(plain.chat_id as number);
    if (movedTo !== undefined && method === 'getChatMemberCount') {
      call.failed = true;
      return Promise.resolve({ ok: false, error_code: 400, description: 'Bad Request: group chat was upgraded to a supergroup chat', parameters: { migrate_to_chat_id: movedTo } } as never);
    }
    // HTML parse mode is only for the door and the reminder features (allowHtml); every HTML message turns link previews off.
    if (plain.parse_mode !== undefined && !(this.allowHtml && plain.parse_mode === 'HTML')) {
      this.payloadErrors.push(`${method}: parse_mode ${JSON.stringify(plain.parse_mode)}`);
    }
    if (plain.parse_mode === 'HTML' && (plain.link_preview_options as { is_disabled?: boolean } | undefined)?.is_disabled !== true) {
      this.payloadErrors.push(`${method}: HTML without link previews off`);
    }
    const rows = (plain.reply_markup as { inline_keyboard?: unknown[][] } | undefined)?.inline_keyboard;
    if (rows?.some((row) => row.length === 0)) this.payloadErrors.push(`${method}: empty keyboard row`);
    for (const button of inlineButtons(plain.reply_markup)) {
      if (button.data !== undefined && Buffer.byteLength(button.data) > 64) this.payloadErrors.push(`callback data too long: ${button.data}`);
    }
    if (['sendMessage', 'sendDocument', 'sendPhoto', 'sendSticker', 'sendChatAction'].includes(method) && this.notStarted.has(plain.chat_id as number)) {
      return this.fail(call, 403, "Forbidden: bot can't initiate conversation with a user");
    }
    if ((method === 'sendMessage' || method === 'editMessageText') && typeof plain.text === 'string') {
      const text = plain.text;
      const problem = plain.parse_mode === 'HTML' ? htmlProblem(text) : null;
      if (problem) {
        this.payloadErrors.push(`${method}: ${problem} in: ${text.slice(0, 200)}`);
        return this.fail(call, 400, `Bad Request: can't parse entities: ${problem}`);
      }
      const visible = plain.parse_mode === 'HTML' ? plainText(text) : text;
      if (visible.length > TELEGRAM_MAX_TEXT) return this.fail(call, 400, 'Bad Request: message is too long');
    }
    if (method === 'editMessageText' || method === 'editMessageReplyMarkup') {
      const key = `${plain.chat_id as number}:${plain.message_id as number}`;
      if (this.isGone(key)) return this.fail(call, 400, 'Bad Request: message to edit not found');
      const existing = this.shown.get(key);
      const same =
        existing !== undefined &&
        JSON.stringify(existing.buttons) === JSON.stringify(inlineButtons(plain.reply_markup)) &&
        (method === 'editMessageReplyMarkup' || existing.html === plain.text);
      if (same && (this.allowHtml || plain.parse_mode === 'HTML')) {
        this.notModified.push(key);
        return this.fail(call, 400, 'Bad Request: message is not modified');
      }
    }
    if (method === 'forwardMessage') {
      const problem = this.forwardProblem(plain);
      if (problem !== null) return this.fail(call, 400, problem);
    }
    if (method === 'deleteMessage') {
      const key = `${plain.chat_id as number}:${plain.message_id as number}`;
      if (this.isGone(key)) return this.fail(call, 400, 'Bad Request: message to delete not found');
      const sent = this.sentAt.get(key);
      if (this.clock !== null && sent !== undefined && this.clock().getTime() - sent >= TELEGRAM_DELETE_WINDOW_MS) {
        return this.fail(call, 400, "Bad Request: message can't be deleted");
      }
    }
    const failureIndex = this.failures.findIndex((f) => f.method === method && (f.chatId === undefined || f.chatId === plain.chat_id));
    const waiting = this.failures[failureIndex];
    if (waiting?.after) waiting.after -= 1;
    else if (failureIndex >= 0) {
      call.failed = true;
      const [failure] = this.failures.splice(failureIndex, 1);
      return Promise.resolve({
        ok: false,
        error_code: failure!.code,
        description: failure!.description,
        ...(failure!.retryAfter === undefined ? {} : { parameters: { retry_after: failure!.retryAfter } }),
      } as never);
    }
    const result = this.result(method, plain);
    if (['sendMessage', 'sendPoll', 'forwardMessage', 'sendDocument', 'sendPhoto'].includes(method)) {
      call.messageId = (result as { message_id: number }).message_id;
      if (this.clock !== null) this.sentAt.set(`${plain.chat_id as number}:${call.messageId}`, this.clock().getTime());
    }
    this.track(method, plain, call.messageId);
    return Promise.resolve({ ok: true, result } as never);
  }

  private track(method: string, payload: Record<string, unknown>, sentId?: number): void {
    if (method === 'editMessageReplyMarkup') {
      const key = `${payload.chat_id as number}:${payload.message_id as number}`;
      const existing = this.shown.get(key);
      if (existing) this.shown.set(key, { ...existing, buttons: inlineButtons(payload.reply_markup) });
      return;
    }
    if (method === 'deleteMessage') {
      this.deleted.add(`${payload.chat_id as number}:${payload.message_id as number}`);
      return;
    }
    if (method !== 'sendMessage' && method !== 'editMessageText') return;
    const chatId = payload.chat_id as number;
    const messageId = (sentId ?? payload.message_id) as number;
    const existing = this.shown.get(`${chatId}:${messageId}`);
    const html = payload.parse_mode === 'HTML';
    const threadId = existing?.threadId ?? (typeof payload.message_thread_id === 'number' ? payload.message_thread_id : undefined);
    this.shown.set(`${chatId}:${messageId}`, {
      chatId,
      messageId,
      html: String(payload.text),
      text: html ? plainText(String(payload.text)) : String(payload.text),
      buttons: inlineButtons(payload.reply_markup),
      ...(threadId === undefined ? {} : { threadId }),
    });
  }

  /** Polls the bot sent, by "<chatId>:<messageId>", and the per-option counts a stopPoll reports for them. */
  private readonly polls = new Map<string, { id: string; question: unknown; options: { persistent_id: string; text: string; voter_count: number }[] }>();
  private readonly pollCounts = new Map<string, number[]>();

  /** Sets the per-option voter counts the stub reports when the poll in a message is stopped. */
  setPollCounts(chatId: number, messageId: number, counts: number[]): void {
    this.pollCounts.set(`${chatId}:${messageId}`, counts);
  }

  /** The Telegram poll id of a poll the bot sent in a message. */
  pollIdOf(chatId: number, messageId: number): string {
    const poll = this.polls.get(`${chatId}:${messageId}`);
    if (!poll) throw new Error(`no poll in message ${messageId} of chat ${chatId}`);
    return poll.id;
  }

  private result(method: string, payload: Record<string, unknown>): unknown {
    const chatId = payload.chat_id as number;
    const chat = { id: chatId, type: chatId < 0 ? 'supergroup' : 'private' };
    switch (method) {
      case 'sendMessage':
        this.world.nextMessageId += 1;
        return { message_id: this.world.nextMessageId, date: 0, chat, from: BOT_INFO, text: payload.text };
      case 'sendDocument':
      case 'sendPhoto': {
        this.world.nextMessageId += 1;
        const held = payload.document ?? payload.photo;
        const fileId = typeof held === 'string' ? held : `held-${this.world.nextMessageId}`;
        return { message_id: this.world.nextMessageId, date: 0, chat, from: BOT_INFO, document: { file_id: fileId, file_unique_id: fileId } };
      }
      case 'sendSticker':
        this.world.nextMessageId += 1;
        return { message_id: this.world.nextMessageId, date: 0, chat, from: BOT_INFO };
      case 'editMessageText':
        return { message_id: payload.message_id, date: 0, chat, from: BOT_INFO, text: payload.text };
      case 'sendPoll': {
        this.world.nextMessageId += 1;
        const options = (payload.options as unknown[]).map((option) => (typeof option === 'string' ? option : (option as { text: string }).text));
        const poll = {
          id: `poll-${this.world.nextMessageId}`,
          question: payload.question,
          options: options.map((text) => ({ persistent_id: `id-${text}`, text, voter_count: 0 })),
          total_voter_count: 0,
          is_closed: false,
          is_anonymous: payload.is_anonymous ?? true,
          type: 'regular',
          allows_multiple_answers: payload.allows_multiple_answers ?? false,
        };
        this.polls.set(`${chatId}:${this.world.nextMessageId}`, poll);
        return { message_id: this.world.nextMessageId, date: 0, chat, from: BOT_INFO, poll };
      }
      case 'stopPoll': {
        const key = `${chatId}:${payload.message_id as number}`;
        const poll = this.polls.get(key);
        if (!poll) return { id: 'unknown', question: '', options: [], total_voter_count: 0, is_closed: true, is_anonymous: true, type: 'regular', allows_multiple_answers: false };
        const counts = this.pollCounts.get(key) ?? poll.options.map(() => 0);
        return {
          ...poll,
          options: poll.options.map((option, index) => ({ ...option, voter_count: counts[index] ?? 0 })),
          total_voter_count: counts.reduce((sum, count) => sum + count, 0),
          is_closed: true,
        };
      }
      case 'getChatMember': {
        const key = `${chatId}:${payload.user_id as number}`;
        const status = this.scripted.get(key)?.shift() ?? this.statuses.get(key) ?? 'left';
        const user = { id: payload.user_id, is_bot: false, first_name: 'Someone', ...this.accounts.get(payload.user_id as number) };
        if (status === 'restricted-in' || status === 'restricted-out') {
          return { status: 'restricted', is_member: status === 'restricted-in', user, until_date: 0 };
        }
        return { status, user, ...(status === 'administrator' ? { can_delete_messages: !this.cannotDelete.has(chatId), can_invite_users: this.mayInvite.has(chatId) } : {}) };
      }
      case 'getChat':
        return { id: chatId, type: 'private', first_name: 'Someone', ...this.accounts.get(chatId) };
      case 'createChatInviteLink':
        return { invite_link: `https://t.me/+group${chatId}` };
      case 'revokeChatInviteLink':
        return { invite_link: payload.invite_link, is_revoked: true };
      case 'getChatMemberCount':
        return this.memberCounts.get(chatId);
      case 'getFile': {
        const id = String(payload.file_id);
        const file = this.files.get(id);
        if (!file) return { file_id: id, file_unique_id: id };
        return { file_id: id, file_unique_id: id, file_size: file.reportedSize ?? file.bytes.byteLength, file_path: `files/${id}` };
      }
      case 'forwardMessage': {
        this.world.nextMessageId += 1;
        const { chat: _chat, from, message_id: _id, reply_to_message: _reply, message_thread_id: _thread, ...content } = this.held.get(`${payload.from_chat_id as number}:${payload.message_id as number}`)!;
        return { ...content, message_id: this.world.nextMessageId, date: 0, chat, from: BOT_INFO, forward_origin: { type: 'user', sender_user: from, date: 0 } };
      }
      case 'getMyCommands':
        return this.commands[scopeKey(payload.scope)] ?? [];
      case 'setMyCommands':
        this.commands[scopeKey(payload.scope)] = payload.commands as { command: string; description: string }[];
        return true;
      default:
        return true;
    }
  }

  /** Messages delivered to one topic of a group chat. */
  messagesIn(chatId: number, topicId: number): ApiCall[] {
    return this.messagesTo(chatId).filter((c) => c.payload.message_thread_id === topicId);
  }

  /** Texts posted in one topic as the reader sees them, department boards (which start with the clipboard icon) left out. */
  textsIn(chatId: number, topicId: number): string[] {
    return this.messagesIn(chatId, topicId)
      .map((c) => (c.payload.parse_mode === 'HTML' ? plainText(String(c.payload.text)) : String(c.payload.text)))
      .filter((t) => !t.startsWith('📋'));
  }

  /** The newest message the bot posted in a topic, as the chat shows it now. */
  latestIn(chatId: number, topicId: number): ShownMessage {
    const sent = this.messagesIn(chatId, topicId).at(-1);
    if (!sent?.messageId) throw new Error(`nothing posted in topic ${topicId}`);
    return this.message(chatId, sent.messageId);
  }

  /** The newest message the bot sent to a chat, as the chat shows it now. */
  latestShown(chatId: number): ShownMessage {
    const sent = this.messagesTo(chatId).at(-1);
    if (!sent?.messageId) throw new Error(`nothing sent to chat ${chatId}`);
    return this.message(chatId, sent.messageId);
  }

  /** Answers to button presses, in order, with whether each was shown as an alert. */
  get answers(): { text: string | undefined; alert: boolean }[] {
    return this.callsOf('answerCallbackQuery').map((c) => ({ text: c.payload.text as string | undefined, alert: c.payload.show_alert === true }));
  }

  /** Calls of one method, failed attempts excluded. */
  callsOf(method: string): ApiCall[] {
    return this.calls.filter((c) => c.method === method && !c.failed);
  }

  /** Calls that put something in front of people: messages, edits, typing, toasts. */
  visibleCalls(): ApiCall[] {
    return this.calls.filter((c) => ['sendMessage', 'editMessageText', 'sendChatAction', 'answerCallbackQuery'].includes(c.method));
  }

  /** Messages delivered to a chat (failed attempts excluded). */
  messagesTo(chatId: number): ApiCall[] {
    return this.callsOf('sendMessage').filter((c) => c.payload.chat_id === chatId);
  }

  textsTo(chatId: number): string[] {
    return this.messagesTo(chatId).map((c) => (c.payload.parse_mode === 'HTML' ? plainText(String(c.payload.text)) : String(c.payload.text)));
  }

  lastTextTo(chatId: number): string {
    return this.textsTo(chatId).at(-1) ?? '';
  }

  /** The message with this id as the chat currently shows it. */
  message(chatId: number, messageId: number): ShownMessage {
    const message = this.shown.get(`${chatId}:${messageId}`);
    if (!message) throw new Error(`no message ${messageId} in chat ${chatId}`);
    return message;
  }

  /** Every message sent to a chat that carries buttons, as the chat shows them now. */
  cardsIn(chatId: number): ShownMessage[] {
    return this.messagesTo(chatId)
      .filter((c) => inlineButtons(c.payload.reply_markup).length > 0)
      .map((c) => this.message(chatId, c.messageId!));
  }

  /** Answers to button presses, in order. */
  get toasts(): (string | undefined)[] {
    return this.callsOf('answerCallbackQuery').map((c) => c.payload.text as string | undefined);
  }

  reset(): void {
    this.calls.length = 0;
  }
}

function scopeKey(scope: unknown): string {
  const s = scope as { type?: string; chat_id?: number } | undefined;
  if (!s?.type) return 'default';
  return s.type === 'chat' ? `chat:${s.chat_id}` : s.type;
}

let updateId = 1;
let messageId = 1;

export function user(id: number, firstName: string, username?: string): User {
  return { id, is_bot: false, first_name: firstName, ...(username ? { username } : {}) };
}

export function bot(id: number, firstName: string): User {
  return { id, is_bot: true, first_name: firstName, username: `${firstName.toLowerCase()}_bot` };
}

/** Entities Telegram would attach: a leading command, and every @mention. */
function entitiesOf(text: string): MessageEntity[] {
  const entities: MessageEntity[] = [];
  const command = /^\/[A-Za-z0-9_]+(?:@[A-Za-z0-9_]+)?/.exec(text);
  if (command) entities.push({ type: 'bot_command', offset: 0, length: command[0].length });
  for (const match of text.matchAll(/(?<![\w/])@[A-Za-z0-9_]{4,32}/g)) {
    entities.push({ type: 'mention', offset: match.index, length: match[0].length });
  }
  return entities;
}

/** A message from a person, as an update carries it. */
export type UserMessage = NonNullable<Update['message']>;

/** Fields to add to or override in a built message. */
export type Extra = Record<string, unknown>;

function textMessage(from: User, chat: UserMessage['chat'], text: string, extra: Extra = {}): UserMessage {
  const entities = entitiesOf(text);
  return {
    message_id: messageId++,
    date: 0,
    chat,
    from,
    text,
    ...(entities.length > 0 ? { entities } : {}),
    ...extra,
  };
}

export function privateText(from: User, text: string, extra: Extra = {}): Update {
  return {
    update_id: updateId++,
    message: textMessage(from, { id: from.id, type: 'private', first_name: from.first_name }, text, extra),
  };
}

export function groupChat(chatId: number): UserMessage['chat'] {
  return { id: chatId, type: 'supergroup', title: 'Superheroes', is_forum: true };
}

export function groupText(from: User, chatId: number, text: string, extra: Extra = {}): Update {
  return { update_id: updateId++, message: textMessage(from, groupChat(chatId), text, extra) };
}

/** A message in a forum topic of the group. */
export function topicText(from: User, chatId: number, threadId: number, text: string, extra: Extra = {}): Update {
  return groupText(from, chatId, text, { message_thread_id: threadId, is_topic_message: true, ...extra });
}

/** A forum_topic_created service message, inside the new topic. */
export function topicCreated(from: User, chatId: number, threadId: number, name: string): Update {
  return {
    update_id: updateId++,
    message: {
      message_id: messageId++,
      date: 0,
      chat: groupChat(chatId),
      from,
      message_thread_id: threadId,
      is_topic_message: true,
      forum_topic_created: { name, icon_color: 0x6fb9f0 },
    },
  };
}

/** A forum_topic_edited service message, inside the edited topic. */
export function topicEdited(from: User, chatId: number, threadId: number, name: string): Update {
  return {
    update_id: updateId++,
    message: {
      message_id: messageId++,
      date: 0,
      chat: groupChat(chatId),
      from,
      message_thread_id: threadId,
      is_topic_message: true,
      forum_topic_edited: { name },
    },
  };
}

/** A reply to a message Rais sent, inside a forum topic. */
export function replyToBotInTopic(from: User, chatId: number, threadId: number, botMessageId: number, text: string): Update {
  return topicText(from, chatId, threadId, text, {
    reply_to_message: {
      message_id: botMessageId,
      date: 0,
      chat: groupChat(chatId),
      from: BOT_INFO,
      text: 'earlier answer',
      message_thread_id: threadId,
      is_topic_message: true,
    },
  });
}

/** A photo with its sizes, smallest first; the caption is optional. */
export function photoMessage(from: User, chat: UserMessage['chat'], sizes: { id: string; size: number; width: number }[], caption?: string, extra: Extra = {}): Update {
  const entities = caption === undefined ? [] : entitiesOf(caption);
  return {
    update_id: updateId++,
    message: {
      message_id: messageId++,
      date: 0,
      chat,
      from,
      photo: sizes.map((s) => ({ file_id: s.id, file_unique_id: s.id, file_size: s.size, width: s.width, height: s.width })),
      ...(caption === undefined ? {} : { caption }),
      ...(entities.length > 0 ? { caption_entities: entities } : {}),
      ...extra,
    },
  };
}

/** A document (a PDF, an image file, anything else) with an optional caption. */
export function documentMessage(
  from: User,
  chat: UserMessage['chat'],
  file: { id: string; name: string; mime: string; size: number },
  caption?: string,
  extra: Extra = {},
): Update {
  const entities = caption === undefined ? [] : entitiesOf(caption);
  return {
    update_id: updateId++,
    message: {
      message_id: messageId++,
      date: 0,
      chat,
      from,
      document: { file_id: file.id, file_unique_id: file.id, file_name: file.name, mime_type: file.mime, file_size: file.size },
      ...(caption === undefined ? {} : { caption }),
      ...(entities.length > 0 ? { caption_entities: entities } : {}),
      ...extra,
    },
  };
}

function thumbnailOf(file: { id: string; size: number }) {
  return { file_id: file.id, file_unique_id: file.id, file_size: file.size, width: 320, height: 240 };
}

/** A sticker, static unless `kind` says it is animated or a video; a moving one has its own file and a thumbnail. */
export function stickerMessage(
  from: User,
  chat: UserMessage['chat'],
  file: { id: string; size: number; emoji?: string; kind?: 'animated' | 'video'; thumbnail?: { id: string; size: number } },
  extra: Extra = {},
): Update {
  return {
    update_id: updateId++,
    message: {
      message_id: messageId++,
      date: 0,
      chat,
      from,
      sticker: {
        file_id: file.id,
        file_unique_id: file.id,
        file_size: file.size,
        width: 512,
        height: 512,
        type: 'regular',
        is_animated: file.kind === 'animated',
        is_video: file.kind === 'video',
        ...(file.emoji === undefined ? {} : { emoji: file.emoji }),
        ...(file.thumbnail === undefined ? {} : { thumbnail: thumbnailOf(file.thumbnail) }),
      },
      ...extra,
    },
  };
}

/** A GIF as Telegram sends it: an animation next to a `video/mp4` document of the same file. */
export function animationMessage(
  from: User,
  chat: UserMessage['chat'],
  file: { id: string; size: number; thumbnail?: { id: string; size: number } },
  caption?: string,
  extra: Extra = {},
): Update {
  const entities = caption === undefined ? [] : entitiesOf(caption);
  return {
    update_id: updateId++,
    message: {
      message_id: messageId++,
      date: 0,
      chat,
      from,
      animation: {
        file_id: file.id,
        file_unique_id: file.id,
        width: 320,
        height: 240,
        duration: 3,
        mime_type: 'video/mp4',
        file_size: file.size,
        ...(file.thumbnail === undefined ? {} : { thumbnail: thumbnailOf(file.thumbnail) }),
      },
      document: { file_id: file.id, file_unique_id: file.id, mime_type: 'video/mp4', file_size: file.size },
      ...(caption === undefined ? {} : { caption }),
      ...(entities.length > 0 ? { caption_entities: entities } : {}),
      ...extra,
    },
  };
}

/** A voice message, or with `kind` an audio message or a round video note; the caption is optional. */
export function voiceMessage(
  from: User,
  chat: UserMessage['chat'],
  file: { id: string; duration: number; size?: number },
  caption?: string,
  extra: Extra = {},
  kind: 'voice' | 'audio' | 'video_note' = 'voice',
): Update {
  const entities = caption === undefined ? [] : entitiesOf(caption);
  const media = {
    file_id: file.id,
    file_unique_id: file.id,
    duration: file.duration,
    ...(file.size === undefined ? {} : { file_size: file.size }),
    ...(kind === 'voice' ? { mime_type: 'audio/ogg' } : {}),
    ...(kind === 'video_note' ? { length: 240 } : {}),
  };
  return {
    update_id: updateId++,
    message: {
      message_id: messageId++,
      date: 0,
      chat,
      from,
      [kind]: media,
      ...(caption === undefined ? {} : { caption }),
      ...(entities.length > 0 ? { caption_entities: entities } : {}),
      ...extra,
    },
  };
}

/** A video message with its duration and optional MIME type and file name; the caption is optional. */
export function videoMessage(
  from: User,
  chat: UserMessage['chat'],
  file: { id: string; duration: number; size?: number; mime?: string; name?: string },
  caption?: string,
  extra: Extra = {},
): Update {
  const entities = caption === undefined ? [] : entitiesOf(caption);
  return {
    update_id: updateId++,
    message: {
      message_id: messageId++,
      date: 0,
      chat,
      from,
      video: {
        file_id: file.id,
        file_unique_id: file.id,
        width: 640,
        height: 360,
        duration: file.duration,
        ...(file.size === undefined ? {} : { file_size: file.size }),
        ...(file.mime === undefined ? {} : { mime_type: file.mime }),
        ...(file.name === undefined ? {} : { file_name: file.name }),
      },
      ...(caption === undefined ? {} : { caption }),
      ...(entities.length > 0 ? { caption_entities: entities } : {}),
      ...extra,
    },
  };
}

/** The private chat of a person. */
export function privateChat(from: User): UserMessage['chat'] {
  return { id: from.id, type: 'private', first_name: from.first_name };
}

/** A reply to a message the bot sent. */
export function replyToBot(from: User, chatId: number, botMessageId: number, text: string): Update {
  return groupText(from, chatId, text, {
    reply_to_message: { message_id: botMessageId, date: 0, chat: groupChat(chatId), from: BOT_INFO, text: 'earlier answer' },
  });
}

/** The same message as an edit. */
export function edited(update: Update): Update {
  return { update_id: updateId++, edited_message: { ...update.message!, edit_date: 1 } };
}

export function channelPost(chatId: number, text: string): Update {
  return {
    update_id: updateId++,
    channel_post: { message_id: messageId++, date: 0, chat: { id: chatId, type: 'channel', title: 'Channel' }, text },
  };
}

export function businessMessage(from: User, text: string): Update {
  return {
    update_id: updateId++,
    business_message: { ...textMessage(from, { id: from.id, type: 'private', first_name: from.first_name }, text), business_connection_id: 'bc1' },
  } as Update;
}

export function inlineQuery(from: User, query: string): Update {
  return { update_id: updateId++, inline_query: { id: `iq${updateId}`, from, query, offset: '' } };
}

/** A button press on a message the bot sent. */
export function callback(from: User, chatId: number, data: string, onMessage: number, threadId?: number, buttons?: { text: string; data?: string }[]): Update {
  const chat = chatId < 0 ? groupChat(chatId) : { id: chatId, type: 'private', first_name: from.first_name };
  return {
    update_id: updateId++,
    callback_query: {
      id: `cb${updateId}`,
      from,
      chat_instance: `ci${chatId}`,
      data,
      message: {
        message_id: onMessage,
        date: 1,
        chat,
        from: BOT_INFO,
        text: 'card',
        ...(threadId ? { message_thread_id: threadId, is_topic_message: true } : {}),
        // Telegram sends the pressed message's keyboard along; one button per row is enough for a test.
        ...(buttons ? { reply_markup: { inline_keyboard: buttons.filter((b) => b.data !== undefined).map((b) => [{ text: b.text, callback_data: b.data }]) } } : {}),
      },
    },
  } as Update;
}

/** Per-option voter counts and state of a poll, as a `poll` update carries them. */
export function poll(
  pollId: string,
  options: { question?: string; texts?: string[]; counts?: number[]; closed?: boolean; anonymous?: boolean; multiple?: boolean; addedBy?: Record<number, string> } = {},
): Update {
  const texts = options.texts ?? ['Yes', 'No'];
  const counts = options.counts ?? texts.map(() => 0);
  return {
    update_id: updateId++,
    poll: {
      id: pollId,
      question: options.question ?? 'Question',
      options: texts.map((text, index) => ({
        persistent_id: `id-${text}`,
        text,
        voter_count: counts[index] ?? 0,
        ...(options.addedBy?.[index] === undefined ? {} : { added_by_user: { id: 900 + index, is_bot: false, first_name: options.addedBy[index] } }),
      })),
      total_voter_count: counts.reduce((sum, count) => sum + count, 0),
      is_closed: options.closed ?? false,
      is_anonymous: options.anonymous ?? false,
      type: 'regular',
      allows_multiple_answers: options.multiple ?? false,
    },
  } as Update;
}

/** One person's vote on a non-anonymous poll; empty `optionIds` retracts it. */
export function pollAnswer(from: User, pollId: string, optionIds: number[], persistentIds: string[] = []): Update {
  return { update_id: updateId++, poll_answer: { poll_id: pollId, user: from, option_ids: optionIds, option_persistent_ids: persistentIds } };
}

/** The bot's own membership changed in a chat, for example it was added to a group. */
export function botMembership(
  chat: { id: number; type: 'group' | 'supergroup' | 'channel' },
  status: 'member' | 'administrator' | 'left' | 'kicked',
  by: User,
  was: 'member' | 'administrator' | 'left' | 'kicked' = 'left',
): Update {
  return {
    update_id: updateId++,
    my_chat_member: {
      chat: { ...chat, title: 'Some chat' },
      from: by,
      date: 0,
      old_chat_member: { user: BOT_INFO, status: was },
      new_chat_member: status === 'kicked' ? { user: BOT_INFO, status, until_date: 0 } : { user: BOT_INFO, status },
    },
  } as unknown as Update;
}

export type Status = 'left' | 'kicked' | 'member' | 'administrator' | 'restricted-in' | 'restricted-out';

function chatMember(who: User, status: Status): ChatMember {
  switch (status) {
    case 'kicked':
      return { user: who, status, until_date: 0 };
    case 'restricted-in':
      return { user: who, status: 'restricted', is_member: true, until_date: 0 } as unknown as ChatMember;
    case 'restricted-out':
      return { user: who, status: 'restricted', is_member: false, until_date: 0 } as unknown as ChatMember;
    default:
      return { user: who, status } as ChatMember;
  }
}

/** A chat_member update: `who` went from one status to another in the chat. */
export function chatMemberUpdate(
  chatId: number,
  who: User,
  from: Status,
  to: Status,
  extra: { viaJoinRequest?: boolean; by?: User } = {},
): Update {
  return {
    update_id: updateId++,
    chat_member: {
      chat: { id: chatId, type: 'supergroup', title: 'Member chat' },
      from: extra.by ?? who,
      date: 0,
      old_chat_member: chatMember(who, from),
      new_chat_member: chatMember(who, to),
      ...(extra.viaJoinRequest ? { via_join_request: true } : {}),
    },
  } as unknown as Update;
}

/** The service message "X joined" for one or several people. */
export function newMembersMessage(chatId: number, who: User[]): Update {
  return {
    update_id: updateId++,
    message: {
      message_id: messageId++,
      date: 0,
      chat: { id: chatId, type: 'supergroup', title: 'Member chat' },
      from: who[0],
      new_chat_members: who,
    },
  } as unknown as Update;
}

/** The service message "X left". */
export function leftMemberMessage(chatId: number, who: User, by: User = who): Update {
  return {
    update_id: updateId++,
    message: {
      message_id: messageId++,
      date: 0,
      chat: { id: chatId, type: 'supergroup', title: 'Member chat' },
      from: by,
      left_chat_member: who,
    },
  } as unknown as Update;
}

/** A button press on a message of a group chat. */
export const groupCallback = callback;

/** The label of a card's confirm button: "Do it", or the count of steps on a list of Linear changes. */
export const confirmLabel = (card: ShownMessage): string => card.buttons.find((button) => button.data?.startsWith('act:do:'))!.text;
