import { randomBytes } from 'node:crypto';
import type { Api, InlineKeyboard } from 'grammy';
import type { Message } from 'grammy/types';
import type { BotContext } from '../bot/context';
import type { Clock } from '../clock';
import type { Logger } from '../logger';
import { HTML_OPTIONS } from '../text';
import { answerMessage, answerPress } from './answers';
import { caseLines, feedbackCopy as copy, readerLines, senderLines } from './copy';
import type { FeedbackDelivery } from './delivery';
import { codeOf, meaningOf } from './errorCode';
import { holdsOnly, REFERENCE } from './keys';
import type { Belonging } from './ownership';
import { listKeyboard, mineKeyboard, newsOf, openKeyboard, senderCard, senderKeyboard, senderPressOf } from './senderCard';
import { isClosed } from './steps';
import type { CaseStore, Push, SenderCase, SenderProof } from './types';

// What a sender does with a sent case, in the private chat only. The store checks the proof at each step: the Telegram id
// of whoever presses, or the access key. A key lives here in memory for a while and goes into no button, message or log.

/** How long a key is held after its last use, and a question waits for its answer. */
const HELD_MS = 30 * 60 * 1000;
/** The most cases of the list. */
const LISTED_MAX = 10;
const IS_REFERENCE = new RegExp(`^${REFERENCE}$`);

export type SenderDetails = Extract<Belonging, { as: 'details' }>;

/** A key that opened a case in the chat of `person`. */
interface Held {
  person: number;
  key: string;
  usedAt: number;
}

/** The question what to add. `proof` is what the buttons of the card carry. */
interface Question {
  proof: string;
  reference: string;
  cardId: number;
  askedAt: number;
}

type NewsOutcome = 'sent' | 'refused' | 'uncertain' | 'failed';

export interface FeedbackSendersOptions {
  api: Pick<Api, 'sendMessage' | 'editMessageText' | 'deleteMessage'>;
  cases: Pick<CaseStore, 'ofSender' | 'casesOf' | 'addDetails' | 'withdraw' | 'pushes' | 'pushed'>;
  delivery: Pick<FeedbackDelivery, 'deliver'>;
  clock: Clock;
  logger: Logger;
  background: (work: () => Promise<void>) => void;
}

export class FeedbackSenders {
  /** By the random id that stands in the buttons. */
  private readonly held = new Map<string, Held>();
  /** By chat and message. */
  private readonly questions = new Map<string, Question>();

  constructor(private readonly options: FeedbackSendersOptions) {}

  /** The button to the list, for a person with a named case. */
  async mine(person: number): Promise<InlineKeyboard | undefined> {
    try {
      return (await this.options.cases.casesOf(person)).length === 0 ? undefined : mineKeyboard();
    } catch (error) {
      this.failed('feedback_list_failed', error);
      return undefined;
    }
  }

  /** A press on a button of a sender's card, of the list or under a line about a case. */
  async press(ctx: BotContext, data: string): Promise<void> {
    await answerPress(ctx, () => this.pressed(ctx, data), (event, error) => this.failed(event, error));
  }

  /** Returns what the press is answered with. */
  private async pressed(ctx: BotContext, data: string): Promise<string | undefined> {
    const pressed = senderPressOf(data);
    const message = ctx.callbackQuery?.message;
    if (pressed === null || ctx.from === undefined || message?.chat.type !== 'private') return readerLines.notAvailable;
    const { id: person } = ctx.from;
    const { message_id: messageId } = message;
    const { action, proof: carried } = pressed;
    if (action === 'mine') return this.list(person);
    if (action === 'close') {
      if (carried !== null && this.held.get(carried)?.person === person) this.held.delete(carried);
      await this.remove(person, messageId);
      return undefined;
    }
    const proof = carried === null ? null : this.proofOf(carried, person);
    if (carried === null || proof === null) return copy.sendKeyAgain;
    const { cases } = this.options;
    const result = action === 'sure' ? await cases.withdraw(proof) : await cases.ofSender(proof);
    // Closed by a reader since the card was drawn.
    if (result.state === 'closed') return this.showClosed(person, carried, proof, messageId);
    if (result.state !== 'done') return readerLines.notAvailable;
    const { case: shown } = result;
    if (action === 'open') {
      await this.post(person, shown, carried);
      return undefined;
    }
    if (action === 'sure') {
      this.bringUpToDate(shown);
      // The case is withdrawn whether the card can show it or not.
      await this.redraw(person, messageId, shown, carried).catch((error: unknown) => this.failed('feedback_card_failed', error));
      return undefined;
    }
    if (action !== 'keep' && isClosed(shown.status)) return this.showClosed(person, carried, proof, messageId);
    if (action === 'add') {
      const { message_id: question } = await this.options.api.sendMessage(person, caseLines.askDetails(shown.reference), { disable_notification: true, reply_markup: { force_reply: true } });
      this.questions.set(place(person, question), { proof: carried, reference: shown.reference, cardId: messageId, askedAt: this.now() });
      return undefined;
    }
    await this.redraw(person, messageId, shown, carried, action === 'withdraw');
    return undefined;
  }

  /** The person sent access keys. The message is deleted only when it holds nothing else and each of them opened its case: other words are nowhere else. */
  async open(message: Message, keys: readonly string[]): Promise<void> {
    const { id: person } = message.chat;
    let opened = 0;
    try {
      for (const key of keys) {
        const result = await this.options.cases.ofSender({ key });
        if (result.state !== 'done') continue;
        const id = randomBytes(9).toString('base64url');
        this.held.set(id, { person, key, usedAt: this.now() });
        await this.post(person, result.case, id);
        opened += 1;
      }
    } catch (error) {
      this.failed('feedback_open_failed', error);
      return this.say(message, senderLines.notOpened);
    }
    if (opened === 0) return this.say(message, senderLines.noCaseWithKey);
    if (opened < keys.length || message.text === undefined || !holdsOnly(keys, message.text)) return this.say(message, senderLines.moreThanKey);
    await this.options.api.deleteMessage(person, message.message_id).catch((error: unknown) => this.failed('feedback_key_left', error));
  }

  /** The answer to the question what to add. */
  async add(message: Message, { reference, text, keys }: SenderDetails): Promise<void> {
    const { id: person } = message.chat;
    const questionId = message.reply_to_message!.message_id;
    const at = place(person, questionId);
    const question = this.questions.get(at);
    const proof = question?.reference !== reference || !this.isFresh(question.askedAt) ? null : this.proofOf(question.proof, person);
    if (question === undefined || proof === null) return keys.length > 0 ? this.open(message, keys) : this.say(message, senderLines.openAgain);
    /** The question stays open for another answer. */
    const again = (line: string): Promise<void> => {
      this.questions.set(at, { ...question, askedAt: this.now() });
      return this.say(message, line);
    };
    // The readers would read the key.
    if (keys.length > 0) return again(readerLines.removeKey);
    // One question takes one answer, also when two come at once.
    this.questions.delete(at);
    let result: Awaited<ReturnType<CaseStore['addDetails']>>;
    try {
      result = await this.options.cases.addDetails(proof, text ?? '');
    } catch (error) {
      this.failed('feedback_details_failed', error);
      return again(readerLines.notSaved);
    }
    switch (result.state) {
      case 'empty':
        return again(readerLines.textOnly);
      case 'too_long':
        return again(senderLines.tooLong(text!.length));
      case 'limit':
        await this.discard(person, questionId);
        return this.say(message, senderLines.limit);
      case 'not_found':
        await this.discard(person, questionId);
        return this.say(message, readerLines.notAvailable);
      case 'closed':
        await this.discard(person, questionId);
        return this.say(message, await this.showClosed(person, question.proof, proof, question.cardId).catch((error: unknown) => {
          this.failed('feedback_card_failed', error);
          return readerLines.notAvailable;
        }));
      case 'done':
        this.bringUpToDate(result.case);
        await this.discard(person, questionId, message.message_id);
        await this.redraw(person, question.cardId, result.case, question.proof).catch((error: unknown) => this.failed('feedback_card_failed', error));
    }
  }

  /** Tells named senders what is new in their cases, and lets go of old keys. Never rejects. */
  async tick(): Promise<void> {
    for (const [id, { usedAt }] of this.held) if (!this.isFresh(usedAt)) this.held.delete(id);
    for (const [at, { askedAt }] of this.questions) if (!this.isFresh(askedAt)) this.questions.delete(at);
    const { cases, logger } = this.options;
    const count: Record<NewsOutcome, number> = { sent: 0, refused: 0, uncertain: 0, failed: 0 };
    let pushes: Push[] = [];
    try {
      pushes = await cases.pushes();
    } catch (error) {
      this.failed('feedback_news_failed', error);
    }
    for (const push of pushes) {
      try {
        const text = newsOf(push);
        const outcome = text === null ? null : await this.tell(push, text);
        if (outcome !== null) count[outcome] += 1;
        if (outcome !== 'failed') await cases.pushed(push.events.map(({ id }) => id));
      } catch (error) {
        this.failed('feedback_news_failed', error);
      }
    }
    if (Object.values(count).some((news) => news > 0)) logger.info({ event: 'feedback_news', ...count }, 'news of feedback cases sent');
  }

  /** The case shows the news as well, so what may have arrived, or never will, is not sent again. */
  private async tell({ telegramId, reference }: Push, text: string): Promise<NewsOutcome> {
    try {
      await this.options.api.sendMessage(telegramId, text, { ...HTML_OPTIONS, reply_markup: openKeyboard(reference) });
      return 'sent';
    } catch (error) {
      const meaning = meaningOf(error);
      return meaning === 'later' ? 'failed' : meaning === 'unknown' ? 'uncertain' : 'refused';
    }
  }

  private async list(person: number): Promise<string | undefined> {
    const cases = await this.options.cases.casesOf(person);
    if (cases.length === 0) return copy.noCases;
    await this.options.api.sendMessage(person, senderLines.cases, { disable_notification: true, reply_markup: listKeyboard(cases.slice(0, LISTED_MAX)) });
    return undefined;
  }

  /** What the buttons carry, as the store asks for it. Null for a key that is held no more, or for somebody else. */
  private proofOf(carried: string, person: number): SenderProof | null {
    if (IS_REFERENCE.test(carried)) return { telegramId: person, reference: carried };
    const held = this.held.get(carried);
    if (held === undefined || held.person !== person || !this.isFresh(held.usedAt)) return null;
    held.usedAt = this.now();
    return { key: held.key };
  }

  /** Shows the case as it stands now, and returns the line that it is closed. */
  private async showClosed(person: number, carried: string, proof: SenderProof, cardId: number): Promise<string> {
    const result = await this.options.cases.ofSender(proof);
    if (result.state !== 'done') return readerLines.notAvailable;
    await this.redraw(person, cardId, result.case, carried);
    return caseLines.closed(result.case.reference);
  }

  private async post(person: number, shown: SenderCase, carried: string): Promise<void> {
    await this.options.api.sendMessage(person, senderCard(shown), { ...HTML_OPTIONS, disable_notification: true, reply_markup: senderKeyboard(shown, carried, false) });
  }

  /** A card that cannot be edited, as when the person deleted it, comes anew. */
  private async redraw(person: number, cardId: number, shown: SenderCase, carried: string, asksWithdrawal = false): Promise<void> {
    try {
      await this.options.api.editMessageText(person, cardId, senderCard(shown), { ...HTML_OPTIONS, reply_markup: senderKeyboard(shown, carried, asksWithdrawal) });
    } catch (error) {
      const meaning = meaningOf(error);
      if (meaning === 'later' || meaning === 'unknown') throw error;
      if (meaning === 'refused') await this.post(person, shown, carried);
    }
  }

  private bringUpToDate({ id }: SenderCase): void {
    this.options.background(() => this.options.delivery.deliver(id));
  }

  /** Takes a message out of the chat; one that Telegram keeps is emptied. */
  private async remove(person: number, messageId: number): Promise<void> {
    const { api } = this.options;
    await api.deleteMessage(person, messageId).catch(() => api.editMessageText(person, messageId, senderLines.cardClosed));
  }

  private async discard(person: number, ...messageIds: number[]): Promise<void> {
    await Promise.all(messageIds.map((id) => this.options.api.deleteMessage(person, id).catch(() => undefined)));
  }

  private async say(message: Message, text: string): Promise<void> {
    await answerMessage(this.options.api, message, text, (event, error) => this.failed(event, error));
  }

  private now(): number {
    return this.options.clock().getTime();
  }

  private isFresh(at: number): boolean {
    return this.now() - at < HELD_MS;
  }

  private failed(event: string, error: unknown): void {
    this.options.logger.error({ event, code: codeOf(error) }, 'feedback step failed');
  }
}

const place = (chatId: number, messageId: number): string => `${chatId}:${messageId}`;
