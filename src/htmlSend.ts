import { InlineKeyboard, type Api } from 'grammy';
import { sendHtmlPart } from './format/deliver';
import { splitHtml } from './format/split';
import type { Logger } from './logger';

/** A button that opens a link. */
export interface LinkButton {
  label: string;
  url: string;
}

/**
 * Sends a message written as Telegram HTML to a chat, in a topic when given,
 * in parts of at most 4096 visible characters. Markup Telegram refuses goes
 * out as plain text. A link button goes under the last part.
 */
export async function sendHtmlText(
  api: Pick<Api, 'sendMessage'>,
  logger: Logger,
  chatId: number,
  threadId: number | undefined,
  html: string,
  button?: LinkButton,
  onSent?: (messageId: number) => void,
): Promise<void> {
  const parts = splitHtml(html);
  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1;
    await sendHtmlPart(api, logger, chatId, part, {
      ...(threadId === undefined ? {} : { message_thread_id: threadId }),
      ...(last && button ? { reply_markup: new InlineKeyboard().url(button.label, button.url) } : {}),
    }, undefined, onSent === undefined ? {} : { onSent });
  }
}
