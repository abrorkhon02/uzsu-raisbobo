import { GrammyError } from 'grammy';
import type { Message } from 'grammy/types';
import type { Access, Tier } from '../access';
import { MAX_MESSAGE_CHARS } from '../assistant';
import type { Clock } from '../clock';
import { line, questionCopy, questionLeftOut } from '../copy';
import { tookSpoken } from '../feedback/chat';
import type { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import type { ChatMemory } from '../memory/chatMemory';
import { VOICE_MARKER } from '../memory/constants';
import type { SpendLedger } from '../model/spend';
import type { Transcriber } from '../model/transcribe';
import { MAX_ANSWER_CHARS, MAX_QUESTION_FILE_BYTES, MAX_QUESTION_FILES } from '../questions/rules';
import type { QuestionSender } from '../questions/sender';
import type { QuestionFile } from '../questions/types';
import type { Store } from '../store/types';
import { truncate, type Pick as PickLine } from '../text';
import type { AnswerDelivery } from './answerDelivery';
import { answerCandidate, carriesFile, isForwarded, isStill, precheck, questionFilesOf, takenByName, type Candidate, type FileFetcher } from './attachments';
import { BurstCollector, type BurstPart } from './bursts';
import type { BotContext } from './context';
import { messageRecorded } from './recorder';
import { carriesVoice, hearVoice, memberVoiceGate, voiceOf } from './voice';

export interface QuestionReplyDeps {
  access: Access;
  delivery: AnswerDelivery;
  lock: KeyedLock;
  logger: Logger;
  pick: PickLine;
  background: (work: () => Promise<void>) => void;
  clock: Clock;
  store: Store;
  memory: ChatMemory;
  fetchFile: FileFetcher;
  spend: SpendLedger;
  transcribe?: Transcriber;
  questions: Pick<QuestionSender, 'nameOf' | 'tick'>;
}

/** What the message handlers use of the sender: the replies above, and the mention under an answer. */
export type MessageQuestions = Pick<QuestionSender, 'claimMention' | 'mentionKeyboard' | 'nameOf' | 'tick'>;

/** What a reply came to: the answer to store, a line that says why nothing is stored, or nothing at all. */
type Content = { text: string; files: QuestionFile[]; messageId: number; leftOut: boolean } | { line: string } | null;

type Rank = Exclude<Tier['kind'], 'none'>;

/** A reply taken as an answer: the message it replies to, when its first part came in, and its files once it was stored. */
interface Reply {
  to: number;
  at: Date;
  files?: readonly QuestionFile[];
}

/** The most albums remembered as answers, for their later parts. */
const MAX_ALBUMS = 200;

/**
 * A reply in a private chat to a question, or to one of its files, is the answer to it: taken before anything else
 * reads the message, with no model turn. Its words and files are never shown to the model by this step.
 */
export class QuestionReplies {
  /** The parts of an answer sent as an album. */
  private readonly albums: BurstCollector;
  /** By "<user>:<media group>": an album taken as an answer; null for an album under a command. */
  private readonly taken = new Map<string, Reply | null>();
  /** Commands under a question: ordinary requests, which still take none of its files. */
  private readonly commands = new WeakSet<Message>();

  constructor(private readonly deps: QuestionReplyDeps) {
    this.albums = new BurstCollector({
      background: deps.background,
      now: () => deps.clock().getTime(),
      busy: () => false,
      flush: async ({ parts }) => {
        const { from, media_group_id: group } = parts[0]!.message;
        const reply = this.taken.get(`${from!.id}:${group}`);
        if (reply) await this.answer(from!.id, reply, parts);
        return true;
      },
    });
  }

  /** True when the message is an answer, so that nothing else is done with it. */
  async take(part: BurstPart, command: boolean): Promise<boolean> {
    const { message, ctx } = part;
    const from = message.from;
    if (from === undefined || message.chat.type !== 'private' || isForwarded(message)) return false;
    const at = this.deps.clock();
    const group = message.media_group_id;
    const album = group === undefined ? undefined : `${from.id}:${group}`;
    if (album !== undefined && this.taken.has(album)) {
      // The caption's command speaks for every photo of its album.
      if (this.taken.get(album) === null) return false;
      this.albums.add(album, part, group);
      return true;
    }
    const replied = await this.repliedQuestion(ctx, message);
    if (replied === null) return false;
    if (command) {
      this.commands.add(message);
      if (album !== undefined) this.remember(album, null);
      return false;
    }
    // Asked now: somebody who lost access is a stranger, whom the ordinary path greets.
    const status = await this.deps.access.useStatus(from.id, { fresh: true });
    if (status === 'denied') return false;
    if (status === 'unknown') {
      await ctx.api.sendMessage(from.id, questionCopy.notSaved);
      return true;
    }
    const reply: Reply = { to: replied, at };
    if (album === undefined) {
      this.deps.background(() => this.answer(from.id, reply, [part]));
    } else {
      this.remember(album, reply);
      this.albums.add(album, part, group);
    }
    return true;
  }

  private remember(album: string, reply: Reply | null): void {
    this.taken.set(album, reply);
    for (const oldest of this.taken.keys()) {
      if (this.taken.size <= MAX_ALBUMS) break;
      this.taken.delete(oldest);
    }
  }

  /** Whether this message is a command under a question. */
  isCommandUnderQuestion(message: Message): boolean {
    return this.commands.has(message);
  }

  /** An edit of the message that holds an answer changes the answer while the question is open. */
  async edited(part: BurstPart, command: boolean): Promise<void> {
    const { message, ctx } = part;
    const from = message.from;
    if (from === undefined || message.chat.type !== 'private' || command || message.reply_to_message?.from?.id !== ctx.me.id) return;
    // What was spoken cannot be edited, and a voice message's caption alone would drop the words heard.
    if (carriesVoice(message)) return;
    const givenAt = this.deps.clock();
    await this.inOrder(from.id, async () => {
      const held = await this.deps.store.questions.findByAnswer(from.id, message.message_id);
      if (held === null || held.state === 'withdrawn') return;
      if ((await this.deps.access.useStatus(from.id, { fresh: true })) !== 'allowed') return;
      const tier = await this.deps.access.tier(from.id);
      if (tier.kind === 'none') return;
      const words = part.words.trim();
      const candidate = carriesFile(message) ? answerCandidate(message) : null;
      // A caption changed on the same file, alone or in an album: the files stay as they are. After an answer in the app
      // the stored files are not the album's, whose own ones come back, or this one alone where they are not known any more.
      const same = candidate !== null && !isStill(candidate) && candidate.kind !== 'unsupported' && held.files.some((file) => file.fileId === candidate.fileId);
      const files = same ? held.files : this.taken.get(`${from.id}:${message.media_group_id}`)?.files;
      let next: { text: string; files: QuestionFile[] };
      if (files !== undefined) next = { text: words, files: [...files] };
      else {
        const content = await this.content(from.id, tier.kind, [part]);
        if (content === null) return;
        if ('line' in content) return this.say(from.id, tier.kind, content.line);
        next = content;
      }
      const unchanged = next.text === held.answer && next.files.map((file) => file.fileId).join() === held.files.map((file) => file.fileId).join();
      if (unchanged || (next.text === '' && next.files.length === 0)) return;
      if (next.text.length > MAX_ANSWER_CHARS) return this.say(from.id, tier.kind, line('tooLong', this.deps.pick));
      if (held.state === 'closed') return this.say(from.id, tier.kind, questionCopy.closed);
      const saved = await this.deps.store.questions.saveAnswer(
        held.questionId,
        from.id,
        { text: next.text, files: next.files, messageId: message.message_id, replaces: message.message_id, givenAt },
        this.deps.clock(),
      );
      // Not asked: a later reply holds the answer by now, or the question was withdrawn.
      if (saved.outcome === 'not_asked' || saved.outcome === 'older') return;
      await this.say(from.id, tier.kind, saved.outcome === 'closed' ? questionCopy.closed : questionCopy.answerChanged);
      if (saved.outcome === 'saved' && saved.complete) this.end();
    });
  }

  /** Stores every album still waiting for its quiet time, as at shutdown. */
  flush(): void {
    this.albums.flushAll();
  }

  /** The message of a question this one replies to; null for any other reply. */
  private async repliedQuestion(ctx: BotContext, message: Message): Promise<number | null> {
    const replied = message.reply_to_message;
    if (replied === undefined || replied.from?.id !== ctx.me.id) return null;
    try {
      return (await this.deps.store.questions.findByMessage(message.from!.id, replied.message_id)) === null ? null : replied.message_id;
    } catch (error) {
      logError(this.deps.logger, error, 'question_reply_lookup_failed');
      return null;
    }
  }

  /** One after the other for one person, so that a later reply is the one that stays; never behind a model turn. */
  private inOrder(userId: number, work: () => Promise<void>): Promise<void> {
    return this.deps.lock.run(`answer:${userId}`, work);
  }

  private answer(userId: number, reply: Reply, parts: readonly BurstPart[]): Promise<void> {
    return this.inOrder(userId, async () => {
      let rank: Rank = 'member';
      try {
        const tier = await this.deps.access.tier(userId);
        if (tier.kind === 'none') return;
        rank = tier.kind;
        await this.save(userId, rank, reply, parts);
      } catch (error) {
        logError(this.deps.logger, error, 'question_answer_failed');
        await this.say(userId, rank, questionCopy.notSaved);
      }
    });
  }

  private async save(userId: number, rank: Rank, reply: Reply, parts: readonly BurstPart[]): Promise<void> {
    const { store, clock, logger, questions } = this.deps;
    const question = await store.questions.findByMessage(userId, reply.to);
    // Gone since the reply was taken.
    if (question === null || question.state === 'withdrawn') return this.say(userId, rank, questionCopy.withdrawn);
    if (question.state === 'closed') return this.say(userId, rank, questionCopy.closed);
    const content = await this.content(userId, rank, parts);
    if (content === null) return;
    if ('line' in content) return this.say(userId, rank, content.line);
    const { text, files, messageId, leftOut } = content;
    reply.files = files;
    const saved = await store.questions.saveAnswer(question.questionId, userId, { text, files, messageId, givenAt: reply.at }, clock());
    // An album that waited for its parts, behind a newer reply or an answer in the app, which stays the answer.
    if (saved.outcome === 'older') return;
    if (saved.outcome !== 'saved') return this.say(userId, rank, saved.outcome === 'closed' ? questionCopy.closed : questionCopy.withdrawn);
    logger.info({ event: 'question_answered', id: question.questionId, count: files.length }, 'question answered');
    if (saved.complete) this.end();
    const told = saved.again ? questionCopy.answerChanged : questionCopy.answerSent(await questions.nameOf(question.askerId));
    await this.say(userId, rank, leftOut ? `${told}\n${questionCopy.filesLeftOut(MAX_QUESTION_FILES)}` : told);
  }

  /** The end of a question that has all its answers is told at once. */
  private end(): void {
    this.deps.background(() => this.deps.questions.tick());
  }

  /**
   * The words and files of a reply. A file is taken by its kind and its declared size alone: the model never reads it,
   * so nothing is downloaded and the model's limits do not apply.
   */
  private async content(userId: number, rank: Rank, parts: readonly BurstPart[]): Promise<Content> {
    const { logger, pick } = this.deps;
    const first = parts[0]!;
    const captioned = parts.find((part) => part.words.trim() !== '') ?? first;
    const words = parts
      .map((part) => part.words.trim())
      .filter((each) => each !== '')
      .join('\n');
    const media = parts.filter((part) => carriesFile(part.message) || carriesVoice(part.message));
    const notAnAnswer = { line: questionCopy.notAnAnswer };
    if (media.some((part) => part.message.voice !== undefined)) return this.spoken(userId, rank, first, words);
    // A recording that is no voice message is somebody else's words as often as not.
    if (media.some((part) => voiceOf(part.message) !== null)) return notAnAnswer;
    const candidates: { message: Message; candidate: Exclude<Candidate, { kind: 'gif' | 'sticker' }> }[] = [];
    for (const { message } of media) {
      const candidate = answerCandidate(message);
      if (candidate === null || isStill(candidate)) return notAnAnswer;
      candidates.push({ message, candidate });
    }
    if (candidates.length === 0 && words === '') return notAnAnswer;
    // Typed text alone can pass the limit of an answer; a location or a poll has none.
    if (words.length > MAX_ANSWER_CHARS) return { line: line('tooLong', pick) };

    const kept = candidates.slice(0, MAX_QUESTION_FILES);
    for (const { message, candidate } of kept) {
      if (candidate.kind === 'unsupported') return { line: precheck(candidate, { logger, pick })!.line };
      if (!takenByName(message, candidate)) return { line: line('fileUnsupported', pick) };
    }
    const files = questionFilesOf(kept.map(({ candidate }) => candidate));
    for (const [at, { candidate }] of kept.entries()) {
      const size = candidate.kind === 'unsupported' ? 0 : (candidate.size ?? (await this.sizeOf(first.ctx, candidate.fileId)));
      if (size > MAX_QUESTION_FILE_BYTES) {
        logger.info({ event: 'file_refused', reason: 'size', bytes: size }, 'file refused');
        return { line: questionLeftOut({ why: 'file_too_big', name: files[at]!.name }) };
      }
      files[at] = { ...files[at]!, size };
    }
    return { text: words, files, messageId: captioned.message.message_id, leftOut: candidates.length > kept.length };
  }

  /** The size of a file whose message names none, as Telegram holds it; more than any limit when Telegram will not give the file out. */
  private async sizeOf(ctx: BotContext, fileId: string): Promise<number> {
    try {
      return (await ctx.api.getFile(fileId)).file_size ?? 0;
    } catch (error) {
      if (error instanceof GrammyError && /file is too big/i.test(error.description)) return Infinity;
      throw error;
    }
  }

  /** A voice message as its transcript. It counts against the voice messages of the day, and no model turn follows. */
  private async spoken(userId: number, rank: Rank, { ctx, message }: BurstPart, caption: string): Promise<Content> {
    const { logger, pick, clock, store, memory, background, spend, fetchFile, transcribe } = this.deps;
    const gate = rank === 'exec' ? undefined : memberVoiceGate({ store, clock }, userId, () => Promise.resolve('counted'));
    const heard = await hearVoice(voiceOf(message)!, { pool: rank === 'exec' ? 'exec' : 'member', userId, ...(gate === undefined ? {} : { gate }) }, { api: ctx.api, fetchFile, transcribe, spend, logger, pick });
    if ('overCap' in heard) return { line: line('voiceCapped', pick) };
    if ('line' in heard) return { line: heard.line };
    if (await tookSpoken(ctx, message, heard.transcript, false)) return null;
    // The person's own chat keeps the words beside the recording, as for any voice message.
    const kept = `${caption === '' ? '' : `${caption}\n`}${VOICE_MARKER} ${heard.transcript}`;
    background(() =>
      messageRecorded(ctx)
        .then(() => memory.recordEdit(message.chat.id, null, message.message_id, kept))
        .catch((error: unknown) => logError(logger, error, 'memory_record_failed')),
    );
    const text = truncate([caption, heard.transcript].filter((each) => each !== '').join('\n'), Math.min(MAX_ANSWER_CHARS, MAX_MESSAGE_CHARS));
    return { text, files: [], messageId: message.message_id, leftOut: false };
  }

  /** One fixed line to the person who replied, through the delivery authority. Never throws. */
  private async say(userId: number, rank: Rank, text: string): Promise<void> {
    try {
      await this.deps.delivery.deliver({ audience: { kind: 'private', userId, rank }, payload: { kind: 'text', text } });
    } catch (error) {
      logError(this.deps.logger, error, 'question_line_failed');
    }
  }
}
