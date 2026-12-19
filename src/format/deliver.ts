import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import type { Logger } from '../logger';
import { placementOptions, type Placement } from '../services/actions';
import { parseAnswer, sourceButtons, type AnswerSource, type AnswerTier } from './answer';
import { CODE_ANSWER_MARKER, DETAILS_TITLE } from '../copy';
import { maskSecrets } from '../github/code';
import { expandableQuote, htmlToPlain, toPlainText, toTelegramHtml } from './html';
import { realSleep, splitMessage, truncate, visibleLength, TELEGRAM_MAX_TEXT, type Sleep } from '../text';
import { filterLinks, filterPlainLinks, inertAddresses, normalizeForLinks, type LinkPolicy } from './links';
import { splitHtml } from './split';

type SendApi = Pick<Api, 'sendMessage'>;
type PlainSendOptions = NonNullable<Parameters<Api['sendMessage']>[2]>;

/**
 * Whether a message's text, as Telegram shows it (leading space trimmed), has the code-reply marker as its whole first
 * line. This is how a bot message is known as a code reply once its id is gone; ordinary replies never pass it, as
 * `withoutMarkerLine` drops such a line from them.
 */
export function startsWithCodeMarker(text: string): boolean {
  return text.trimStart().split('\n', 1)[0]!.trim() === CODE_ANSWER_MARKER;
}

/** Plain text of an ordinary message without leading lines that are the code-reply marker. */
export function withoutMarkerLine(text: string): string {
  let out = text;
  while (startsWithCodeMarker(out)) {
    const start = out.trimStart();
    const cut = start.indexOf('\n');
    out = cut < 0 ? '' : start.slice(cut + 1);
  }
  return out;
}

/** The text Telegram shows for a piece of our HTML: tags off, entities decoded. */
function shownText(html: string): string {
  return html.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

/**
 * HTML of an ordinary message without leading shown lines that are the code-reply marker; every tag is kept.
 * `stripped` is true only when a marker line was removed; HTML without one comes back unchanged.
 */
function withoutMarkerHtml(html: string): { html: string; stripped: boolean } {
  let out = html;
  let stripped = false;
  while (startsWithCodeMarker(shownText(out))) {
    stripped = true;
    let dropping = true;
    out = (out.match(/<[^>]*>|[^<]+/g) ?? [])
      .map((token) => {
        if (!dropping || token.startsWith('<')) return token;
        const cut = token.indexOf('\n');
        if (cut < 0) return '';
        dropping = false;
        return token.slice(cut + 1);
      })
      .join('');
  }
  if (!stripped) return { html, stripped };
  // A tag pair the dropped line leaves empty goes too.
  let before: string;
  do {
    before = out;
    out = out.replace(/<([a-z-]+)(?:\s[^>]*)?><\/\1>/g, '');
  } while (out !== before);
  return { html: out, stripped };
}

/** What a part's sender is told, and may ask. */
export interface SendHooks {
  /** Called with the id of every message that went out and the plain text it shows. */
  onSent?: (messageId: number, text: string) => void;
  /** Checked before each further plain chunk; false stops the part. */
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
  // The plain text can be longer than the HTML (links become "title (url)"), so it may need several messages.
  const fallback = inertAddresses(plain);
  const cut = splitMessage(fallback);
  if (cut.length === 0) cut.push(fallback);
  const pieces = hooks.plainPiece === undefined ? cut : checkedPieces(cut, hooks.plainPiece, splitMessage, (piece) => piece.length).filter((piece) => piece.trim().length > 0);
  const { reply_markup: keyboard, reply_parameters: replyTo, ...rest } = options;
  let lastId = 0;
  for (const [index, piece] of pieces.entries()) {
    if (index > 0 && hooks.allowed && !(await hooks.allowed())) break;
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

export interface DeliverOptions {
  api: SendApi;
  logger: Logger;
  placement: Placement;
  /** Checked before every message; false stops the answer. */
  allowed: () => Promise<boolean>;
  tier: AnswerTier;
  /** For member answers: whether a Notion page may still be read by members; sources it refuses are dropped. */
  memberVisible?: (pageId: string) => boolean;
  /** Called with the id and the plain text of every message sent, every plain chunk included, unless `record` is false. */
  sent?: (messageId: number, text: string) => void;
  /** Called with the id of every message sent, whatever `record` says. */
  delivered?: (messageId: number) => void;
  /** False keeps the reply out of chat memory and later turns: `sent` is never called. */
  record?: boolean;
  /**
   * True sends the text as written, in plain text with no parse mode: no marker stripping, folding, truncation or
   * silence sentinel. See `deliverVerbatim`.
   */
  verbatim?: boolean;
  /** For a verbatim reply: what its sender adds to every send. */
  hooks?: VerbatimHooks;
  /** The link rule of this answer: every part sent, HTML and plain, passes it. */
  links: LinkPolicy;
}

/** What the sender of a verbatim reply adds to the pipeline; every hook is optional. */
export interface VerbatimHooks {
  /** The first line of every message. */
  heading?: string;
  /**
   * Checked right before every send, a repeat after flood control included. False withholds the reply: in place of
   * the first message `withheld` is sent and nothing after it; after the first, nothing more is sent.
   */
  released?: (part: number) => Promise<boolean>;
  /** Sent in place of the first message of a withheld reply. */
  withheld?: string;
  /** Sends one message once, the transport's own retry off; resolves to its id. By default one `sendMessage`. */
  send?: (text: string, extra: PlainSendOptions) => Promise<number>;
  /** For an error `send` threw: the milliseconds to wait before the message is checked and sent again, or null to throw it. */
  retryAfter?: (error: unknown, attempt: number) => number | null;
  sleep?: Sleep;
}

/**
 * Sends a model answer: the summary, the quiet line of sources and, when the
 * answer has details, the details in an expandable quote. A message past
 * Telegram's limit is split, the quote closed and reopened at each cut. The
 * sources line is built when it is sent, so a page that closed meanwhile is
 * left out of it.
 */
export async function deliverAnswer(options: DeliverOptions, text: string, sources: readonly AnswerSource[]): Promise<void> {
  if (options.verbatim === true) return deliverVerbatim(options, text);
  const { api, logger, placement, allowed, tier, links } = options;
  const { summary, details } = parseAnswer(text, tier);
  // A member answer shows only pages members can still read.
  const readable = (list: readonly AnswerSource[]): AnswerSource[] =>
    tier === 'member' && options.memberVisible
      ? list.filter((source) => source.pageId === undefined || options.memberVisible!(source.pageId))
      : [...list];
  const summaryParts = filteredParts(toTelegramHtml(summary), links);
  const detailsHtml = details === null ? '' : toTelegramHtml(details);
  const quote = detailsHtml.length === 0 ? '' : expandableQuote(`<b>${DETAILS_TITLE}</b>\n${detailsHtml}`);
  const lead = summaryParts.slice(0, -1);
  const tail = summaryParts.at(-1) ?? '';
  const rest = filteredParts([tail, quote].filter((piece) => piece.length > 0).join('\n\n'), links);
  const single = lead.length === 0 && rest.length === 1;
  // No ordinary message opens with the code-reply marker line, so the marker never classifies one as a code reply.
  // A part left empty without that line is dropped here, before the sources buttons are given to the last part.
  const parts = [...lead, ...rest]
    .map((part) => withoutMarkerHtml(part))
    .filter((entry) => shownText(entry.html).trim().length > 0);
  let first = true;
  const send = async ({ html, stripped }: { html: string; stripped: boolean }, plain?: string, replyMarkup?: InlineKeyboard): Promise<boolean> => {
    if (!(await allowed())) return false;
    await sendHtmlPart(
      api,
      logger,
      placement.chatId,
      html,
      { ...placementOptions(first ? placement : { ...placement, replyTo: undefined }), ...(replyMarkup === undefined ? {} : { reply_markup: replyMarkup }) },
      // A part that lost the marker line falls back to, and is recorded as, the plain text of the HTML sent.
      plain === undefined || stripped ? undefined : withoutMarkerLine(plain),
      {
        onSent: (id, shown) => {
          options.delivered?.(id);
          if (options.record !== false) options.sent?.(id, shown);
        },
        allowed,
        plainPiece: (piece) => withoutMarkerLine(filterPlainLinks(piece, links)),
      },
    );
    first = false;
    return true;
  };
  for (const [index, entry] of parts.entries()) {
    const last = index === parts.length - 1;
    // The sources buttons are built for the last part when it goes out: a page that closed meanwhile is left out.
    const keyboard = last ? sourceKeyboard(readable(sources)) : undefined;
    if (!(await send(entry, single ? filterPlainLinks(plainOf(summary, details), links) : undefined, keyboard))) return;
  }
}

/**
 * Sends a reply as written, through the same steps as an ordinary answer's plain text: the link rule on the whole
 * text, the cut to Telegram's limit, and the link rule again on every part (a cut can leave a new link at a part's
 * edge; a part the rule made too long is cut again and checked the same way). The text is first normalized exactly as
 * the link rule reads it, so a credential that invisible characters or combining marks had broken is whole, and
 * credentials are masked before the link rule (which
 * can rewrite a URL's user info past the mask's reach) and again on the exact text of every message right before it
 * is sent. Access, and the hooks' release, are checked before every send.
 */
async function deliverVerbatim(options: DeliverOptions, text: string): Promise<void> {
  const { api, placement, allowed, links } = options;
  const hooks = options.hooks ?? {};
  const head = hooks.heading === undefined ? '' : `${hooks.heading}\n`;
  const send = hooks.send ?? (async (body: string, extra: PlainSendOptions) => (await api.sendMessage(placement.chatId, body, extra)).message_id);
  const parts = verbatimParts(text, links, TELEGRAM_MAX_TEXT - head.length);
  for (const [index, part] of parts.entries()) {
    const first = index === 0;
    const extra: PlainSendOptions = { ...placementOptions(first ? placement : { ...placement, replyTo: undefined }), link_preview_options: { is_disabled: true } };
    for (let attempt = 0; ; attempt += 1) {
      if (!(await allowed())) return;
      const released = hooks.released === undefined || (await hooks.released(index));
      if (!released && (!first || hooks.withheld === undefined)) return;
      const outbound = maskSecrets(`${head}${released ? part : hooks.withheld}`);
      let messageId: number;
      try {
        messageId = await send(outbound, extra);
      } catch (error) {
        const wait = hooks.retryAfter?.(error, attempt) ?? null;
        if (wait === null) throw error;
        await (hooks.sleep ?? realSleep)(wait);
        continue;
      }
      options.delivered?.(messageId);
      if (options.record !== false) options.sent?.(messageId, outbound);
      if (!released) return;
      break;
    }
  }
}

/** Passes of the link rule and the mask over one part before it is taken as settled. */
const SETTLE_PASSES = 3;
/** Cuts of a part the rule made too long before it is sent as it is. */
const MAX_RECUTS = 3;

/**
 * A verbatim text as the parts it is sent in, each no longer than `room`: normalized as the link rule reads text
 * (`normalizeForLinks`: format and control characters and stray combining marks removed), then each part through the
 * mask and then the link rule.
 */
function verbatimParts(text: string, links: LinkPolicy, room: number): string[] {
  const settle = (piece: string): string => {
    let current = filterPlainLinks(maskSecrets(piece), links);
    for (let pass = 1; pass < SETTLE_PASSES; pass += 1) {
      const next = filterPlainLinks(maskSecrets(current), links);
      if (next === current) break;
      current = next;
    }
    return current;
  };
  const cut = (whole: string, depth: number): string[] =>
    splitMessage(whole, room).flatMap((piece) => {
      const checked = settle(piece);
      return checked.length <= room || depth >= MAX_RECUTS ? [checked] : cut(checked, depth + 1);
    });
  return cut(settle(normalizeForLinks(text)), 0);
}

/** The inline keyboard of source links, one button per row; undefined when there are none. */
function sourceKeyboard(sources: readonly AnswerSource[]): InlineKeyboard | undefined {
  const buttons = sourceButtons(sources);
  if (buttons.length === 0) return undefined;
  const keyboard = new InlineKeyboard();
  for (const [index, button] of buttons.entries()) {
    keyboard.url(button.text, button.url);
    if (index < buttons.length - 1) keyboard.row();
  }
  return keyboard;
}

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
