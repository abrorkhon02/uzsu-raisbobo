import type { Api } from 'grammy';
import type { Message, User } from 'grammy/types';
import type { BotContext } from '../bot/context';
import type { Logger } from '../logger';
import type { Store } from '../store/types';
import { escapeHtml, HTML_OPTIONS, singleLine } from '../text';
import { caseLines, feedbackCopy as copy, QUESTIONS, readerLines } from './copy';
import type { FeedbackDelivery } from './delivery';
import { codeOf } from './errorCode';
import type { Belonging } from './ownership';
import { named } from './people';
import { actionsOf, pressOf } from './readerCard';
import type { Circles } from './routes';
import type { AskedAction, CaseStore, Reader, ReaderCase } from './types';

// What the readers of a case do with it in Telegram. The store decides at each step whether this person reads the case
// now. Nothing is remembered here: the question Rais asks says what its answer is for.

export type ReaderAnswer = Extract<Belonging, { as: 'answer' }>;

export interface FeedbackReadersOptions {
  api: Pick<Api, 'sendMessage' | 'deleteMessage'>;
  cases: Pick<CaseStore, 'open' | 'move' | 'reply' | 'note'>;
  circles: () => Promise<Circles>;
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
    if (opened.state !== 'done' || !(await this.mayHold(card.chat, opened.case))) return readerLines.notAvailable;
    if (!actionsOf(opened.case.status).includes(action)) return copy.movedOn;
    const topic = 'is_topic_message' in card && card.is_topic_message === true ? card.message_thread_id : undefined;
    await this.options.api.sendMessage(card.chat.id, `<a href="tg://user?id=${ctx.from.id}">${escapeHtml(singleLine(ctx.from.first_name))}</a>\n${QUESTIONS[action](reference)}`, {
      ...HTML_OPTIONS,
      disable_notification: true,
      reply_parameters: { message_id: card.message_id, allow_sending_without_reply: true },
      reply_markup: { force_reply: true, selective: true },
      ...(topic === undefined ? {} : { message_thread_id: topic }),
    });
    return undefined;
  }

  /** The answer to a question. It counts for whoever wrote it, if they read the case now. */
  async answer(message: Message, { action, reference, text }: ReaderAnswer): Promise<void> {
    const { chat, from } = message;
    // Telegram does not say who writes in the name of a group or a channel.
    if (message.sender_chat !== undefined) return this.say(message, readerLines.anonymousAdmin);
    if (from === undefined || from.is_bot) return;
    try {
      const opened = await this.options.cases.open(from.id, reference);
      const result = opened.state === 'done' ? await this.write(from, opened.case, action, text ?? '') : opened;
      switch (result.state) {
        case 'done':
          await this.remove(chat.id, message.reply_to_message!.message_id, message.message_id);
          return this.bringUpToDate(result.case);
        case 'not_found':
          // In a group it would tell the others who asked.
          return chat.type === 'private' ? await this.say(message, readerLines.notAvailable) : undefined;
        case 'empty':
          return await this.say(message, readerLines.textOnly);
        case 'too_long':
          return await this.say(message, readerLines.tooLong(text!.length));
        case 'closed':
        case 'not_forward':
          // The question has no answer any more; the words stay for a reply or a note.
          await this.remove(chat.id, message.reply_to_message!.message_id);
          return await this.say(message, caseLines.closed(reference));
      }
    } catch (error) {
      this.failed('feedback_reader_answer_failed', error);
      await this.say(message, readerLines.notSaved);
    }
  }

  private async write(user: User, { reference, status }: ReaderCase, action: AskedAction, text: string): ReturnType<CaseStore['move']> {
    if (!actionsOf(status).includes(action)) return { state: 'closed' };
    const { cases } = this.options;
    const reader = await this.readerOf(user);
    if (action === 'REPLY') return cases.reply(reader, reference, text);
    if (action === 'NOTE') return cases.note(reader, reference, text);
    return cases.move(reader, reference, action, text);
  }

  /** A card stays in its group when a person concerned joins it; then no talk about the case is started there. */
  private async mayHold({ id, type }: { id: number; type: string }, { subjects }: ReaderCase): Promise<boolean> {
    if (type === 'private') return true;
    const { starChamber, countries } = await this.options.circles();
    const group = [starChamber, ...Object.values(countries).flatMap(({ team, confidential }) => [team, confidential])].find((circle) => circle?.place?.chatId === id);
    return group?.members != null && !subjects.some(({ telegramId }) => telegramId !== null && group.members!.has(telegramId));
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
