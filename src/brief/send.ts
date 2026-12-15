import { InlineKeyboard, type Api } from 'grammy';
import { briefText } from '../copy';
import { sendHtmlPart } from '../format/deliver';
import { expandableQuote } from '../format/html';
import { splitHtml } from '../format/split';
import { logError, type Logger } from '../logger';
import { safeUrl } from '../reminders/html';
import type { BriefMessage } from './types';

export interface BriefSendOptions {
  api: Pick<Api, 'sendMessage'>;
  logger: Logger;
  /** Checked before each message after the first; false stops the brief. */
  allowed?: () => Promise<boolean>;
}

/**
 * Sends a brief to a private chat: the summary, with the team lists in an
 * expandable quote when there are any, and an "Open Linear" button when the
 * workspace is known. Markup Telegram refuses goes out as plain text.
 */
export async function sendBrief(options: BriefSendOptions, chatId: number, message: BriefMessage): Promise<void> {
  const details = message.details === null || message.details.trim() === '' ? null : message.details;
  const parts = splitHtml(details === null ? message.summary : `${message.summary}\n\n${expandableQuote(details)}`);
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
  let delivered = false;
  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1;
    if (index > 0 && options.allowed && !(await options.allowed())) return;
    try {
      await sendHtmlPart(options.api, options.logger, chatId, part, last && hasLink ? { reply_markup: keyboard } : {}, undefined, {
        onSent: () => {
          delivered = true;
        },
        ...(options.allowed ? { allowed: options.allowed } : {}),
      });
    } catch (error) {
      // Once anything is out, throwing would make the next tick send the whole brief again.
      if (!delivered) throw error;
      logError(options.logger, error, 'brief_part_failed');
      return;
    }
  }
}
