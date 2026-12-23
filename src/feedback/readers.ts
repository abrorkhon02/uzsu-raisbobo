import type { Api } from 'grammy';
import type { CallbackQuery, Chat, Message, User } from 'grammy/types';
import type { BotContext } from '../bot/context';
import type { Logger } from '../logger';
import type { Store } from '../store/types';
import { escapeHtml, HTML_OPTIONS, singleLine } from '../text';
import { caseLines, feedbackCopy as copy, QUESTIONS, readerLines } from './copy';
import type { FeedbackDelivery } from './delivery';
import { codeOf, isRefused } from './errorCode';
import type { Belonging } from './ownership';
import { named } from './people';
import { pressOf } from './readerCard';
import { actionsOf } from './steps';
import type { AskedAction, CaseStore, Reader, ReaderCase } from './types';

// What the readers of a case do with it in Telegram. The store decides at each step whether this person reads the case
// now. Nothing is remembered here: the question Rais asks says what its answer is for.

export type ReaderAnswer = Extract<Belonging, { as: 'answer' }>;

export interface FeedbackReadersOptions {
  api: Pick<Api, 'sendMessage' | 'deleteMessage' | 'getChatMember'>;
  selfId: () => number;
  cases: Pick<CaseStore, 'open' | 'move' | 'reply' | 'note'>;
  register: Pick<Store, 'findRegisterPeople' | 'matchRegisterPeople'>;
  delivery: Pick<FeedbackDelivery, 'deliver'>;
  logger: Logger;
  background: (work: () => Promise<void>) => void;
}

export class FeedbackReaders {
  constructor(private readonly options: FeedbackReadersOptions) {}

  /** A press on a button of a reader's card. */
  async press(ctx: BotContext, data: string): Promise<void> {
    let said: string | undefined;
    try {
      said = await this.pressed(ctx, data);
    } catch (error) {
      this.failed('feedback_press_failed', error);
      said = copy.failed;
    }
    await ctx.answerCallbackQuery(said === undefined ? {} : { text: said }).catch((error: unknown) => this.failed('feedback_answer_failed', error));
  }

  /** Returns what the press is answered with. */
  private async pressed(ctx: BotContext, data: string): Promise<string | undefined> {
    const pressed = pressOf(data);
    const card = ctx.callbackQuery?.message;
    if (pressed === null || ctx.from === undefined || card === undefined) return readerLines.notAvailable;
    const { reference, action } = pressed;
    if (action === 'SEEN' || action === 'IN_PROGRESS') {
      const result = await this.options.cases.move(await this.readerOf(ctx.from), reference, action, null);
      if (result.state === 'done') this.bringUpToDate(result.case);
      return result.state === 'done' ? undefined : result.state === 'not_found' ? readerLines.notAvailable : copy.movedOn;
    }
    const opened = await this.options.cases.open(ctx.from.id, reference);
    if (opened.state !== 'done') return readerLines.notAvailable;
    if (!actionsOf(opened.case.status).includes(action)) return copy.movedOn;
    return this.ask(ctx.from, card, `<a href="tg://user?id=${ctx.from.id}">${escapeHtml(singleLine(ctx.from.first_name))}</a>\n${QUESTIONS[action](reference)}`, opened.groups);
  }

  /** Puts a question under the card, or in the private chat of whoever pressed. It names the case, so it can be answered in both. */
  private async ask({ id }: User, card: NonNullable<CallbackQuery['message']>, question: string, groups: readonly number[]): Promise<string | undefined> {
    const { api } = this.options;
    const form = { ...HTML_OPTIONS, reply_markup: { force_reply: true, selective: true } } as const;
    if (await this.mayTalkIn(card.chat, groups)) {
      const topic = 'is_topic_message' in card && card.is_topic_message === true ? card.message_thread_id : undefined;
      await api.sendMessage(card.chat.id, question, {
        ...form,
        disable_notification: true,
        reply_parameters: { message_id: card.message_id, allow_sending_without_reply: true },
        ...(topic === undefined ? {} : { message_thread_id: topic }),
      });
      return undefined;
    }
    try {
      await api.sendMessage(id, question, form);
      return undefined;
    } catch (error) {
      if (!isRefused(error)) throw error;
      return copy.startChat;
    }
  }

  /** The answer to a question. It counts for whoever wrote it, if they read the case now. */
  async answer(message: Message, { action, reference, text }: ReaderAnswer): Promise<void> {
    const { chat } = message;
    const from = await this.writerOf(message);
    if (from === null) return;
    try {
      const result = await this.write(from, reference, action, text ?? '');
      switch (result.state) {
        case 'done':
          await this.remove(chat.id, message.reply_to_message!.message_id, message.message_id);
          return this.bringUpToDate(result.case);
        case 'not_found':
          return await this.inPrivate(message, readerLines.notAvailable);
        case 'empty':
          return await this.say(message, readerLines.textOnly);
        case 'too_long':
          return await this.say(message, readerLines.tooLong(text!.length));
        case 'closed':
        case 'not_forward': {
          // The question has no answer any more; the words stay for a reply or a note.
          await this.remove(chat.id, message.reply_to_message!.message_id);
          const opened = await this.options.cases.open(from.id, reference);
          if (opened.state !== 'done') return;
          if (await this.mayTalkIn(chat, opened.groups)) return await this.say(message, caseLines.closed(reference));
          await this.options.api.sendMessage(from.id, caseLines.closed(reference)).catch((error: unknown) => this.failed('feedback_answer_failed', error));
        }
      }
    } catch (error) {
      this.failed('feedback_reader_answer_failed', error);
      await this.say(message, readerLines.notSaved);
    }
  }

  /** An answer that holds the key of a case is not stored. */
  async refuseKey(message: Message, reference: string): Promise<void> {
    const from = await this.writerOf(message);
    if (from === null) return;
    try {
      const { state } = await this.options.cases.open(from.id, reference);
      await (state === 'done' ? this.say(message, readerLines.removeKey) : this.inPrivate(message, readerLines.notAvailable));
    } catch (error) {
      this.failed('feedback_reader_answer_failed', error);
      await this.inPrivate(message, readerLines.notSaved);
    }
  }

  /** Null when nobody can be held to it. */
  private async writerOf(message: Message): Promise<User | null> {
    const { from, sender_chat: chat } = message;
    // Telegram does not say who writes in the name of a group or a channel.
    if (chat !== undefined) await this.say(message, readerLines.anonymousAdmin);
    return chat !== undefined || from === undefined || from.is_bot ? null : from;
  }

  /** A line for somebody who may not read the case. In a group it would tell the others who asked. */
  private async inPrivate(message: Message, line: string): Promise<void> {
    if (message.chat.type === 'private') await this.say(message, line);
  }

  private async write(user: User, reference: string, action: AskedAction, text: string): ReturnType<CaseStore['move']> {
    const { cases } = this.options;
    const reader = await this.readerOf(user);
    if (action === 'REPLY') return cases.reply(reader, reference, text);
    if (action === 'NOTE') return cases.note(reader, reference, text);
    return cases.move(reader, reference, action, text);
  }

  /**
   * Whether a line that names a case may stand here. A card stays in its group when the case no longer goes there, as when
   * a person concerned joins; and an answer that Rais cannot delete would stay for the model.
   */
  private async mayTalkIn({ id, type }: Pick<Chat, 'id' | 'type'>, groups: readonly number[]): Promise<boolean> {
    if (type === 'private') return true;
    if (!groups.includes(id)) return false;
    const { api, selfId } = this.options;
    return api.getChatMember(id, selfId()).then(
      (rais) => rais.status === 'administrator' && rais.can_delete_messages,
      () => false,
    );
  }

  private async readerOf(user: User): Promise<Reader> {
    const written = [user.first_name, user.last_name].filter(Boolean).join(' ');
    const [person] = await named(this.options.register, [user.id], () => Promise.resolve(written));
    return { telegramId: user.id, name: person?.name ?? written };
  }

  private bringUpToDate({ id }: ReaderCase): void {
    this.options.background(() => this.options.delivery.deliver(id));
  }

  /** Telegram may refuse it: Rais needs the right to delete what others write in a group. */
  private async remove(chatId: number, ...messageIds: number[]): Promise<void> {
    await Promise.all(messageIds.map((id) => this.options.api.deleteMessage(chatId, id).catch(() => undefined)));
  }

  private async say({ chat, message_id: id, is_topic_message: inTopic, message_thread_id: topic }: Message, text: string): Promise<void> {
    await this.options.api
      .sendMessage(chat.id, text, {
        disable_notification: true,
        reply_parameters: { message_id: id, allow_sending_without_reply: true },
        ...(inTopic === true && topic !== undefined ? { message_thread_id: topic } : {}),
      })
      .catch((error: unknown) => this.failed('feedback_answer_failed', error));
  }

  private failed(event: string, error: unknown): void {
    this.options.logger.error({ event, code: codeOf(error) }, 'feedback step failed');
  }
}
