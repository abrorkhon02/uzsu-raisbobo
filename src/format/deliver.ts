import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import { withoutRetry } from '../bot/rateLimitRetry';
import type { Logger } from '../logger';
import type { pageLink } from '../pages/answerPages';
import { placementOptions, type Placement } from '../services/actions';
import { parseAnswer, sourceButtons, type AnswerSource, type AnswerTier } from './answer';
import { DETAILS_TITLE, OPEN_FULL_ANSWER_BUTTON } from '../copy';
import { escapeText, expandableQuote, htmlToPlain, toPlainText, toTelegramHtml } from './html';
import { splitMessage, truncate, visibleLength, TELEGRAM_MAX_TEXT, type Sleep } from '../text';
import { filterLinks, filterPlainLinks, inertAddresses, type LinkPolicy } from './links';
import { splitHtml } from './split';

type SendApi = Pick<Api, 'sendMessage'>;

/** What a part's sender is told, and may ask. */
export interface SendHooks {
  /** Called with the id of every message that went out and the plain text it shows. */
  onSent?: (messageId: number, text: string) => void;
  /** Checked before each plain chunk of the fallback, the first included; false stops the part. */
  allowed?: () => Promise<boolean>;
  /** Applied to each plain chunk after the cut, as the link rule: a cut can leave a new link at a chunk's edge. */
  plainPiece?: (piece: string) => string;
}

export function rejectedHtml(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && /can't parse entities/i.test(error.description);
}

/**
 * Sends one HTML part. When Telegram refuses the markup, the same part goes
 * out once as plain text and `answer_html_rejected` is logged. The plain text
 * has every email address made inert: the HTML shows one only in a code span,
 * which plain text loses.
 */
export async function sendHtmlPart(
  api: SendApi,
  logger: Logger,
  chatId: number,
  html: string,
  options: Omit<NonNullable<Parameters<Api['sendMessage']>[2]>, 'parse_mode' | 'link_preview_options'>,
  plain: string = htmlToPlain(html),
  hooks: SendHooks = {},
): Promise<number> {
  try {
    const sent = await api.sendMessage(chatId, html, { ...options, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    hooks.onSent?.(sent.message_id, plain);
    return sent.message_id;
  } catch (error) {
    if (!rejectedHtml(error)) throw error;
    logger.warn({ event: 'answer_html_rejected' }, 'telegram rejected the answer markup, sent as plain text');
  }
  const pieces = plainPieces(plain, hooks.plainPiece);
  const { reply_markup: keyboard, reply_parameters: replyTo, ...rest } = options;
  let lastId = 0;
  for (const [index, piece] of pieces.entries()) {
    if (hooks.allowed && !(await hooks.allowed())) break;
    const last = index === pieces.length - 1;
    const sent = await api.sendMessage(chatId, piece, {
      ...rest,
      ...(index === 0 && replyTo !== undefined ? { reply_parameters: replyTo } : {}),
      ...(last && keyboard !== undefined ? { reply_markup: keyboard } : {}),
      link_preview_options: { is_disabled: true },
    });
    lastId = sent.message_id;
    hooks.onSent?.(lastId, piece);
  }
  return lastId;
}

/** The plain messages sent for a part Telegram refused as HTML; the plain text can be longer than the HTML (links become "title (url)"), so it may need several. */
export function plainPieces(plain: string, rule?: (piece: string) => string): string[] {
  const fallback = inertAddresses(plain);
  const cut = splitMessage(fallback);
  if (cut.length === 0) cut.push(fallback);
  return rule === undefined ? cut : checkedPieces(cut, rule, splitMessage, (piece) => piece.length);
}

/**
 * Edits a message to HTML; when Telegram refuses the markup, the same edit goes
 * out once as plain text and `answer_html_rejected` is logged. The keyboard is
 * dropped, as with any edit that names none, unless `reply_markup` is given.
 * The plain text has every email address made inert, as in `sendHtmlPart`.
 * Returns the plain text the edit shows.
 */
export async function editHtmlMessage(
  api: Pick<Api, 'editMessageText'>,
  logger: Logger,
  chatId: number,
  messageId: number,
  html: string,
  plain: string = htmlToPlain(html),
  replyMarkup?: { reply_markup: InlineKeyboard },
): Promise<string> {
  try {
    await api.editMessageText(chatId, messageId, html, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...replyMarkup });
    return plain;
  } catch (error) {
    if (!rejectedHtml(error)) throw error;
    logger.warn({ event: 'answer_html_rejected' }, 'telegram rejected the answer markup, sent as plain text');
    const shown = truncate(inertAddresses(plain), TELEGRAM_MAX_TEXT);
    await api.editMessageText(chatId, messageId, shown, { link_preview_options: { is_disabled: true }, ...replyMarkup });
    return shown;
  }
}

/** How a model answer is rendered into messages; see `renderAnswer`. */
export interface AnswerRender {
  tier: AnswerTier;
  /** For member answers: whether a Notion page may still be read by members; sources it refuses are dropped. */
  memberVisible?: (pageId: string) => boolean;
  /** The link rule of this answer: every part sent, HTML and plain, passes it. */
  links: LinkPolicy;
  /** The output screen of this answer, when it has one; see `renderAnswer`. */
  screen?: OutputScreen;
  /** A long answer already stored as a page (`keepAnswer`): only its summary is sent, with the page button; see `renderAnswer`. Never set with a screen. */
  paged?: { summary: string; button: PageButton };
}

/** One message of a rendered answer. */
export interface RenderedMessage {
  html: string;
  /** The plain text the HTML shows, recorded when the HTML goes out. */
  plain: string;
  /** What goes out instead when Telegram refuses the HTML, each piece within Telegram's limit and through the link rule. */
  pieces: readonly string[];
  /** The keyboard of the message, built anew for each attempt, so a source that closed meanwhile is left out. */
  keyboard?: () => InlineKeyboard | undefined;
  /** Whether the keyboard carries the page button. */
  button: boolean;
}

export interface RenderedAnswer {
  messages: readonly RenderedMessage[];
  /** The output screen refused the answer: the only message is its withheld line. */
  withheld: boolean;
}

export interface DeliverOptions extends AnswerRender {
  api: SendApi;
  logger: Logger;
  placement: Placement;
  /** The one guard of this answer, run right before every send attempt: the first, every plain piece and every retry; false stops the answer. */
  allowed: () => Promise<boolean>;
  /** Called with the id and the plain text of every message sent, every plain chunk included; `last` marks the answer's final message. */
  sent?: (messageId: number, text: string, last: boolean) => void;
  /** Makes every send of this answer guarded; see `GuardedRetry`. */
  guarded?: GuardedRetry;
  /**
   * Told what became of the message carrying the page button of `paged`: `sent` with its id once Telegram returned it,
   * `unknown` when its send failed without an answer from Telegram, so it may have gone out. Never called when that
   * message was refused by the guard, never reached, or refused by Telegram: it is then known not to be delivered.
   */
  pageButton?: (outcome: PageButtonOutcome) => void;
}

/** What became of the message carrying a page button; see `DeliverOptions.pageButton`. */
export type PageButtonOutcome = { state: 'sent'; messageId: number } | { state: 'unknown' };

/**
 * The 429 rule of a guarded send. Every message goes out with a signal the
 * transport never retries; a 429 is waited out here instead, at most
 * `maxAttempts` times and only for a `retry_after` up to `maxDelaySeconds`,
 * and the guard runs again after each wait, right before the retry. A refusal
 * then stops the answer as any other refusal does.
 */
export interface GuardedRetry {
  sleep: Sleep;
  maxAttempts: number;
  maxDelaySeconds: number;
}

/** Thrown by a gated sender when the guard refuses a send; it stops the answer quietly. */
class GuardRefused extends Error {}

/** Seconds Telegram asks to wait for a 429, or null for any other error. */
function retryAfter(error: unknown): number | null {
  if (!(error instanceof GrammyError) || error.error_code !== 429) return null;
  return error.parameters.retry_after ?? null;
}

type SendOther = Parameters<Api['sendMessage']>[2];

/**
 * `api` with every sendMessage attempt gated by `allowed`: the guard runs right before each attempt, the first and
 * every retry, and the attempt is made as soon as it answers yes, with no await between. A no throws `GuardRefused`.
 * With `retry`, a 429 is waited out here under its rule; without it the transport's own rule applies. `watch` names
 * the one message whose fate is reported to `outcome`.
 */
function gatedSender(
  api: SendApi,
  allowed: () => Promise<boolean>,
  retry: GuardedRetry | undefined,
  watch: (other: SendOther) => boolean,
  outcome: ((state: PageButtonOutcome) => void) | undefined,
): SendApi {
  return {
    sendMessage: async (chatId, text, other) => {
      const watched = outcome !== undefined && watch(other);
      for (let attempt = 0; ; attempt += 1) {
        if (!(await allowed())) throw new GuardRefused();
        try {
          const sent =
            retry === undefined
              ? await api.sendMessage(chatId, text, other)
              : await api.sendMessage(chatId, text, other, withoutRetry(new AbortController().signal) as unknown as Parameters<Api['sendMessage']>[3]);
          if (watched) outcome?.({ state: 'sent', messageId: sent.message_id });
          return sent;
        } catch (error) {
          // Only an answer from Telegram proves the message did not go out; any other failure leaves it unknown.
          if (watched && !(error instanceof GrammyError)) outcome?.({ state: 'unknown' });
          const wait = retry === undefined ? null : retryAfter(error);
          if (retry === undefined || wait === null || wait > retry.maxDelaySeconds || attempt >= retry.maxAttempts) throw error;
          await retry.sleep(wait * 1000);
        }
      }
    },
  };
}

/** A check on the final text of an answer: `refuses` judges one text, and `withheld` is sent and recorded in place of a refused answer. */
export interface OutputScreen {
  refuses: (text: string) => boolean;
  withheld: string;
}

/**
 * Renders a model answer into its messages: the summary, the quiet line of
 * sources and, when the answer has details, the details in an expandable
 * quote. A message past Telegram's limit is split, the quote closed and
 * reopened at each cut. The sources keyboard rides on the last message and is
 * built when that message is prepared, so a page that closed meanwhile is left
 * out of it.
 *
 * With a `paged` option and no `screen`, only the stored page's summary is
 * rendered, with a button to the page above the source buttons on the last message.
 *
 * With a `screen`, every text the answer would send or record is built first,
 * after every transform (formatting, the link rule, the cut, the plain
 * fallback), and judged: when the screen refuses any of them, the only message
 * is its `withheld` line.
 */
export function renderAnswer(render: AnswerRender, text: string, sources: readonly AnswerSource[]): RenderedAnswer {
  const { tier, links } = render;
  const paged = render.screen === undefined ? (render.paged ?? null) : null;
  const { summary, details } = paged === null ? parseAnswer(text, tier) : { summary: paged.summary, details: null };
  const pieceRule = (piece: string): string => filterPlainLinks(piece, links);
  const message = (html: string, plain: string, keyboard?: () => InlineKeyboard | undefined, button = false): RenderedMessage => ({
    html,
    plain,
    pieces: plainPieces(plain, pieceRule),
    ...(keyboard === undefined ? {} : { keyboard }),
    button,
  });
  const summaryParts = filteredParts(toTelegramHtml(summary), links);
  const detailsHtml = details === null ? '' : toTelegramHtml(details);
  const quote = detailsHtml.length === 0 ? '' : expandableQuote(`<b>${DETAILS_TITLE}</b>\n${detailsHtml}`);
  const lead = summaryParts.slice(0, -1);
  const tail = summaryParts.at(-1) ?? '';
  // The last piece of the summary and the quote, cut at the limit.
  const rest = filteredParts([tail, quote].filter((piece) => piece.length > 0).join('\n\n'), links);
  const single = lead.length === 0 && rest.length === 1;
  const singlePlain = single ? filterPlainLinks(plainOf(summary, details), links) : undefined;
  if (render.screen !== undefined) {
    const { refuses, withheld } = render.screen;
    const outgoing = [...lead, ...rest].flatMap((html) => {
      const plain = singlePlain ?? htmlToPlain(html);
      return [html, plain, ...plainPieces(plain, pieceRule)];
    });
    if (outgoing.some(refuses)) return { messages: [message(escapeText(withheld), withheld)], withheld: true };
  }
  // A member answer shows only pages members can still read.
  const readable = (list: readonly AnswerSource[]): AnswerSource[] =>
    tier === 'member' && render.memberVisible
      ? list.filter((source) => source.pageId === undefined || render.memberVisible!(source.pageId))
      : [...list];
  const keyboard = (): InlineKeyboard | undefined => sourceKeyboard(readable(sources), paged?.button);
  const messages = [
    ...lead.map((html) => message(html, htmlToPlain(html))),
    ...rest.map((html, index) =>
      index === rest.length - 1 ? message(html, singlePlain ?? htmlToPlain(html), keyboard, paged !== null) : message(html, htmlToPlain(html)),
    ),
  ];
  return { messages, withheld: false };
}

/**
 * Sends a model answer as `renderAnswer` renders it, each message through
 * `sendHtmlPart` behind the answer's guard. A stand-in for the answer paths
 * not yet moved onto `AnswerDelivery`.
 *
 * Resolves true when every message of the answer went out, false when the guard stopped it, possibly after some went out.
 */
export async function deliverAnswer(options: DeliverOptions, text: string, sources: readonly AnswerSource[]): Promise<boolean> {
  const { logger, placement, allowed, links } = options;
  // The keyboard of the message that carries the page button, once it is built; that message is watched for `pageButton`.
  let pageKeyboard: InlineKeyboard | undefined;
  const api = gatedSender(options.api, allowed, options.guarded, (other) => pageKeyboard !== undefined && other?.reply_markup === pageKeyboard, options.pageButton);
  const rendered = renderAnswer(options, text, sources);
  if (rendered.withheld) logger.info({ event: 'answer_output_withheld' }, 'answer withheld by its output screen');
  let first = true;
  // Every attempt of `api` runs the guard first, so a send needs no check of its own.
  const send = async (message: RenderedMessage, lastPart: boolean): Promise<boolean> => {
    const replyMarkup = message.keyboard?.();
    if (message.button) pageKeyboard = replyMarkup;
    // The last message of the last part is reported once it is known to be the last: a refused part can go out in several plain pieces.
    let held = null as [number, string] | null;
    try {
      await sendHtmlPart(
        api,
        logger,
        placement.chatId,
        message.html,
        { ...placementOptions(first ? placement : { ...placement, replyTo: undefined }), ...(replyMarkup === undefined ? {} : { reply_markup: replyMarkup }) },
        message.plain,
        {
          onSent: (id, shown) => {
            if (!lastPart) return options.sent?.(id, shown, false);
            if (held !== null) options.sent?.(held[0], held[1], false);
            held = [id, shown];
          },
          plainPiece: (piece) => filterPlainLinks(piece, links),
        },
      );
    } catch (error) {
      if (error instanceof GuardRefused) return false;
      throw error;
    } finally {
      if (held !== null) options.sent?.(held[0], held[1], true);
    }
    first = false;
    return true;
  };
  for (const [index, message] of rendered.messages.entries()) {
    if (!(await send(message, index === rendered.messages.length - 1))) return false;
  }
  return true;
}

/** The inline keyboard of the page button, when there is one, and the source links, one button per row; undefined when there are none. */
function sourceKeyboard(sources: readonly AnswerSource[], page?: PageButton): InlineKeyboard | undefined {
  const buttons = sourceButtons(sources);
  if (buttons.length === 0 && page === undefined) return undefined;
  const keyboard = new InlineKeyboard();
  if (page !== undefined) {
    if (page.kind === 'web_app') keyboard.webApp(OPEN_FULL_ANSWER_BUTTON, page.url);
    else keyboard.url(OPEN_FULL_ANSWER_BUTTON, page.url);
    if (buttons.length > 0) keyboard.row();
  }
  for (const [index, button] of buttons.entries()) {
    keyboard.url(button.text, button.url);
    if (index < buttons.length - 1) keyboard.row();
  }
  return keyboard;
}

/** The button that opens a stored answer page. */
export type PageButton = NonNullable<ReturnType<typeof pageLink>>;

/**
 * The pieces after a cut, each passed through the link rule again: a cut inside
 * a trusted link can leave the rest of it, read on its own, as an untrusted
 * link at the start of the next piece. A piece the rule made longer than
 * Telegram's limit is cut once more, and its pieces are checked the same way.
 */
function checkedPieces(pieces: readonly string[], rule: (piece: string) => string, split: (text: string) => string[], length: (piece: string) => number): string[] {
  return pieces.flatMap((piece) => {
    const checked = rule(piece);
    return length(checked) <= TELEGRAM_MAX_TEXT ? [checked] : split(checked).map(rule);
  });
}

/** Model HTML with the link rule applied, cut to Telegram's limit, and each part checked again after the cut. */
function filteredParts(html: string, links: LinkPolicy): string[] {
  return checkedPieces(splitHtml(filterLinks(html, links)), (part) => filterLinks(part, links), (part) => splitHtml(part), visibleLength);
}

/** Plain text of a whole one-message answer, from the model's own text. */
function plainOf(summary: string, details: string | null): string {
  return [toPlainText(summary), details === null ? '' : toPlainText(details)].filter((piece) => piece.length > 0).join('\n\n');
}
