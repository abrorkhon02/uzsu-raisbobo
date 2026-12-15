import { InlineKeyboard, type Api } from 'grammy';
import { briefText } from '../copy';
import { sendHtmlPart } from '../format/deliver';
import { expandableQuote } from '../format/html';
import { splitHtml } from '../format/split';
import type { Logger } from '../logger';
import { safeUrl } from '../reminders/html';
import type { BriefMessage } from './types';

export interface BriefSendOptions {
  api: Pick<Api, 'sendMessage'>;
  logger: Logger;
}

/**
 * Sends a brief to a private chat: the summary, with the team lists in an
 * expandable quote when there are any, and an "Open Linear" button when the
 * workspace is known. Markup Telegram refuses goes out as plain text.
 */
export async function sendBrief(options: BriefSendOptions, chatId: number, message: BriefMessage): Promise<void> {
  const parts = splitHtml(message.details === null ? message.summary : `${message.summary}\n\n${expandableQuote(message.details)}`);
  const url = message.linearUrl === null ? null : safeUrl(message.linearUrl);
  const links = (message.linearLinks ?? []).flatMap((entry) => {
    const safe = safeUrl(entry.url);
    return safe === null ? [] : [{ label: entry.label, url: safe }];
  });
  const perCountry = links.length > 0;
  const hasLink = perCountry || url !== null;
  const keyboard = new InlineKeyboard();
  if (perCountry) for (const entry of links) keyboard.url(entry.label, entry.url);
  else if (url !== null) keyboard.url(briefText.openLinear, url);
  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1;
    await sendHtmlPart(options.api, options.logger, chatId, part, last && hasLink ? { reply_markup: keyboard } : {});
  }
}
