import type { Api } from 'grammy';
import type { Message } from 'grammy/types';
import type { BotContext } from '../bot/context';
import { feedbackCopy as copy } from './copy';

// How Rais answers a press on a card of a sent case and a message about one, for readers and senders alike.

type Failed = (event: string, error: unknown) => void;

/** Answers a press with what `work` returns, also when it fails. */
export async function answerPress(ctx: BotContext, work: () => Promise<string | undefined>, failed: Failed): Promise<void> {
  let said: string | undefined;
  try {
    said = await work();
  } catch (error) {
    failed('feedback_press_failed', error);
    said = copy.failed;
  }
  await ctx.answerCallbackQuery(said === undefined ? {} : { text: said }).catch((error: unknown) => failed('feedback_answer_failed', error));
}

/** Answers a message with one line, in its topic. */
export async function answerMessage(api: Pick<Api, 'sendMessage'>, message: Message, text: string, failed: Failed): Promise<void> {
  const { chat, message_id: id, is_topic_message: inTopic, message_thread_id: topic } = message;
  await api
    .sendMessage(chat.id, text, {
      disable_notification: true,
      reply_parameters: { message_id: id, allow_sending_without_reply: true },
      ...(inTopic === true && topic !== undefined ? { message_thread_id: topic } : {}),
    })
    .catch((error: unknown) => failed('feedback_answer_failed', error));
}
