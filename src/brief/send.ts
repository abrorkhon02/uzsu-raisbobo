import { InlineKeyboard, type Api } from 'grammy';
import { briefText, DETAILS_BUTTON } from '../copy';
import { detailsData, type DetailsStore } from '../format/detailsStore';
import { sendHtmlPart } from '../format/deliver';
import { splitHtml } from '../format/split';
import type { Logger } from '../logger';
import { safeUrl } from '../reminders/html';
import type { BriefMessage } from './types';

export interface BriefSendOptions {
  api: Pick<Api, 'sendMessage'>;
  logger: Logger;
  details: DetailsStore;
  now: () => number;
}

/**
 * Sends a brief to a private chat: the summary, with a Details button when
 * there are team lists and an "Open Linear" button when the workspace is
 * known. The lists wait in the details store for the button, like the details
 * of an answer. Markup Telegram refuses goes out as plain text.
 */
export async function sendBrief(options: BriefSendOptions, chatId: number, message: BriefMessage): Promise<void> {
  const parts = splitHtml(message.summary);
  const detailParts = message.details === null ? [] : splitHtml(message.details);
  const id =
    detailParts.length === 0 ? null : options.details.add({ chatId, askerId: chatId, tier: 'exec', origin: 'brief', parts: detailParts }, options.now());
  const url = message.linearUrl === null ? null : safeUrl(message.linearUrl);
  const links = (message.linearLinks ?? []).flatMap((entry) => {
    const safe = safeUrl(entry.url);
    return safe === null ? [] : [{ label: entry.label, url: safe }];
  });
  const perCountry = links.length > 0;
  const hasLink = perCountry || url !== null;
  const keyboard = new InlineKeyboard();
  if (id !== null) keyboard.text(DETAILS_BUTTON, detailsData(id));
  if (perCountry) {
    // Details keeps its own row; the country links share the next one.
    if (id !== null) keyboard.row();
    for (const entry of links) keyboard.url(entry.label, entry.url);
  } else if (url !== null) keyboard.url(briefText.openLinear, url);
  try {
    for (const [index, part] of parts.entries()) {
      const last = index === parts.length - 1;
      const messageId = await sendHtmlPart(options.api, options.logger, chatId, part, last && (id !== null || hasLink) ? { reply_markup: keyboard } : {});
      if (last && id !== null) {
        const entry = options.details.get(id, options.now());
        if (entry) entry.summaryMessageId = messageId;
      }
    }
  } catch (error) {
    if (id !== null) options.details.remove(id);
    throw error;
  }
}
