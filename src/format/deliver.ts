import { GrammyError, type Api } from 'grammy';
import type { Logger } from '../logger';
import { placementOptions, type Placement } from '../services/actions';
import { parseAnswer, sourcesLine, type AnswerSource, type AnswerTier } from './answer';
import { expandableQuote, htmlToPlain, toPlainText, toTelegramHtml } from './html';
import { splitMessage, truncate, TELEGRAM_MAX_TEXT } from '../text';
import { splitHtml } from './split';

type SendApi = Pick<Api, 'sendMessage'>;

/** Tracks the messages one part is sent as: `done` plain chunks are already out, `onChunk` hears of each message sent. */
export interface SendProgress {
  done?: number;
  /** Called after every message that went out, with its id and the number of chunks sent so far for the part. */
  onChunk?: (messageId: number, count: number) => void;
}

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
  progress: SendProgress = {},
): Promise<number> {
  // A retry that already sent plain chunks continues in plain text and never repeats them.
  const resumeAt = progress.done ?? 0;
  if (resumeAt === 0) {
    try {
      const sent = await api.sendMessage(chatId, html, { ...options, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
      progress.onChunk?.(sent.message_id, 1);
      return sent.message_id;
    } catch (error) {
      if (!rejectedHtml(error)) throw error;
      logger.warn({ event: 'answer_html_rejected' }, 'telegram rejected the answer markup, sent as plain text');
    }
  }
  // The plain text can be longer than the HTML (links become "title (url)"), so it may need several messages.
  const pieces = splitMessage(plain);
  if (pieces.length === 0) pieces.push(plain);
  const { reply_markup: keyboard, reply_parameters: replyTo, ...rest } = options;
  let lastId = 0;
  for (const [index, piece] of pieces.entries()) {
    if (index < resumeAt) continue;
    const last = index === pieces.length - 1;
    const sent = await api.sendMessage(chatId, piece, {
      ...rest,
      ...(index === 0 && replyTo !== undefined ? { reply_parameters: replyTo } : {}),
      ...(last && keyboard !== undefined ? { reply_markup: keyboard } : {}),
      link_preview_options: { is_disabled: true },
    });
    lastId = sent.message_id;
    progress.onChunk?.(lastId, index + 1);
  }
  return lastId;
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
    await api.editMessageText(chatId, messageId, truncate(plain, TELEGRAM_MAX_TEXT), { link_preview_options: { is_disabled: true } });
  }
}

export interface DeliverOptions {
  api: SendApi;
  logger: Logger;
  placement: Placement;
  /** Checked before every message; false stops the answer. */
  allowed: () => Promise<boolean>;
  tier: AnswerTier;
  /** For member answers: whether a Notion page may still be read by members; sources it refuses are dropped. */
  memberVisible?: (pageId: string) => boolean;
  /** Called with the id of every message sent, every plain chunk included. */
  sent?: (messageId: number) => void;
}

/**
 * Sends a model answer as one message: the summary, the quiet line of sources
 * and, when the answer has details, the details in an expandable quote. A
 * message past Telegram's limit is split, the quote closed and reopened at
 * each cut.
 */
export async function deliverAnswer(options: DeliverOptions, text: string, sources: readonly AnswerSource[]): Promise<void> {
  const { api, logger, placement, allowed, tier } = options;
  const { summary, details } = parseAnswer(text, tier);
  // A member answer shows only pages members can still read.
  const readable = (list: readonly AnswerSource[]): AnswerSource[] =>
    tier === 'member' && options.memberVisible
      ? list.filter((source) => source.pageId === undefined || options.memberVisible!(source.pageId))
      : [...list];
  const shown = readable(sources);
  const line = sourcesLine(shown);
  const head = [toTelegramHtml(summary), line].filter((piece) => piece.length > 0).join('\n\n');
  const detailsHtml = details === null ? '' : toTelegramHtml(details);
  const html = detailsHtml.length === 0 ? head : `${head}\n\n${expandableQuote(detailsHtml)}`;
  const parts = splitHtml(html);
  for (const [index, part] of parts.entries()) {
    if (!(await allowed())) return;
    // Just before the line goes out, a page that closed meanwhile is dropped from it.
    let body = part;
    let current = shown;
    if (line.length > 0 && tier === 'member' && part.includes(line)) {
      current = readable(shown);
      const fresh = sourcesLine(current);
      if (fresh !== line) body = (fresh.length === 0 ? part.replace(line, '') : part.replace(line, () => fresh)).replace(/\n{3,}/g, '\n\n').trim();
    }
    await sendHtmlPart(
      api,
      logger,
      placement.chatId,
      body,
      placementOptions(index === 0 ? placement : { ...placement, replyTo: undefined }),
      parts.length === 1 ? plainOf(summary, details, current) : undefined,
      { onChunk: (id) => options.sent?.(id) },
    );
  }
}

/** Plain text of a whole one-message answer, from the model's own text. */
function plainOf(summary: string, details: string | null, sources: readonly AnswerSource[]): string {
  const links = sources.slice(0, 3).map((source) => `📄 ${source.workspace === undefined ? '' : `${source.workspace} · `}${source.title} (${source.url})`);
  return [toPlainText(summary), links.join(' · '), details === null ? '' : toPlainText(details)].filter((piece) => piece.length > 0).join('\n\n');
}
