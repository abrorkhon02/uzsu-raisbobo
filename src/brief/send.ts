import { InlineKeyboard, type Api } from 'grammy';
import { briefText } from '../copy';
import { sendHtmlPart } from '../format/deliver';
import { splitHtml } from '../format/split';
import { TELEGRAM_MAX_TEXT, visibleLength } from '../text';
import { logError, type Logger } from '../logger';
import { safeUrl } from '../reminders/html';
import type { BriefMessage } from './types';

export interface BriefSendOptions {
  api: Pick<Api, 'sendMessage'>;
  logger: Logger;
  /** Sends one part in place of the plain API send, with the keyboard of the last part; false stops the brief. Throws when Telegram refuses. */
  part?: (html: string, keyboard: InlineKeyboard | undefined) => Promise<boolean>;
}

/**
 * Sends a brief to a private chat: the summary, then the folded detail blocks
 * (one per team), packed into messages of at most Telegram's limit without ever
 * cutting inside a block, and the Linear link buttons on the last message.
 * Markup Telegram refuses goes out as plain text.
 */
export async function sendBrief(options: BriefSendOptions, chatId: number, message: BriefMessage): Promise<void> {
  const blocks = message.details.map((block) => block.trim()).filter((block) => block.length > 0);
  const parts = packBrief(message.summary, blocks);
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
    try {
      if (options.part !== undefined) {
        if (!(await options.part(part, last && hasLink ? keyboard : undefined))) return;
        delivered = true;
      } else {
        await sendHtmlPart(options.api, options.logger, chatId, part, last && hasLink ? { reply_markup: keyboard } : {}, undefined, {
          onSent: () => {
            delivered = true;
          },
        });
      }
    } catch (error) {
      // Once anything is out, throwing would make the next tick send the whole brief again.
      if (!delivered) throw error;
      logError(options.logger, error, 'brief_part_failed');
      return;
    }
  }
}

/**
 * Packs the summary and the whole detail blocks into messages of at most
 * `limit` visible characters. Blocks are never cut: a block that does not fit
 * starts the next message. Only a single block larger than the limit is split.
 */
function packBrief(summary: string, blocks: readonly string[], limit = TELEGRAM_MAX_TEXT): string[] {
  const pieces = [...splitHtml(summary, limit), ...blocks.flatMap((block) => (visibleLength(block) > limit ? splitHtml(block, limit) : [block]))];
  const parts: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (current === '') current = piece;
    else if (visibleLength(current) + 2 + visibleLength(piece) <= limit) current = `${current}\n\n${piece}`;
    else {
      parts.push(current);
      current = piece;
    }
  }
  if (current !== '') parts.push(current);
  return parts;
}
