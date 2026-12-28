import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import type { Access } from '../access';
import { berlinDate, type Clock } from '../clock';
import { questionCopy } from '../copy';
import { filterLinks, type LinkPolicy } from '../format/links';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import { sendFailure } from '../reminders/privateSend';
import type { Store } from '../store/types';
import { escapeHtml, HTML_OPTIONS, TELEGRAM_MAX_TEXT, truncate, visibleLength } from '../text';
import { questionRole } from './roles';
import { MAX_ANSWER_CHARS, mayAsk, QUESTION_CLOSE_AFTER_MS, QUESTION_KEEP_MS } from './rules';
import type { QuestionFile, QuestionView } from './types';

export interface QuestionSenderDeps {
  store: Pick<Store, 'questions' | 'findRegisterPersonByContact'>;
  api: Pick<Api, 'sendMessage' | 'sendPhoto' | 'sendDocument' | 'editMessageText' | 'deleteMessage'>;
  access: Access;
  people: People;
  clock: Clock;
  logger: Logger;
  /** The link rule of a text the model wrote. */
  links: () => LinkPolicy;
  /** The button that opens the app at a target from a private chat; null while the app has no address. */
  button: (target: string) => { kind: 'web_app' | 'url'; url: string } | null;
  /** The address of a target that can stand as a link in a text; null without one. */
  link: (target: string) => string | null;
}

/** The target that opens a question in the app. */
export const questionTarget = (questionId: string): string => `question-${questionId}`;
/** The target that opens the list of questions. */
export const QUESTIONS_TARGET = 'questions';
/** The most of a question the daily mention quotes. */
const MENTION_CHARS = 80;

/** The line that reminds somebody of the questions waiting for them, and the button under it. */
export interface QuestionMention {
  text: string;
  html: string;
  label: string;
  target: string;
}

const person = (userId: number, name: string): string => `<a href="tg://user?id=${userId}">${escapeHtml(name)}</a>`;

/**
 * What of a question goes over Telegram: it to each person, and the answers to the asker at the end. Every send is
 * claimed in the store first, so that a stop in the middle of one never sends twice. One run at a time.
 */
export class QuestionSender {
  private running: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: QuestionSenderDeps) {}

  /** Sends what waits, ends what is due and tells each asker the end. */
  tick(): Promise<void> {
    const run = this.running.then(async () => {
      await this.deliver();
      await this.finish();
    });
    this.running = run.catch(() => undefined);
    return run;
  }

  /**
   * For the start of the process, before any tick: a send that was claimed has no known end and counts as not reached,
   * and an end claimed before the stop is told now, at the price of a second copy when it had arrived.
   */
  async recover(): Promise<void> {
    const count = await this.deps.store.questions.releaseInterruptedSends();
    if (count > 0) this.deps.logger.info({ event: 'question_sends_interrupted', count }, 'interrupted question sends are not reached');
  }

  /**
   * Takes the day's one mention of the person, for the line under an answer they just got; null when no question waits
   * for them, or they had their mention today.
   */
  async claimMention(userId: number): Promise<QuestionMention | null> {
    const { store, clock } = this.deps;
    const ids = await store.questions.claimMention(userId, berlinDate(clock()));
    if (ids.length === 0) return null;
    if (ids.length > 1) {
      const text = `${questionCopy.sign} ${questionCopy.waiting(ids.length)}`;
      return { text, html: escapeHtml(text), label: questionCopy.open, target: QUESTIONS_TARGET };
    }
    const view = await store.questions.read(ids[0]!, userId);
    if (view === null) return null;
    const head = `${questionCopy.sign} ${questionCopy.label} ${questionCopy.from} ${await this.nameOf(view.askerId)}: `;
    const words = truncate(view.text.replace(/\s+/g, ' ').trim(), MENTION_CHARS);
    return { text: head + words, html: escapeHtml(head) + this.words(words), label: questionCopy.answer, target: questionTarget(view.id) };
  }

  /** The button of a mention in the person's private chat; null while the app has no address. */
  mentionKeyboard({ label, target }: QuestionMention): InlineKeyboard | null {
    const to = this.deps.button(target);
    return to === null ? null : keyboard(label, to);
  }

  /**
   * Takes a question back for its asker: the store forgets what was said in it, and the messages that showed it in
   * Telegram say so, their files deleted. False when the asker has no such question.
   */
  async withdraw(questionId: string, askerId: number): Promise<boolean> {
    const { store, api, clock, logger } = this.deps;
    const shown = await store.questions.withdraw(questionId, askerId, clock());
    if (shown === null) return false;
    // A message Telegram does not let go is left: the question is gone from the store all the same.
    const tried = (work: Promise<unknown>): Promise<unknown> => work.catch((error: unknown) => logError(logger, error, 'question_message_kept'));
    for (const { userId, messageId, fileMessageIds } of shown) {
      await tried(api.editMessageText(userId, messageId, questionCopy.withdrawn));
      for (const fileMessageId of fileMessageIds) await tried(api.deleteMessage(userId, fileMessageId));
    }
    logger.info({ event: 'question_withdrawn', id: questionId }, 'question withdrawn');
    return true;
  }

  /** Who somebody is, as a question names them. */
  async nameOf(userId: number): Promise<string> {
    const listed = this.deps.people.byTelegramId(userId)?.name;
    if (listed !== undefined) return listed;
    return (await this.deps.store.findRegisterPersonByContact({ telegramId: userId }))?.name ?? questionCopy.someone;
  }

  /** Deletes the questions older than the time they are kept, answers and file ids with them. */
  async purge(): Promise<void> {
    const count = await this.deps.store.questions.purge(new Date(this.deps.clock().getTime() - QUESTION_KEEP_MS));
    if (count > 0) this.deps.logger.info({ event: 'questions_purged', count }, 'old questions purged');
  }

  private async deliver(): Promise<void> {
    for (const { questionId, askerId, userId } of await this.deps.store.questions.listWaiting()) {
      await this.sendTo(questionId, askerId, userId).catch((error: unknown) => logError(this.deps.logger, error, 'question_send_failed'));
    }
  }

  private async sendTo(questionId: string, askerId: number, userId: number): Promise<void> {
    const { store, api, access, logger } = this.deps;
    const [asker, asked] = [await questionRole(access, askerId), await questionRole(access, userId)];
    // Telegram did not say: the person keeps waiting for the next tick.
    if (asker === null || asked === null) return;
    const question = await store.questions.claimSend(questionId, userId);
    if (question === null) return;
    if (!mayAsk(asker, asked)) {
      await store.questions.markNotReached(questionId, userId);
      logger.info({ event: 'question_not_reached', id: questionId, code: 'not_allowed' }, 'question not sent');
      return;
    }
    const button = this.deps.button(questionTarget(questionId));
    const text = `${questionCopy.sign} <b>${questionCopy.label}</b> ${questionCopy.from} ${person(askerId, await this.nameOf(askerId))}\n\n<b>${this.words(question.text)}</b>`;
    let messageId: number;
    try {
      const sent = await api.sendMessage(userId, text, {
        ...HTML_OPTIONS,
        ...(button === null ? {} : { reply_markup: keyboard(questionCopy.answer, button) }),
      });
      messageId = sent.message_id;
    } catch (error) {
      const failure = sendFailure(error);
      await store.questions.markNotReached(questionId, userId);
      // Certainly not delivered, and not because of the person's chat: they wait for the next tick. A send whose end is
      // not known may have arrived, so it is never made again.
      if (failure === 'refused') await store.questions.retrySend(questionId, askerId, userId, this.deps.clock());
      logger.info({ event: 'question_not_reached', id: questionId, code: failure }, 'question not sent');
      return;
    }
    if (!(await store.questions.markSent(questionId, userId, messageId))) {
      await api.editMessageText(userId, messageId, questionCopy.withdrawn);
      return;
    }
    logger.info({ event: 'question_sent', id: questionId }, 'question sent');
    // The text is with them: a file that fails is left to the page of the question, and nothing is sent again.
    for (const file of question.files) {
      await this.sendFile(userId, file, messageId)
        .then(async (fileMessageId) => {
          // A reply to the file answers the question too.
          if (!(await store.questions.addFileMessage(questionId, userId, fileMessageId))) await api.deleteMessage(userId, fileMessageId);
        })
        .catch((error: unknown) => logError(logger, error, 'question_file_failed'));
    }
  }

  private async sendFile(userId: number, file: QuestionFile, replyTo: number): Promise<number> {
    const { api } = this.deps;
    const options = { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true }, disable_notification: true };
    if (file.kind === 'image') {
      try {
        return (await api.sendPhoto(userId, file.fileId, options)).message_id;
      } catch (error) {
        // Telegram sends an image that came as a file only as a file.
        if (!(error instanceof GrammyError && error.error_code === 400)) throw error;
      }
    }
    return (await api.sendDocument(userId, file.fileId, options)).message_id;
  }

  private async finish(): Promise<void> {
    const { store, clock, logger } = this.deps;
    const now = clock();
    for (const { questionId, why } of await store.questions.listDue(new Date(now.getTime() - QUESTION_CLOSE_AFTER_MS))) {
      if (await store.questions.close(questionId, { why }, now)) logger.info({ event: 'question_closed', id: questionId, code: why }, 'question closed');
    }
    for (const questionId of await store.questions.listUntold()) {
      await this.tell(questionId).catch((error: unknown) => logError(logger, error, 'question_end_failed'));
    }
  }

  /** The one message at the end, for an asker who still has access to Rais. */
  private async tell(questionId: string): Promise<void> {
    const { store, api, access, clock, logger } = this.deps;
    const view = await store.questions.claimEnd(questionId, clock());
    if (view === null) return;
    const status = await access.useStatus(view.askerId, { fresh: true });
    if (status === 'unknown') return store.questions.releaseEnd(questionId);
    // Settled unsent: somebody who lost access reads no answer.
    if (status === 'denied') return store.questions.markEndSent(questionId, clock());
    const { html, cut } = await this.endMessage(view);
    const open = cut ? this.deps.button(questionTarget(questionId)) : null;
    try {
      await api.sendMessage(view.askerId, html, { ...HTML_OPTIONS, ...(open === null ? {} : { reply_markup: keyboard(questionCopy.open, open) }) });
    } catch (error) {
      const failure = sendFailure(error);
      logger.info({ event: 'question_end_not_sent', id: questionId, code: failure }, 'end of question not sent');
      // Certainly not delivered, and not because of the asker's chat: the next tick tries again.
      if (failure === 'refused') await store.questions.releaseEnd(questionId);
      else await store.questions.markEndSent(questionId, clock());
      return;
    }
    await store.questions.markEndSent(questionId, clock());
    logger.info({ event: 'question_end_sent', id: questionId }, 'end of question sent');
  }

  /** The answers of a question as one message. Answers too long for it are cut alike, and file names give way to their count. */
  private async endMessage(view: QuestionView): Promise<{ html: string; cut: boolean }> {
    const names = new Map<number, string>();
    for (const { userId } of view.people) names.set(userId, await this.nameOf(userId));
    const named = (userId: number): string => person(userId, names.get(userId)!);
    const answered = view.people.filter((row) => row.answeredAt !== null).sort((a, b) => a.answeredAt!.getTime() - b.answeredAt!.getTime() || a.userId - b.userId);
    const silent = view.people.filter((row) => row.answeredAt === null && row.state === 'sent');
    const missed = view.people.filter((row) => row.answeredAt === null && row.state !== 'sent');
    const address = this.deps.link(questionTarget(view.id));
    const fileName = ({ name }: QuestionFile): string => (address === null ? escapeHtml(name) : `<a href="${escapeHtml(address)}">${escapeHtml(name)}</a>`);

    const build = (room: number, counted: boolean): string => {
      const lines = answered.flatMap((row) => {
        const words = escapeHtml(truncate(row.answer ?? '', room));
        const files = counted && row.answerFiles.length > 0 ? questionCopy.files(row.answerFiles.length) : row.answerFiles.map(fileName).join(', ');
        const who = `${named(row.userId)}: `;
        if (words === '') return [`${who}${files}`];
        return [`${who}${words}`, ...(files === '' ? [] : [files])];
      });
      const after = [
        ...(silent.length === 0 ? [] : [questionCopy.noAnswer(silent.map((row) => named(row.userId)).join(', '))]),
        ...(missed.length === 0 ? [] : [questionCopy.notReached(missed.map((row) => named(row.userId)).join(', '))]),
      ];
      return [
        `${questionCopy.sign} <b>${questionCopy.label}</b> ${questionCopy.fromYou}`,
        `<b>${this.words(view.text)}</b>`,
        ...(lines.length === 0 ? [] : [lines.join('\n')]),
        ...(after.length === 0 ? [] : [after.join('\n')]),
      ].join('\n\n');
    };
    const fits = (html: string): boolean => visibleLength(html) <= TELEGRAM_MAX_TEXT;

    const whole = build(MAX_ANSWER_CHARS, false);
    if (fits(whole)) return { html: whole, cut: false };
    // The longest each answer may be: short ones stay whole.
    const counted = !fits(build(1, false));
    let low = 1;
    let high = MAX_ANSWER_CHARS;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (fits(build(middle, counted))) low = middle;
      else high = middle - 1;
    }
    return { html: build(low, counted), cut: true };
  }

  /** The text of the question with its links as the asker saw them on the card: the model wrote it. */
  private words(text: string): string {
    return filterLinks(escapeHtml(text), this.deps.links());
  }
}

const keyboard = (label: string, to: { kind: 'web_app' | 'url'; url: string }): InlineKeyboard =>
  to.kind === 'web_app' ? new InlineKeyboard().webApp(label, to.url) : new InlineKeyboard().url(label, to.url);
