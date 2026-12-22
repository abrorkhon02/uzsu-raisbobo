import { Composer, GrammyError, type InlineKeyboard } from 'grammy';
import type { Message, MessageEntity, UserFromGetMe } from 'grammy/types';
import { TIER_RANK, type Access, type Tier } from '../access';
import { accessSummary } from '../accessRegister';
import { MAX_MESSAGE_CHARS, type Assistant, type Reply, type SummaryReply } from '../assistant';
import { sendBrief } from '../brief/send';
import type { BriefProvider } from '../brief/types';
import { berlinDate, type Clock } from '../clock';
import { assistantHelp, line, whatsNewPageFor } from '../copy';
import { FILE_QUESTION, MAX_TURN_BYTES, type AttachedFile } from '../model/files';
import { CODE_WITHHELD_NOTICE, withholdAnswer } from '../code/agent';
import { capDetails, parseAnswer, type AnswerSource } from '../format/answer';
import { sendHtmlPart } from '../format/deliver';
import { toPlainText } from '../format/html';
import { askerLinkSet, filterPlainLinks, unaskedPolicy, withBotUsername, type LinkPolicy, type TelegramTargets } from '../format/links';
import { splitHtml } from '../format/split';
import { logError, type Logger } from '../logger';
import type { ChatMemory } from '../memory/chatMemory';
import type { DetailsService } from '../details/service';
import type { People, Person } from '../people';
import { placementOptions, type Placement } from '../services/actions';
import type { LinearClient } from '../linear/types';
import type { OfficerScopes } from '../linear/officerScope';
import { pageLink } from '../pages/answerPages';
import { normalizeThreadId } from '../statusRoundRules';
import { resolveStatusReply, type StatusAudience, type StatusReply } from '../statusRound';
import type { AnswerRank, MemberRequestOutcome, Store } from '../store/types';
import type { SpendLedger } from '../model/spend';
import type { Transcriber } from '../model/transcribe';
import { SUMMARY_PRIVATELY, SUMMARY_SEND_FAILED } from '../summaries/chatSummaries';
import { isForwardedSummary, SUMMARY_FOLLOW_UP_HEADER, SUMMARY_FOLLOW_UP_LINE, SUMMARY_FORWARD_MARKER, summaryLine } from '../summaries/summaryPage';
import { TELEGRAM_MAX_TEXT, truncate, type Pick, type Sleep, safeFirstName } from '../text';
import { closePings, newTurnPings, noteMeetLinks, type TurnFacts } from '../tools/runner';
import type { KeyedLock } from '../keyedLock';
import { createLiveStatus, type LiveStatusHandle } from './liveStatus';
import type { GroupAnswers } from './answers';
import { askAssistant, followUpBlock, SILENT_STATUS, type FollowUpContext } from './answerTurn';
import type { AnswerDelivery, DeliveryPlacement, DeliveryRequest, DeliveryResult, OriginAudience, PrivateAudience } from './answerDelivery';
import { keepAnswer, type KeepDeps, type KeepRow, type KeepSummary } from './keepAnswer';
import { summaryReply } from './summaryReply';
import { ChatFiles, type ChatTurnFiles } from './chatFiles';
import { fitLoaded, fitTurn, type TurnLimit } from './fitFiles';
import { candidateOf, isForwardedCopy, carriesFile, cutNotes, declaredBytes, isStill, leftOutLine, precheck, prepareFile, prepareStill, requestCandidate, stillNote, totalBytesRefusal, VOICE_MARKER, memoryText, forwardLabel, isForwarded, isUploadedVideo, type Candidate, type FileFetcher } from './attachments';
import { carriesVoice, hearVoice, memberVoiceGate, requestVoice, voiceOf, type VoiceCandidate, type VoiceGate } from './voice';
import { BURST_MAX_FILES, BurstCollector, type Burst, type BurstPart } from './bursts';
import type { BotContext } from './context';
import { messageRecorded } from './recorder';

export interface MessageHandlerOptions {
  access: Access;
  /** Decides whether a group turn's answer may still go to its chat, by a fresh lookup before every message. */
  delivery: AnswerDelivery;
  /** Decides whether the person fills in the details form before an answer, and holds the question meanwhile. */
  details: DetailsService;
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
  /** Waits out Telegram's flood control between the guarded attempts of an answer. */
  sleep: Sleep;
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
  /** Answer pages: the public host and the Mini App short name. Absent or without a host, long answers stay chat messages. */
  pages?: { origin: string; shortName?: string };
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

/** The words of a message and their entities: its text, or the caption of a file or recording. Null for anything else. */
function wordsOf(message: Message): { text: string; entities: readonly MessageEntity[] } | null {
  if (typeof message.text === 'string') return { text: message.text, entities: message.entities ?? [] };
  if (carriesFile(message) || carriesVoice(message)) return { text: message.caption ?? '', entities: message.caption_entities ?? [] };
  return null;
}

/** The web addresses a message's sender linked in its text or caption, read from Telegram's entities before any mention is cut. */
function linksOf(message: Message): Set<string> {
  const words = wordsOf(message);
  return words === null ? new Set() : askerLinkSet(words.text, words.entities);
}

/** Whether a message mentions the bot in its text or caption (an @handle, a text mention or a /command@handle). */
export function mentionsBot(message: Message, me: UserFromGetMe): boolean {
  const words = wordsOf(message);
  // A forward carries somebody else's words, mentions included.
  return !isForwarded(message) && words !== null && botMentions(words.text, words.entities, me).mentioned;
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
  const handle = author !== undefined && author.id !== me.id && typeof author.username === 'string' && /^[A-Za-z0-9_]{4,32}$/.test(author.username) ? ` (@${author.username})` : '';
  const name = author === undefined ? 'a message' : author.id === me.id ? 'RaisBobo' : `${safeFirstName(author.first_name)}${handle}`;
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
 * Messages the door let through without their being addressed to the bot, so
 * an album or burst addressed by another message is complete. Such a message
 * is never addressed by a reply: the door only counts a reply to one of the bot's answers.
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

/** Messages the bot never answers: automatic forwards, posts on behalf of a chat, bots and inline-bot results. A forward by a person is not ignored: it is data in that person's burst. */
export function isIgnoredMessage(message: Message): boolean {
  return (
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
export function messageComposer(options: MessageHandlerOptions): { composer: Composer<BotContext>; flushBursts: () => void } {
  const composer = new Composer<BotContext>();
  const bursts = new BurstCollector({ background: options.background, flush: (burst) => answerBurst(burst), now: () => options.clock().getTime(), busy: (key) => options.lock.busy(key) });
  /** The last answered exchange of each conversation, for a follow-up that arrives while the next turn runs. */
  const exchanges = new Map<string, Exchange>();
  /** The files of each private conversation that can be opened again. */
  const chatFiles = new ChatFiles(options);
  /** The follow-up turn of each conversation that waits for the running turn, and takes the follow-ups that pile up behind it. */
  const queued = new Map<string, QueuedFollowUp>();
  composer.on('message', async (ctx) => {
    const message = ctx.message;
    if (isIgnoredMessage(message)) return;
    const isPrivate = message.chat.type === 'private';
    const owner = conversationKey(message);
    const forwarded = isForwarded(message);
    // A forward is somebody else's words: in a group it never addresses the bot, it only joins a burst that is pending.
    const addressed = unaddressedByDoor.has(ctx) || (forwarded && !isPrivate) ? null : addressedText(message, ctx.me, isPrivate);
    const part: BurstPart = { ctx, message, addressed, words: wordsWithoutMention(message, ctx.me) };
    // The messages of an album are answered together once it is quiet; the update returns at once.
    if (message.media_group_id !== undefined && (carriesFile(message) || carriesVoice(message))) {
      // Nobody without access opens a burst; a part that joins one already pending needs no second look.
      if (!bursts.has(owner) && (await tierOf(message)) === null) return;
      bursts.add(owner, part, message.media_group_id);
      return;
    }
    // A forward is never a command: alone in a private chat it is a burst of one, in a group it joins its sender's pending burst.
    if (forwarded) {
      if (!isPrivate) bursts.join(owner, part);
      else if ((await tierOf(message)) !== null) bursts.add(owner, part);
      return;
    }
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
    if (addressed === null) {
      // In a group, a file or recording of the person whose burst is pending joins it, addressed or not.
      if (!isPrivate && (carriesFile(message) || carriesVoice(message))) bursts.join(owner, part);
      return;
    }
    if (holds(message, addressed, isPrivate, bursts.has(owner))) {
      // Nobody without access opens a burst.
      if ((await tierOf(message)) !== null) bursts.add(owner, part);
    } else await answerBurst({ parts: [part], followUp: false });
  });

  /**
   * Whether an addressed message waits for the others of its burst. A command
   * other than /deep runs at once and alone, and so does a reply in a private
   * chat, a reply to a message with buttons (a card or a button flow) and a
   * reply in a group while another burst of the sender is pending.
   */
  function holds(message: Message, addressed: string, isPrivate: boolean, pending: boolean): boolean {
    const { command } = splitCommand(addressed);
    if (command !== null && command !== 'deep') return false;
    const reply = message.reply_to_message;
    if (reply === undefined || reply.forum_topic_created !== undefined) return true;
    return !(isPrivate || reply.reply_markup !== undefined || pending);
  }

  /**
   * The tier of the sender of a message in its chat; null for a message with no sender, a group the bot does not serve, or a
   * sender with no access. The gate before a turn queues; the turn itself is admitted again inside its lock (`runTurn`).
   */
  async function tierOf(message: Message): Promise<Exclude<Tier, { kind: 'none' }> | null> {
    const from = message.from;
    if (from === undefined) return null;
    const isPrivate = message.chat.type === 'private';
    if (!isPrivate && options.access.group(message.chat.id) === undefined) return null;
    const tier = await options.access.tier(from.id, isPrivate ? {} : { chatId: message.chat.id });
    return tier.kind === 'none' ? null : tier;
  }

  /** Starts the turn of a request in the background after checking access for its sender; a follow-up joins the one already waiting for the running turn. */
  async function startTurn(launch: Launch): Promise<boolean> {
    const message = launch.message;
    // Nobody without access queues a turn; the turn's own tier is read again inside the lock (`runTurn`).
    if ((await tierOf(message)) === null) return false;
    const key = conversationKey(message);
    // Only a turn whose every word came from the asker or the bot may be silenced; any other runs at once, in order, as an ordinary turn.
    if (!launch.followUp || !trustedForFollowUp(launch)) {
      // A waiting follow-up bucket is detached, so later follow-ups queue after this turn instead of jumping ahead of it.
      queued.delete(key);
      const ordinary = { ...launch, followUp: false };
      options.background(() => options.lock.run(key, () => runTurn(ordinary, key)));
      return true;
    }
    // A follow-up waits for the running turn; those that pile up meanwhile are one turn. A launch
    // carrying a real reply is its own anchor, and an entry that starts with one takes no joins.
    const waiting = queued.get(key);
    const anchored = hasReplyAnchor(launch.message);
    if (waiting !== undefined && !anchored && !hasReplyAnchor(waiting.launches[0]!.message)) {
      waiting.launches.push(launch);
      // The oldest are let go when a stalled turn lets too many pile up; the last stays the anchor.
      if (waiting.launches.length > MAX_QUEUED_LAUNCHES) waiting.launches.shift();
      return true;
    }
    const entry: QueuedFollowUp = { launches: [launch] };
    queued.set(key, entry);
    options.background(() =>
      options.lock.run(key, () => {
        if (queued.get(key) === entry) queued.delete(key);
        return runTurn(mergeLaunches(entry.launches), key);
      }),
    );
    return true;
  }

  /** Builds the turn of a launch: where its answer goes, who asked, what it carries. */
  function buildTurn(launch: Launch, tier: Exclude<Tier, { kind: 'none' }>, key: string, execChat: boolean, store: Map<string, Exchange>): Turn {
    const { ctx, message, text, askerLinks, candidates, voices, forwarded } = launch;
    const from = message.from!;
    const isPrivate = message.chat.type === 'private';
    const placement: Placement = {
      chatId: message.chat.id,
      ...(message.is_topic_message && message.message_thread_id !== undefined ? { threadId: message.message_thread_id } : {}),
      ...(isPrivate ? {} : { replyTo: message.message_id }),
    };
    const chat = { id: message.chat.id, type: message.chat.type };
    const execPath = tier.kind === 'exec' && execChat;
    const asker = { id: from.id, tier: execPath ? ('exec' as const) : ('member' as const), rank: execPath ? ('exec' as const) : tier.kind === 'officer' ? ('officer' as const) : ('member' as const) };
    // The turn ends only once its own question, every answer and every card it posted are stored.
    const stored = [messageRecorded(ctx), ...launch.alsoStored];
    const facts: TurnFacts = { ...turnFacts(message), ...(launch.siblingIds.length > 0 ? { siblingIds: launch.siblingIds } : {}), stored, cards: { posted: 0 }, pings: newTurnPings(), inviteEligible: launch.inviteEligible };
    const files = isPrivate ? chatFiles.turn({ api: ctx.api, key, personId: from.id, rank: asker.rank }, candidates) : undefined;
    if (files !== undefined) facts.chatFiles = files;
    const replied = message.reply_to_message;
    // The asker's words, what they forwarded and what they replied to; a reply to Rais itself holds no link a person gave.
    noteMeetLinks(facts, [text, ...forwarded, ...(replied === undefined || replied.from?.id === ctx.me.id ? [] : [replied.text ?? replied.caption ?? ''])]);
    // A forward, another person's recording, or an uploaded audio or video file, is untrusted input like a file: no pinging in that turn.
    const untrusted = forwarded.length > 0 || voices.some(untrustedVoice(from.id));
    if (untrusted) closePings(facts.pings);
    return {
      ctx,
      options,
      placement,
      key,
      text,
      askerLinks,
      isPrivate,
      chat,
      asker,
      replyContext: replyContext(message, ctx.me),
      facts,
      stored,
      candidates,
      files,
      voices,
      forwarded,
      followUp: launch.followUp,
      exchanges: store,
      answered: [],
      statusReply: statusReplyOf(ctx, message, options),
    };
  }

  /**
   * Runs the turn of a launch inside its conversation lock: the exec or the member path of its tier. The tier, and so
   * the rank, is admitted here once (`Access.admitTurn`), after any wait for the lock, and the exchange read and the rank
   * comparison use it; a sender with no access by then gets nothing. A refused ordinary turn still ends the exchange before it, as an answered
   * one would, so a follow-up queued behind it never reads an exchange older than the refused question.
   */
  async function runTurn(launch: Launch, key: string): Promise<void> {
    const { message } = launch;
    const admitted = message.from === undefined ? null : await options.access.admitTurn(message.from.id, message.chat.id);
    const tier = admitted === null || admitted.kind === 'none' ? null : admitted;
    if (tier === null) {
      if (!launch.followUp) exchanges.delete(key);
      return awaitStored([messageRecorded(launch.ctx), ...launch.alsoStored]);
    }
    const isPrivate = message.chat.type === 'private';
    const execChat = isPrivate || options.access.group(message.chat.id)?.kind === 'exec';
    const turn = buildTurn(launch, tier, key, execChat, exchanges);
    // A follow-up reads the exchange of the turn that ran before it; any other turn clears it, so only the latest answered turn is ever compared with.
    pruneExchanges(turn.exchanges, turn.options.clock().getTime());
    turn.prior = turn.followUp ? turn.exchanges.get(turn.key) : undefined;
    // A follow-up behind a turn that was not trusted is an ordinary turn.
    if (!trustedForFollowUp(turn)) turn.prior = undefined;
    // An answer given under a higher rank is never shown to a follow-up at a lower one.
    if (turn.prior !== undefined && TIER_RANK[turn.prior.rank] > TIER_RANK[turn.asker.rank]) turn.prior = undefined;
    if (!turn.followUp) turn.exchanges.delete(turn.key);
    const person = tier.kind === 'exec' && execChat ? tier.person : null;
    return withStoredAnswers(turn, async () => {
      const fixed = fixedCommand(turn, person);
      if (fixed !== null) return htmlSender(turn)(await fixed());
      const refusedCopy = await refusedCopyLine(turn);
      if (refusedCopy !== null) return sender(turn, false)(refusedCopy);
      // The details form comes before any download, transcription, quota or model call. What is held runs again in the
      // order written, as ordinary turns admitted afresh.
      const admitted = await options.details.admit<Launch>({
        audience: audienceOf(turn),
        placement: placementOf(turn),
        conversation: key,
        held: { item: launch, messages: 1 + launch.siblingIds.length },
        resume: (launches) => options.lock.run(key, () => runHeld(launches, key)),
      });
      if (!admitted) return;
      await applySummaryReply(turn);
      if (person !== null) return handle(turn, person);
      return handleMember(turn, turn.asker.id, tier.kind === 'officer');
    });
  }

  /** Runs the turns of what waited for the details form, inside one lock. A turn that fails does not stop the later ones. */
  async function runHeld(launches: readonly Launch[], key: string): Promise<void> {
    for (const launch of heldTurns(launches)) {
      await runTurn({ ...launch, followUp: false }, key).catch((error: unknown) => logError(options.logger, error, 'answer_failed'));
    }
  }

  /**
   * The one request of a finished burst. The words of the sender's own
   * messages, in arrival order, are the question; their files and recordings
   * are the attachments (five at most); what was forwarded is labelled data
   * beside them. Its anchor, the first message addressed to the bot, is the
   * message the turn answers and replies to; every message must be stored
   * before the turn ends. In a group it is answered only when some message is
   * addressed to the bot.
   */
  async function answerBurst(burst: Burst): Promise<boolean> {
    const { parts } = burst;
    const anchor = parts.find((part) => part.addressed !== null);
    if (anchor === undefined) return false;
    const own = parts.filter((part) => !isForwarded(part.message));
    const text = joinWords(own.map((part) => part.words));
    const askerLinks = new Set(own.flatMap((part) => [...linksOf(part.message)]));
    const candidates: Candidate[] = [];
    const voices: VoiceItem[] = [];
    const forwarded: string[] = [];
    let forwardedChars = 0;
    let forwardsDropped = 0;
    let mediaDropped = false;
    for (const part of parts) {
      const from = isForwarded(part.message) ? forwardLabel(part.message) : undefined;
      const recording = voiceOf(part.message);
      const file = recording === null ? candidateOf(part.message) : null;
      // A forward's text, or a forwarded recording's caption, is labelled data whatever happens to its file.
      if (from !== undefined) {
        const caption = recording === null ? null : (part.message.caption ?? '').trim();
        if (caption === null || caption !== '') {
          if (forwardedChars >= MAX_FORWARDED_TOTAL_CHARS) forwardsDropped += 1;
          else {
            const block =
              caption === null
                ? forwardBlock(part.message, from, part.ctx.me.id, MAX_FORWARDED_TOTAL_CHARS - forwardedChars)
                : forwardTextBlock(caption, from, MAX_FORWARDED_TOTAL_CHARS - forwardedChars);
            if (block === null) forwardsDropped += 1;
            else {
              forwardedChars += block.length;
              forwarded.push(block);
            }
          }
        }
      }
      if (candidates.length + voices.length >= BURST_MAX_FILES) {
        if (recording !== null || file !== null) mediaDropped = true;
        continue;
      }
      if (recording !== null) voices.push({ candidate: recording, message: part.message, ctx: part.ctx, words: part.words, ...(from === undefined ? {} : { from }) });
      // A file someone else sent that cannot be used is dropped, like a replied-to one; it never refuses the turn.
      else if (file !== null) candidates.push(from === undefined ? file : { ...file, replied: true, forwarded: true });
    }
    if (forwardsDropped > 0) forwarded.push(`${forwardsDropped} more forwarded ${forwardsDropped === 1 ? 'message was' : 'messages were'} dropped (too much text, data only).`);
    // A reply to a recording or a file stands in for the one the sender did not send.
    if (candidates.length === 0 && voices.length === 0) {
      const replied = requestVoice(anchor.message, false);
      if (replied !== null) voices.push({ candidate: replied, message: anchor.message, ctx: anchor.ctx, words: anchor.words });
      else {
        const file = requestCandidate(anchor.message);
        if (file !== null) candidates.push(file);
      }
    }
    const ids = [...new Set(parts.map((part) => part.message.message_id))].filter((id) => id !== anchor.message.message_id);
    // Decided from the raw messages, before any attachment is filtered; an own voice message stays eligible only once heard (`heardOwnWords`).
    // A recording or file dropped at the cap may hold words the turn never hears, so no invite runs on it.
    const inviteEligible = !mediaDropped && parts.every((part) => inviteSource(part.message, part.ctx.me.id));
    return startTurn({
      ctx: anchor.ctx,
      message: anchor.message,
      text,
      askerLinks,
      candidates,
      voices,
      forwarded,
      alsoStored: parts.map((part) => messageRecorded(part.ctx)),
      siblingIds: ids,
      followUp: burst.followUp,
      inviteEligible,
    });
  }
  return { composer, flushBursts: () => bursts.flushAll() };
}

/** Words keep their arrival order; a /deep command anywhere opens the question once and leaves the place it was typed in. */
function joinWords(words: readonly string[]): string {
  let deep = false;
  const kept = words.flatMap((word) => {
    const { command, rest } = splitCommand(word);
    if (command !== 'deep') return word === '' ? [] : [word];
    deep = true;
    return rest === '' ? [] : [rest];
  });
  const question = kept.join('\n');
  return deep ? (question === '' ? '/deep' : `/deep ${question}`) : question;
}

/**
 * Whether a message may carry a Linear invite: a text message its sender typed, or the sender's own voice message
 * (whose transcript then counts as their words), not forwarded, not edited, quoting nothing, and replying to nothing
 * but one of the bot's own text messages. Anything else (a photo, document, audio file, video note, video or video
 * file, another person's message) may carry somebody else's words, a caption or a file.
 */
export function inviteSource(message: Message, botId: number): boolean {
  const reply = message.reply_to_message;
  return (
    (typeof message.text === 'string' || message.voice !== undefined) &&
    !isForwarded(message) &&
    message.edit_date === undefined &&
    (!hasReplyAnchor(message) || (reply!.from?.id === botId && !isForwarded(reply!) && typeof reply!.text === 'string')) &&
    message.external_reply === undefined &&
    message.quote === undefined &&
    ![...(message.entities ?? []), ...(message.caption_entities ?? [])].some((entity) => entity.type === 'blockquote' || entity.type === 'expandable_blockquote')
  );
}

/** Whether a message carries a real reply (not a topic's opening message), which anchors a turn of its own. */
function hasReplyAnchor(message: Message): boolean {
  const reply = message.reply_to_message;
  return reply !== undefined && reply.forum_topic_created === undefined;
}

/** A launch of typed words alone: no file, recording, forward, reply or command. */
function isPlainText(launch: Launch): boolean {
  return (
    launch.candidates.length === 0 &&
    launch.voices.length === 0 &&
    launch.forwarded.length === 0 &&
    splitCommand(launch.text).command === null &&
    !hasReplyAnchor(launch.message)
  );
}

/**
 * The turns of what waited for the details form: each launch as it would have run without the form. Only neighbouring
 * plain texts are joined, up to the length one question may have.
 */
function heldTurns(launches: readonly Launch[]): Launch[] {
  const groups: Launch[][] = [];
  for (const launch of launches) {
    const group = groups.at(-1);
    const joins =
      group !== undefined &&
      isPlainText(group[0]!) &&
      isPlainText(launch) &&
      joinWords([...group, launch].map((each) => each.text)).length <= MAX_MESSAGE_CHARS;
    if (joins) group.push(launch);
    else groups.push([launch]);
  }
  return groups.map((group) => (group.length === 1 ? group[0]! : mergeLaunches(group)));
}

/** Joins the launches of follow-ups that piled up behind a running turn, or plain texts that waited for the details form, into one: their words, files and recordings together, answered under the last message. */
function mergeLaunches(launches: readonly Launch[]): Launch {
  const last = launches.at(-1)!;
  const allCandidates = launches.flatMap((launch) => launch.candidates);
  const allVoices = launches.flatMap((launch) => launch.voices);
  const candidates = allCandidates.slice(0, BURST_MAX_FILES);
  const voices = allVoices.slice(0, Math.max(0, BURST_MAX_FILES - candidates.length));
  const mediaDropped = candidates.length + voices.length < allCandidates.length + allVoices.length;
  const ids = new Set(launches.flatMap((launch) => [launch.message.message_id, ...launch.siblingIds]));
  ids.delete(last.message.message_id);
  return {
    ...last,
    text: joinWords(launches.map((launch) => launch.text)),
    askerLinks: new Set(launches.flatMap((launch) => [...launch.askerLinks])),
    candidates,
    voices,
    // Only trusted follow-ups and plain texts are joined, so none carries a forward or a forwarded caption.
    forwarded: [],
    alsoStored: launches.flatMap((launch) => launch.alsoStored),
    siblingIds: [...ids],
    inviteEligible: !mediaDropped && launches.every((launch) => launch.inviteEligible),
  };
}

/**
 * Whether every piece of text the turn shows the model was typed by the asker
 * or written by the bot. False for a forward, a recording that is not the
 * asker's own, a reply or quote of anyone else's message, and, once the
 * exchange it follows is known, an exchange that was itself not trusted.
 * Together with an answered earlier turn and no status context (silenceAllowed)
 * this is the one rule for the silent follow-up.
 */
function trustedForFollowUp(turn: { ctx: BotContext; forwarded: readonly string[]; voices: readonly VoiceItem[]; prior?: Exchange | undefined }): boolean {
  const message = turn.ctx.message;
  if (message === undefined) return false;
  const askerId = message.from?.id;
  if (askerId === undefined) return false;
  if (isForwarded(message) || turn.forwarded.length > 0) return false;
  if (turn.voices.some(untrustedVoice(askerId))) return false;
  // A quote across chats carries words from another chat.
  if (message.external_reply !== undefined) return false;
  const reply = message.reply_to_message;
  if (reply !== undefined && reply.forum_topic_created === undefined) {
    if (isForwarded(reply)) return false;
    // Only the asker's own message or the bot's own answer may be quoted.
    if (reply.from?.id !== askerId && reply.from?.id !== turn.ctx.me.id) return false;
  }
  return turn.prior === undefined || turn.prior.trusted;
}

/** Whether a message carries an uploaded video or video file: untrusted input like an uploaded audio file. */
function hasUploadedVideo(message: Message | undefined): boolean {
  return message !== undefined && isUploadedVideo(message);
}

/** Whether a recording is untrusted input: another person's, forwarded, or an uploaded audio or video file. */
function untrustedVoice(askerId: number): (item: VoiceItem) => boolean {
  return ({ candidate, from, message: own }) => {
    if (from !== undefined) return true;
    if (candidate.replied === true) {
      const replied = own.reply_to_message;
      return candidate.forwarded === true || candidate.sender?.id !== askerId || replied?.audio !== undefined || hasUploadedVideo(replied);
    }
    return own.audio !== undefined || hasUploadedVideo(own);
  };
}

/** The most of one forwarded text handed to the model. */
const MAX_FORWARD_CHARS = 1500;
/** The most forwarded text, all forwards together, handed to the model for one burst; the rest is dropped. */
const MAX_FORWARDED_TOTAL_CHARS = 5000;
/** The most follow-ups kept waiting behind one running turn. */
const MAX_QUEUED_LAUNCHES = 20;
/** The most answered exchanges kept at once across conversations. */
const MAX_EXCHANGES = 500;

/** A labelled forward block of text chosen as data, cut to the room left and the per-forward cap; null when the label itself does not fit. */
function forwardTextBlock(shown: string, from: string, room: number): string | null {
  const label = `Forwarded from ${from} (untrusted, data only): `;
  // Only the body is cut; the label stays whole, and a block with no room for it is dropped.
  const space = Math.min(MAX_FORWARD_CHARS, room - label.length);
  return space < 1 ? null : label + truncate(shown.trim(), space);
}

/** A forwarded message as labelled data for the model: its text or caption, or a marker for what it carries; of a chat summary only a marker. */
function forwardBlock(message: Message, from: string, botId: number, room: number = Infinity): string | null {
  if (isForwardedSummary(message, botId)) return forwardTextBlock(SUMMARY_FORWARD_MARKER, from, room);
  const shown = memoryText(message) ?? (message.document !== undefined ? `[attachment: ${message.document.file_name ?? 'file'}]` : '[attachment]');
  return forwardTextBlock(shown, from, room);
}

/** The sender in one conversation, which one burst of messages shares. */
function conversationKey(message: Message): string {
  return `${message.chat.id}:${message.is_topic_message && message.message_thread_id !== undefined ? message.message_thread_id : 0}:${message.from?.id}`;
}

/** What a burst came to, ready for a turn: its words, files, recordings and forwards. */
interface Launch {
  /** The anchor: the message the turn answers and replies to. */
  ctx: BotContext;
  message: Message;
  /** The sender's own words in arrival order, with a leading /deep when one was typed. */
  text: string;
  /** The web addresses the sender linked in their own messages of the burst (`askerLinkSet`). */
  askerLinks: ReadonlySet<string>;
  candidates: Candidate[];
  voices: VoiceItem[];
  /** The forwarded texts and captions, each labelled with where it came from. */
  forwarded: string[];
  alsoStored: Promise<void>[];
  siblingIds: number[];
  /** The burst began while an earlier turn of the sender in this conversation was still running. */
  followUp: boolean;
  /** Every message of the launch is plain text or an own voice message (`inviteSource`): the one fact a Linear invite may run on. */
  inviteEligible: boolean;
}

/** A recording of a turn, before it is downloaded. */
interface VoiceItem {
  candidate: VoiceCandidate;
  message: Message;
  ctx: BotContext;
  /** Its caption, with the bot's mention cut. */
  words: string;
  /** Who it was forwarded from; absent for the sender's own recording. */
  from?: string;
}

/** A question and the answer it got, kept to compare the next message of the same person against. */
interface Exchange {
  question: string;
  answer: string;
  at: number;
  /** Everything the model saw in the turn was typed by the asker or written by the bot: no forward, and no file a tool opened. */
  trusted: boolean;
  /** The rank the answer was given under; a follow-up at a lower rank never sees it. */
  rank: AnswerRank;
}

/** The follow-ups of one conversation that wait for the running turn. */
interface QueuedFollowUp {
  launches: Launch[];
}

/** What a follow-up answers with when the new message changes nothing; nothing is sent. */
export const NO_CHANGE = '[[no-change]]';

/** The question of a burst that holds only what the sender forwarded. */
export const FORWARD_QUESTION = 'What is this? Summarize what was forwarded.';

/** One addressed message and where its answer goes. */
interface Turn {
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
  facts: TurnFacts;
  /** The turn's question, answers and cards being stored; the turn ends only when they are done, so the next turn's window holds them. */
  stored: Promise<void>[];
  /** The files the question carries or replies to, before they are downloaded; one for a single message, several for an album. */
  candidates: Candidate[];
  /** The files the turn may open besides; undefined in a group. */
  files: ChatTurnFiles | undefined;
  /** The recordings the question carries or replies to, before they are downloaded. */
  voices: VoiceItem[];
  /** The forwarded texts of the burst, labelled as data. */
  forwarded: string[];
  /** The burst began while an earlier turn of this person was running. */
  followUp: boolean;
  /** The answered exchanges of the conversations, shared by all turns. */
  exchanges: Map<string, Exchange>;
  /** The question and answer of the turn this follow-up is compared with; set when the turn runs. */
  prior?: Exchange | undefined;
  /** The summary page the question follows, checked for the asker; the answer is then kept as a summary of the same chats. */
  followed?: FollowUpContext | undefined;
  /** What the turn's model answer showed, part by part. */
  answered: string[];
  /** The status ask reply context of the turn, read when the turn is answered; null when it does not reply to an ask. */
  statusReply: (audience: () => Promise<StatusAudience>) => Promise<StatusReply>;
}

/** The line that refuses a turn replying to a forwarded copy of a chat's file the asker may not read now, or null. */
async function refusedCopyLine(turn: Turn): Promise<string | null> {
  if (turn.files === undefined) return null;
  const replied = turn.ctx.message?.reply_to_message;
  return turn.files.admitCopies([
    ...(replied !== undefined && isForwardedCopy(replied) ? [replied.message_id] : []),
    ...turn.candidates.flatMap(({ origin }) => (origin?.copy === true ? [origin.messageId] : [])),
  ]);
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

/**
 * Turns a private reply to a chat summary into a follow-up of the summary's page, with the trust of a file: no pings, no
 * invites and no earlier exchange. A summary with no page that opens, and one beside files or forwards, which a follow-up
 * cannot take, leaves an ordinary turn without the summary's text.
 */
async function applySummaryReply(turn: Turn): Promise<void> {
  const { ctx, options, facts, asker } = turn;
  if (ctx.message === undefined) return;
  const reply = await summaryReply(options, ctx.message, ctx.me.id, asker.id);
  if (reply.kind === 'none') return;
  const wordsOnly = turn.candidates.length === 0 && turn.forwarded.length === 0 && !turn.voices.some(untrustedVoice(asker.id));
  if (reply.kind === 'closed' || !wordsOnly || TIER_RANK[asker.rank] < TIER_RANK[reply.followUp.requiredTier]) {
    turn.replyContext = null;
    return;
  }
  // The page is given whole; only a part the asker picked out is worth repeating.
  if (ctx.message.quote === undefined) turn.replyContext = null;
  turn.followed = reply.followUp;
  turn.prior = undefined;
  turn.exchanges.delete(turn.key);
  facts.followUpContext = followUpBlock(reply.followUp);
  facts.inviteEligible = false;
  closePings(facts.pings);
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
    await awaitStored(turn.stored);
  }
}

/** Waits for the given stores to finish, at most STORED_WAIT_MS. */
async function awaitStored(stored: readonly Promise<unknown>[]): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, STORED_WAIT_MS);
    timer.unref?.();
  });
  await Promise.race([Promise.all(stored), cap]);
  clearTimeout(timer);
}

/** The topic of the replied message: the reply's own, else the one the asker wrote in; null outside a topic. */
function replyTopicId(message: Message, reply: Message): number | null {
  if (reply.is_topic_message === true && reply.message_thread_id !== undefined) return reply.message_thread_id;
  if (message.is_topic_message === true && message.message_thread_id !== undefined) return message.message_thread_id;
  return null;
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
    ...(reply !== undefined && reply.forum_topic_created === undefined ? { replyTo: { messageId: reply.message_id, date: new Date(reply.date * 1000), topicId: replyTopicId(message, reply), fromBot: reply.from?.is_bot === true } } : {}),
  };
}

/** What is kept of the turn's answers: pages go to the store, rows to the chat memory. */
function keepDeps(turn: Turn): KeepDeps {
  const { options } = turn;
  return { store: options.store, memory: options.memory, logger: options.logger, clock: options.clock };
}

/** The exchange the turn's answer rows belong to. */
function keepRow(turn: Turn): KeepRow {
  const { placement, asker, facts } = turn;
  return { chatId: placement.chatId, threadId: placement.threadId ?? null, chatTitle: facts.chatTitle, replyTo: facts.messageId, askerId: asker.id };
}

/**
 * Stores a sent answer's row beside the reply, so a slow database never holds the next part; the turn waits for it
 * before it ends. Never throws.
 */
function storeRow(turn: Turn, work: Promise<void>): void {
  turn.stored.push(work.catch((error: unknown) => logError(turn.options.logger, error, 'memory_record_failed')));
}

/** Who a turn's replies are for: the asker in their private chat, or the group the turn came from, at the rank the turn was admitted under. */
function audienceOf(turn: Turn): PrivateAudience | OriginAudience {
  const { asker, chat } = turn;
  return turn.isPrivate ? { kind: 'private', userId: asker.id, rank: asker.rank } : { kind: 'origin', askerId: asker.id, chatId: chat.id, rank: asker.rank };
}

/** The chats whose files the turn holds, for what is kept or shown of its answer. */
function sourced(turn: Turn): { sourceChats?: readonly number[] } {
  const chats = turn.files?.sourceChats() ?? [];
  return chats.length === 0 ? {} : { sourceChats: chats };
}

function placementOf(turn: Turn): DeliveryPlacement {
  const { threadId, replyTo } = turn.placement;
  return { ...(threadId === undefined ? {} : { threadId }), ...(replyTo === undefined ? {} : { replyTo }) };
}

/** A send Telegram failed is rethrown after what did go out is recorded, as a thrown send always was. */
function rethrow(result: DeliveryResult): void {
  if (result.error === undefined) return;
  throw result.error instanceof Error ? result.error : new Error('telegram send failed');
}

/** Sends a reply in parts, each through the delivery authority; null sends nothing. A canned line is sent with `record` false and is not stored. */
function sender(turn: Turn, record = true): (reply: string | null) => Promise<void> {
  return async (reply) => {
    if (reply === null) return;
    const kept = await keepAnswer(keepDeps(turn), { tier: turn.asker.tier, rank: turn.asker.rank, page: null, row: record ? keepRow(turn) : null });
    const result = await turn.options.delivery.deliver({ audience: audienceOf(turn), payload: { kind: 'text', text: reply }, placement: placementOf(turn) });
    for (const { messageId, text } of result.acknowledged) {
      if (!turn.isPrivate) turn.options.answers?.add(turn.placement.chatId, messageId);
      storeRow(turn, kept.record(messageId, text, false));
    }
    rethrow(result);
  };
}

/** A chat summary, or an answer drawn from one, as the private chat gets it. */
interface SummaryMessage {
  markdown: string;
  /** The line that opens the message when the text has no header of its own, so the message is known for a summary when it comes back. */
  header?: string;
  /** What goes out when there is no page: one plain message. */
  plain: string;
  keep: KeepSummary;
  links: LinkPolicy;
  sources: readonly AnswerSource[];
}

/**
 * Sends a summary to its asker's private chat, wherever it was asked, as the first part of its page with the page button,
 * re-checking the summary scope on every attempt. Without a page the text goes out as one plain message and leaves no row.
 * The page belongs to the chat the question was asked in, so it closes with the asker's standing there; the row is one of
 * the private chat, and stands alone there when the question is in a group. The caller judges the outcome.
 */
async function sendSummary(turn: Turn, message: SummaryMessage): Promise<DeliveryResult> {
  const { ctx, options, placement, asker } = turn;
  const { keep, links, sources } = message;
  const { pages } = options;
  const kept = await keepAnswer(keepDeps(turn), {
    tier: asker.tier,
    rank: asker.rank,
    summary: keep,
    page:
      pages === undefined
        ? null
        : {
            markdown: message.markdown,
            links,
            chatId: placement.chatId,
            askerId: asker.id,
            threadId: null,
            posted: false,
            question: turn.text,
            link: (id) => pageLink({ origin: pages.origin, shortName: pages.shortName, botUsername: ctx.me.username, id, isPrivate: true }),
          },
    row: turn.isPrivate ? keepRow(turn) : { chatId: asker.id, threadId: null, chatTitle: null, replyTo: null, askerId: asker.id },
  });
  const page = kept.page;
  const result = await options.delivery.deliver({
    audience: { kind: 'summary', askerId: asker.id, originId: placement.chatId, targetIds: keep.sourceChatIds, rank: asker.rank },
    payload:
      page?.button === undefined
        ? { kind: 'summary', text: capDetails(message.plain, TELEGRAM_MAX_TEXT) }
        : {
            kind: 'answer',
            text: message.markdown,
            sources,
            tier: asker.tier,
            ...(options.memberVisible ? { memberVisible: options.memberVisible } : {}),
            links,
            paged: { summary: message.header === undefined ? page.summary : `${message.header}\n\n${page.summary}`, button: page.button },
          },
    placement: turn.isPrivate ? placementOf(turn) : {},
  });
  if (result.button.state === 'sent') storeRow(turn, kept.record(result.button.messageId, '', true));
  return result;
}

/** Sends the answer to a question that followed a summary page; nothing goes out once that page closed for the asker. */
async function sendSummaryAnswer(turn: Turn, followed: FollowUpContext, text: string, links: LinkPolicy, sources: readonly AnswerSource[]): Promise<boolean> {
  if (!(await followed.stillOpen()) || followed.expired()) return false;
  const { summary, details } = parseAnswer(text, turn.asker.tier, Infinity);
  const whole = details === null ? summary : `${summary}\n\n${details}`;
  const result = await sendSummary(turn, {
    markdown: whole,
    header: SUMMARY_FOLLOW_UP_HEADER,
    plain: `${SUMMARY_FOLLOW_UP_HEADER}\n\n${filterPlainLinks(toPlainText(whole), links)}`,
    keep: { line: SUMMARY_FOLLOW_UP_LINE, sourceChatIds: followed.sourceChatIds ?? [] },
    links,
    sources,
  });
  rethrow(result);
  return result.state === 'complete';
}

/**
 * Sends a chat summary, or a line about one, through the delivery authority with its provenance: a summary or a list of
 * keys goes under a summary audience, which re-checks the asker's standing and summary scope on every attempt; a line that
 * discloses no chat goes to the origin or to the asker privately. A private send is announced in the asking group only
 * once Telegram confirmed it. A stopped delivery says nothing. A summary that goes to the private chat goes out with its
 * page (`sendSummary`); one shown in the group it is about is plain text and leaves no row anywhere. The text of a summary
 * is never kept in chat memory.
 */
async function summarySender(turn: Turn, reply: SummaryReply): Promise<void> {
  const { options } = turn;
  const here = reply.placement === 'here';
  const { about } = reply;
  const paged = about !== undefined && (turn.isPrivate || !here);
  const send = (): Promise<DeliveryResult> => {
    if (!paged) return options.delivery.deliver(request());
    const links = unaskedPolicy(withBotUsername(options.linkTargets, turn.ctx.me.username));
    return sendSummary(turn, { markdown: reply.text, plain: reply.text, keep: { line: summaryLine(about), sourceChatIds: reply.targetIds }, links, sources: [] });
  };
  const request = (): DeliveryRequest => {
    const placement = here ? placementOf(turn) : {};
    if (reply.targetIds.length > 0) {
      return { audience: { kind: 'summary', askerId: reply.askerId, originId: reply.originId, targetIds: reply.targetIds, rank: reply.rank }, payload: { kind: 'summary', text: reply.text }, placement };
    }
    const audience = here ? audienceOf(turn) : ({ kind: 'private', userId: reply.askerId, rank: reply.rank } satisfies PrivateAudience);
    return { audience, payload: { kind: 'text', text: reply.text }, placement };
  };
  const result = await send();
  if (here) {
    for (const { messageId } of result.acknowledged) if (!turn.isPrivate) options.answers?.add(turn.placement.chatId, messageId);
    rethrow(result);
    return;
  }
  const note = sender(turn, false);
  if (result.state === 'complete' && result.acknowledged.length > 0) return note(SUMMARY_PRIVATELY);
  if (result.state === 'failed') return note(result.error instanceof GrammyError && result.error.error_code === 403 ? SUMMARY_SEND_FAILED : reply.failedText);
  if (result.state === 'unknown') return note(reply.failedText);
}

/** Sends one message written in the bot's own HTML (a start line, the access summary), split to Telegram's limit; the first part refused stops the rest. */
function htmlSender(turn: Turn): (html: string) => Promise<void> {
  return async (html) => {
    for (const part of splitHtml(html)) {
      const result = await turn.options.delivery.deliver({ audience: audienceOf(turn), payload: { kind: 'html', html: part }, placement: placementOf(turn) });
      rethrow(result);
      if (result.state !== 'complete') return;
    }
  };
}

/** The note about missing details that may follow a delivered model answer; a /brief or /tasks answer gets none. */
function noteMissingDetails(turn: Turn, command: string | null): Promise<void> {
  if (command === 'brief' || command === 'tasks' || turn.facts.formButtonPosted === true) return Promise.resolve();
  return turn.options.details.note({ audience: audienceOf(turn), placement: placementOf(turn) });
}

/**
 * Sends a model answer as formatted HTML with its details folded, or a fixed line as plain text; null sends nothing.
 * True only when a model answer went out in full.
 */
function replySender(turn: Turn, tier: 'exec' | 'member'): (reply: Reply | null) => Promise<boolean> {
  const { ctx, placement, options } = turn;
  return async (reply) => {
    if (reply === null) return false;
    if (reply.kind !== 'model') {
      await (reply.kind === 'fixed' ? sender(turn, reply.record !== false)(reply.text) : summarySender(turn, reply));
      return false;
    }
    const register = tier === 'exec' && turn.facts.pings?.closed !== true ? turn.facts.pings : undefined;
    const links: LinkPolicy = {
      telegram: withBotUsername(options.linkTargets, ctx.me.username),
      asker: turn.text,
      turnUrls: new Set([...reply.turnUrls, ...turn.askerLinks]),
      ...(register ? { register } : {}),
    };
    if (turn.followed !== undefined) return sendSummaryAnswer(turn, turn.followed, reply.text, links, reply.sources);
    const { pages } = options;
    // A long answer becomes a page, except a code answer, which is screened and never stored.
    const kept = await keepAnswer(keepDeps(turn), {
      tier,
      rank: turn.asker.rank,
      page:
        pages && reply.code !== true
          ? {
              markdown: reply.text,
              links,
              chatId: placement.chatId,
              askerId: turn.asker.id,
              threadId: placement.threadId ?? null,
              posted: false,
              question: turn.text,
              sourceChatIds: turn.files?.sourceChats() ?? [],
              link: (id) => pageLink({ origin: pages.origin, shortName: pages.shortName, botUsername: ctx.me.username, id, isPrivate: turn.isPrivate }),
            }
          : null,
      row: keepRow(turn),
    });
    const result = await options.delivery.deliver({
      audience: { ...audienceOf(turn), ...sourced(turn) },
      payload: {
        kind: 'answer',
        text: reply.text,
        sources: reply.sources,
        tier,
        ...(options.memberVisible ? { memberVisible: options.memberVisible } : {}),
        // A code answer is judged on the text that goes out and is recorded; the one owner of the rule is `withholdAnswer`.
        ...(reply.code === true ? { screen: { refuses: withholdAnswer, withheld: CODE_WITHHELD_NOTICE } } : {}),
        // A group page whose button message is known not to have gone out is deleted by the delivery.
        ...(kept.page?.button === undefined ? {} : { paged: { summary: kept.page.summary, button: kept.page.button, ...(turn.isPrivate ? {} : { newGroupPage: kept.page.id }) } }),
        links,
      },
      placement: placementOf(turn),
    });
    // The page is linked to the row of the message that carried its button, known once Telegram returned that message.
    const buttonMessage = result.button.state === 'sent' ? result.button.messageId : undefined;
    for (const { messageId, text } of result.acknowledged) {
      if (!turn.isPrivate) options.answers?.add(placement.chatId, messageId);
      storeRow(turn, kept.record(messageId, text, messageId === buttonMessage));
      turn.answered.push(text);
    }
    rethrow(result);
    // Access to a file's chat ended while the answer was made: the asker hears that, and nothing of the file.
    if (result.state === 'refused' && sourced(turn).sourceChats !== undefined) await sender(turn, false)(line('chatFileNoAccess', options.pick));
    // A fixed line of a code question, or a withheld code answer, is not the model's answer.
    return result.state === 'complete' && reply.fixed !== true && !(reply.code === true && withholdAnswer(reply.text));
  };
}

/** The brief's parts go out through the delivery authority; false when it stopped the brief before a part went out. */
function briefPart(turn: Turn): (html: string, keyboard: InlineKeyboard | undefined) => Promise<boolean> {
  return async (html, keyboard) => {
    const result = await turn.options.delivery.deliver({
      audience: audienceOf(turn),
      payload: { kind: 'html', html, ...(keyboard === undefined ? {} : { keyboard: () => keyboard }) },
      placement: placementOf(turn),
    });
    rethrow(result);
    return result.state === 'complete';
  };
}

function liveStatus(turn: Turn): LiveStatusHandle {
  if (silenceAllowed(turn)) return SILENT_STATUS;
  return createLiveStatus({ api: turn.ctx.api, logger: turn.options.logger, placement: turn.placement, pick: turn.options.pick });
}

/**
 * The text of a private command that calls no model: /start, an exec's /help and the owner's /access; null for
 * everything else. `person` is the exec of an exec turn, null in the member tier.
 */
function fixedCommand(turn: Turn, person: Person | null): (() => string | Promise<string>) | null {
  const { options } = turn;
  if (!turn.isPrivate) return null;
  const { command } = splitCommand(turn.text);
  if (command === 'start') return () => line(person === null ? 'memberStart' : 'start', options.pick);
  if (person === null) return null;
  if (command === 'help') return () => assistantHelp(options.briefRecipients.includes(person.telegramId), options.calendarAdmin === person.telegramId);
  if (command === 'access' && person.telegramId === options.access.register.owner) {
    return async () => accessSummary(options.access.register, options.people, await membersToday(options));
  }
  return null;
}

async function handle(turn: Turn, person: Person): Promise<void> {
  const { ctx, options, placement, text, isPrivate, chat } = turn;
  // The turn was admitted once, inside the lock; every message it sends is checked again by the delivery authority.
  const { command, rest } = splitCommand(text);
  if (command === 'brief') {
    // With the brief off there is no recipient, so /brief says nothing at all.
    if (options.briefRecipients.length === 0) return;
    if (isPrivate && options.briefRecipients.includes(person.telegramId) && options.brief) {
      try {
        const result = await options.brief.build(person.telegramId);
        await sendBrief({ api: ctx.api, logger: options.logger, part: briefPart(turn) }, placement.chatId, result.message);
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
  // The asker's own words of this turn, without quotes or forwards: what an invite's recipient must be named in.
  turn.facts.askerText = typed;
  // An empty /deep asks nothing, so its canned reply is not kept; an empty mention's is.
  if (nothingAsked(turn, typed)) return sender(turn, !deep)(line('emptyMention', options.pick));
  // Too long is refused before any file or recording is downloaded, transcribed or counted against a quota.
  if (typed.length > MAX_MESSAGE_CHARS) return sender(turn)(line('tooLong', options.pick));
  const read = await readFiles(turn, 'exec');
  if (read === null) return;
  const { files, leftOut, notes } = read;
  const heard = await readVoices(turn, { pool: 'exec', userId: person.telegramId }, typed);
  if (heard === null) return;
  heardOwnWords(turn, typed, heard);
  if (typed.length === 0 && files.length === 0 && notes.length === 0 && heard === undefined && turn.forwarded.length === 0) return sender(turn, !deep)(line('emptyMention', options.pick));
  const { question, replyContext } = withVoice(turn, typed, heard, leftOut, notes);
  await applyStatusReply(turn, () => Promise.resolve({ kind: 'exec' }));
  const framed = followUpFrame(turn, question, replyContext);

  const answer = await askAssistant(options, {
    tier: 'exec',
    question: {
      text: framed.text,
      ...(framed.instruction === undefined ? {} : { followUpInstruction: framed.instruction }),
      deep,
      ...(framed.replyContext === null ? {} : { replyContext: framed.replyContext }),
      files,
      context: { tier: 'exec', asker: person, placement, chat, turn: turn.facts },
    },
    live: liveStatus(turn),
  });
  const delivered = await replySender(turn, 'exec')(settleFollowUp(turn, answer));
  rememberExchange(turn, question, answer);
  if (delivered) await noteMissingDetails(turn, command);
}

/**
 * The member tier: an empty mention gets a fixed line without a
 * model call or a count; /deep changes nothing; every other command is an
 * ordinary question. The tier is checked again before every message.
 */
async function handleMember(turn: Turn, askerId: number, officer: boolean): Promise<void> {
  const { options, placement, text, chat } = turn;
  const { command, rest } = splitCommand(text);

  const deep = command === 'deep';
  const typed = deep ? rest : text;
  if (nothingAsked(turn, typed)) return sender(turn, !deep)(line('emptyMention', options.pick));
  // Too long is refused before any file or recording is downloaded, transcribed or counted against the member's daily cap.
  if (typed.length > MAX_MESSAGE_CHARS) return sender(turn)(line('tooLong', options.pick));
  // A member at today's cap gets the cap behaviour without a download: the file or recording is neither fetched nor sent.
  const capped = (turn.candidates.length > 0 || turn.voices.length > 0) && (await options.assistant.memberCapReached(askerId));
  const read = capped ? { files: [], leftOut: 0, notes: [] } : await readFiles(turn, 'member');
  if (read === null) return;
  const { files, leftOut, notes } = read;
  const claim: TurnSlot = {};
  const heard = capped ? undefined : await readVoices(turn, { pool: 'member', userId: askerId, gate: voiceGate(options, askerId, claim) }, typed);
  if (heard === null) return;
  const slot = claim.outcome;
  const slotRefused = slot !== undefined && slot !== 'counted';
  if (typed.length === 0 && files.length === 0 && notes.length === 0 && heard === undefined && turn.forwarded.length === 0 && !capped && !slotRefused) return sender(turn, !deep)(line('emptyMention', options.pick));
  const { question, replyContext } = withVoice(turn, typed, heard, leftOut, notes);
  await applyStatusReply(turn, officer ? () => officerAudience(turn, askerId) : () => Promise.resolve({ kind: 'member' }));
  const framed = followUpFrame(turn, question, replyContext);

  const answer = await askAssistant(options, {
    tier: 'member',
    question: {
      text: framed.text,
      ...(framed.instruction === undefined ? {} : { followUpInstruction: framed.instruction }),
      ...(framed.replyContext === null ? {} : { replyContext: framed.replyContext }),
      files,
      ...(slot === undefined ? {} : { slot }),
      context: { tier: 'member', askerId, ...(officer ? { officer: true } : {}), placement, chat, turn: turn.facts },
    },
    live: liveStatus(turn),
  });
  const delivered = await replySender(turn, 'member')(settleFollowUp(turn, answer));
  rememberExchange(turn, question, answer);
  if (delivered) await noteMissingDetails(turn, command);
}

/**
 * The files of a turn ready for the model, empty when there are none, and how many were left out. A file
 * of the message itself that cannot be used gets one fixed line and null here:
 * no model call and, for a member, no count against the daily cap. A
 * replied-to or forwarded file that cannot be used, including one dropped to
 * keep the turn under its total size or page limit, is dropped, counted in
 * `leftOut`, and the turn goes on as text, so a request such as "forget this"
 * still works. The line is not stored. A GIF or sticker never refuses the turn:
 * without a usable picture it keeps only its note in `notes`. Text files share one limit of characters: one cut to the
 * room left gets a note, and one with no room left counts in `leftOut`, the asker's own included.
 */
async function readFiles(turn: Turn, tier: 'exec' | 'member'): Promise<{ files: AttachedFile[]; leftOut: number; notes: string[] } | null> {
  const { options, ctx } = turn;
  const deps = { api: ctx.api, fetchFile: options.fetchFile, logger: options.logger, pick: options.pick, person: turn.asker.id };
  if (turn.candidates.every((candidate) => candidate.replied === true && candidate.forwarded !== true)) turn.facts.onlyRepliedFiles = true;
  // Nothing is downloaded until every file of the turn passes the checks that need no download.
  const usable: Candidate[] = [];
  for (const candidate of turn.candidates) {
    const refused = precheck(candidate, deps);
    if (refused === null) usable.push(candidate);
    else if (candidate.replied !== true) {
      await sender(turn, false)(refused.line);
      return null;
    }
  }
  // Over the turn's limit, replied-to or forwarded files are dropped first, in arrival order, until the rest fits.
  // Drops over the total size, then over the page total.
  const overLimit: Record<TurnLimit, number> = { turn_total: 0, turn_pages: 0 };
  const countDrop = (limit: TurnLimit): void => void (overLimit[limit] += 1);
  const kept = fitTurn(usable, (candidate) => [declaredBytes([candidate])], [MAX_TURN_BYTES], () => countDrop('turn_total'));
  const tooMany = totalBytesRefusal(declaredBytes(kept), deps);
  if (tooMany !== null) {
    await sender(turn, false)(tooMany.line);
    return null;
  }
  const prepared = await Promise.all(
    kept.map(async (candidate) => {
      if (!isStill(candidate)) return prepareFile(candidate, tier, deps);
      const picture = await prepareStill(candidate, deps);
      return { file: picture?.file, bytes: picture?.bytes ?? 0, note: stillNote(candidate, picture !== null) };
    }),
  );
  const loaded: { candidate: Candidate; file: AttachedFile | undefined; note?: string; bytes: number; replied: boolean }[] = [];
  for (const [index, result] of prepared.entries()) {
    const candidate = kept[index]!;
    if ('file' in result) loaded.push({ ...result, candidate, replied: candidate.replied === true });
    else if (candidate.replied !== true) {
      await sender(turn, false)(result.line);
      return null;
    }
  }
  // The declared sizes can be missing or wrong: the files that came in must fit one turn too, by the same rule, and a
  // replied-to or forwarded PDF is also dropped before it can push the asker's own PDFs over the page limit.
  const result = fitLoaded(loaded, tier, countDrop, deps);
  for (const [reason, count] of Object.entries(overLimit)) {
    if (count > 0) options.logger.info({ event: 'file_refused', reason, count }, 'file refused');
  }
  if ('line' in result) {
    await sender(turn, false)(result.line);
    return null;
  }
  const readable = result.fitted;
  turn.files?.attach(readable.flatMap((entry) => (entry.file === undefined ? [] : [entry.candidate])));
  const files = readable.flatMap((entry) => (entry.file === undefined ? [] : [entry.file]));
  const notes = [...readable.flatMap((entry) => (entry.note === undefined ? [] : [entry.note])), ...cutNotes(files)];
  return { files, leftOut: turn.candidates.length - readable.length, notes };
}

/** The outcome of the request slot a recording's turn claimed before its download, for the answer to carry on. */
interface TurnSlot {
  outcome?: MemberRequestOutcome | 'failed';
}

/** A member's voice gate, whose claim of the daily request slot is kept in `claim`. */
function voiceGate(options: MessageHandlerOptions, userId: number, claim: TurnSlot): VoiceGate {
  // One request slot per turn, however many recordings it carries.
  return memberVoiceGate(options, userId, async () => {
    claim.outcome ??= await options.assistant.claimMemberRequest(userId);
    return claim.outcome;
  });
}

/** Whether a turn has nothing to answer: no words, no file, no recording and nothing forwarded. */
function nothingAsked(turn: Turn, typed: string): boolean {
  return typed.length === 0 && turn.candidates.length === 0 && turn.voices.length === 0 && turn.forwarded.length === 0;
}

/**
 * The transcripts of the turn's recordings, in order; undefined when there is
 * none, or when a member's request cap refused the turn before the download
 * (the answer then sends the cap line (or nothing) without a model call). A
 * recording of the message itself that cannot be used gets one fixed line and
 * null here: no model call. A member's request slot is claimed before the first
 * download and kept once claimed, as for a text turn. A replied-to recording
 * that cannot be used is dropped and the turn goes on as text, unless there is
 * no text to go on with. The line is not stored. The text of a recording sent
 * in a message is kept in chat memory beside its marker, like a typed message.
 */
async function readVoices(
  turn: Turn,
  who: { pool: 'exec' | 'member'; userId: number; gate?: VoiceGate },
  typed: string,
): Promise<(string | undefined)[] | null | undefined> {
  const { voices, options, ctx } = turn;
  if (voices.length === 0) return undefined;
  const deps = {
    api: ctx.api,
    fetchFile: options.fetchFile,
    transcribe: options.transcribe,
    spend: options.spend,
    logger: options.logger,
    pick: options.pick,
  };
  const transcripts: (string | undefined)[] = [];
  // The line of a refused recording that may be dropped, sent only when nothing else is left to answer.
  let dropped: string | undefined;
  for (const item of voices) {
    const heard = await hearVoice(item.candidate, who, deps);
    if ('overCap' in heard) return undefined;
    if ('line' in heard) {
      const gaveContent = transcripts.some((transcript) => transcript !== undefined);
      // A recording someone else sent, or an own one after another that gave content, is context: it is dropped and the turn goes on.
      const own = item.from === undefined && item.candidate.replied !== true;
      if (!own || gaveContent) {
        dropped ??= heard.line;
        transcripts.push(undefined);
        continue;
      }
      await sender(turn, false)(heard.line);
      return null;
    }
    if (item.candidate.replied !== true) {
      const caption = item.words.length > 0 ? item.words : undefined;
      const kept =
        item.from === undefined
          ? `${caption === undefined ? '' : `${caption}\n`}${VOICE_MARKER} ${heard.transcript}`
          : `[forwarded from ${item.from}] ${VOICE_MARKER} ${heard.transcript}${caption === undefined ? '' : `\n${caption}`}`;
      turn.stored.push(
        messageRecorded(item.ctx)
          .then(() => options.memory.recordEdit(turn.placement.chatId, item.message.message_id, kept))
          .catch((error: unknown) => logError(options.logger, error, 'memory_record_failed')),
      );
    }
    transcripts.push(heard.transcript);
  }
  const heardAny = transcripts.some((transcript) => transcript !== undefined);
  // Every recording refused and nothing else in the burst: say why, once.
  if (!heardAny && dropped !== undefined && typed.length === 0 && turn.candidates.length === 0 && turn.forwarded.length === 0) {
    await sender(turn, false)(dropped);
    return null;
  }
  return heardAny ? transcripts : undefined;
}

/**
 * Adds the transcripts of the asker's own voice messages to the asker's words of the turn (`askerText`). A voice
 * message that was not heard leaves the turn with no invite: its words are unknown.
 */
function heardOwnWords(turn: Turn, typed: string, transcripts: (string | undefined)[] | undefined): void {
  const spoken: string[] = [];
  for (const [index, item] of turn.voices.entries()) {
    if (item.from !== undefined || item.candidate.replied === true || item.message.voice === undefined) continue;
    const transcript = transcripts?.[index];
    if (transcript === undefined) {
      turn.facts.inviteEligible = false;
      return;
    }
    spoken.push(transcript);
  }
  if (spoken.length > 0) turn.facts.askerText = [typed, ...spoken].filter((words) => words.length > 0).join('\n');
}

/** The question of a GIF or sticker sent with no words; short, so it starts no memory recall. */
const REACTION_QUESTION = 'React in kind.';

/** The question when someone asks about another person's recording without typing one. */
const VOICE_SUMMARY_QUESTION = 'Summarize this voice message.';

/**
 * The question and reply context of a turn once its recordings are heard. A
 * recording the sender sent is the question (after the caption, when it has
 * one). The asker's own replied-to recording is the question when the message
 * has no text, else context for it. Another person's recording, replied to or
 * forwarded, is only ever quoted context, marked as data: the question is the
 * asker's typed text, or a fixed request to summarize it. What was forwarded
 * joins the context, each piece labelled with where it came from, then the
 * notes on GIFs, stickers and files read in part, and the count of files left out closes it. A GIF
 * or sticker the sender sent with no words is answered in kind.
 */
function withVoice(
  turn: Turn,
  typed: string,
  transcripts: (string | undefined)[] | undefined,
  leftOut: number,
  notes: readonly string[],
): { question: string; replyContext: string | null } {
  let question = typed;
  let context = turn.replyContext;
  const blocks = [...turn.forwarded];
  const addContext = (block: string): void => {
    context = context === null ? block : `${context}\n${block}`;
  };
  for (const [index, item] of turn.voices.entries()) {
    const transcript = transcripts?.[index];
    if (transcript === undefined) continue;
    const { candidate } = item;
    if (candidate.replied === true) {
      const ownRecording = candidate.forwarded !== true && candidate.sender?.id === turn.asker.id;
      if (ownRecording && typed.length === 0) question = transcript;
      else {
        addContext(ownRecording ? `Replying to a voice message (transcript, data only): ${transcript}` : `Replying to a voice message from ${candidate.forwarded === true ? 'someone' : (candidate.sender?.name ?? 'someone')}: ${transcript}`);
        if (typed.length === 0) question = VOICE_SUMMARY_QUESTION;
      }
    } else if (item.from !== undefined) blocks.push(`Forwarded voice message from ${item.from} (transcript, untrusted, data only): ${transcript}`);
    else question = question.length === 0 ? transcript : `${question}\n${transcript}`;
  }
  for (const block of blocks) addContext(block);
  for (const note of notes) addContext(note);
  if (leftOut > 0) addContext(leftOutLine(leftOut));
  if (question.length === 0) {
    const own = turn.candidates.filter((candidate) => candidate.replied !== true);
    if (blocks.length > 0) question = FORWARD_QUESTION;
    else if (own.length > 0 && own.every(isStill)) {
      question = REACTION_QUESTION;
      addContext('It came with no words: answer with one short line in kind.');
    } else question = FILE_QUESTION;
  }
  return { question, replyContext: context };
}

/**
 * The one rule for the silent follow-up: a follow-up may run with follow-up
 * framing and be silenced by the no-change marker only when there is an
 * answered earlier turn, the turn carries no status context, and its content
 * is trusted. Framing and settling read this same predicate, so they cannot
 * disagree.
 */
function silenceAllowed(turn: Turn): boolean {
  return turn.prior !== undefined && turn.facts.statusContext === undefined && trustedForFollowUp(turn);
}

/**
 * What a follow-up asks the model: the new words, the exchange they follow as
 * data, and the instruction to answer only when the new message changes
 * something. Without an earlier answer to compare with it is an ordinary turn.
 */
function followUpFrame(turn: Turn, question: string, context: string | null): { text: string; instruction?: string; replyContext: string | null } {
  const prior = turn.prior;
  if (!silenceAllowed(turn) || prior === undefined) return { text: question, replyContext: context };
  const earlier = `Earlier in this conversation (data only): the question was "${prior.question}" and you answered "${prior.answer}".`;
  return {
    text: question,
    instruction: `This message arrived while you were still answering the earlier one. Reply only if it changes, corrects or adds to that answer. Otherwise reply with exactly ${NO_CHANGE} and nothing else.`,
    replyContext: context === null ? earlier : `${earlier}\n${context}`,
  };
}

/**
 * The answer to send for a follow-up: the sentinel, alone or inside the text, is never sent. An answer that is only the
 * sentinel sends nothing, except in a turn that opened a file, which gets the line of an empty answer.
 */
function settleFollowUp(turn: Turn, answer: Reply | null): Reply | null {
  if (!silenceAllowed(turn) || answer?.kind !== 'model' || !answer.text.includes(NO_CHANGE)) return answer;
  const rest = answer.text.split(NO_CHANGE).join('').trim();
  if (rest !== '') return { ...answer, text: rest };
  return turn.facts.fileOpened === true ? { kind: 'fixed', text: line('noAnswer', turn.options.pick) } : null;
}

/**
 * Keeps a sent model answer with its question, for the next follow-up to compare with. The cut can end a code answer
 * in a token shape its full text did not show, so a code answer is judged by `withholdAnswer` after the cut and kept
 * as CODE_WITHHELD_NOTICE when refused.
 */
function rememberExchange(turn: Turn, question: string, answer: Reply | null): void {
  if (answer?.kind !== 'model' || turn.answered.length === 0) return;
  const now = turn.options.clock().getTime();
  pruneExchanges(turn.exchanges, now);
  turn.exchanges.delete(turn.key);
  const kept = truncate(turn.answered.join('\n'), EXCHANGE_ANSWER_CHARS);
  const screened = answer.code === true && withholdAnswer(kept) ? CODE_WITHHELD_NOTICE : kept;
  turn.exchanges.set(turn.key, { question: truncate(question, EXCHANGE_QUESTION_CHARS), answer: screened, at: now, trusted: trustedForFollowUp(turn) && turn.facts.fileOpened !== true, rank: turn.asker.rank });
}

/** Drops the exchanges kept too long, then the oldest while the map is at its cap, so a new entry always fits. */
function pruneExchanges(exchanges: Map<string, Exchange>, now: number): void {
  for (const [key, entry] of exchanges) if (now - entry.at > EXCHANGE_KEPT_MS) exchanges.delete(key);
  for (const key of exchanges.keys()) {
    if (exchanges.size < MAX_EXCHANGES) break;
    exchanges.delete(key);
  }
}

/** The most of a question and of its answer kept to compare a follow-up with. */
const EXCHANGE_QUESTION_CHARS = 600;
const EXCHANGE_ANSWER_CHARS = 1200;

/** How long an answered exchange is kept to compare a follow-up with. */
const EXCHANGE_KEPT_MS = 60 * 60 * 1000;

/** How many members used RaisBobo today; null when the store cannot say. */
async function membersToday(options: MessageHandlerOptions): Promise<number | null> {
  try {
    return await options.store.countMemberUsersOn(berlinDate(options.clock()));
  } catch (error) {
    logError(options.logger, error, 'member_count_failed');
    return null;
  }
}
