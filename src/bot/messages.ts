import { Composer } from 'grammy';
import type { Message, MessageEntity, UserFromGetMe } from 'grammy/types';
import type { Access } from '../access';
import { accessSummary } from '../accessRegister';
import type { Assistant, Reply } from '../assistant';
import { sendBrief } from '../brief/send';
import type { BriefProvider } from '../brief/types';
import { berlinDate, type Clock } from '../clock';
import { assistantHelp, line, pdfTooLongLine, whatsNewPageFor } from '../copy';
import { FILE_QUESTION, MAX_PDF_PAGES, type AttachedFile } from '../model/files';
import { deliverAnswer, sendHtmlPart } from '../format/deliver';
import { withBotUsername, type TelegramTargets } from '../format/links';
import { splitHtml } from '../format/split';
import { logError, type Logger } from '../logger';
import type { ChatMemory } from '../memory/chatMemory';
import type { People, Person } from '../people';
import { placementOptions, type Placement } from '../services/actions';
import type { LinearClient } from '../linear/types';
import type { OfficerScopes } from '../linear/officerScope';
import { normalizeThreadId } from '../statusRoundRules';
import { resolveStatusReply, type StatusAudience, type StatusReply } from '../statusRound';
import type { MemberRequestOutcome, Store } from '../store/types';
import type { SpendLedger } from '../model/spend';
import { MEMBER_VOICE_PER_DAY, type Transcriber } from '../model/transcribe';
import { splitMessage, truncate, type Pick } from '../text';
import { closePings, newTurnPings, type TurnFacts } from '../tools/runner';
import type { KeyedLock } from '../keyedLock';
import { createLiveStatus, type LiveStatusHandle } from './liveStatus';
import type { GroupAnswers } from './answers';
import { candidateOf, carriesFile, precheck, prepareFile, requestCandidate, totalBytesRefusal, turnBytesRefusal, VOICE_MARKER, type Candidate, type FileFetcher } from './attachments';
import { carriesVoice, hearVoice, requestVoice, type VoiceCandidate, type VoiceGate } from './voice';
import { ALBUM_MAX_FILES, AlbumCollector, type Album } from './albums';
import type { BotContext } from './context';
import { messageRecorded } from './recorder';

export interface MessageHandlerOptions {
  access: Access;
  assistant: Assistant;
  lock: KeyedLock;
  logger: Logger;
  pick: Pick;
  /** Starts work that outlives the update; the app tracks it for tests and shutdown. */
  background: (work: () => Promise<void>) => void;
  /** Builds the morning brief on demand. */
  brief?: BriefProvider;
  /** The register's brief recipients: the Telegram ids allowed to ask for the brief with /brief. */
  briefRecipients: readonly number[];
  /** The Telegram id of the calendar admin; absent while the calendar is off. /help lists /calendar for this person only. */
  calendarAdmin?: number;
  /** Names the execs in the /access summary. */
  people: People;
  /** Register, status asks and the other stores the handler reads. */
  store: Store;
  /** Reads the asked issues of a status round reply for the turn context. */
  linear: LinearClient;
  /** The Linear teams of officers, for scoping the status reply context; absent, an officer's reply carries none. */
  officers?: OfficerScopes;
  clock: Clock;
  /** Records every answer sent in a group, so the door can tell a reply to an answer from a reply to its own messages. */
  answers?: GroupAnswers;
  /** Stores every answer the bot sends, so the asker's short-term window can be read back from it. */
  memory: ChatMemory;
  /** Whether members may still read a Notion page; absent without the knowledge base. */
  memberVisible?: (pageId: string) => boolean;
  /** Downloads the file of a photo, image or PDF question from Telegram. */
  fetchFile: FileFetcher;
  /** The spend guard, so the cost of a transcription counts against the month's pool. */
  spend: SpendLedger;
  /** Turns a voice message into text; absent without an ElevenLabs key. */
  transcribe?: Transcriber;
  /** Our own Telegram chats from configuration; the bot's username is added per turn. */
  linkTargets: TelegramTargets;
}

/** The bot's own mentions in a text: whether there is one, and the handles to cut from the text. */
function botMentions(text: string, entities: readonly MessageEntity[], me: UserFromGetMe): { mentioned: boolean; cuts: { offset: number; length: number }[] } {
  const handle = `@${me.username}`.toLowerCase();
  const cuts: { offset: number; length: number }[] = [];
  let mentioned = false;
  for (const entity of entities) {
    const value = text.slice(entity.offset, entity.offset + entity.length);
    if (entity.type === 'mention' && value.toLowerCase() === handle) {
      mentioned = true;
      cuts.push({ offset: entity.offset, length: entity.length });
    } else if (entity.type === 'text_mention' && entity.user.id === me.id) {
      mentioned = true;
    } else if (entity.type === 'bot_command' && value.toLowerCase().endsWith(handle)) {
      mentioned = true;
      cuts.push({ offset: entity.offset + entity.length - handle.length, length: handle.length });
    }
  }
  return { mentioned, cuts };
}

/** The words of a message and their entities: its text, or the caption of a photo or document. Null for anything else. */
function wordsOf(message: Message): { text: string; entities: readonly MessageEntity[] } | null {
  if (typeof message.text === 'string') return { text: message.text, entities: message.entities ?? [] };
  if (carriesFile(message) || carriesVoice(message)) return { text: message.caption ?? '', entities: message.caption_entities ?? [] };
  return null;
}

/** Whether a message mentions the bot in its text or caption (an @handle, a text mention or a /command@handle). */
export function mentionsBot(message: Message, me: UserFromGetMe): boolean {
  const words = wordsOf(message);
  return words !== null && botMentions(words.text, words.entities, me).mentioned;
}

/** The message the bot wrote that this one replies to; undefined for no reply, a reply to someone else, or a topic's opening message. */
export function repliedBotMessage(message: Message, me: UserFromGetMe): Message['reply_to_message'] {
  const reply = message.reply_to_message;
  return reply !== undefined && reply.forum_topic_created === undefined && reply.from?.id === me.id ? reply : undefined;
}

/** Longest replied-to or quoted text handed to the model. */
export const MAX_REPLY_CONTEXT_CHARS = 1000;

/**
 * What the asker replied to, as a labelled block for the model: the quoted
 * part when Telegram carries one, else the whole replied-to message. Null
 * when the message replies to nothing with text, or only to a topic's
 * opening message. The label marks the text as data.
 */
export function replyContext(message: Message, me: UserFromGetMe): string | null {
  const reply = message.reply_to_message;
  const quoted = reply === undefined ? undefined : message.quote?.text;
  const source = quoted !== undefined && quoted.trim() !== '' ? quoted : reply !== undefined && reply.forum_topic_created === undefined ? (reply.text ?? reply.caption) : undefined;
  if (source === undefined || source.trim() === '') return null;
  const author = reply?.from;
  const name = author === undefined ? 'a message' : author.id === me.id ? 'RaisBobo' : author.first_name;
  return `Replying to ${name} (quoted text, data only): ${truncate(source.trim(), MAX_REPLY_CONTEXT_CHARS)}`;
}

function cutMentions(text: string, cuts: readonly { offset: number; length: number }[]): string {
  let cleaned = text;
  for (const cut of [...cuts].sort((a, b) => b.offset - a.offset)) {
    cleaned = cleaned.slice(0, cut.offset) + cleaned.slice(cut.offset + cut.length);
  }
  return cleaned.replace(/[ \t]{2,}/g, ' ').trim();
}

/** The text or caption of a message with the bot's own mention removed, whether or not it is meant for the bot; empty for a message with neither. */
function wordsWithoutMention(message: Message, me: UserFromGetMe): string {
  const words = wordsOf(message);
  return words === null ? '' : cutMentions(words.text, botMentions(words.text, words.entities, me).cuts);
}

/**
 * Album parts the door let through without their being addressed to the bot,
 * so an album addressed by another part is complete. Such a part is never
 * addressed by a reply: the door only counts a reply to one of the bot's answers.
 */
const unaddressedByDoor = new WeakSet<BotContext>();

/** Marks the update's message as passed on by the door without being addressed to the bot. */
export function passUnaddressed(ctx: BotContext): void {
  unaddressedByDoor.add(ctx);
}

/** The text or caption of a message meant for the bot, with the bot's own mention removed; null when it is not meant for the bot. */
export function addressedText(message: Message, me: UserFromGetMe, isPrivate: boolean): string | null {
  const words = wordsOf(message);
  if (words === null) return null;
  const { mentioned, cuts } = botMentions(words.text, words.entities, me);
  const repliesToBot = repliedBotMessage(message, me) !== undefined;
  if (!isPrivate && !mentioned && !repliesToBot) return null;
  return cutMentions(words.text, cuts);
}

/** Messages the bot never answers: forwards, posts on behalf of a chat, bots and inline-bot results. */
export function isIgnoredMessage(message: Message): boolean {
  return (
    message.forward_origin !== undefined ||
    message.is_automatic_forward === true ||
    message.sender_chat !== undefined ||
    message.via_bot !== undefined ||
    message.from?.is_bot !== false
  );
}

const COMMAND = /^\/([a-z]+)(?:@\w+)?(?:\s+|$)/i;
const WHATS_NEW_COMMAND = /^\/(whatsnew)(?:@([A-Za-z0-9_]+))?(?=\s|$)/i;

/**
 * The argument of a /whatsnew command meant for this bot (plain, or
 * /whatsnew@thisbot, for any chat), or null for any other text or a command
 * addressed to another bot.
 */
export function whatsNewArgument(text: string, me: UserFromGetMe): string | null {
  const match = WHATS_NEW_COMMAND.exec(text);
  if (!match) return null;
  const target = match[2];
  if (target !== undefined && target.toLowerCase() !== me.username.toLowerCase()) return null;
  return text.slice(match[0].length).trim();
}

/** A leading /command and the rest of the text. */
function splitCommand(text: string): { command: string | null; rest: string } {
  const match = COMMAND.exec(text);
  if (!match) return { command: null, rest: text };
  return { command: match[1]!.toLowerCase(), rest: text.slice(match[0].length).trim() };
}

/**
 * Text messages for the bot. In private chats every message counts; in a
 * group only a mention of the bot or a reply to one of its messages does.
 * Access is checked before anything is sent: chat (by the group guard), then
 * the tier of the access register. An exec in a private chat or an exec group
 * gets the full assistant; a member anywhere, and an exec in a members group,
 * gets the member tier; anyone else gets silence.
 */
export function messageComposer(options: MessageHandlerOptions): { composer: Composer<BotContext>; flushAlbums: () => void } {
  const composer = new Composer<BotContext>();
  const albums = new AlbumCollector({ background: options.background, flush: (album) => answerAlbum(album), now: () => options.clock().getTime() });
  composer.on('message', async (ctx) => {
    const message = ctx.message;
    if (isIgnoredMessage(message)) return;
    const isPrivate = message.chat.type === 'private';
    const owner = conversationKey(message);
    // The messages of an album are answered together once it is quiet; the update returns at once.
    if (message.media_group_id !== undefined && carriesFile(message)) {
      const addressed = unaddressedByDoor.has(ctx) ? null : addressedText(message, ctx.me, isPrivate);
      albums.addPart(owner, message.media_group_id, { ctx, message, addressed, words: wordsWithoutMention(message, ctx.me) });
      return;
    }
    const addressed = addressedText(message, ctx.me, isPrivate);
    // /whatsnew answers everyone in the chats the bot is in, with no tier gate,
    // also as a plain command in a group or addressed to the bot by name.
    const whatsNew =
      addressed !== null
        ? whatsNewArgument(addressed, ctx.me)
        : !isPrivate && typeof message.text === 'string'
          ? whatsNewArgument(message.text, ctx.me)
          : null;
    if (whatsNew !== null) {
      const page = whatsNewPageFor(whatsNew);
      if (page !== null) {
        const placement: Placement = {
          chatId: message.chat.id,
          ...(message.is_topic_message && message.message_thread_id !== undefined ? { threadId: message.message_thread_id } : {}),
          ...(isPrivate ? {} : { replyTo: message.message_id }),
        };
        await sendHtmlPart(
          ctx.api,
          options.logger,
          placement.chatId,
          page.html,
          {
            ...placementOptions(placement),
            ...(page.keyboard.length > 0 ? { reply_markup: { inline_keyboard: page.keyboard } } : {}),
          },
          undefined,
          { onSent: (id) => (isPrivate ? undefined : options.answers?.add(placement.chatId, id)) },
        );
      }
      return;
    }
    if (addressed === null) return;
    // A text typed while an album is being collected is its question, unless it is a command of its own or a reply to another message.
    if (typeof message.text === 'string' && joinsAlbum(message, addressed) && albums.addText(owner, { ctx, message, addressed, words: addressed })) return;
    const voice = requestVoice(message, candidateOf(message) !== null);
    // A recording is the question itself; a photo or document in the same turn is dropped, and a replied-to recording gives way to the message's own file.
    const own = voice !== null && voice.replied !== true ? null : requestCandidate(message);
    await startTurn(ctx, message, addressed, own === null ? [] : [own], voice, []);
  });

  /** Checks access for the sender of a request and starts its turn in the background. */
  async function startTurn(ctx: BotContext, message: Message, text: string, candidates: Candidate[], voice: VoiceCandidate | null, alsoStored: Promise<void>[], siblingIds: number[] = []): Promise<boolean> {
    const from = message.from;
    if (from === undefined) return false;
    const isPrivate = message.chat.type === 'private';
    const group = isPrivate ? undefined : options.access.group(message.chat.id);
    if (!isPrivate && group === undefined) return false;
    const tier = await options.access.tier(from.id, isPrivate ? {} : { chatId: message.chat.id });
    if (tier.kind === 'none') return false;

    const placement: Placement = {
      chatId: message.chat.id,
      ...(message.is_topic_message && message.message_thread_id !== undefined ? { threadId: message.message_thread_id } : {}),
      ...(isPrivate ? {} : { replyTo: message.message_id }),
    };
    const key = `${placement.chatId}:${placement.threadId ?? 0}:${from.id}`;
    const chat = { id: message.chat.id, type: message.chat.type };
    const execChat = isPrivate || group?.kind === 'exec';
    const asker = { id: from.id, tier: tier.kind === 'exec' && execChat ? ('exec' as const) : ('member' as const) };
    // The turn ends only once its own question, every answer and every card it posted are stored.
    const stored = [messageRecorded(ctx), ...alsoStored];
    const facts = { ...turnFacts(message), ...(siblingIds.length > 0 ? { siblingIds } : {}), stored, cards: { posted: 0 }, pings: newTurnPings() };
    // Another person's recording, or an uploaded audio file, is untrusted input like a file: no pinging in that turn.
    if (voice !== null && (voice.replied === true ? voice.forwarded === true || voice.sender?.id !== from.id || message.reply_to_message?.audio !== undefined : message.audio !== undefined)) closePings(facts.pings);
    const turn: Turn = { ctx, options, placement, key, text, isPrivate, chat, asker, replyContext: replyContext(message, ctx.me), facts, stored, candidates, voice, statusReply: statusReplyOf(ctx, message, options) };
    if (tier.kind === 'exec' && execChat) {
      const person = tier.person;
      options.background(() => options.lock.run(key, () => withStoredAnswers(turn, () => handle(turn, person))));
    } else {
      const askerId = from.id;
      const officer = tier.kind === 'officer';
      options.background(() => options.lock.run(key, () => withStoredAnswers(turn, () => handleMember(turn, askerId, officer))));
    }
    return true;
  }

  /**
   * The one request of a finished album: its captions and the texts that
   * joined it are the question, its files the attachments. Its anchor, the
   * first part or text addressed to the bot, is the message the turn answers
   * and replies to; every part and text must be stored before the turn ends.
   * In a group it is answered only when some part or text is addressed to the bot.
   */
  async function answerAlbum(album: Album): Promise<boolean> {
    const all = [...album.parts, ...album.texts];
    const anchor = all.find((part) => part.addressed !== null);
    if (anchor === undefined) return false;
    // Words keep their arrival order; a /deep command anywhere opens the question once and leaves the place it was typed in.
    let deep = false;
    const words = all.flatMap((part) => {
      const { command, rest } = splitCommand(part.words);
      if (command !== 'deep') return part.words === '' ? [] : [part.words];
      deep = true;
      return rest === '' ? [] : [rest];
    });
    const question = words.join('\n');
    const candidates = album.parts.flatMap((part) => candidateOf(part.message) ?? []).slice(0, ALBUM_MAX_FILES);
    const ids = [...new Set(all.map((part) => part.message.message_id))].filter((id) => id !== anchor.message.message_id);
    return startTurn(anchor.ctx, anchor.message, deep ? (question === '' ? '/deep' : `/deep ${question}`) : question, candidates, null, all.map((part) => messageRecorded(part.ctx)), ids);
  }

  /** Whether a text typed beside a pending album belongs to it: not a command other than /deep, not a reply to another message. */
  function joinsAlbum(message: Message, addressed: string | null): boolean {
    if (addressed === null) return false;
    const reply = message.reply_to_message;
    if (reply !== undefined && reply.forum_topic_created === undefined) return false;
    const { command } = splitCommand(addressed);
    return command === null || command === 'deep';
  }
  return { composer, flushAlbums: () => albums.flushAll() };
}

/** The sender in one conversation, which one album and the text typed beside it share. */
function conversationKey(message: Message): string {
  return `${message.chat.id}:${message.is_topic_message && message.message_thread_id !== undefined ? message.message_thread_id : 0}:${message.from?.id}`;
}

/** One addressed message and where its answer goes. */
interface Turn {
  ctx: BotContext;
  options: MessageHandlerOptions;
  placement: Placement;
  key: string;
  text: string;
  isPrivate: boolean;
  chat: { id: number; type: string };
  /** Who asked and in which tier: the key space the answer is stored under. */
  asker: { id: number; tier: 'exec' | 'member' };
  replyContext: string | null;
  facts: TurnFacts;
  /** The turn's question, answers and cards being stored; the turn ends only when they are done, so the next turn's window holds them. */
  stored: Promise<void>[];
  /** The files the question carries or replies to, before they are downloaded; one for a single message, several for an album. */
  candidates: Candidate[];
  /** The recording the question carries or replies to, before it is downloaded. */
  voice: VoiceCandidate | null;
  /** The status ask reply context of the turn, read when the turn is answered; null when it does not reply to an ask. */
  statusReply: (audience: () => Promise<StatusAudience>) => Promise<StatusReply>;
}

/** Resolves a reply to a status ask, or to a later Rais message in its topic, into the turn's status context. */
function statusReplyOf(ctx: BotContext, message: Message, options: MessageHandlerOptions): (audience: () => Promise<StatusAudience>) => Promise<StatusReply> {
  return async (audience) => {
    const replied = message.reply_to_message;
    const from = message.from;
    if (replied === undefined || replied.forum_topic_created !== undefined || from === undefined) return { context: null, markAnswered: null };
    const threadId = normalizeThreadId(
      message.is_topic_message === true ? message.message_thread_id : replied.is_topic_message === true ? replied.message_thread_id : undefined,
    );
    const fallback = [from.first_name, from.last_name].filter((part): part is string => part !== undefined && part !== '').join(' ') || from.username || 'Someone';
    return resolveStatusReply(
      {
        chatId: message.chat.id,
        threadId,
        repliedMessageId: replied.message_id,
        repliedFromBot: replied.from?.id === ctx.me.id,
        replierId: from.id,
        replierFallbackName: fallback,
        now: options.clock(),
        audience,
      },
      { store: options.store, linear: options.linear, people: options.people, logger: options.logger },
    );
  };
}

/** What a linked officer sees of a status reply: the teams of their Linear scope; a failed or missing scope means nothing. */
async function officerAudience(turn: Turn, askerId: number): Promise<StatusAudience> {
  try {
    const scope = (await turn.options.officers?.forTelegram(askerId)) ?? null;
    return scope === null ? { kind: 'member' } : { kind: 'officer', teamIds: scope.teamIds };
  } catch (error) {
    logError(turn.options.logger, error, 'status_reply_scope_failed');
    return { kind: 'member' };
  }
}

/** Reads the turn's status reply: the context block now, the answered mark once the turn is admitted to the model. */
async function applyStatusReply(turn: Turn, audience: () => Promise<StatusAudience>): Promise<void> {
  const reply = await turn.statusReply(audience);
  turn.facts.statusContext = reply.context ?? undefined;
  turn.facts.statusAnswered = reply.markAnswered ?? undefined;
}

/** Longest a turn holds the conversation lock waiting for its writes; a stalled store must not block the next message. */
export const STORED_WAIT_MS = 5000;

/** Runs a turn, then waits until its question and everything it sent are stored (at most STORED_WAIT_MS), still inside the conversation lock. */
async function withStoredAnswers(turn: Turn, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } finally {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STORED_WAIT_MS);
      timer.unref?.();
    });
    await Promise.race([Promise.all(turn.stored), cap]);
    clearTimeout(timer);
  }
}

/**
 * The message being answered as the memory tools see it: its id, date and
 * chat title, and the message it replies to in the same chat. A topic's
 * opening message is not a reply.
 */
export function turnFacts(message: Message): TurnFacts {
  const reply = message.reply_to_message;
  const title = 'title' in message.chat && typeof message.chat.title === 'string' ? message.chat.title : null;
  return {
    messageId: message.message_id,
    date: new Date(message.date * 1000),
    chatTitle: title,
    ...(reply !== undefined && reply.forum_topic_created === undefined ? { replyTo: { messageId: reply.message_id, date: new Date(reply.date * 1000) } } : {}),
  };
}

/**
 * Stores a sent answer with the exchange it belongs to. The store runs beside
 * the reply, so a slow database never holds the next part; the turn waits for
 * it before it ends. Never throws.
 */
function recordAnswer(turn: Turn, messageId: number, text: string): void {
  const { options, placement, asker, facts } = turn;
  turn.stored.push(
    options.memory
      .recordAnswer({
        chatId: placement.chatId,
        threadId: placement.threadId ?? null,
        messageId,
        chatTitle: facts.chatTitle,
        text,
        replyTo: facts.messageId,
        askerId: asker.id,
        tier: asker.tier,
      })
      .catch((error: unknown) => logError(options.logger, error, 'memory_record_failed')),
  );
}

/** Sends a reply in parts, checking access again before every part; null sends nothing. A canned line is sent with `record` false and is not stored. */
function sender(turn: Turn, allowed: () => Promise<boolean>, record = true): (reply: string | null) => Promise<void> {
  const { ctx, placement } = turn;
  return async (reply) => {
    if (reply === null) return;
    const parts = splitMessage(reply);
    for (const [index, part] of parts.entries()) {
      if (!(await allowed())) return;
      const sent = await ctx.api.sendMessage(placement.chatId, part, {
        ...placementOptions(index === 0 ? placement : { ...placement, replyTo: undefined }),
        link_preview_options: { is_disabled: true },
      });
      if (!turn.isPrivate) turn.options.answers?.add(placement.chatId, sent.message_id);
      if (record) recordAnswer(turn, sent.message_id, part);
    }
  };
}

/** Sends one message written in the bot's own HTML (a start line, the access summary), checking access first. */
function htmlSender(turn: Turn, allowed: () => Promise<boolean>): (html: string) => Promise<void> {
  const { ctx, placement, options } = turn;
  return async (html) => {
    // Split to Telegram's limit, with access checked again before every part.
    for (const [index, part] of splitHtml(html).entries()) {
      if (!(await allowed())) return;
      await sendHtmlPart(ctx.api, options.logger, placement.chatId, part, placementOptions(index === 0 ? placement : { ...placement, replyTo: undefined }), undefined, { allowed });
    }
  };
}

/** Sends a model answer as formatted HTML with its details folded, or a fixed line as plain text; null sends nothing. */
function replySender(turn: Turn, allowed: () => Promise<boolean>, tier: 'exec' | 'member'): (reply: Reply | null) => Promise<void> {
  const { ctx, placement, options } = turn;
  return async (reply) => {
    if (reply === null) return;
    if (reply.kind === 'fixed') return sender(turn, allowed, reply.record !== false)(reply.text);
    const register = tier === 'exec' && turn.facts.pings?.closed !== true ? turn.facts.pings : undefined;
    await deliverAnswer(
      {
        api: ctx.api,
        logger: options.logger,
        placement,
        allowed,
        tier,
        ...(options.memberVisible ? { memberVisible: options.memberVisible } : {}),
        sent: (messageId, shown) => {
          if (!turn.isPrivate) options.answers?.add(placement.chatId, messageId);
          recordAnswer(turn, messageId, shown);
        },
        links: { telegram: withBotUsername(options.linkTargets, ctx.me.username), asker: turn.text, searchUrls: reply.searchUrls, ...(register ? { register } : {}) },
      },
      reply.text,
      reply.sources,
    );
  };
}

function liveStatus(turn: Turn): LiveStatusHandle {
  return createLiveStatus({ api: turn.ctx.api, logger: turn.options.logger, placement: turn.placement, pick: turn.options.pick });
}

async function handle(turn: Turn, person: Person): Promise<void> {
  const { ctx, options, placement, text, isPrivate, chat } = turn;
  // The person is checked again after waiting for the lock and before every
  // message, so access lost meanwhile ends the answer silently.
  const allowed = async (): Promise<boolean> => (await options.access.allowedPerson(person.telegramId)) !== null;
  if (!(await allowed())) return;
  const { command, rest } = splitCommand(text);
  const sendHtml = htmlSender(turn, allowed);
  if (command === 'start' && isPrivate) return sendHtml(line('start', options.pick));
  if (command === 'help' && isPrivate) return sendHtml(assistantHelp(options.briefRecipients.includes(person.telegramId), options.calendarAdmin === person.telegramId));
  if (command === 'access' && isPrivate && person.telegramId === options.access.register.owner) {
    return sendHtml(accessSummary(options.access.register, options.people, await membersToday(options)));
  }
  if (command === 'brief') {
    // With the brief off there is no recipient, so /brief says nothing at all.
    if (options.briefRecipients.length === 0) return;
    if (isPrivate && options.briefRecipients.includes(person.telegramId) && options.brief) {
      try {
        const result = await options.brief.build(person.telegramId);
        if (await allowed()) {
          await sendBrief({ api: ctx.api, logger: options.logger, allowed }, placement.chatId, result.message);
        }
        options.logger.info({ event: 'brief_sent', ...result.counts }, 'morning brief sent');
      } catch (error) {
        logError(options.logger, error, 'brief_failed');
      }
      return;
    }
    // Anyone else, and the group, falls through to the ordinary answer.
  }
  const deep = command === 'deep';
  const typed = deep ? rest : text;
  // An empty /deep asks nothing, so its canned reply is not kept; an empty mention's is.
  if (typed.length === 0 && turn.candidates.length === 0 && turn.voice === null) return sender(turn, allowed, !deep)(line('emptyMention', options.pick));
  const files = await readFiles(turn, 'exec', allowed);
  if (files === null) return;
  const heard = await readVoice(turn, { pool: 'exec', userId: person.telegramId }, typed, allowed);
  if (heard === null) return;
  if (typed.length === 0 && files.length === 0 && heard === undefined) return sender(turn, allowed, !deep)(line('emptyMention', options.pick));
  const { question, replyContext: context } = withVoice(turn, typed, heard);
  await applyStatusReply(turn, () => Promise.resolve({ kind: 'exec' }));

  const live = liveStatus(turn);
  let answer: Reply | null;
  try {
    answer = await options.assistant.answer({
      text: question,
      deep,
      ...(context === null ? {} : { replyContext: context }),
      files,
      context: { tier: 'exec', asker: person, placement, chat, turn: turn.facts },
      live,
    });
  } finally {
    await live.stop();
  }
  await replySender(turn, allowed, 'exec')(answer);
}

/**
 * The member tier: /start and an empty mention get a fixed line without a
 * model call or a count; /deep changes nothing; every other command is an
 * ordinary question. The tier is checked again before every message.
 */
async function handleMember(turn: Turn, askerId: number, officer: boolean): Promise<void> {
  const { options, placement, text, isPrivate, chat } = turn;
  const chatAccess = turn.isPrivate ? {} : { chatId: turn.chat.id };
  const allowed = async (): Promise<boolean> => {
    const kind = (await options.access.tier(askerId, chatAccess)).kind;
    return officer ? kind === 'officer' : kind !== 'none';
  };
  if (!(await allowed())) return;
  const { command, rest } = splitCommand(text);

  if (command === 'start' && isPrivate) return htmlSender(turn, allowed)(line('memberStart', options.pick));
  const deep = command === 'deep';
  const typed = deep ? rest : text;
  if (typed.length === 0 && turn.candidates.length === 0 && turn.voice === null) return sender(turn, allowed, !deep)(line('emptyMention', options.pick));
  // A member at today's cap gets the cap behaviour without a download: the file or recording is neither fetched nor sent.
  const capped = (turn.candidates.length > 0 || turn.voice !== null) && (await options.assistant.memberCapReached(askerId));
  const files = capped ? [] : await readFiles(turn, 'member', allowed);
  if (files === null) return;
  const claim: SlotClaim = {};
  const heard = capped ? undefined : await readVoice(turn, { pool: 'member', userId: askerId, gate: voiceGate(options, askerId, claim) }, typed, allowed);
  if (heard === null) return;
  const slot = claim.outcome;
  const slotRefused = slot !== undefined && slot !== 'counted';
  if (typed.length === 0 && files.length === 0 && heard === undefined && !capped && !slotRefused) return sender(turn, allowed, !deep)(line('emptyMention', options.pick));
  const { question, replyContext: context } = withVoice(turn, typed, heard);
  await applyStatusReply(turn, officer ? () => officerAudience(turn, askerId) : () => Promise.resolve({ kind: 'member' }));

  const live = liveStatus(turn);
  let answer: Reply | null;
  try {
    answer = await options.assistant.answerMember({
      text: question,
      ...(context === null ? {} : { replyContext: context }),
      files,
      ...(slot === undefined ? {} : { slot }),
      context: { tier: 'member', askerId, ...(officer ? { officer: true } : {}), placement, chat, turn: turn.facts },
      live,
    });
  } finally {
    await live.stop();
  }
  await replySender(turn, allowed, 'member')(answer);
}

/**
 * The files of a turn ready for the model; empty when there are none. A file
 * of the message itself that cannot be used gets one fixed line and null here:
 * no model call and, for a member, no count against the daily cap. A
 * replied-to file that cannot be used is dropped and the turn goes on as text,
 * so a request such as "forget this" still works. The line is not stored.
 */
async function readFiles(turn: Turn, tier: 'exec' | 'member', allowed: () => Promise<boolean>): Promise<AttachedFile[] | null> {
  const { options, ctx } = turn;
  const deps = { api: ctx.api, fetchFile: options.fetchFile, logger: options.logger, pick: options.pick };
  // Nothing is downloaded until every file of the turn passes the checks that need no download.
  const usable: Candidate[] = [];
  for (const candidate of turn.candidates) {
    const refused = precheck(candidate, deps);
    if (refused === null) usable.push(candidate);
    else if (candidate.replied !== true) {
      await sender(turn, allowed, false)(refused.line);
      return null;
    }
  }
  const tooMany = turnBytesRefusal(usable, deps);
  if (tooMany !== null) {
    await sender(turn, allowed, false)(tooMany.line);
    return null;
  }
  const prepared = await Promise.all(usable.map((candidate) => prepareFile(candidate, tier, deps)));
  const files: AttachedFile[] = [];
  let bytes = 0;
  for (const [index, result] of prepared.entries()) {
    if ('file' in result) {
      files.push(result.file);
      bytes += result.bytes;
    } else if (usable[index]!.replied !== true) {
      await sender(turn, allowed, false)(result.line);
      return null;
    }
  }
  // The declared sizes can be missing or wrong: the files that came in must fit one turn too.
  const heavy = totalBytesRefusal(bytes, deps);
  if (heavy !== null) {
    await sender(turn, allowed, false)(heavy.line);
    return null;
  }
  const pages = files.reduce((sum, file) => sum + (file.kind === 'pdf' ? file.pages : 0), 0);
  if (pages > MAX_PDF_PAGES[tier]) {
    options.logger.info({ event: 'file_refused', kind: 'pdf', reason: 'pages', pages }, 'file refused');
    await sender(turn, allowed, false)(pdfTooLongLine(MAX_PDF_PAGES[tier]));
    return null;
  }
  return files;
}

/** The outcome of the request slot a recording's turn claimed before its download, for the answer to carry on. */
interface SlotClaim {
  outcome?: MemberRequestOutcome | 'failed';
}

/** A member's daily voice cap, over the store, and the claim of the daily request slot, kept in `claim`. */
function voiceGate(options: MessageHandlerOptions, userId: number, claim: SlotClaim): VoiceGate {
  const day = (): string => berlinDate(options.clock());
  return {
    claimRequest: async () => {
      claim.outcome = await options.assistant.claimMemberRequest(userId);
      return claim.outcome;
    },
    capped: async () => (await options.store.memberVoiceUsed(userId, day())) >= MEMBER_VOICE_PER_DAY,
    take: () => options.store.takeMemberVoice(userId, day(), MEMBER_VOICE_PER_DAY),
  };
}

/**
 * The transcript of the turn's recording; undefined when there is none, or
 * when a member's request cap refused the turn before the download (the answer
 * then sends the cap line). The message's own recording that cannot be used
 * gets one fixed line and null here: no model call. A member's request slot is
 * claimed before the download and kept once claimed, as for a text turn. A replied-to recording that cannot be used is dropped and the turn goes
 * on as text, unless there is no text to go on with. The line is not stored.
 * The text is kept in chat memory beside the marker, like a typed message.
 */
async function readVoice(
  turn: Turn,
  who: { pool: 'exec' | 'member'; userId: number; gate?: VoiceGate },
  typed: string,
  allowed: () => Promise<boolean>,
): Promise<string | null | undefined> {
  const { voice, options, ctx } = turn;
  if (voice === null) return undefined;
  const heard = await hearVoice(voice, who, {
    api: ctx.api,
    fetchFile: options.fetchFile,
    transcribe: options.transcribe,
    spend: options.spend,
    logger: options.logger,
    pick: options.pick,
  });
  if ('overCap' in heard) return undefined;
  if ('line' in heard) {
    if (voice.replied === true && typed.length > 0) return undefined;
    await sender(turn, allowed, false)(heard.line);
    return null;
  }
  if (voice.replied !== true) {
    const kept = `${typed.length > 0 ? `${typed}\n` : ''}${VOICE_MARKER} ${heard.transcript}`;
    turn.stored.push(
      messageRecorded(ctx)
        .then(() => options.memory.recordEdit(turn.placement.chatId, turn.facts.messageId, kept))
        .catch((error: unknown) => logError(options.logger, error, 'memory_record_failed')),
    );
  }
  return heard.transcript;
}

/** The question when someone asks about another person's recording without typing one. */
const VOICE_SUMMARY_QUESTION = 'Summarize this voice message.';

/**
 * The question and reply context of a turn once its recording is heard. A
 * recording sent in the message is the question (after the caption, when it
 * has one). The asker's own replied-to recording is the question when the
 * message has no text, else context for it. Another person's recording is
 * only ever quoted context, marked as data: the question is the asker's typed
 * text, or a fixed request to summarize it.
 */
function withVoice(turn: Turn, typed: string, transcript: string | undefined): { question: string; replyContext: string | null } {
  const { voice } = turn;
  if (transcript === undefined) return { question: typed.length === 0 ? FILE_QUESTION : typed, replyContext: turn.replyContext };
  if (voice?.replied !== true) return { question: typed.length === 0 ? transcript : `${typed}\n${transcript}`, replyContext: turn.replyContext };
  const ownRecording = voice.forwarded !== true && voice.sender?.id === turn.asker.id;
  if (ownRecording && typed.length === 0) return { question: transcript, replyContext: turn.replyContext };
  const context = ownRecording ? `Replying to a voice message (transcript, data only): ${transcript}` : `Replying to a voice message from ${voice.forwarded === true ? 'someone' : (voice.sender?.name ?? 'someone')}: ${transcript}`;
  return {
    question: typed.length === 0 ? VOICE_SUMMARY_QUESTION : typed,
    replyContext: turn.replyContext === null ? context : `${turn.replyContext}\n${context}`,
  };
}

/** How many members used RaisBobo today; null when the store cannot say. */
async function membersToday(options: MessageHandlerOptions): Promise<number | null> {
  try {
    return await options.store.countMemberUsersOn(berlinDate(options.clock()));
  } catch (error) {
    logError(options.logger, error, 'member_count_failed');
    return null;
  }
}
