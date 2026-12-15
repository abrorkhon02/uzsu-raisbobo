import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import { DETAILS_BUTTON, MORE_BUTTON } from '../copy';
import type { Logger } from '../logger';
import { placementOptions, type Placement } from '../services/actions';
import { parseAnswer, sourcesLine, type AnswerSource, type AnswerTier } from './answer';
import { detailsData, moreData, type DetailsStore } from './detailsStore';
import { htmlToPlain, toPlainText, toTelegramHtml } from './html';
import { splitHtml } from './split';

type SendApi = Pick<Api, 'sendMessage'>;

export function rejectedHtml(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && /can't parse entities/i.test(error.description);
}

/**
 * Sends one HTML part. When Telegram refuses the markup, the same part goes
 * out once as plain text and `answer_html_rejected` is logged.
 */
export async function sendHtmlPart(
  api: SendApi,
  logger: Logger,
  chatId: number,
  html: string,
  options: Omit<NonNullable<Parameters<Api['sendMessage']>[2]>, 'parse_mode' | 'link_preview_options'>,
  plain: string = htmlToPlain(html),
): Promise<number> {
  try {
    const sent = await api.sendMessage(chatId, html, { ...options, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    return sent.message_id;
  } catch (error) {
    if (!rejectedHtml(error)) throw error;
    logger.warn({ event: 'answer_html_rejected' }, 'telegram rejected the answer markup, sent as plain text');
    const sent = await api.sendMessage(chatId, plain, { ...options, link_preview_options: { is_disabled: true } });
    return sent.message_id;
  }
}

/**
 * Edits a message to HTML; when Telegram refuses the markup, the same edit goes
 * out once as plain text and `answer_html_rejected` is logged. The keyboard is
 * dropped, as with any edit that names none.
 */
export async function editHtmlMessage(
  api: Pick<Api, 'editMessageText'>,
  logger: Logger,
  chatId: number,
  messageId: number,
  html: string,
  plain: string = htmlToPlain(html),
): Promise<void> {
  try {
    await api.editMessageText(chatId, messageId, html, { parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
  } catch (error) {
    if (!rejectedHtml(error)) throw error;
    logger.warn({ event: 'answer_html_rejected' }, 'telegram rejected the answer markup, sent as plain text');
    await api.editMessageText(chatId, messageId, plain, { link_preview_options: { is_disabled: true } });
  }
}

export interface DeliverOptions {
  api: SendApi;
  logger: Logger;
  placement: Placement;
  /** Checked before every message; false stops the answer. */
  allowed: () => Promise<boolean>;
  tier: AnswerTier;
  askerId: number;
  store: DetailsStore;
  now: () => number;
  /** Called with the id of every message sent. */
  sent?: (messageId: number) => void;
}

/**
 * Sends a model answer: the summary and the quiet line of sources first, with
 * a Details button when the answer has details, which stay in the store until
 * the button is pressed.
 */
export async function deliverAnswer(options: DeliverOptions, text: string, sources: readonly AnswerSource[]): Promise<void> {
  const { api, logger, placement, allowed, tier, askerId, store } = options;
  const { summary, details } = parseAnswer(text, tier);
  const line = sourcesLine(sources);
  const summaryHtml = [toTelegramHtml(summary), line].filter((piece) => piece.length > 0).join('\n\n');
  const parts = splitHtml(summaryHtml);
  const detailParts = details === null ? [] : splitHtml(toTelegramHtml(details));
  const id =
    detailParts.length === 0
      ? null
      : store.add({ chatId: placement.chatId, ...(placement.threadId === undefined ? {} : { threadId: placement.threadId }), askerId, tier, parts: detailParts }, options.now());
  try {
    for (const [index, part] of parts.entries()) {
      if (!(await allowed())) {
        if (id !== null) store.remove(id);
        return;
      }
      const last = index === parts.length - 1;
      const messageId = await sendHtmlPart(
        api,
        logger,
        placement.chatId,
        part,
        {
          ...placementOptions(index === 0 ? placement : { ...placement, replyTo: undefined }),
          ...(last && id !== null ? { reply_markup: new InlineKeyboard().text(DETAILS_BUTTON, detailsData(id)) } : {}),
        },
        index === 0 && parts.length === 1 ? plainOf(summary, sources) : undefined,
      );
      options.sent?.(messageId);
      if (last && id !== null) {
        const entry = store.get(id, options.now());
        if (entry) entry.summaryMessageId = messageId;
      }
    }
  } catch (error) {
    if (id !== null) store.remove(id);
    throw error;
  }
}

/** Plain text of a whole one-message summary, from the model's own text. */
function plainOf(summary: string, sources: readonly AnswerSource[]): string {
  const links = sources.slice(0, 3).map((source) => `📄 ${source.title} (${source.url})`);
  return [toPlainText(summary), links.join(' · ')].filter((piece) => piece.length > 0).join('\n\n');
}

/** Sends part `n` of stored details as a reply, with More when another part follows. */
export async function sendDetailsPart(
  api: SendApi,
  logger: Logger,
  entryId: string,
  parts: readonly string[],
  n: number,
  chatId: number,
  threadId: number | undefined,
  replyTo: number,
): Promise<number> {
  const more = n + 1 < parts.length;
  return sendHtmlPart(api, logger, chatId, parts[n]!, {
    ...placementOptions({ chatId, ...(threadId === undefined ? {} : { threadId }), replyTo }),
    ...(more ? { reply_markup: new InlineKeyboard().text(MORE_BUTTON, moreData(entryId, n + 1)) } : {}),
  });
}
