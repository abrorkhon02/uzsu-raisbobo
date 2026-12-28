import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { htmlProblem, plainText } from '../tests/helpers/telegram';
import { DownloadTooLarge } from '../src/bot/attachments';
import { TELEGRAM_MAX_TEXT } from '../src/text';
import { allowLocalPort, localHost } from './network';

// The lab's own Telegram: a Bot API server on 127.0.0.1 that the bot polls and sends to, and the people's side of it
// (messages, forwards, files, voice, presses, votes, joins). It refuses what Telegram refuses where the bot relies on it.

export interface LabAccount {
  id: number;
  name: string;
  username?: string;
}

export interface LabGroup {
  chatId: number;
  title: string;
  topics?: readonly { id: number; name: string }[];
  members: readonly number[];
}

export interface LabButton {
  text: string;
  data?: string;
  url?: string;
  webApp?: string;
}

export interface LabFile {
  kind: 'photo' | 'document' | 'voice';
  name: string;
  type: string;
  bytes: Uint8Array;
}

export interface LabMessage {
  chatId: number;
  id: number;
  from: LabAccount & { bot: boolean };
  /** Seconds since 1970, as Telegram counts. */
  date: number;
  /** The words as the reader sees them. */
  text: string;
  /** Present when the message was sent as HTML: the text as sent. */
  html?: string;
  threadId?: number;
  replyTo?: number;
  forwardFrom?: string;
  file?: { kind: LabFile['kind']; name: string; type: string; id: string; size: number };
  poll?: { id: string; question: string; options: { text: string; voters: number[] }[]; multiple: boolean; closed: boolean };
  buttons: LabButton[][];
  reaction?: string;
  edited?: boolean;
  deleted?: boolean;
  pinned?: boolean;
}

type Payload = Record<string, unknown>;
type Json = Record<string, unknown>;

class Refused extends Error {
  constructor(readonly description: string, readonly code = 400) {
    super(description);
  }
}

const POLL_SECONDS_MAX = 50;
const MAX_UPLOAD = 25 * 1024 * 1024;

const num = (value: unknown): number => Number(value);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The entities Telegram finds by itself in plain text, as far as the bot reads them. */
function entitiesOf(text: string): Json[] {
  const found: Json[] = [];
  const add = (pattern: RegExp, type: string): void => {
    for (const match of text.matchAll(pattern)) {
      const lead = match[1] ?? '';
      found.push({ type, offset: match.index + lead.length, length: match[0].length - lead.length });
    }
  };
  add(/(^|\s)\/[A-Za-z0-9_]+(?:@[A-Za-z0-9_]+)?/g, 'bot_command');
  add(/(^|[^\w/])@[A-Za-z0-9_]{4,32}/g, 'mention');
  add(/()https?:\/\/[^\s<>]+/g, 'url');
  return found.sort((a, b) => num(a.offset) - num(b.offset));
}

function buttonsOf(markup: unknown): LabButton[][] {
  const parsed = (typeof markup === 'string' ? JSON.parse(markup) : markup) as { inline_keyboard?: { text: string; callback_data?: string; url?: string; web_app?: { url: string } }[][] } | undefined;
  return (parsed?.inline_keyboard ?? []).map((row) =>
    row.map((button) => ({
      text: button.text,
      ...(button.callback_data === undefined ? {} : { data: button.callback_data }),
      ...(button.url === undefined ? {} : { url: button.url }),
      ...(button.web_app === undefined ? {} : { webApp: button.web_app.url }),
    })),
  );
}

export interface LabTelegramOptions {
  token: string;
  bot: LabAccount & { username: string };
  accounts: readonly LabAccount[];
  groups: readonly LabGroup[];
}

export interface SayOptions {
  threadId?: number;
  replyTo?: number;
  /** The name of the person the message is forwarded from. */
  forwardFrom?: string;
  file?: LabFile;
}

export class LabTelegram {
  /** Every message of every chat, oldest first, deleted ones marked. */
  readonly messages: LabMessage[] = [];
  /** Every Bot API method the bot called, in order; getUpdates left out. */
  readonly calls: { method: string; payload: Payload }[] = [];
  private readonly members = new Map<number, Set<number>>();
  private readonly accounts = new Map<number, LabAccount>();
  private readonly files = new Map<string, Uint8Array>();
  private readonly commands = new Map<string, unknown>();
  private readonly toasts = new Map<string, (toast: { text: string; alert: boolean }) => void>();
  private updates: Json[] = [];
  private wake: (() => void) | null = null;
  private nextUpdate = 1;
  private nextId = 5000;
  private server: Server | null = null;

  constructor(private readonly options: LabTelegramOptions) {
    for (const account of options.accounts) this.accounts.set(account.id, account);
    for (const group of options.groups) this.members.set(group.chatId, new Set(group.members));
  }

  async listen(port: number): Promise<number> {
    const server = createServer((request, response) => void this.serve(request, response));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    const bound = (server.address() as AddressInfo).port;
    allowLocalPort(bound);
    return bound;
  }

  async close(): Promise<void> {
    this.wake?.();
    const server = this.server;
    if (server === null) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  // What people do

  get botUsername(): string {
    return this.options.bot.username;
  }

  account(id: number): LabAccount {
    const found = this.accounts.get(id);
    if (found === undefined) throw new Error('nobody in the lab has this id');
    return found;
  }

  isMember(chatId: number, userId: number): boolean {
    return this.members.get(chatId)?.has(userId) ?? false;
  }

  /** The chats a person sees: their private chat with the bot, then their groups. */
  chatsOf(userId: number): { chatId: number; title: string; topics: readonly { id: number; name: string }[] }[] {
    return [
      { chatId: userId, title: this.options.bot.name, topics: [] },
      ...this.options.groups.filter((group) => this.isMember(group.chatId, userId)).map((group) => ({ chatId: group.chatId, title: group.title, topics: group.topics ?? [] })),
    ];
  }

  visible(chatId: number): LabMessage[] {
    return this.messages.filter((message) => message.chatId === chatId && message.deleted !== true);
  }

  /** A past message of the seed: shown in the chat, never delivered to the bot. */
  past(chatId: number, fromId: number, id: number, date: Date, text: string, threadId?: number): void {
    this.messages.push({ chatId, id, from: { ...this.account(fromId), bot: false }, date: Math.floor(date.getTime() / 1000), text, buttons: [], ...(threadId === undefined ? {} : { threadId }) });
  }

  /** A person writes into a chat; the bot gets the update. */
  say(fromId: number, chatId: number, text: string, options: SayOptions = {}): LabMessage {
    const from = this.account(fromId);
    if (chatId !== fromId && !this.isMember(chatId, fromId)) throw new Error('this person is not in the chat');
    const message: LabMessage = {
      chatId,
      id: (this.nextId += 1),
      from: { ...from, bot: false },
      date: Math.floor(Date.now() / 1000),
      text,
      buttons: [],
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
      ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
      ...(options.forwardFrom === undefined ? {} : { forwardFrom: options.forwardFrom }),
    };
    if (options.file !== undefined) {
      const { kind, name, type, bytes } = options.file;
      const id = `lab-file-${message.id}`;
      this.files.set(`files/${id}`, bytes);
      message.file = { kind, name, type, id, size: bytes.byteLength };
    }
    this.messages.push(message);
    this.push({ message: this.wire(message) });
    return message;
  }

  /** A person changes their own message. */
  edit(fromId: number, chatId: number, id: number, text: string): void {
    const message = this.find(chatId, id);
    if (message.from.id !== fromId) throw new Error('only the author can change a message');
    message.text = text;
    message.edited = true;
    this.push({ edited_message: { ...this.wire(message), edit_date: Math.floor(Date.now() / 1000) } });
  }

  /** Presses a button of a message; resolves with the notice the bot answered, or null when it gave none in time. */
  press(fromId: number, chatId: number, id: number, data: string): Promise<{ text: string; alert: boolean } | null> {
    const message = this.find(chatId, id);
    if (chatId !== fromId && !this.isMember(chatId, fromId)) throw new Error('this person is not in the chat');
    if (!message.buttons.flat().some((button) => button.data === data)) throw new Error('the message has no such button');
    const callback = `lab-press-${this.nextUpdate}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.toasts.delete(callback);
        resolve(null);
      }, 15_000);
      this.toasts.set(callback, (toast) => {
        clearTimeout(timer);
        resolve(toast.text === '' ? null : toast);
      });
      this.push({ callback_query: { id: callback, from: this.wireUser(this.account(fromId)), chat_instance: String(chatId), data, message: this.wire(message) } });
    });
  }

  vote(fromId: number, chatId: number, id: number, option: number): void {
    const poll = this.find(chatId, id).poll;
    if (poll === undefined || poll.closed || poll.options[option] === undefined) throw new Error('there is no such open poll option');
    poll.options.forEach((each, at) => {
      if (at === option ? !each.voters.includes(fromId) : false) each.voters.push(fromId);
      else if (at !== option && !poll.multiple) each.voters = each.voters.filter((voter) => voter !== fromId);
    });
    const chosen = poll.options.flatMap((each, at) => (each.voters.includes(fromId) ? [at] : []));
    this.push({ poll_answer: { poll_id: poll.id, user: this.wireUser(this.account(fromId)), option_ids: chosen, option_persistent_ids: chosen.map((at) => `${poll.id}-${at}`) } });
  }

  /** Somebody joins or leaves a group. */
  setMember(chatId: number, userId: number, inside: boolean): void {
    const group = this.members.get(chatId);
    if (group === undefined || group.has(userId) === inside) return;
    const user = this.wireUser(this.account(userId));
    if (inside) group.add(userId);
    else group.delete(userId);
    const state = (now: boolean): Json => ({ user, status: now ? 'member' : 'left' });
    this.push({ chat_member: { chat: this.wireChat(chatId), from: user, date: Math.floor(Date.now() / 1000), old_chat_member: state(!inside), new_chat_member: state(inside) } });
  }

  /** The download of a file the bot asked for, in place of Telegram's file server. */
  readonly fetchFile = (filePath: string, maxBytes: number): Promise<Uint8Array> => {
    const bytes = this.files.get(filePath);
    if (bytes === undefined) return Promise.reject(new Error('no such file'));
    if (bytes.byteLength > maxBytes) return Promise.reject(new DownloadTooLarge());
    return Promise.resolve(bytes);
  };

  /** Holds a file of the invented past under this id, as one somebody once sent. */
  keep(id: string, bytes: Uint8Array): void {
    this.files.set(`files/${id}`, bytes);
  }

  file(id: string): Uint8Array | undefined {
    return this.files.get(`files/${id}`);
  }

  // What the bot sees

  private find(chatId: number, id: number): LabMessage {
    const message = this.messages.find((each) => each.chatId === chatId && each.id === id && each.deleted !== true);
    if (message === undefined) throw new Refused('Bad Request: message not found');
    return message;
  }

  private push(update: Json): void {
    this.updates.push({ update_id: this.nextUpdate, ...update });
    this.nextUpdate += 1;
    this.wake?.();
  }

  private wireUser(account: LabAccount, bot = false): Json {
    return { id: account.id, is_bot: bot, first_name: account.name.split(' ')[0], ...(account.name.includes(' ') ? { last_name: account.name.split(' ').slice(1).join(' ') } : {}), ...(account.username === undefined ? {} : { username: account.username }) };
  }

  private wireChat(chatId: number): Json {
    const group = this.options.groups.find((each) => each.chatId === chatId);
    if (group !== undefined) return { id: chatId, type: 'supergroup', title: group.title, ...(group.topics === undefined ? {} : { is_forum: true }) };
    const account = this.accounts.get(chatId);
    if (account === undefined) throw new Refused('Bad Request: chat not found');
    return { id: chatId, type: 'private', first_name: account.name };
  }

  private wire(message: LabMessage, nested = false): Json {
    const replied = message.replyTo === undefined || nested ? undefined : this.messages.find((each) => each.chatId === message.chatId && each.id === message.replyTo);
    const entities = message.from.bot ? [] : entitiesOf(message.text);
    const file = message.file;
    const held = file === undefined ? undefined : { file_id: file.id, file_unique_id: file.id, file_size: file.size };
    const words =
      file === undefined
        ? { text: message.text, ...(entities.length === 0 ? {} : { entities }) }
        : message.text === ''
          ? {}
          : { caption: message.text, ...(entities.length === 0 ? {} : { caption_entities: entities }) };
    return {
      message_id: message.id,
      date: message.date,
      chat: this.wireChat(message.chatId),
      from: this.wireUser(message.from, message.from.bot),
      ...(message.poll === undefined ? words : { poll: this.wirePoll(message) }),
      ...(file?.kind === 'photo' ? { photo: [{ ...held, width: 1280, height: 960 }] } : {}),
      ...(file?.kind === 'document' ? { document: { ...held, file_name: file.name, mime_type: file.type } } : {}),
      ...(file?.kind === 'voice' ? { voice: { ...held, duration: Math.max(1, Math.round(file.size / 4000)), mime_type: file.type } } : {}),
      ...(message.threadId === undefined ? {} : { message_thread_id: message.threadId, is_topic_message: true }),
      ...(message.forwardFrom === undefined ? {} : { forward_origin: { type: 'hidden_user', sender_user_name: message.forwardFrom, date: message.date } }),
      ...(replied === undefined ? {} : { reply_to_message: this.wire(replied, true) }),
      ...(message.buttons.length === 0
        ? {}
        : { reply_markup: { inline_keyboard: message.buttons.map((row) => row.map((b) => ({ text: b.text, ...(b.data === undefined ? {} : { callback_data: b.data }), ...(b.url === undefined ? {} : { url: b.url }), ...(b.webApp === undefined ? {} : { web_app: { url: b.webApp } }) }))) } }),
    };
  }

  private wirePoll(message: LabMessage): Json {
    const poll = message.poll!;
    return {
      id: poll.id,
      question: poll.question,
      options: poll.options.map((option, at) => ({ persistent_id: `${poll.id}-${at}`, text: option.text, voter_count: option.voters.length })),
      total_voter_count: new Set(poll.options.flatMap((option) => option.voters)).size,
      is_closed: poll.closed,
      is_anonymous: false,
      type: 'regular',
      allows_multiple_answers: poll.multiple,
    };
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const reply = (status: number, body: Json): void => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (!localHost(request.headers.host)) return reply(403, { ok: false, error_code: 403, description: 'Not the lab' });
    try {
      const prefix = `/bot${this.options.token}/`;
      const url = request.url ?? '';
      if (!url.startsWith(prefix)) return reply(401, { ok: false, error_code: 401, description: 'Unauthorized' });
      const method = url.slice(prefix.length).split('?')[0]!;
      const payload = await this.payload(request);
      if (method === 'getUpdates') {
        // The bot confirms what it has with the offset; the rest stays until then, as in Telegram.
        const offset = num(payload.offset ?? 0);
        const due = (): Json[] => this.updates.filter((update) => num(update.update_id) >= offset).slice(0, num(payload.limit ?? 100));
        this.updates = this.updates.filter((update) => num(update.update_id) >= offset);
        if (due().length === 0) await this.waitForUpdate(Math.min(num(payload.timeout ?? 0), POLL_SECONDS_MAX), request);
        return reply(200, { ok: true, result: due() });
      }
      this.calls.push({ method, payload });
      return reply(200, { ok: true, result: this.answer(method, payload) });
    } catch (error) {
      if (error instanceof Refused) return reply(error.code, { ok: false, error_code: error.code, description: error.description });
      return reply(500, { ok: false, error_code: 500, description: 'Internal Server Error' });
    }
  }

  private waitForUpdate(seconds: number, request: IncomingMessage): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        if (this.wake === done) this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, seconds * 1000);
      this.wake = done;
      request.socket.once('close', done);
    });
  }

  private async payload(request: IncomingMessage): Promise<Payload> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.byteLength;
      if (size > MAX_UPLOAD) throw new Refused('Request Entity Too Large', 413);
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const type = request.headers['content-type'] ?? '';
    if (!type.startsWith('multipart/')) return body.byteLength === 0 ? {} : (JSON.parse(body.toString('utf8')) as Payload);
    // The parser wants a space after each ";" of a part's header and a quoted file name; the bot's library writes neither.
    const spaced = body
      .toString('latin1')
      .replace(/^content-disposition:form-data;name=("[^"\r\n]*")(?:;filename=([^\r\n]*))?$/gim, (_line, name: string, file?: string) => `content-disposition: form-data; name=${name}${file === undefined ? '' : `; filename="${file.replace(/^"|"$/g, '')}"`}`);
    const form = await new Response(Buffer.from(spaced, 'latin1'), { headers: { 'content-type': type } }).formData();
    const fields: Payload = {};
    for (const [name, value] of form) {
      fields[name] = typeof value === 'string' ? value : { name: value.name, type: value.type, bytes: new Uint8Array(await value.arrayBuffer()) };
    }
    // And it sends a file as a part of its own, which the field names.
    for (const [name, value] of Object.entries(fields)) {
      if (typeof value !== 'string' || !value.startsWith('attach://')) continue;
      const part = value.slice('attach://'.length);
      fields[name] = fields[part];
      delete fields[part];
    }
    return fields;
  }

  private words(payload: Payload, field: 'text' | 'caption'): Pick<LabMessage, 'text' | 'html'> {
    const text = str(payload[field]);
    if (payload.parse_mode !== 'HTML') {
      if (text.length > TELEGRAM_MAX_TEXT) throw new Refused('Bad Request: message is too long');
      return { text };
    }
    const problem = htmlProblem(text);
    if (problem !== null) throw new Refused(`Bad Request: can't parse entities: ${problem}`);
    const plain = plainText(text);
    if (plain.length > TELEGRAM_MAX_TEXT) throw new Refused('Bad Request: message is too long');
    return { text: plain, html: text };
  }

  private send(payload: Payload, content: Partial<LabMessage> & { text: string }): Json {
    const chatId = num(payload.chat_id);
    this.wireChat(chatId);
    const reply = payload.reply_parameters as { message_id?: number } | undefined;
    const message: LabMessage = {
      chatId,
      id: (this.nextId += 1),
      from: { ...this.options.bot, bot: true },
      date: Math.floor(Date.now() / 1000),
      buttons: buttonsOf(payload.reply_markup),
      ...(payload.message_thread_id === undefined ? {} : { threadId: num(payload.message_thread_id) }),
      ...(reply?.message_id === undefined ? {} : { replyTo: reply.message_id }),
      ...content,
    };
    this.messages.push(message);
    return this.wire(message);
  }

  private sendFile(payload: Payload, field: 'photo' | 'document' | 'voice'): Json {
    const given = payload[field];
    const id = `lab-file-${this.nextId + 1}`;
    if (typeof given === 'object' && given !== null) {
      const file = given as { name: string; type: string; bytes: Uint8Array };
      this.files.set(`files/${id}`, file.bytes);
      return this.send(payload, { ...this.words(payload, 'caption'), file: { kind: field, name: file.name, type: file.type, id, size: file.bytes.byteLength } });
    }
    const known = this.messages.find((message) => message.file?.id === given)?.file;
    if (known === undefined) throw new Refused('Bad Request: wrong file identifier');
    return this.send(payload, { ...this.words(payload, 'caption'), file: known });
  }

  private answer(method: string, payload: Payload): unknown {
    const chatId = num(payload.chat_id);
    switch (method) {
      case 'getMe':
        return { ...this.wireUser(this.options.bot, true), can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false, has_main_web_app: true };
      case 'sendMessage': {
        const words = this.words(payload, 'text');
        if (words.text.trim() === '') throw new Refused('Bad Request: message text is empty');
        return this.send(payload, words);
      }
      case 'sendPhoto':
        return this.sendFile(payload, 'photo');
      case 'sendDocument':
        return this.sendFile(payload, 'document');
      case 'sendVoice':
        return this.sendFile(payload, 'voice');
      case 'sendPoll': {
        const options = (payload.options as (string | { text: string })[]).map((option) => ({ text: typeof option === 'string' ? option : option.text, voters: [] }));
        const poll = { id: `lab-poll-${this.nextId + 1}`, question: str(payload.question), options, multiple: payload.allows_multiple_answers === true, closed: false };
        return this.send(payload, { text: poll.question, poll });
      }
      case 'stopPoll': {
        const message = this.find(chatId, num(payload.message_id));
        if (message.poll === undefined || message.poll.closed) throw new Refused('Bad Request: poll has already been closed');
        message.poll.closed = true;
        message.buttons = buttonsOf(payload.reply_markup);
        return this.wirePoll(message);
      }
      case 'editMessageText':
      case 'editMessageReplyMarkup': {
        const message = this.own(chatId, num(payload.message_id), 'edited');
        const buttons = buttonsOf(payload.reply_markup);
        const words = method === 'editMessageText' ? this.words(payload, 'text') : { text: message.text, html: message.html };
        if (words.text === message.text && words.html === message.html && JSON.stringify(buttons) === JSON.stringify(message.buttons)) throw new Refused('Bad Request: message is not modified');
        message.text = words.text;
        if (words.html === undefined) delete message.html;
        else message.html = words.html;
        message.buttons = buttons;
        message.edited = true;
        return this.wire(message);
      }
      case 'deleteMessage':
        this.find(chatId, num(payload.message_id)).deleted = true;
        return true;
      case 'forwardMessage': {
        const source = this.find(num(payload.from_chat_id), num(payload.message_id));
        return this.send(payload, { text: source.text, forwardFrom: source.from.name, ...(source.html === undefined ? {} : { html: source.html }), ...(source.file === undefined ? {} : { file: source.file }) });
      }
      case 'setMessageReaction': {
        const message = this.find(chatId, num(payload.message_id));
        const emoji = (payload.reaction as { emoji?: string }[] | undefined)?.[0]?.emoji;
        if (emoji === undefined) delete message.reaction;
        else message.reaction = emoji;
        return true;
      }
      case 'pinChatMessage':
        this.find(chatId, num(payload.message_id)).pinned = true;
        return true;
      case 'unpinChatMessage':
        this.find(chatId, num(payload.message_id)).pinned = false;
        return true;
      case 'getChat':
        return this.wireChat(chatId);
      case 'getChatMember': {
        const id = num(payload.user_id);
        this.wireChat(chatId);
        if (id === this.options.bot.id) return { status: 'administrator', user: this.wireUser(this.options.bot, true) };
        const account = this.accounts.get(id);
        if (account === undefined) throw new Refused('Bad Request: user not found');
        return { status: this.isMember(chatId, id) ? 'member' : 'left', user: this.wireUser(account) };
      }
      case 'getFile': {
        const id = str(payload.file_id);
        const bytes = this.files.get(`files/${id}`);
        if (bytes === undefined) throw new Refused('Bad Request: invalid file_id');
        return { file_id: id, file_unique_id: id, file_size: bytes.byteLength, file_path: `files/${id}` };
      }
      case 'answerCallbackQuery': {
        const id = str(payload.callback_query_id);
        this.toasts.get(id)?.({ text: str(payload.text), alert: payload.show_alert === true });
        this.toasts.delete(id);
        return true;
      }
      case 'getMyCommands':
        return this.commands.get(JSON.stringify(payload.scope ?? null)) ?? [];
      case 'setMyCommands':
        this.commands.set(JSON.stringify(payload.scope ?? null), payload.commands);
        return true;
      case 'sendChatAction':
      case 'deleteWebhook':
      case 'deleteMyCommands':
      case 'setChatMenuButton':
        return true;
      default:
        // A method the stand-in does not know fails loudly, so a new feature is noticed instead of silently passing.
        throw new Refused(`Not Found: the lab has no ${method}`, 404);
    }
  }

  private own(chatId: number, id: number, action: string): LabMessage {
    const message = this.messages.find((each) => each.chatId === chatId && each.id === id && each.deleted !== true);
    if (message === undefined) throw new Refused(`Bad Request: message to edit not found`);
    if (!message.from.bot) throw new Refused(`Bad Request: message can't be ${action}`);
    return message;
  }
}
