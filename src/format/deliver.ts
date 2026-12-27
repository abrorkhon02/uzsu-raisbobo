import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import type { Logger } from '../logger';
import type { pageLink } from '../pages/answerPages';
import { MAX_SOURCE_BUTTON_CHARS, MAX_SOURCES, parseAnswer, sourceButtons, type AnswerSource, type AnswerTier, type SourceButton } from './answer';
import { appAddress } from './appLinks';
import { BROWSER_BUTTON, DETAILS_TITLE, OPEN_FULL_ANSWER_BUTTON, OPEN_IN_BROWSER_BUTTON, OPEN_IN_RAIS_BUTTON } from '../copy';
import { escapeText, expandableQuote, htmlToPlain, toPlainText, toTelegramHtml } from './html';
import { splitMessage, truncate, visibleLength, TELEGRAM_MAX_TEXT } from '../text';
import { filterLinks, filterPlainLinks, withinEntityLimit, type LinkPolicy } from './links';
import { listedSources, type MemberPage } from './sources';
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
 * out once as plain text and `answer_html_rejected` is logged.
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
  const cut = splitMessage(plain);
  if (cut.length === 0) cut.push(plain);
  return rule === undefined ? cut : checkedPieces(cut, rule, splitMessage, (piece) => piece.length);
}

/**
 * Edits a message to HTML; when Telegram refuses the markup, the same edit goes
 * out once as plain text and `answer_html_rejected` is logged. The keyboard is
 * dropped, as with any edit that names none, unless `reply_markup` is given.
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
    const shown = truncate(plain, TELEGRAM_MAX_TEXT);
    await api.editMessageText(chatId, messageId, shown, { link_preview_options: { is_disabled: true }, ...replyMarkup });
    return shown;
  }
}

/** How a model answer is rendered into messages; see `renderAnswer`. */
export interface AnswerRender {
  tier: AnswerTier;
  /** For member answers and posts: the Notion pages members may read now; other pages are left out of the sources, and every page without it. */
  memberPage?: MemberPage;
  /** A post, which a whole group reads: its sources are judged as a member's; see `SourceReader`. */
  posted?: boolean;
  /** The answer to a person's question, whose Linear tasks get their own rows (`taskButtons`); never set for what nobody asked. */
  taskRows?: true;
  /** The link rule of this answer: every part sent, HTML and plain, passes it. */
  links: LinkPolicy;
  /** The button that opens the app at what a source's or a task's address leads to, or null; set by the delivery, which knows the chat. */
  appButton?: (address: string) => PageButton | null;
  /** The output screen of this answer, when it has one; see `renderAnswer`. */
  screen?: OutputScreen;
  /** A long answer already stored as a page (`keepAnswer`): only its summary is sent, with the page button; see `renderAnswer`. Never set with a screen. */
  /** `newGroupPage` is the id of a group page stored for this answer, deleted by the delivery when its button never went out. */
  paged?: { summary: string; button: PageButton; newGroupPage?: string };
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
 * A post without a page goes out whole: the group has no other place to read the rest.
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
  const { summary, details } = paged === null ? parseAnswer(text, tier, render.posted === true ? Infinity : undefined) : { summary: paged.summary, details: null };
  const pieceRule = (piece: string): string => filterPlainLinks(piece, links);
  // The hosts of vouched addresses become links only in what goes out: the text recorded for the model shows them inert.
  const linked = (part: string): string => filterLinks(part, links);
  const plainText = (part: string): string => htmlToPlain(filterLinks(part, links, 'inert'));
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
      const plain = singlePlain ?? plainText(html);
      return [linked(html), plain, ...plainPieces(plain, pieceRule)];
    });
    if (outgoing.some(refuses)) return { messages: [message(escapeText(withheld), withheld)], withheld: true };
  }
  const sent = [...lead, ...rest].map(linked).join('\n');
  const tasks = render.taskRows === true ? taskButtons(sent) : [];
  const keyboard = (): InlineKeyboard | undefined =>
    sourceKeyboard(tasks, listedSources(sources, { tier, memberPage: render.memberPage, posted: render.posted }, sent), paged?.button, render.appButton);
  const messages = [
    ...lead.map((html) => message(linked(html), plainText(html))),
    ...rest.map((html, index) =>
      index === rest.length - 1 ? message(linked(html), singlePlain ?? plainText(html), keyboard, paged !== null) : message(linked(html), plainText(html)),
    ),
  ];
  return { messages, withheld: false };
}

/** A link as the sent HTML writes it: its target, and its text with the tags inside. */
const ANCHOR = /<a href="([^"]*)">([\s\S]*?)<\/a>/g;
/** A link text that is an address of Linear says nothing a name could use. */
const BARE_ADDRESS = /^(?:https?:\/\/)?linear\.app\/\S*$/i;

/** How a task's row is named: its key, and what the link's text says beside the key. */
function taskName(key: string, text: string): string {
  const said = text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
  const more = BARE_ADDRESS.test(said)
    ? ''
    : said
        .replace(new RegExp(`^[\\[(]?${key}(?![\\p{L}\\p{N}])[\\])]?[\\s:,·|\\p{Pd}]*`, 'iu'), '')
        .replace(new RegExp(`[\\s:,·|\\p{Pd}]*[\\[(]?(?<![\\p{L}\\p{N}])${key}[\\])]?$`, 'iu'), '');
  return /[\p{L}\p{N}]/u.test(more) ? `${key}: ${more}` : key;
}

/**
 * One button for each Linear task the sent HTML links, in the order of the text. None when it links more tasks than a
 * message lists sources: their links in the text stay.
 */
function taskButtons(html: string): SourceButton[] {
  const tasks = new Map<string, SourceButton>();
  for (const [, href, text] of html.matchAll(ANCHOR)) {
    const url = htmlToPlain(href!);
    const address = appAddress(url);
    if (address?.kind !== 'task') continue;
    const task = `${address.workspace}/${address.identifier}`;
    if (!tasks.has(task)) tasks.set(task, { text: truncate(taskName(address.identifier, htmlToPlain(text!)), MAX_SOURCE_BUTTON_CHARS), url });
  }
  return tasks.size > MAX_SOURCES ? [] : [...tasks.values()];
}

/**
 * The inline keyboard of the page button, when there is one, and the rows of the tasks and then the sources, together at
 * most MAX_SOURCES rows; undefined when there is nothing to show. What the app may show has two buttons in its row:
 * the app first, then the browser. A task has a row only with the app's button, since its link stands in the text.
 */
function sourceKeyboard(tasks: readonly SourceButton[], sources: readonly AnswerSource[], page?: PageButton, appButton?: AnswerRender['appButton']): InlineKeyboard | undefined {
  const withApp = (button: SourceButton) => ({ ...button, app: appButton?.(button.url) ?? null });
  // A web result is somebody else's page, also where its address looks like one of ours.
  const listed = sources.flatMap((source) => sourceButtons([source]).map((button) => (source.web === true ? { ...button, app: null } : withApp(button))));
  const buttons = [...tasks.map(withApp).filter(({ app }) => app !== null), ...listed].slice(0, MAX_SOURCES);
  if (buttons.length === 0 && page === undefined) return undefined;
  const keyboard = new InlineKeyboard();
  const open = ({ kind, url }: PageButton, words: string): InlineKeyboard => (kind === 'web_app' ? keyboard.webApp(words, url) : keyboard.url(words, url));
  if (page !== undefined) {
    open(page, OPEN_FULL_ANSWER_BUTTON);
    if (buttons.length > 0) keyboard.row();
  }
  // Alone, "Open in Rais" can only mean the one; beside any other row, each is named.
  const alone = buttons.length === 1;
  for (const [index, { text, url, app }] of buttons.entries()) {
    if (app === null) keyboard.url(text, url);
    else {
      open(app, alone ? OPEN_IN_RAIS_BUTTON : text);
      keyboard.url(alone ? OPEN_IN_BROWSER_BUTTON : BROWSER_BUTTON, url);
    }
    if (index < buttons.length - 1) keyboard.row();
  }
  return keyboard;
}

/** The button that opens a stored answer page. */
export type PageButton = NonNullable<ReturnType<typeof pageLink>>;

/** How much shorter each new cut of a piece is that the rule keeps making too long; at most sixteen cuts. */
const CUT_STEP = 256;

/**
 * The pieces after a cut, each passed through the link rule again: a cut inside
 * a trusted link can leave the rest of it, read on its own, as an untrusted
 * link at the start of the next piece. A piece the rule made longer than
 * Telegram's limit, which refuses it, is cut again. The rule can make those
 * pieces longer too, so the cut leaves more room each time until all fit.
 */
function checkedPieces(pieces: readonly string[], rule: (piece: string) => string, split: (text: string, limit: number) => string[], length: (piece: string) => number): string[] {
  return pieces.flatMap((piece) => {
    const checked = rule(piece);
    let cut = [checked];
    for (let limit = TELEGRAM_MAX_TEXT; limit > 0 && cut.some((part) => length(part) > TELEGRAM_MAX_TEXT); limit -= CUT_STEP) cut = split(checked, limit).map(rule);
    return cut;
  });
}

/** Model HTML with the link rule applied, cut to Telegram's limit, and each part checked again after the cut. The hosts of vouched addresses are left as written. */
function filteredParts(html: string, links: LinkPolicy): string[] {
  const rule = (part: string): string => filterLinks(part, links, 'asWritten');
  // One message may hold more links than Telegram keeps: without their tags its text can grow, so its length is checked in that form.
  return checkedPieces(splitHtml(rule(html)), (part) => withinEntityLimit(rule(part), links), splitHtml, visibleLength);
}

/** Plain text of a whole one-message answer, from the model's own text. */
function plainOf(summary: string, details: string | null): string {
  return [toPlainText(summary), details === null ? '' : toPlainText(details)].filter((piece) => piece.length > 0).join('\n\n');
}
