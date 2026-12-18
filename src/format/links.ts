import { escapeText } from './html';

/**
 * The one owner of the link rule for model text sent to Telegram. A link
 * stays clickable only when it points to a trusted site (linear.app; Notion:
 * notion.so, notion.com, notion.site and their subdomains; studentsunion.uz and its
 * subdomains) or to one of our own Telegram chats. Every other link, in an
 * `<a href>` or written bare, becomes plain text Telegram does not link
 * ("evil[.]com"), also when the asker wrote it. An @handle pings only when the
 * asker wrote it, or, in an answer to an exec, when it names a person a
 * ping-granting tool returned in the turn (`LinkPolicy.register`); any other gets a zero-width joiner
 * after the @, so Telegram neither links nor notifies. A `tg://user?id=` link
 * stays only for an id of the same set: the one link scheme besides
 * web links this rule keeps.
 *
 * A plain email address that Telegram's own detector reads as an email and as
 * nothing wider stays as written, since Telegram makes it a mailto link, not a
 * web link.
 *
 * The rule works on the visible text, as Telegram reads it: entities decoded,
 * formatting tags ignored, and the invisible characters Telegram drops before
 * it looks for links removed first, so a link split by bold, written with
 * entities or glued with format characters is still found.
 *
 * One more kind of link stays clickable: an address the model's web search
 * returned in the same turn (`LinkPolicy.searchUrls`), compared whole.
 */

/** Our own Telegram chats: t.me links to them stay clickable. */
export interface TelegramTargets {
  /** Configured group chat ids (-100...), matched by t.me/c/<id> links. */
  chatIds: readonly number[];
  /** Public usernames, lowercase, without the @: the bot's own and those of configured t.me links. */
  usernames: readonly string[];
  /** Paths of configured invite links (`/+hash`, `/joinchat/hash`), as written. */
  invites: readonly string[];
}

export interface LinkPolicy {
  telegram: TelegramTargets;
  /** What the asker wrote for this turn, for its @handles; empty when no one asked (a card, a reminder, a mail summary). */
  asker: string;
  /**
   * The exact web addresses the model's web search returned this turn, as `searchLinkSet` normalizes them. A link whose normalized
   * address is in the set stays clickable; absent or empty for every text outside an answer.
   */
  searchUrls?: ReadonlySet<string>;
  /**
   * People an exec's answer may ping: those a ping-granting tool returned in this turn. Lowercase usernames without the @,
   * and Telegram user ids for `tg://user?id=` mentions. Absent for members and for every text outside an answer.
   */
  register?: RegisterPings;
}

export interface RegisterPings {
  handles: ReadonlySet<string>;
  ids: ReadonlySet<number>;
}

const MENTION_HREF = /^tg:\/\/user\?id=(\d{1,15})$/;
/** The text a model copies to mention a register person: their @handle, else a `tg://user` Markdown link; null with neither. */
export function mentionToken(person: { name: string; telegramUsername: string | null; telegramId: number | null }): string | null {
  if (person.telegramUsername !== null) return `@${person.telegramUsername}`;
  if (person.telegramId === null) return null;
  return `[${person.name.replace(/[[\]\n]/g, ' ').trim() || 'person'}](tg://user?id=${person.telegramId})`;
}

/** A web address as the search link rule compares it: http(s) only, scheme and host lowercased, path, query and fragment as written. Null for anything else. */
export function normalizeSearchUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  // A Telegram link opens chats, invites and bots whatever a search returned: only the Telegram rule may trust it.
  if (isTelegramHost(url.hostname)) return null;
  return url.href;
}

/** The set of normalized addresses of the web search results of one turn. */
export function searchLinkSet(urls: Iterable<string>): Set<string> {
  const set = new Set<string>();
  for (const raw of urls) {
    const normalized = normalizeSearchUrl(raw);
    if (normalized !== null) set.add(normalized);
  }
  return set;
}

const NO_TARGETS: TelegramTargets = { chatIds: [], usernames: [], invites: [] };

/** The rule for model text sent outside an answer (cards, reminders): no asker, so no @handle pings, and no search results. */
export function unaskedPolicy(telegram: TelegramTargets = NO_TARGETS): LinkPolicy {
  return { telegram, asker: '' };
}

const TRUSTED_DOMAINS = ['notion.so', 'notion.com', 'notion.site', 'studentsunion.uz'];
const TRUSTED_HOSTS = ['linear.app'];
const TELEGRAM_HOST = 't.me';
const TELEGRAM_HOSTS = ['t.me', 'telegram.me', 'telegram.dog'];
/** t.me, telegram.me, telegram.dog or any subdomain of them, with or without a trailing dot. */
function isTelegramHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return TELEGRAM_HOSTS.some((telegram) => host === telegram || host.endsWith(`.${telegram}`));
}
const TELEGRAM_USERNAME = /^[a-z0-9_]{4,32}$/i;

/** Our Telegram targets from configuration: chat ids, configured t.me links and the bot's username. */
export function telegramTargets(chatIds: readonly number[], links: readonly string[], botUsername?: string): TelegramTargets {
  const usernames = new Set<string>();
  const invites = new Set<string>();
  if (botUsername !== undefined && botUsername.length > 0) usernames.add(botUsername.toLowerCase());
  for (const link of links) {
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      continue;
    }
    if (url.hostname.toLowerCase() !== TELEGRAM_HOST) continue;
    const [first, second] = url.pathname.split('/').filter((segment) => segment.length > 0);
    if (first === undefined) continue;
    if (first.startsWith('+')) invites.add(`/${first}`);
    else if (first.toLowerCase() === 'joinchat' && second !== undefined) invites.add(`/joinchat/${second}`);
    else if (first.toLowerCase() === 's' && second !== undefined && TELEGRAM_USERNAME.test(second)) usernames.add(second.toLowerCase());
    else if (TELEGRAM_USERNAME.test(first)) usernames.add(first.toLowerCase());
  }
  return { chatIds: [...new Set(chatIds)], usernames: [...usernames], invites: [...invites] };
}

/** The same targets with the bot's own username added. */
export function withBotUsername(targets: TelegramTargets, botUsername: string | undefined): TelegramTargets {
  if (botUsername === undefined || botUsername.length === 0) return targets;
  return { ...targets, usernames: [...new Set([...targets.usernames, botUsername.toLowerCase()])] };
}

// A link candidate Telegram could resolve one way and the URL parser another is
// never trusted: only plain ASCII hosts. Past the host, a trusted site's path
// and query may hold any character but whitespace, <, >, " and the backslash.
const CLEAN_URL = /^(?:(https?):\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)\.?(:\d{1,5})?([/?#][^\s<>"\\]*)?$/i;

// The only t.me links that open one of our chats and nothing else: a chat, a
// post in it, or an invite. No query and no fragment, so no start parameter
// and no Mini App rides along.
const TELEGRAM_PATH = /^\/(?:c\/(\d+)(?:\/\d+)?|(\+[A-Za-z0-9_-]+)|joinchat\/([A-Za-z0-9_-]+)|([A-Za-z0-9_]{4,32})(?:\/\d+)?)$/;

function trustedTelegramPath(path: string, targets: TelegramTargets): boolean {
  const match = TELEGRAM_PATH.exec(path);
  if (match === null) return false;
  const [, chat, invite, joinchat, username] = match;
  if (chat !== undefined) return targets.chatIds.some((id) => String(id) === `-100${chat}`);
  if (invite !== undefined) return targets.invites.includes(`/${invite}`);
  if (joinchat !== undefined) return targets.invites.includes(`/joinchat/${joinchat}`);
  return username !== undefined && targets.usernames.includes(username.toLowerCase());
}

/** Whether a URL, written as text or in an href, points to a trusted site or one of our chats. */
function trustedUrl(candidate: string, policy: LinkPolicy, hrefOnly: boolean): boolean {
  const targets = policy.telegram;
  const match = CLEAN_URL.exec(candidate);
  if (match === null) return false;
  const [, scheme, rawHost, port, rest = ''] = match;
  if (hrefOnly && scheme === undefined) return false;
  const host = rawHost!.toLowerCase();
  let url: URL;
  try {
    url = new URL(scheme === undefined ? `https://${candidate}` : candidate);
  } catch {
    return false;
  }
  // The URL parser must read the same host the pattern did, with no userinfo.
  if (url.hostname.replace(/\.$/, '') !== host || url.username !== '' || url.password !== '') return false;
  // Only a candidate written with its scheme: Telegram links bare text as http, which is another address.
  if (scheme !== undefined && !isTelegramHost(host) && policy.searchUrls?.has(url.href)) return true;
  if (TRUSTED_HOSTS.includes(host)) return true;
  if (TRUSTED_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))) return true;
  return host === TELEGRAM_HOST && port === undefined && trustedTelegramPath(rest, targets);
}

const DOT = /[.。．｡]/;
// Characters that end a link for this rule. A host never contains one, so a
// link Telegram would find always sits whole inside one piece.
const DELIMITER = /[\s\p{Z}<>"'`()[\]{}|\\^«»,;!]/u;
// Characters that end a URL's path for Telegram: a trusted link is judged up to
// one of these, so text glued after it with a comma or a quote is judged too.
const URL_END = /[\s\p{Z}<>"\\«»]/u;
// A host label character as Telegram reads it: letters, digits, marks, and any
// character from U+00C0 on. A wider set only makes more text inert.
const LABEL_CHAR = String.raw`(?:[\p{L}\p{N}\p{M}_\-]|[^\x00-\xBF])`;
const LINK_LIKE = [
  /:\/\//,
  new RegExp(`${LABEL_CHAR}${DOT.source}(?:\\p{L}\\p{M}*\\p{L}|xn--)`, 'iu'),
  new RegExp(`\\d{1,3}(?:${DOT.source}\\d{1,3}){3}`, 'u'),
];
const ZERO_WIDTH_JOINER = '‍';

/** Whether Telegram could read the piece as a link. */
function linkLike(piece: string): boolean {
  return LINK_LIKE.some((pattern) => pattern.test(piece));
}

// Variation selectors, the keycap mark and tag characters: marks or format
// characters that belong to an emoji, kept when they follow one.
const EMOJI_PART = /^[\u{FE00}-\u{FE0F}\u{20E3}\u{E0020}-\u{E007F}]$/u;
const EMOJI_BASE = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE00}-\u{FE0F}\u{20E3}\u{E0020}-\u{E007F}#*0-9]$/u;
const PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;
const FORMAT = /^(?:\p{Cf}|(?![\n\t])\p{Cc}|[\u2028\u2029])$/u;
const MARK = /^\p{M}$/u;
const LETTER = /^\p{L}$/u;

/**
 * The texts with the characters Telegram drops before it looks for links taken
 * out: every format and control character (zero-width, bidi and line
 * separators included; tab and newline stay) and every
 * combining mark not on a letter. Emoji sequences keep their joiners, variation
 * selectors, keycaps and tags. The texts are read as one, in order.
 */
function normalized(texts: readonly string[]): string[] {
  let previous = '';
  let onLetter = false;
  return texts.map((text) => {
    const chars = [...text];
    let out = '';
    for (const [index, char] of chars.entries()) {
      const emoji = EMOJI_BASE.test(previous) && (EMOJI_PART.test(char) || (char === ZERO_WIDTH_JOINER && PICTOGRAPHIC.test(chars[index + 1] ?? '')));
      if (!emoji && (FORMAT.test(char) || (MARK.test(char) && !onLetter))) continue;
      if (!MARK.test(char)) onLetter = LETTER.test(char);
      previous = char;
      out += char;
    }
    return out;
  });
}

/** The piece without the punctuation around a link: the part a URL parser should judge. */
function candidateRange(piece: string): [number, number] {
  let start = 0;
  let end = piece.length;
  while (start < end && !/[\p{L}\p{N}]/u.test(piece[start]!)) start += 1;
  while (end > start && !/[\p{L}\p{N}/]/u.test(piece[end - 1]!)) end -= 1;
  return [start, end];
}

/** The pieces of a text between delimiters, with their offsets. */
function pieces(text: string): { at: number; text: string }[] {
  const found: { at: number; text: string }[] = [];
  let at = -1;
  for (let i = 0; i <= text.length; i += 1) {
    const ends = i === text.length || DELIMITER.test(text[i]!);
    if (ends) {
      if (at >= 0) found.push({ at, text: text.slice(at, i) });
      at = -1;
    } else if (at < 0) at = i;
  }
  return found;
}

/** The @handles the asker wrote, lowercase: only these may ping. */
function askerHandles(asker: string): Set<string> {
  const [visible] = normalized([asker]);
  return new Set([...visible!.matchAll(/@([A-Za-z0-9_]+)/g)].map((match) => match[1]!.toLowerCase()));
}

/** Where a URL starting at `from` ends for Telegram, without the punctuation after it; never before `atLeast`. */
function urlEnd(text: string, from: number, atLeast: number): number {
  let end = from;
  while (end < text.length && !URL_END.test(text[end]!)) end += 1;
  while (end > atLeast && !/[\p{L}\p{N}/]/u.test(text[end - 1]!)) end -= 1;
  return end;
}

// An email address as Telegram's detector accepts one (tdlib `is_email_address`),
// with the last character before the @ a word character so the @ cannot start a
// mention. Telegram reads any wider text around an @ and a host as a web link
// with a user name, so the pattern is never wider than Telegram's.
const EMAIL = /^(?:[a-z0-9_-]{0,26}[.+]){0,10}[a-z0-9_-]{0,34}[a-z0-9_]@(?:(?:[a-z0-9][a-z0-9_-]{0,28})?[a-z0-9]\.){1,6}[a-z]{2,8}$/i;
// Characters Telegram never reads as part of the user name before an @: the
// address starts right after one of them, or at the start of the text.
const EMAIL_BEFORE = /^[ \n()[\]{}<>"'`«»]$/;

/**
 * Whether a piece is one plain email address, optionally followed by a
 * sentence's closing dots, that Telegram reads as that address and nothing
 * wider. The piece ends at a delimiter, none of which Telegram reads as part of
 * a host, port or path, so a `:`, `/`, `?`, `#` or any other character after the
 * address keeps the piece out.
 */
function plainEmail(text: string, piece: { at: number; text: string }): boolean {
  if (piece.at > 0 && !EMAIL_BEFORE.test(text[piece.at - 1]!)) return false;
  return EMAIL.test(piece.text.replace(/\.+$/, ''));
}

/** The visible text with every link and @handle the rule refuses made inert. */
function defangVisible(text: string, policy: LinkPolicy, handles: Set<string>): string[] {
  // Indexed by UTF-16 unit, like `text`; a replaced unit holds its new text.
  const chars = text.split('');
  const result = chars.slice();
  // `reach` lets the handle run past `to`: an @ right before a trusted link still names a handle.
  const defangMentions = (from: number, to: number, reach = to): void => {
    for (let i = from; i < to; i += 1) {
      if (chars[i] !== '@') continue;
      const handle = /^[A-Za-z0-9_]+/.exec(text.slice(i + 1, reach))?.[0];
      if (handle === undefined || handles.has(handle.toLowerCase())) continue;
      result[i] = `@${ZERO_WIDTH_JOINER}`;
    }
  };
  for (const piece of pieces(text)) {
    const end = piece.at + piece.text.length;
    if (!linkLike(piece.text)) {
      defangMentions(piece.at, end);
      continue;
    }
    if (plainEmail(text, piece)) continue;
    const [start, stop] = candidateRange(piece.text);
    const candidate = text.slice(piece.at + start, urlEnd(text, piece.at + start, piece.at + stop));
    // Telegram reads an @ right before a host as a mention, so the rest is plain text, not one trusted link.
    if (chars[piece.at + start - 1] !== '@' && trustedUrl(candidate, policy, false)) {
      defangMentions(piece.at, piece.at + start, end);
      defangMentions(piece.at + stop, end);
      continue;
    }
    // Dots and colons are made inert only inside the address, so a sentence's closing dot stays as written.
    for (let i = piece.at; i < end; i += 1) {
      const char = chars[i]!;
      const inside = i >= piece.at + start && i < piece.at + stop;
      if (inside && DOT.test(char)) result[i] = '[.]';
      else if (inside && char === ':') result[i] = '[:]';
      else if (char === '@') result[i] = '[@]';
    }
  }
  return result;
}

/** Decodes the entities Telegram decodes: the four named ones and every numeric one. */
function decodeEntities(text: string): string {
  return text.replace(/&(?:(amp|lt|gt|quot)|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/g, (whole, name: string | undefined, decimal: string | undefined, hex: string | undefined) => {
    if (name !== undefined) return ({ amp: '&', lt: '<', gt: '>', quot: '"' } as Record<string, string>)[name]!;
    const code = decimal !== undefined ? Number(decimal) : parseInt(hex!, 16);
    return code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? whole : String.fromCodePoint(code);
  });
}

const TAG = /<[^>]*>/g;
const ANCHOR_OPEN = /^<a\s[^>]*?href\s*=\s*"([^"]*)"[^>]*>$/i;

type Token = { kind: 'tag'; html: string } | { kind: 'text'; text: string };

/**
 * Applies the link rule to Telegram HTML. An `<a>` to a link the rule refuses
 * loses its tags and keeps its text, followed by the address made inert when it
 * was a web link; bare links and @handles in the text are made inert in place.
 * Everything else, tags and text, is kept.
 */
export function filterLinks(html: string, policy: LinkPolicy): string {
  const handles = askerHandles(policy.asker);
  for (const handle of policy.register?.handles ?? []) handles.add(handle);
  const tokens: Token[] = [];
  let last = 0;
  for (const match of html.matchAll(TAG)) {
    if (match.index > last) tokens.push({ kind: 'text', text: decodeEntities(html.slice(last, match.index)) });
    tokens.push({ kind: 'tag', html: match[0] });
    last = match.index + match[0].length;
  }
  if (last < html.length) tokens.push({ kind: 'text', text: decodeEntities(html.slice(last)) });

  // Refused anchors: their tags go, the address follows the text as plain text.
  const open: (string | null)[] = [];
  const kept: Token[] = [];
  for (const token of tokens) {
    if (token.kind === 'tag' && /^<a[\s>]/i.test(token.html)) {
      const href = decodeEntities(ANCHOR_OPEN.exec(token.html)?.[1] ?? '').trim();
      const mention = MENTION_HREF.exec(href);
      const trusted = mention === null ? trustedUrl(href, policy, true) : policy.register?.ids.has(Number(mention[1])) === true;
      if (trusted) {
        kept.push(token);
        open.push(null);
      } else open.push(/^https?:\/\//i.test(href) ? href : '');
      continue;
    }
    if (token.kind === 'tag' && /^<\/a\s*>$/i.test(token.html)) {
      const refused = open.pop();
      if (refused === null || refused === undefined) kept.push(token);
      else if (refused.length > 0) kept.push({ kind: 'text', text: ` (${refused})` });
      continue;
    }
    kept.push(token);
  }

  // The visible text is judged whole, across formatting tags, as Telegram reads it.
  const indexes = kept.flatMap((token, index) => (token.kind === 'text' ? [index] : []));
  const texts = normalized(indexes.map((index) => (kept[index] as { text: string }).text)).map((text, at) => ({ index: indexes[at]!, text }));
  const visible = texts.map((entry) => entry.text).join('');
  const shown = defangVisible(visible, policy, handles);
  let offset = 0;
  for (const entry of texts) {
    const replaced = shown.slice(offset, offset + entry.text.length).join('');
    offset += entry.text.length;
    kept[entry.index] = { kind: 'text', text: replaced };
  }
  return kept.map((token) => (token.kind === 'tag' ? token.html : escapeText(token.text))).join('');
}

/** The link rule for plain text, as sent when Telegram refuses the HTML. */
export function filterPlainLinks(text: string, policy: LinkPolicy): string {
  return decodeEntities(filterLinks(escapeText(text), policy));
}
