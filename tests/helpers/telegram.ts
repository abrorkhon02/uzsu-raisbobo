import type { Transformer } from 'grammy';
import type { MessageEntity, Update, User, UserFromGetMe } from 'grammy/types';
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
}

/** A message as the chat shows it now: last text and current inline buttons. */
export interface ShownMessage {
  chatId: number;
  messageId: number;
  text: string;
  buttons: ShownButton[];
}

function inlineButtons(markup: unknown): ShownButton[] {
  const rows = (markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
  return rows
    ? rows.flat().map((b) => ({ text: b.text, ...(b.callback_data === undefined ? {} : { data: b.callback_data }) }))
    : [];
}

export type MemberStatus = 'creator' | 'administrator' | 'member' | 'left' | 'kicked' | 'restricted-in' | 'restricted-out';

export class TelegramStub {
  /** Every call, in order. */
  readonly calls: ApiCall[] = [];
  private nextMessageId = 5000;
  /** Messages by "<chatId>:<messageId>", as the chat currently shows them. */
  readonly shown = new Map<string, ShownMessage>();
  /** Problems with sent payloads; tests expect this to stay empty. */
  readonly payloadErrors: string[] = [];
  /** Membership statuses by "<chatId>:<userId>", as getChatMember answers them. */
  private readonly statuses = new Map<string, MemberStatus>();
  private readonly failures: { method: string; code: number; description: string }[] = [];
  private readonly throws: string[] = [];

  /** The next call of `method` fails with a Bot API error. */
  failNext(method: string, code: number, description: string): void {
    this.failures.push({ method, code, description });
  }

  /** The next call of `method` fails before any answer, like a network error. */
  throwNext(method: string): void {
    this.throws.push(method);
  }

  /** What getChatMember answers for this person; people never set are 'left'. */
  setStatus(chatId: number, userId: number, status: MemberStatus): void {
    this.statuses.set(`${chatId}:${userId}`, status);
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
    const plain = JSON.parse(JSON.stringify(payload ?? {})) as Record<string, unknown>;
    const call: ApiCall = { method, payload: plain, failed: false };
    this.calls.push(call);
    const throwIndex = this.throws.indexOf(method);
    if (throwIndex >= 0) {
      this.throws.splice(throwIndex, 1);
      call.failed = true;
      return Promise.reject(new Error('network down'));
    }
    if (plain.parse_mode !== undefined) this.payloadErrors.push(`${method}: parse_mode ${JSON.stringify(plain.parse_mode)}`);
    for (const button of inlineButtons(plain.reply_markup)) {
      if (button.data !== undefined && Buffer.byteLength(button.data) > 64) this.payloadErrors.push(`callback data too long: ${button.data}`);
    }
    if ((method === 'sendMessage' || method === 'editMessageText') && typeof plain.text === 'string') {
      if (plain.text.length > TELEGRAM_MAX_TEXT) {
        call.failed = true;
        return Promise.resolve({ ok: false, error_code: 400, description: 'Bad Request: message is too long' } as never);
      }
    }
    const failureIndex = this.failures.findIndex((f) => f.method === method);
    if (failureIndex >= 0) {
      call.failed = true;
      const [failure] = this.failures.splice(failureIndex, 1);
      return Promise.resolve({ ok: false, error_code: failure!.code, description: failure!.description } as never);
    }
    const result = this.result(method, plain);
    if (method === 'sendMessage') call.messageId = (result as { message_id: number }).message_id;
    this.track(method, plain, call.messageId);
    return Promise.resolve({ ok: true, result } as never);
  }

  private track(method: string, payload: Record<string, unknown>, sentId?: number): void {
    if (method !== 'sendMessage' && method !== 'editMessageText') return;
    const chatId = payload.chat_id as number;
    const messageId = (sentId ?? payload.message_id) as number;
    this.shown.set(`${chatId}:${messageId}`, {
      chatId,
      messageId,
      text: String(payload.text),
      buttons: inlineButtons(payload.reply_markup),
    });
  }

  private result(method: string, payload: Record<string, unknown>): unknown {
    const chatId = payload.chat_id as number;
    const chat = { id: chatId, type: chatId < 0 ? 'supergroup' : 'private' };
    switch (method) {
      case 'sendMessage':
        this.nextMessageId += 1;
        return { message_id: this.nextMessageId, date: 0, chat, from: BOT_INFO, text: payload.text };
      case 'editMessageText':
        return { message_id: payload.message_id, date: 0, chat, from: BOT_INFO, text: payload.text };
      case 'getChatMember': {
        const status = this.statuses.get(`${chatId}:${payload.user_id as number}`) ?? 'left';
        const user = { id: payload.user_id, is_bot: false, first_name: 'Someone' };
        if (status === 'restricted-in' || status === 'restricted-out') {
          return { status: 'restricted', is_member: status === 'restricted-in', user, until_date: 0 };
        }
        return { status, user };
      }
      default:
        return true;
    }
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
    return this.messagesTo(chatId).map((c) => String(c.payload.text));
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

let updateId = 1;
let messageId = 1;

export function user(id: number, firstName: string, username?: string): User {
  return { id, is_bot: false, first_name: firstName, ...(username ? { username } : {}) };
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
export function topicText(from: User, chatId: number, threadId: number, text: string): Update {
  return groupText(from, chatId, text, { message_thread_id: threadId, is_topic_message: true });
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
export function callback(from: User, chatId: number, data: string, onMessage: number): Update {
  const chat = chatId < 0 ? groupChat(chatId) : { id: chatId, type: 'private', first_name: from.first_name };
  return {
    update_id: updateId++,
    callback_query: {
      id: `cb${updateId}`,
      from,
      chat_instance: `ci${chatId}`,
      data,
      message: { message_id: onMessage, date: 0, chat, from: BOT_INFO, text: 'card' },
    },
  } as Update;
}

/** The bot's own membership changed in a chat, for example it was added to a group. */
export function botMembership(
  chat: { id: number; type: 'group' | 'supergroup' | 'channel' },
  status: 'member' | 'administrator' | 'left' | 'kicked',
  by: User,
): Update {
  return {
    update_id: updateId++,
    my_chat_member: {
      chat: { ...chat, title: 'Some chat' },
      from: by,
      date: 0,
      old_chat_member: { user: BOT_INFO, status: 'left' },
      new_chat_member: status === 'kicked' ? { user: BOT_INFO, status, until_date: 0 } : { user: BOT_INFO, status },
    },
  } as unknown as Update;
}
