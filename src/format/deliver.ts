import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import { DETAILS_BUTTON, MORE_BUTTON } from '../copy';
import type { Logger } from '../logger';
import { placementOptions, type Placement } from '../services/actions';
import { parseAnswer, sourcesLine, type AnswerSource, type AnswerTier } from './answer';
import { detailsData, moreData, type DetailsStore } from './detailsStore';
import { htmlToPlain, toPlainText, toTelegramHtml } from './html';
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
  askerId: number;
  store: DetailsStore;
  now: () => number;
  /** For member answers: whether a Notion page may still be read by members; sources it refuses are dropped. */
  memberVisible?: (pageId: string) => boolean;
  /** Called with the id of every message sent, every plain chunk included. */
  sent?: (messageId: number) => void;
}

/**
 * Sends a model answer: the summary and the quiet line of sources first, with
 * a Details button when the answer has details, which stay in the store until
 * the button is pressed.
 */
export async function deliverAnswer(options: DeliverOptions, text: string, sources: readonly AnswerSource[], retrievedPageIds: readonly string[] = []): Promise<void> {
  const { api, logger, placement, allowed, tier, askerId, store } = options;
  const { summary, details } = parseAnswer(text, tier);
  // A member answer shows, and keeps for Details, only pages members can still read.
  const readable = (list: readonly AnswerSource[]): AnswerSource[] =>
    tier === 'member' && options.memberVisible
      ? list.filter((source) => source.pageId === undefined || options.memberVisible!(source.pageId))
      : [...list];
  const shown = readable(sources);
  const line = sourcesLine(shown);
  // Every page the knowledge tools returned counts for the press recheck, not only the cited sources.
  const pageIds =
    tier === 'member'
      ? [...new Set([...shown.flatMap((source) => (source.pageId === undefined ? [] : [source.pageId])), ...retrievedPageIds])]
      : [];
  const summaryHtml = [toTelegramHtml(summary), line].filter((piece) => piece.length > 0).join('\n\n');
  const parts = splitHtml(summaryHtml);
  const detailParts = details === null ? [] : splitHtml(toTelegramHtml(details));
  const id =
    detailParts.length === 0
      ? null
      : store.add({ chatId: placement.chatId, ...(placement.threadId === undefined ? {} : { threadId: placement.threadId }), askerId, tier, origin: 'answer', parts: detailParts, ...(pageIds.length > 0 ? { pageIds } : {}) }, options.now());
  try {
    for (const [index, part] of parts.entries()) {
      if (!(await allowed())) {
        if (id !== null) store.remove(id);
        return;
      }
      const last = index === parts.length - 1;
      // Just before the line goes out, a page that closed meanwhile is dropped from it.
      let body = part;
      let current = shown;
      if (last && line.length > 0 && tier === 'member') {
        current = readable(shown);
        const fresh = sourcesLine(current);
        if (fresh !== line && part.endsWith(line)) body = fresh.length === 0 ? part.slice(0, -line.length).trimEnd() : `${part.slice(0, -line.length)}${fresh}`;
      }
      const messageId = await sendHtmlPart(
        api,
        logger,
        placement.chatId,
        body,
        {
          ...placementOptions(index === 0 ? placement : { ...placement, replyTo: undefined }),
          ...(last && id !== null ? { reply_markup: new InlineKeyboard().text(DETAILS_BUTTON, detailsData(id)) } : {}),
        },
        index === 0 && parts.length === 1 ? plainOf(summary, current) : undefined,
        { onChunk: (id) => options.sent?.(id) },
      );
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
  const links = sources.slice(0, 3).map((source) => `📄 ${source.workspace === undefined ? '' : `${source.workspace} · `}${source.title} (${source.url})`);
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
  progress?: SendProgress,
): Promise<number> {
  const more = n + 1 < parts.length;
  return sendHtmlPart(
    api,
    logger,
    chatId,
    parts[n]!,
    {
      ...placementOptions({ chatId, ...(threadId === undefined ? {} : { threadId }), replyTo }),
      ...(more ? { reply_markup: new InlineKeyboard().text(MORE_BUTTON, moreData(entryId, n + 1)) } : {}),
    },
    undefined,
    progress,
  );
}
