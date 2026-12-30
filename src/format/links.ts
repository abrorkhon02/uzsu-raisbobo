import { domainToUnicode } from 'node:url';
import { escapeAttribute, escapeText } from './html';

/**
 * The one owner of the link rule for model text, in two forms; the caller says which.
 *
 * An answer to a person (`LinkPolicy.open`): every http or https address is a link, written with its scheme, as a
 * Markdown link or as a bare host (`openAddress`, `bareAddress`). What stays inert text: every other scheme except the
 * mentions below, an address with a user name or password, a host the URL parser and the text read differently, and a
 * t.me address of a chat that is not ours. A host in letters outside ASCII is written in its xn-- form. A label that
 * names another site than its address is replaced by the address. In Telegram the label of a site that is not known
 * (`knownSite`) is followed by the address written out; the Mini App asks before it opens one
 * (`site/chat/assets/links.js`). An address in code stands exactly as written and is no link.
 *
 * Telegram's own detector does not decide what an address is: every accepted address of an answer is an `<a href>` of its own. It ends at
 * the first character no web address holds, a long dash included (`addressEnd`). A host has two ordinary labels, no
 * underscore, and a character after it that reads as a dot, letter or digit refuses it. Past the 100 entities Telegram
 * keeps in a message a link is its label and address as text (`withinEntityLimit`). Where there is no tag, there and in
 * plain text, an address is raw only when it stands alone, ends surely and holds no handle or Telegram address (`linksItself`);
 * otherwise it is inert.
 *
 * Every other text (cards, reminders, summaries, mail and mail alerts; `unaskedPolicy`) keeps the closed form, which the
 * rest of this comment describes. A link
 * stays clickable only when it points to a trusted site (linear.app; Google Meet:
 * meet.google.com; Notion: notion.so, notion.com, notion.site and their subdomains;
 * studentsunion.uz and its subdomains) or to one of our own Telegram chats. Every other link, in an
 * `<a href>` or written bare, becomes plain text Telegram does not link
 * ("evil[.]com"), unless the turn vouches for that exact address (below). An @handle pings only when the
 * asker wrote it, or, in an answer to an exec, when it names a person a
 * ping-granting tool returned in the turn (`LinkPolicy.register`); any other gets a zero-width joiner
 * after the @, so Telegram neither links nor notifies. A `tg://user?id=` link
 * stays only for an id of the same set: the one link scheme besides
 * web links this rule keeps.
 *
 * A plain email address always stays as written, in a code span where one can
 * stand, so that Telegram makes no link of it.
 *
 * The rule works on the visible text, as Telegram reads it: entities decoded,
 * formatting tags ignored, and the invisible characters Telegram drops before
 * it looks for links removed first, so a link split by bold, written with
 * entities or glued with format characters is still found.
 *
 * One more kind of link stays clickable: an address the turn vouches for
 * (`LinkPolicy.turnUrls`), compared whole and written with its scheme. A turn
 * vouches for its web search results, the links the asker typed in their own
 * messages, as Telegram's own entities mark them (`askerLinkSet`; never
 * forwarded text, quote blocks, files or transcripts), and the addresses
 * Rais's own tools returned as structured fields (`ToolOutcome.links`), never
 * addresses found in text a tool read.
 *
 * A bare host in the text ("yr.no") that is the host of a vouched address, www. aside, becomes a link to the one the answer
 * names or cites, or else to the only one on that site (`siteAddress`): an `<a>` in HTML, a written link in the web chat's markdown. Plain text, which is also what a Telegram answer's
 * row keeps for the model to read back, shows it inert like any other host. The
 * trusted sites and Telegram keep their own rules, and in code nothing changes.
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
  /** Set only for an answer to a person: every http or https address in it is a link. Absent, only trusted and vouched ones are. */
  open?: true;
  /**
   * The exact web addresses the turn vouches for, as `turnLinkSet` normalizes them: web search results, the asker's typed links
   * and structured tool links. A link whose normalized address is in the set stays clickable; absent outside an answer or a card result.
   */
  turnUrls?: ReadonlySet<string>;
  /** Which of `turnUrls` the answer itself points to, best evidence first (`SourceCollector.pointed`): they decide what a bare host opens. */
  pointedUrls?: readonly (readonly string[])[];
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

/** The parsed address, or null. `URL.canParse` is not used: once optimised, this Node's version now and then refuses a valid host outside ASCII. */
function parsedUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

const MENTION_HREF = /^tg:\/\/user\?id=(\d{1,15})$/;
/** The text a model copies to mention a register person: their @handle, else a `tg://user` Markdown link; null with neither. */
export function mentionToken(person: { name: string; telegramUsername: string | null; telegramId: number | null }): string | null {
  if (person.telegramUsername !== null) return `@${person.telegramUsername}`;
  if (person.telegramId === null) return null;
  return `[${person.name.replace(/[[\]\n]/g, ' ').trim() || 'person'}](tg://user?id=${person.telegramId})`;
}

/** A web address as the turn link rule compares it: http(s) only, scheme and host lowercased, path, query and fragment as written. Null for anything else. */
export function normalizeTurnUrl(raw: string): string | null {
  const url = parsedUrl(raw);
  if (url === null) return null;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  // A Telegram link opens chats, invites and bots whoever vouched for it: only the Telegram rule may trust it.
  if (isTelegramHost(url.hostname)) return null;
  return url.href;
}

/** The set of normalized addresses one turn vouches for. */
export function turnLinkSet(urls: Iterable<string>): Set<string> {
  const set = new Set<string>();
  for (const raw of urls) {
    const normalized = normalizeTurnUrl(raw);
    if (normalized !== null) set.add(normalized);
  }
  return set;
}

/** A Telegram message entity as the asker link rule reads it: the fields of the Bot API `MessageEntity` it needs. */
export interface MessageEntityLike {
  type: string;
  /** In UTF-16 code units, as Telegram gives it. */
  offset: number;
  length: number;
  url?: string;
}

const QUOTE_ENTITIES = new Set(['blockquote', 'expandable_blockquote']);
const WRITTEN_SCHEME = /^https?:\/\//i;

/**
 * The web addresses the asker linked in one of their own messages, normalized as `turnLinkSet` does: the text of each
 * `url` entity written with an http(s) scheme, and the address of each `text_link` entity. Telegram's own entities are
 * the only source, so an address written inside a longer link, or a link cut short, is never vouched for on its own.
 * An entity that overlaps a quote block is someone else's words and is skipped. `text` and `entities` are one original
 * message's text or caption, before any mention is cut, never a forward's.
 */
export function askerLinkSet(text: string, entities: readonly MessageEntityLike[]): Set<string> {
  const quotes = entities.filter((entity) => QUOTE_ENTITIES.has(entity.type));
  const quoted = (entity: MessageEntityLike): boolean => quotes.some((quote) => entity.offset < quote.offset + quote.length && quote.offset < entity.offset + entity.length);
  const urls: string[] = [];
  for (const entity of entities) {
    if (quoted(entity)) continue;
    if (entity.type === 'url') {
      const written = text.slice(entity.offset, entity.offset + entity.length);
      if (WRITTEN_SCHEME.test(written)) urls.push(written);
    } else if (entity.type === 'text_link' && entity.url !== undefined) urls.push(entity.url);
  }
  return turnLinkSet(urls);
}

const NO_TARGETS: TelegramTargets = { chatIds: [], usernames: [], invites: [] };

/** The rule for model text sent outside an answer (cards, reminders): no asker, so no @handle pings, and no vouched addresses. */
export function unaskedPolicy(telegram: TelegramTargets = NO_TARGETS): LinkPolicy {
  return { telegram, asker: '' };
}

const TRUSTED_DOMAINS = ['notion.so', 'notion.com', 'notion.site', 'studentsunion.uz'];
const TRUSTED_HOSTS = ['linear.app', 'meet.google.com'];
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

/** A link candidate as the rule reads it: plain ASCII host, no userinfo, and the URL parser reading the same host. Null for anything else. */
function parsedCandidate(candidate: string): { url: URL; scheme: string | undefined; host: string; port: string | undefined; rest: string } | null {
  const match = CLEAN_URL.exec(candidate);
  if (match === null) return null;
  const [, scheme, rawHost, port, rest = ''] = match;
  const host = rawHost!.toLowerCase();
  const url = parsedUrl(scheme === undefined ? `https://${candidate}` : candidate);
  // The URL parser must read the same host the pattern did, with no userinfo.
  if (url === null || url.hostname.replace(/\.$/, '') !== host || url.username !== '' || url.password !== '') return null;
  return { url, scheme, host, port, rest };
}

/** Sites a link opens without a question, besides the trusted ones. `site/chat/assets/links.js` holds the same list for the pages. */
const GOOGLE_HOSTS = ['google.com', 'www.google.com', 'docs.google.com', 'drive.google.com', 'calendar.google.com', 'mail.google.com', 'maps.google.com', 'meet.google.com'];
/** Paths of Google's own site that lead on to any other site, and those written so that they may hide one. */
const GOOGLE_REDIRECT = /^\/+(?:(?:url|amp|linkredirect|aclk|local_url)(?:\/|$)|[^/]*%)/i;
/** What `knownSite` goes by, whole: the pages must hold the same. */
export const KNOWN_SITES = { hosts: TRUSTED_HOSTS, domains: TRUSTED_DOMAINS, googleHosts: GOOGLE_HOSTS, googleRedirect: GOOGLE_REDIRECT };

const isTrustedHost = (host: string): boolean => TRUSTED_HOSTS.includes(host) || TRUSTED_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));

/** Whether an address opens a site everyone knows: UzSU's own, Linear, Notion and Google, over https on the usual port. */
export function knownSite(url: URL): boolean {
  if (url.protocol !== 'https:' || url.port !== '') return false;
  if (GOOGLE_HOSTS.includes(url.hostname)) return !GOOGLE_REDIRECT.test(url.pathname);
  return isTrustedHost(url.hostname);
}

// General punctuation: dashes, curly quotes, the ellipsis, bullets, angle quotes. Telegram's detector is believed to end an
// address at most of them, so the rule does too, and judges what follows on its own.
const PUNCTUATION_CHARS = String.raw`\u2010-\u205E`;
const PUNCTUATION = new RegExp(`[${PUNCTUATION_CHARS}]`, 'u');

// The characters a web address may hold, brackets aside: letters and digits of any script with their marks, and ASCII
// punctuation. The marks that only make an emoji are none of them.
const ADDRESS_CHAR = String.raw`(?:(?![\u{FE00}-\u{FE0F}\u{20E3}])[\p{L}\p{N}\p{M}\-._~:\/?#@!$&'*+,;=%])`;
const NO_ADDRESS_CHAR = new RegExp(String.raw`^(?!${ADDRESS_CHAR}|[()[\]{}])`, 'u');
/** The longest address that is a link, as written on the pages, which read a label or a target only up to 2000 characters. A longer one is refused, never cut. */
const MAX_LINK_CHARS = 1900;
// A host ends at a comma, a semicolon, an apostrophe and an exclamation mark too.
const HOST_RUN = new RegExp(String.raw`(?:https?:\/\/)?(?:(?![\/?#!',;])${ADDRESS_CHAR}){0,${MAX_LINK_CHARS + 1}}`, 'iuy');
// The endings an Uzbek sentence hangs on a name with an apostrophe, straight or curly: they are no part of the address.
const UZBEK_ENDING = String.raw`(?:da|dan|ga|lar|ni|ning)(?![\p{L}\p{N}])`;
const PATH_RUN = new RegExp(`(?:(?![,;]|'${UZBEK_ENDING})${ADDRESS_CHAR}){1,${MAX_LINK_CHARS + 1}}`, 'uy');
const USER_NAME = new RegExp(String.raw`(?:https?:\/\/)?(?:(?![\/?#@])${ADDRESS_CHAR}){0,${MAX_LINK_CHARS}}@`, 'iuy');
/**
 * A dash or an apostrophe inside a word, which a page's name may hold ("Uzbekistan–Germany_relations"). Never a long dash,
 * nor the curly apostrophe before an ending of the sentence's own language ("…/a’s", "…/a’dan").
 */
const INNER_DASH = new RegExp(String.raw`(?<=[\p{L}\p{N}\p{M}])(?:[\u2010-\u2013]|\u2019(?!s(?![\p{L}\p{N}])|${UZBEK_ENDING}))(?=[\p{L}\p{N}])`, 'uy');
// What starts anew right after a comma, a semicolon or such a dash, with no space between them too: another scheme, a
// Telegram address or a handle; in a path also a user name. Any other text there belongs to the address ("/a,b.html").
const NEXT_START = /[a-z][a-z0-9+.-]*:\/\/|(?:javascript|data):|(?:[a-z0-9_-]+\.)*(?:t\.me|telegram\.(?:me|dog))(?![\p{L}\p{N}_-])|@/iuy;
const NEXT_USER = new RegExp(String.raw`(?:(?![\/?#@,;])(?:${ADDRESS_CHAR}|[()[\]{}]))*@`, 'uy');
const CLOSING: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** What a sticky pattern matches at a place in the text; empty when nothing. */
function matchAt(pattern: RegExp, text: string, at: number): string {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0] ?? '';
}

/** Whether a character no address holds reads as a dot, a letter or a digit all the same ("t。me", "t.ⓜⓔ"), as a browser reads it in a host. */
const readsAsHost = (char: string): boolean => /[\p{L}\p{N}]|^[.。]$/u.test(char.normalize('NFKC'));

/** Where the host that starts at `from` ends, with its scheme and port. A character that only reads as part of it runs on with it, and makes it no link. */
function hostEnd(text: string, from: number): number {
  let at = from;
  for (let char = ''; at === from || readsAsHost(char); char = String.fromCodePoint(text.codePointAt(at) ?? 0)) {
    at += char.length;
    at += matchAt(HOST_RUN, text, at).length;
  }
  return at;
}

/**
 * Where the address that starts at `from` ends, in every form of the rule: at the first character no web address holds, at
 * the first bracket without its partner, or where something else starts anew. What follows is judged as if it stood alone.
 * Past the longest address the place is only known to be further than that.
 */
function addressEnd(text: string, from: number): number {
  let at = hostEnd(text, from);
  if (!/[/?#]/.test(text[at] ?? '')) return at;
  const open: { close: string; at: number }[] = [];
  let inPath = true;
  // A bar glued between two characters of an address belongs to it, except in a table row, where it ends the cell.
  const inRow = text.slice(text.lastIndexOf('\n', from) + 1, from).includes('|');
  while (at < text.length && at - from <= MAX_LINK_CHARS) {
    const run = matchAt(PATH_RUN, text, at);
    if (run !== '') {
      if (/[?#]/.test(run)) inPath = false;
      at += run.length;
      continue;
    }
    const char = text[at]!;
    const close = CLOSING[char];
    if (close !== undefined) open.push({ close, at });
    else if (/[)\]}]/.test(char)) {
      if (open.at(-1)?.close !== char) break;
      open.pop();
    } else {
      const bar = char === '|' && !inRow && matchAt(PATH_RUN, text, at + 1) !== '';
      if (!bar && !/[,;]/.test(char) && matchAt(INNER_DASH, text, at) === '') break;
      if (matchAt(NEXT_START, text, at + 1) !== '' || (inPath && matchAt(NEXT_USER, text, at + 1) !== '')) break;
    }
    at += 1;
  }
  return at - from > MAX_LINK_CHARS ? at : Math.min(at, open[0]?.at ?? at);
}

// An ordinary public name: two labels or more, hyphens only inside one, and an ending of letters. A port without a leading zero.
const OPEN_URL = /^https?:\/\/((?:[\p{L}\p{N}\p{M}]+(?:-+[\p{L}\p{N}\p{M}]+)*\.)+(?:xn--[a-z0-9-]*[a-z0-9]|(?:\p{L}\p{M}*){2,}))(?::[1-9]\d{0,4})?(?:[/?#][^\s<>"\\]*)?$/iu;

/** The address with every character encoded that could end it, or the link around it, early. */
const encodedHref = (url: URL): string => url.href.replace(/[\s"'`()[\]{}<>|\\^]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
/** Whether the address is too long to be a link, in every form alike. */
const tooLong = (url: URL): boolean => url.href.length > MAX_LINK_CHARS || encodedHref(url).length > MAX_LINK_CHARS;

/** A web address as an answer links it: `written` is what stands in the text, the address itself or, for a host outside ASCII, its xn-- form. */
interface OpenAddress {
  url: URL;
  written: string;
}

/** The address of a text written with http or https, or null when an answer does not link it. `ownChat` says whether a t.me address is one of our chats. */
function openAddress(text: string, ownChat: (address: string) => boolean = () => false): OpenAddress | null {
  const host = OPEN_URL.exec(text)?.[1]?.toLowerCase();
  const url = host === undefined || /[\p{Cc}\p{Cf}]/u.test(text) ? null : parsedUrl(text);
  if (url === null) return null;
  const read = url.hostname;
  if (url.username !== '' || url.password !== '' || /[^.]{64}/.test(read) || tooLong(url)) return null;
  if (isTelegramHost(read) && !ownChat(text)) return null;
  if (read !== host && domainToUnicode(read) !== host!.normalize('NFC')) return null;
  // The target of a written link may hold any character. Written out raw it would end early, and what follows would stand there unjudged.
  const whole = (address: string): boolean => addressEnd(address, 0) === address.length;
  if (read === host && !PUNCTUATION.test(text) && whole(text)) return { url, written: text };
  return { url, written: whole(url.href) ? url.href : encodedHref(url) };
}

/** The site a host names: the host without a leading www. */
const siteOf = (host: string): string => host.toLowerCase().replace(/^www\./, '');

/** Whether a URL, written as text or in an href, points to a trusted site or one of our chats. */
function trustedUrl(candidate: string, policy: LinkPolicy, hrefOnly: boolean, cutTail = ''): boolean {
  const parsed = parsedCandidate(candidate);
  if (parsed === null) return false;
  const { url, scheme, host, port, rest } = parsed;
  // In an answer `openAddress` alone judges every other address.
  if (policy.open === true && !isTelegramHost(host)) return false;
  if (hrefOnly && scheme === undefined) return false;
  // Only a candidate written with its scheme: Telegram links bare text as http, which is another address. A bare
  // address is vouched only when what was cut after it is sentence punctuation Telegram never links, so the address
  // Telegram opens is the vouched one and not a longer path such as a trailing hyphen or underscore.
  if (scheme !== undefined && !isTelegramHost(host) && SENTENCE_TAIL.test(cutTail) && policy.turnUrls?.has(url.href)) return true;
  if (isTrustedHost(host)) return true;
  return host === TELEGRAM_HOST && port === undefined && trustedTelegramPath(rest, policy.telegram);
}

/**
 * The address a bare host stands for: the only one on its site in the first tier that has any there. Null when no tier has
 * one, or when that tier has several, since nothing says which was meant.
 */
export function siteAddress(host: string, tiers: readonly Iterable<string>[]): string | null {
  const site = siteOf(host);
  for (const tier of tiers) {
    const found = new Set([...tier].filter((url) => siteOf(new URL(url).hostname) === site));
    if (found.size > 0) return found.size === 1 ? [...found][0]! : null;
  }
  return null;
}

/** Code as Telegram HTML and as markdown write it: an address in it is no link. */
const CODE_TEXT = /<(pre|code)\b[^>]*>[\s\S]*?<\/\1>|^[^\S\n]*```[\s\S]*?(?:^[^\S\n]*```[^\S\n]*$|$(?![\s\S]))|`[^`\n]+`/gm;

/** Whether a text the link rule has passed still holds a link: outside code every other address is inert in it. */
export const holdsLink = (filtered: string): boolean => /https?:\/\//.test(filtered.replace(CODE_TEXT, ''));

/** The vouched address a bare host opens (`siteAddress`); null for any other text, for the trusted sites and for Telegram. */
function vouchedAddress(candidate: string, policy: LinkPolicy): string | null {
  const { turnUrls, pointedUrls = [] } = policy;
  if (turnUrls === undefined || turnUrls.size === 0) return null;
  const parsed = parsedCandidate(candidate);
  if (parsed === null || parsed.scheme !== undefined || parsed.port !== undefined || parsed.rest !== '' || isTelegramHost(parsed.host)) return null;
  if (isTrustedHost(parsed.host)) return null;
  return siteAddress(parsed.host, [...pointedUrls.map((tier) => tier.filter((url) => turnUrls.has(url))), turnUrls]);
}

/** The host of a piece of text that holds nothing else than a vouched site's name and the punctuation around it. */
function vouchedHost(text: string, piece: Piece, policy: LinkPolicy): FoundAddress | null {
  const [start, stop] = candidateRange(piece.text);
  if (!/^[*_~]*$/.test(piece.text.slice(0, start)) || !/^[*_~.:?]*$/.test(piece.text.slice(stop)) || text[piece.at - 1] === '@') return null;
  // Outside an answer nothing may be glued to it: Telegram reads a host on across general punctuation.
  if (policy.open !== true && PUNCTUATION.test(text[piece.at + piece.text.length] ?? '')) return null;
  const url = vouchedAddress(piece.text.slice(start, stop), policy);
  return url === null ? null : { from: piece.at + start, to: piece.at + stop, url: new URL(url), written: piece.text.slice(start, stop) };
}

const DOT = /[.。．｡]/;
// Characters that end a link for this rule. A host never contains one, so a
// link Telegram would find always sits whole inside one piece.
const DELIMITER = /[\s\p{Z}<>"'`()[\]{}|\\^«»,;!]/u;
// Characters that end a URL's path for Telegram: a trusted link is judged up to
// one of these, so text glued after it with a comma or a quote is judged too.
const URL_END = new RegExp(String.raw`[\s\p{Z}<>"\\«»${PUNCTUATION_CHARS}]`, 'u');
// The same if Telegram reads on past general punctuation: how far an address may run at the most.
const LONGEST_URL_END = /[\s\p{Z}<>"\\«»]/u;
// A host label character as Telegram reads it: letters, digits, marks, and any
// character from U+00C0 on. A wider set only makes more text inert.
const LABEL_CHAR = String.raw`(?:[\p{L}\p{N}\p{M}_\-]|[^\x00-\xBF])`;
const LINK_LIKE = [
  /:\/\//,
  new RegExp(`${LABEL_CHAR}${DOT.source}(?:\\p{L}\\p{M}*\\p{L}|xn--)`, 'iu'),
  new RegExp(`\\d{1,3}(?:${DOT.source}\\d{1,3}){3}`, 'u'),
];
const ZERO_WIDTH_JOINER = '‍';

/** Whether Telegram, or the browser it opens, could read the piece as a link. */
function linkLike(piece: string): boolean {
  return LINK_LIKE.some((pattern) => pattern.test(piece) || pattern.test(piece.normalize('NFKC')));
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
  const state = { previous: '', onLetter: false };
  return texts.map((text) => normalizeText(text, state).text);
}

/** One text normalized as `normalized` does, with the UTF-16 offset in `text` of every unit kept. */
function normalizeText(text: string, state: { previous: string; onLetter: boolean }): { text: string; offsets: number[] } {
  const chars = [...text];
  let out = '';
  let offset = 0;
  const offsets: number[] = [];
  for (const [index, char] of chars.entries()) {
    const emoji = EMOJI_BASE.test(state.previous) && (EMOJI_PART.test(char) || (char === ZERO_WIDTH_JOINER && PICTOGRAPHIC.test(chars[index + 1] ?? '')));
    if (emoji || !(FORMAT.test(char) || (MARK.test(char) && !state.onLetter))) {
      if (!MARK.test(char)) state.onLetter = LETTER.test(char);
      state.previous = char;
      out += char;
      for (let unit = 0; unit < char.length; unit += 1) offsets.push(offset + unit);
    }
    offset += char.length;
  }
  return { text: out, offsets };
}

/** The piece without the punctuation around a link: the part a URL parser should judge. A sign that reads as a letter is none ("ⓣ.me"). */
function candidateRange(piece: string): [number, number] {
  const chars = [...piece];
  const reads = (char: string): boolean => /[\p{L}\p{N}]/u.test(char.normalize('NFKC'));
  const first = chars.findIndex(reads);
  if (first < 0) return [piece.length, piece.length];
  const last = chars.findLastIndex((char) => char === '/' || reads(char));
  return [chars.slice(0, first).join('').length, chars.slice(0, last + 1).join('').length];
}

/** A part of a text, with its offset. */
interface Piece {
  at: number;
  text: string;
}

/**
 * The pieces of a text between delimiters, with their offsets. General punctuation starts a new piece and belongs to it: an
 * address ends there, so what follows is judged on its own, and a host Telegram may read with one in it is still found. In
 * an answer (`open`) so does every other character no web address holds, except one that reads as part of a host (`readsAsHost`).
 */
function pieces(text: string, open = false): Piece[] {
  const found: Piece[] = [];
  let at = -1;
  let i = 0;
  for (const char of text) {
    const ends = DELIMITER.test(char);
    const starts = !ends && (open ? NO_ADDRESS_CHAR.test(char) && !readsAsHost(char) : PUNCTUATION.test(char));
    if ((starts || ends) && at >= 0) found.push({ at, text: text.slice(at, i) });
    if (ends) at = -1;
    else if (starts || at < 0) at = i;
    i += char.length;
  }
  if (at >= 0) found.push({ at, text: text.slice(at) });
  return found;
}

/** Takes an address that ends at `to` out of the pieces after the one at `index`, which it may run into; what is left of the last is a piece of its own. */
function passAddress(line: Piece[], index: number, to: number): void {
  let last = index;
  while (last + 1 < line.length && line[last + 1]!.at < to) last += 1;
  const left = line[last]!.text.slice(to - line[last]!.at);
  line.splice(index + 1, last - index, ...(left === '' ? [] : [{ at: to, text: left }]));
}

/** The @handles the asker wrote, lowercase: only these may ping. */
function askerHandles(asker: string): Set<string> {
  const [visible] = normalized([asker]);
  return new Set([...visible!.matchAll(/@([A-Za-z0-9_]+)/g)].map((match) => match[1]!.toLowerCase()));
}

/**
 * Where a URL that starts at a place in the text ends: at the next character of `ends`. Places are asked in rising order; the
 * last end is remembered, so a long run of glued addresses is scanned once and not once for each.
 */
function urlEnds(text: string, ends: RegExp): (from: number) => number {
  let end = -1;
  return (from) => {
    if (from < end) return end;
    end = from;
    while (end < text.length && !ends.test(text[end]!)) end += 1;
    return end;
  };
}

/** What may follow a vouched bare address and still be cut off: only punctuation that ends a sentence. */
const SENTENCE_TAIL = /^[.,;:!?]*$/;

// The punctuation Telegram cuts off an address too, then what follows a bracket the address ends at, up to where Telegram
// stops reading at the latest. A * or _ right after the address is part of it for Telegram ("t.me/bot_").
const TAIL_ONLY = /[.,;:!?']*(?:[)\]}][.,;:!?'*_)\]}]*)?(?:$|(?=[\s\p{Z}<>"\\«»]))/uy;
/** Whether Telegram ends an address here too, however far it reads: only punctuation stands before the next sure end. */
function endsForTelegram(text: string, at: number): boolean {
  TAIL_ONLY.lastIndex = at;
  return TAIL_ONLY.test(text);
}

/** An address found in a text, with its range. */
interface FoundAddress extends OpenAddress {
  from: number;
  to: number;
}

const ALONE = /(?<=(?:^|[\s\p{Z}])[([{<]*)/uy;
/**
 * Whether an address may stand raw in plain text, which has no tag for a link: nothing but opening brackets stands between it
 * and the space before it, it ends for Telegram too, and it holds nothing that would come alive on its own. Telegram does not
 * link every address: it leaves out a name that imitates its own, and a bare host with an ending it does not know.
 */
function linksItself(text: string, { from, to, url }: FoundAddress): boolean {
  ALONE.lastIndex = from;
  if (!ALONE.test(text) || !endsForTelegram(text, to)) return false;
  return !/[@:]|t\.me|telegram\./i.test((url.pathname + url.search + url.hash).normalize('NFKC'));
}

/**
 * The address that starts at `from`, up to its end (`addressEnd`), without the sentence punctuation there. The host is judged
 * first, so a refused one costs no look at what follows. Never a part of an address with a user name, nor one cut short by a
 * backslash, a backtick or its length.
 */
function addressFrom(text: string, from: number, prefix: string, policy?: LinkPolicy): FoundAddress | null {
  const host = text.slice(from, hostEnd(text, from));
  const past = /[/?#]/.test(text[from + host.length] ?? '');
  if (openAddress(prefix + (past ? host : withoutTail(host)), () => true) === null || matchAt(USER_NAME, text, from) !== '') return null;
  const end = addressEnd(text, from);
  if (end - from > MAX_LINK_CHARS || /[`\\]/.test(text[end] ?? '')) return null;
  const address = withoutTail(text.slice(from, end));
  const found = openAddress(prefix + address, (written) => policy !== undefined && trustedUrl(written, policy, true));
  return found === null ? null : { ...found, from, to: from + address.length };
}

/** The address with its scheme that stands in a piece of an answer, or null. */
function schemeAddress(text: string, piece: Piece, policy: LinkPolicy): FoundAddress | null {
  const match = /(?<![\p{L}\p{N}])https?:\/\//iu.exec(piece.text);
  if (match === null) return null;
  const before = piece.text.slice(0, match.index);
  if (before.includes('@') || linkLike(before)) return null;
  return addressFrom(text, piece.at + match.index, '', policy);
}

// The last label of a host written without a scheme. Every country has two letters; those that are also a file name's
// ending (main.py, README.md, Node.js) are left out, and longer ones are named, so a file or a missing space is no link.
const BARE_ENDING =
  /^(?:(?!(?:js|md|py|rb|rs|sh|ts)$)[a-z]{2}|com|net|org|edu|gov|mil|int|info|biz|app|dev|xyz|page|site|website|online|shop|store|blog|cloud|tech|news|media|agency|academy|university|education|school|jobs|careers|travel|events|design|studio|digital|world|global|live|life|club|community|foundation|berlin|hamburg|koeln|cologne|bayern|ruhr|saarland|wien|london|scot|wales|museum|health|care|bank|finance|games|music|video|wiki|space|today|tools|software|systems|services|solutions|group|team|work|works|xn--[a-z0-9-]+)$/;

/** The address without a scheme that a piece of an answer names ("geizhals.de/a"), opened over https, or null. One of our chats only with a policy. */
function bareAddress(text: string, piece: Piece, policy?: LinkPolicy): FoundAddress | null {
  const [start] = candidateRange(piece.text);
  if (/[@/.\\]/.test(piece.text.slice(0, start)) || text[piece.at - 1] === '@') return null;
  const ending = /^[^/?#:]*\.([^./?#:]+)\.?(?:[:/?#]|$)/.exec(withoutTail(piece.text.slice(start)))?.[1];
  if (ending === undefined || !(BARE_ENDING.test(ending) || (/^www\./i.test(piece.text.slice(start)) && /^\p{L}{2,}$/u.test(ending)))) return null;
  const found = addressFrom(text, piece.at + start, 'https://', policy);
  if (found === null) return null;
  // Written without the scheme that was not there; a host outside ASCII is written whole, in its xn-- form.
  return found.written === found.url.href && found.written !== `https://${text.slice(found.from, found.to)}` ? found : { ...found, written: text.slice(found.from, found.to) };
}

// An email address as Telegram's detector accepts one (tdlib `is_email_address`),
// with the last character before the @ a word character so the @ cannot start a
// mention. Telegram reads any wider text around an @ and a host as a web link
// with a user name, so the pattern is never wider than Telegram's.
const EMAIL = /^(?:[a-z0-9_-]{0,26}[.+]){0,10}[a-z0-9_-]{0,34}[a-z0-9_]@(?:(?:[a-z0-9][a-z0-9_-]{0,28})?[a-z0-9]\.){1,6}[a-z]{2,8}$/i;
// Characters Telegram never reads as part of the user name before an @: the
// address starts right after one of them, or at the start of the text.
const EMAIL_BEFORE = /^[ \n()[\]{}<>"'`«»]$/;

// Emphasis marks and opening quotes before an address, and the marks and punctuation that end a sentence after it.
const EMAIL_LEAD = /^[*_~\u201C\u201E\u2018\u2014\u2013]+/;
const EMAIL_TAIL = /(?<![.:?!*_~])[.:?!*_~]+$/;

/** Where the one plain email address of a text stands, with nothing but marks, quotes and closing punctuation around it; null for any other text. */
function emailWithin(text: string): [from: number, to: number] | null {
  const tail = EMAIL_TAIL.exec(text);
  const end = tail?.index ?? text.length;
  const lead = EMAIL_LEAD.exec(text)?.[0] ?? '';
  let from = lead.length;
  // An underscore that no other one closes belongs to the name before the @.
  if (tail?.[0].includes('_') !== true) while (lead[from - 1] === '_') from -= 1;
  return EMAIL.test(text.slice(from, end)) ? [from, end] : null;
}

/**
 * The range of the address when a piece is one plain email address (`emailWithin`) and nothing Telegram could read on to
 * as a part of it follows; null otherwise. The piece ends at a delimiter, none of which Telegram reads as part of a host,
 * port or path, or at general punctuation (a closing quote, a dash, an ellipsis): behind that one, up to the next
 * delimiter, nothing may stand that belongs to an address.
 */
function plainEmail(text: string, piece: Piece): [from: number, to: number] | null {
  if (piece.at > 0 && !EMAIL_BEFORE.test(text[piece.at - 1]!)) return null;
  const range = emailWithin(piece.text);
  if (range === null) return null;
  const end = piece.at + piece.text.length;
  let next = end;
  while (next < text.length && !DELIMITER.test(text[next]!)) next += 1;
  if (next > end && (!PUNCTUATION.test(text[end]!) || /[./:?#@&=%]/.test(text.slice(end, next).replace(EMAIL_TAIL, '')))) return null;
  return [piece.at + range[0], piece.at + range[1]];
}

/** A character of a refused link as shown: dots and colons inert inside the address, every @ inert. */
function inertChar(char: string, inside: boolean): string {
  if (inside && DOT.test(char)) return '[.]';
  if (inside && char === ':') return '[:]';
  return char === '@' ? '[@]' : char;
}

/**
 * The visible text with every link and @handle the rule refuses made inert.
 * `keepAddress` is told the range of each plain email address, which stays as written.
 * `linkHost` is asked about each bare host of a vouched address,
 * and in an answer about every address. `open` is there for an answer: the
 * text of a link already written (`settled`) is left alone and ends every
 * address beside it, an address in code stands as written, no link, and `untagged`
 * text gets no tag for a link, as in plain text.
 */
function defangVisible(
  text: string,
  policy: LinkPolicy,
  handles: Set<string>,
  keepAddress: (from: number, to: number) => void,
  linkHost?: (from: number, to: number, url: string) => boolean,
  open?: { settled: (at: number) => boolean; inCode: (from: number, to: number) => boolean; untagged: (at: number) => boolean },
): string[] {
  // Indexed by UTF-16 unit, like `text`; a replaced unit holds its new text.
  const chars = text.split('');
  const result = chars.slice();
  const judged = open === undefined ? text : chars.map((char, at) => (open.settled(at) ? ' ' : char)).join('');
  const urlEnd = urlEnds(text, URL_END);
  const longestEnd = urlEnds(text, LONGEST_URL_END);
  /** Whether the address from a place up to the next of these ends, without the punctuation there, is a trusted one. */
  const trustedFrom = (from: number, ends: (from: number) => number): boolean => {
    let to = ends(from);
    while (to > from && !/[\p{L}\p{N}/]/u.test(text[to - 1]!)) to -= 1;
    return trustedUrl(text.slice(from, to), policy, false, text.slice(to, longestEnd(from)));
  };
  // Where the first letter or digit since the last delimiter stands; -1 before there is one.
  let runStart = -1;
  // `reach` lets the handle run past `to`: an @ right before a trusted link still names a handle.
  const defangMentions = (from: number, to: number, reach = to): void => {
    for (let i = from; i < to; i += 1) {
      if (chars[i] !== '@') continue;
      const handle = /^[A-Za-z0-9_]+/.exec(text.slice(i + 1, reach))?.[0];
      if (handle === undefined || handles.has(handle.toLowerCase())) continue;
      result[i] = `@${ZERO_WIDTH_JOINER}`;
    }
  };
  const line = pieces(judged, open !== undefined);
  for (const [index, piece] of line.entries()) {
    const end = piece.at + piece.text.length;
    const [start, stop] = candidateRange(piece.text);
    if (DELIMITER.test(text[piece.at - 1] ?? ' ')) runStart = -1;
    if (runStart < 0 && start < stop) runStart = piece.at + start;
    if (!linkLike(piece.text)) {
      // A handle may run on into the text of a link beside it.
      defangMentions(piece.at, end, open === undefined ? end : text.length);
      continue;
    }
    const address = plainEmail(text, piece);
    if (address !== null) {
      keepAddress(...address);
      continue;
    }
    if (open !== undefined) {
      const named = schemeAddress(judged, piece, policy) ?? vouchedHost(judged, piece, policy) ?? bareAddress(judged, piece, policy);
      const found = named === null || open.inCode(named.from, named.to) ? null : named;
      // Telegram is not trusted to read the address as it is meant: it is a written link, or raw where reading it otherwise does no harm.
      const href = found !== null && WRITTEN_SCHEME.test(found.written) ? found.written : found?.url.href;
      if (found !== null && (linkHost === undefined || open.untagged(found.from) ? linksItself(text, found) : linkHost(found.from, found.to, href!))) {
        defangMentions(piece.at, found.from, text.length);
        result.fill('', found.from, found.to);
        result[found.from] = found.written;
        passAddress(line, index, found.to);
        continue;
      }
    } else {
      // Telegram reads an @ right before a host as a mention, so the rest is plain text, not one trusted link. It may also read
      // on across general punctuation, from the text before the piece too: all of that must be one trusted link as well.
      if (chars[piece.at + start - 1] !== '@' && chars[runStart - 1] !== '@' && trustedFrom(piece.at + start, urlEnd) && trustedFrom(runStart, longestEnd)) {
        defangMentions(piece.at, piece.at + start, end);
        defangMentions(piece.at + stop, end);
        continue;
      }
      const host = linkHost === undefined ? null : vouchedHost(text, piece, policy);
      if (host !== null && linkHost!(host.from, host.to, host.url.href)) continue;
    }
    // Dots and colons are made inert only inside the address, so a sentence's closing dot stays as written.
    for (let i = piece.at; i < end; i += 1) {
      if (open?.inCode(i, i + 1) !== true) result[i] = inertChar(chars[i]!, i >= piece.at + start && i < piece.at + stop);
    }
  }
  return result;
}

/** Decodes the entities Telegram decodes: the four named ones and every numeric one. */
export function decodeEntities(text: string): string {
  return text.replace(/&(?:(amp|lt|gt|quot)|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/g, (whole, name: string | undefined, decimal: string | undefined, hex: string | undefined) => {
    if (name !== undefined) return ({ amp: '&', lt: '<', gt: '>', quot: '"' } as Record<string, string>)[name]!;
    const code = decimal !== undefined ? Number(decimal) : parseInt(hex!, 16);
    return code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? whole : String.fromCodePoint(code);
  });
}

const TAG = /<[^>]*>/g;
const TAG_NAME = /^<(\/?)([a-z][a-z0-9-]*)/i;
const ANCHOR_OPEN = /^<a\s[^>]*?href\s*=\s*"([^"]*)"[^>]*>$/i;

/** How a bare host of a vouched address is shown: as an `<a>`, as written for a later pass to decide, or inert like any other host. */
type HostForm = 'anchor' | 'asWritten' | 'inert';

/** A generated tag is one the code span of an address added: an empty pair it leaves is dropped. */
type Token = { kind: 'tag'; html: string; generated?: boolean } | { kind: 'text'; text: string; settled?: boolean; untagged?: boolean };
const isAnchorOpen = (token: Token | undefined): token is Token & { kind: 'tag' } => token?.kind === 'tag' && /^<a[\s>]/i.test(token.html);
const isAnchorClose = (token: Token | undefined): boolean => token?.kind === 'tag' && /^<\/a\s*>$/i.test(token.html);
const hrefOf = (html: string): string => decodeEntities(ANCHOR_OPEN.exec(html)?.[1] ?? '').trim();

/** The tags and the decoded text between them, in order. */
function tokensOf(html: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  for (const match of html.matchAll(TAG)) {
    if (match.index > last) tokens.push({ kind: 'text', text: decodeEntities(html.slice(last, match.index)) });
    tokens.push({ kind: 'tag', html: match[0] });
    last = match.index + match[0].length;
  }
  if (last < html.length) tokens.push({ kind: 'text', text: decodeEntities(html.slice(last)) });
  return tokens;
}

/**
 * The link an answer shows for the `<a>` at tokens[at], and the index after what it replaces; null when the address is
 * not one an answer links. The label is kept when it names no other site; the address follows it unless the site is
 * known or the text already shows it, so a second pass changes nothing.
 */
function openAnchor(tokens: readonly Token[], at: number): { tokens: Token[]; next: number } | null {
  const token = tokens[at];
  const address = isAnchorOpen(token) ? openAddress(hrefOf(token.html)) : null;
  if (address === null) return null;
  let close = at + 1;
  while (close < tokens.length && !isAnchorClose(tokens[close])) close += 1;
  const inside = tokens.slice(at + 1, close);
  const label = normalized(inside.map((part) => (part.kind === 'text' ? part.text : ''))).join('').trim();
  const { url, written } = address;
  const tag: Token = { kind: 'tag', html: `<a href="${escapeAttribute(written)}">` };
  const closing: Token = { kind: 'tag', html: '</a>' };
  const shown: Token[] = [tag, { kind: 'text', text: written, settled: true }, closing];
  const same = (openAddress(label) ?? openAddress(`https://${label}`))?.url.href === url.href;
  if (!same && (label === '' || labelMisleads(label, url))) return { tokens: shown, next: close + 1 };
  const kept: Token[] = [tag, ...inside.map((part): Token => (part.kind === 'text' ? { ...part, settled: true } : part)), closing];
  const [gap, following, text] = tokens.slice(close + 1, close + 4);
  const follows = gap?.kind === 'text' && gap.text === ' (' && isAnchorOpen(following) && hrefOf(following.html) === written && text?.kind === 'text' && text.text === written;
  if (same || knownSite(url) || follows) return { tokens: kept, next: close + 1 };
  return { tokens: [...kept, { kind: 'text', text: ' (' }, ...shown, { kind: 'text', text: ')' }], next: close + 1 };
}

/** A range of the visible text that generated tags go around; `splits` closes the formatting around it first. */
interface Wrap {
  from: number;
  to: number;
  open: string;
  close: string;
  splits: boolean;
}
interface OpenTag {
  name: string;
  html: string;
}

// Formatting Telegram does not hold code in: closed before an address's code
// span and reopened after it. A blockquote may hold code and stays open.
const AROUND_CODE = new Set(['b', 'i', 'u', 's', 'tg-spoiler']);
const CODE = new Set(['code', 'pre']);

function tagName(html: string): { name: string; closing: boolean } | null {
  const match = TAG_NAME.exec(html);
  return match === null ? null : { name: match[2]!.toLowerCase(), closing: match[1] === '/' };
}

/**
 * How a plain email address in text under these open tags is shown: `code`
 * when it already sits in a code span, `wrap` when only formatting is open and
 * a code span can be put around it, null when neither (a kept link, a spoiler,
 * a tag outside the set, or formatting outside a blockquote), so it is made inert.
 */
function addressContext(open: readonly OpenTag[]): 'code' | 'wrap' | null {
  if (open.some((tag) => tag.name === 'a')) return null;
  if (open.some((tag) => CODE.has(tag.name))) return 'code';
  // A spoiler hides its text: an address in it is made inert there, never lifted out into a code span.
  if (open.some((tag) => tag.name === 'tg-spoiler')) return null;
  let formatting = false;
  for (const tag of open) {
    if (AROUND_CODE.has(tag.name)) formatting = true;
    else if (tag.name !== 'blockquote' || formatting) return null;
  }
  return 'wrap';
}

/**
 * The tokens with every adjacent opening and closing tag of the same name
 * dropped when either was generated, or `all` of them, and empty text dropped,
 * so a code span or a divided address leaves no empty formatting behind.
 */
function withoutEmptyPairs(tokens: readonly Token[], all: boolean): Token[] {
  const out: Token[] = [];
  for (const token of tokens) {
    if (token.kind === 'text') {
      if (token.text.length > 0) out.push(token);
      continue;
    }
    const previous = out.at(-1);
    if (previous?.kind === 'tag' && (all || token.generated === true || previous.generated === true)) {
      const opening = tagName(previous.html);
      const closing = tagName(token.html);
      if (opening?.closing === false && closing?.closing === true && opening.name === closing.name) {
        out.pop();
        continue;
      }
    }
    out.push(token);
  }
  return out;
}

/** Whether the tags nest properly: every closing tag closes the innermost open one, and none stays open. */
function balanced(tokens: readonly Token[]): boolean {
  const stack: string[] = [];
  for (const token of tokens) {
    if (token.kind !== 'tag') continue;
    const tag = tagName(token.html);
    if (tag === null) continue;
    if (!tag.closing) stack.push(tag.name);
    else if (stack.pop() !== tag.name) return false;
  }
  return stack.length === 0;
}

/**
 * Applies the link rule to Telegram HTML. An `<a>` to a link the rule refuses
 * loses its tags and keeps its text, followed by the address made inert when it
 * was a web link; bare links and @handles in the text are made inert in place.
 * With `codeSpans`, a plain email address is shown in a code span (kept in one
 * it already sits in), else it is made inert too. `hosts` says how a bare host
 * of a vouched address is shown. In an answer (`LinkPolicy.open`) every web
 * address is a link instead (`openAnchor`, `schemeAddress`, `bareAddress`).
 * Text from `tagsEnd` on gets no tag for a link (`withinEntityLimit`).
 * Everything else, tags and text, is kept.
 */
function applyLinkRule(html: string, policy: LinkPolicy, codeSpans: boolean, hosts: HostForm, tagsEnd = html.length): string {
  const handles = askerHandles(policy.asker);
  for (const handle of policy.register?.handles ?? []) handles.add(handle);
  const tokens = [...tokensOf(html.slice(0, tagsEnd)), ...tokensOf(html.slice(tagsEnd)).map((token): Token => (token.kind === 'text' ? { ...token, untagged: true } : token))];

  // Refused anchors: their tags go, the address follows the text as plain text.
  const open: (string | null)[] = [];
  const kept: Token[] = [];
  let next = 0;
  for (const [index, token] of tokens.entries()) {
    if (index < next) continue;
    const linked = policy.open === true ? openAnchor(tokens, index) : null;
    if (linked !== null) {
      kept.push(...linked.tokens);
      next = linked.next;
      continue;
    }
    if (isAnchorOpen(token)) {
      const href = hrefOf(token.html);
      const mention = MENTION_HREF.exec(href);
      const trusted = mention === null ? trustedUrl(href, policy, true) : policy.register?.ids.has(Number(mention[1])) === true;
      if (trusted) {
        kept.push(token);
        open.push(null);
      } else open.push(/^https?:\/\//i.test(href) ? href : '');
      continue;
    }
    if (isAnchorClose(token)) {
      const refused = open.pop();
      if (refused === null || refused === undefined) kept.push(token);
      else if (refused.length > 0) kept.push({ kind: 'text', text: ` (${refused})` });
      continue;
    }
    kept.push(token);
  }

  // Tags that do not nest cannot be rewritten safely: every address is made inert instead.
  if (!balanced(kept)) codeSpans = false;

  // Each text token with the tags open around it, as the kept tags nest.
  const stack: OpenTag[] = [];
  const opened = new Map<number, OpenTag[]>();
  for (const [index, token] of kept.entries()) {
    if (token.kind === 'text') {
      opened.set(index, [...stack]);
      continue;
    }
    const tag = tagName(token.html);
    if (tag === null) continue;
    if (!tag.closing) stack.push({ name: tag.name, html: token.html });
    else {
      const at = stack.map((entry) => entry.name).lastIndexOf(tag.name);
      if (at >= 0) stack.length = at;
    }
  }

  // The visible text is judged whole, across formatting tags, as Telegram reads it.
  const indexes = kept.flatMap((token, index) => (token.kind === 'text' ? [index] : []));
  let start = 0;
  const texts = normalized(indexes.map((index) => (kept[index] as { text: string }).text)).map((text, at) => {
    const entry = { index: indexes[at]!, text, start, end: start + text.length, wraps: [] as Wrap[] };
    start = entry.end;
    return entry;
  });
  const visible = texts.map((entry) => entry.text).join('');
  // An email address always stays as written; a code span goes around it where one can: not across a tag, and not in plain text.
  const keepAddress = (from: number, to: number): void => {
    const entry = texts.find((candidate) => candidate.start <= from && to <= candidate.end);
    if (!codeSpans || entry === undefined || openText.untagged(from)) return;
    if (addressContext(opened.get(entry.index)!) === 'wrap') entry.wraps.push({ from, to, open: '<code>', close: '</code>', splits: true });
  };
  const linkHost = (from: number, to: number, url: string): boolean => {
    const entry = texts.find((candidate) => candidate.start <= from && from < candidate.end)!;
    // In an answer an address that formatting divides stands whole where it begins (`defangVisible`), but in no other link.
    const divided = to > entry.end;
    const around = opened.get(entry.index)!;
    if (around.some((tag) => CODE.has(tag.name))) return false;
    const anchor = around.find((tag) => tag.name === 'a');
    // The label of a kept link may name the site it opens, and no other.
    if (anchor !== undefined) {
      const href = hrefOf(anchor.html);
      const kept = parsedUrl(href);
      return !divided && kept !== null && siteOf(kept.hostname) === siteOf(new URL(url).hostname);
    }
    if (divided && policy.open !== true) return false;
    // A later pass must not read an address with its scheme anew, beside text already made inert.
    if (hosts === 'anchor' || (policy.open === true && WRITTEN_SCHEME.test(visible.slice(from, to)))) entry.wraps.push({ from, to: Math.min(to, entry.end), open: `<a href="${escapeAttribute(url)}">`, close: '</a>', splits: false });
    return true;
  };
  // The unit's text token: a link written above is settled, and one in a code tag is code.
  const units = policy.open === true ? texts.flatMap((entry) => Array<number>(entry.text.length).fill(entry.index)) : [];
  const openText = {
    untagged: (at: number): boolean => units.length > 0 && (kept[units[at]!] as { untagged?: boolean }).untagged === true,
    settled: (at: number): boolean => (kept[units[at]!] as { settled?: boolean }).settled === true,
    // Plain text loses its code tags, so what stands in them is judged there like the text around it.
    inCode: (from: number, to: number): boolean => hosts !== 'inert' && [...new Set(units.slice(from, to))].some((index) => opened.get(index)!.some((tag) => CODE.has(tag.name))),
  };
  const shown = defangVisible(visible, policy, handles, keepAddress, hosts === 'inert' ? undefined : linkHost, policy.open === true ? openText : undefined);
  const rebuilt = new Map<number, Token[]>();
  for (const entry of texts) {
    const around = opened.get(entry.index)!.filter((tag) => AROUND_CODE.has(tag.name));
    const parts: Token[] = [];
    let at = entry.start;
    for (const { from, to, open: opening, close, splits } of entry.wraps) {
      const reopened = splits ? around : [];
      parts.push({ kind: 'text', text: shown.slice(at, from).join('') });
      for (const tag of [...reopened].reverse()) parts.push({ kind: 'tag', html: `</${tag.name}>`, generated: true });
      parts.push({ kind: 'tag', html: opening, generated: true }, { kind: 'text', text: shown.slice(from, to).join('') }, { kind: 'tag', html: close, generated: true });
      for (const tag of reopened) parts.push({ kind: 'tag', html: tag.html, generated: true });
      at = to;
    }
    parts.push({ kind: 'text', text: shown.slice(at, entry.end).join('') });
    rebuilt.set(entry.index, parts);
  }
  const out = withoutEmptyPairs(kept.flatMap((token, index) => rebuilt.get(index) ?? [token]), policy.open === true);
  return out.map((token) => (token.kind === 'tag' ? token.html : escapeText(token.text))).join('');
}

/** How many entities of one message Telegram keeps, in their order; it reads the text of a later one as if it had no tag. */
const MAX_ENTITIES = 100;

/**
 * Where in the tokens the tags end that Telegram surely keeps, or null when it keeps all. Formatting around a link or code
 * counts for the parts it falls into there. A label is not parted from the address written out after it.
 */
function lastTag(tokens: readonly Token[]): number | null {
  const open: string[] = [];
  let count = 0;
  for (const [index, token] of tokens.entries()) {
    const tag = token.kind === 'tag' ? tagName(token.html) : null;
    if (tag === null) continue;
    if (tag.closing) {
      open.pop();
      continue;
    }
    count += AROUND_CODE.has(tag.name) ? 1 : 1 + 2 * open.filter((name) => AROUND_CODE.has(name)).length;
    open.push(tag.name);
    if (count <= MAX_ENTITIES) continue;
    const gap = tokens[index - 1];
    if (!isAnchorOpen(token) || gap?.kind !== 'text' || gap.text !== ' (' || !isAnchorClose(tokens[index - 2])) return index;
    return tokens.findLastIndex((before, at) => at < index && isAnchorOpen(before));
  }
  return null;
}

/**
 * One message of an answer the rule has passed, without the tags past Telegram's limit: a link there is its label and its
 * address, and the text is judged as plain text is, raw only where Telegram links exactly the address by itself.
 */
function withoutLateTags(html: string, policy: LinkPolicy): string {
  const tokens = tokensOf(html);
  const end = policy.open === true ? lastTag(tokens) : null;
  if (end === null) return html;
  const written = (token: Token): string => (token.kind === 'tag' ? token.html : escapeText(token.text));
  const head = tokens.slice(0, end).map(written).join('');
  let tail = '';
  // The tags open around a place in the tail: one left open by the head closes as before.
  const open: Token[] = [];
  for (const [at, token] of tokens.entries()) {
    if (at < end) continue;
    if (token.kind === 'text') tail += escapeText(token.text);
    else if (tagName(token.html)?.closing !== true) open.push(token);
    else if (open.length === 0) tail += token.html;
    else {
      const link = open.pop()!;
      const href = isAnchorOpen(link) ? hrefOf(link.html) : '';
      const label = tokens.slice(tokens.lastIndexOf(link, at), at).map((part) => (part.kind === 'text' ? part.text : '')).join('');
      const [gap, next] = tokens.slice(at + 1, at + 3);
      const follows = gap?.kind === 'text' && gap.text === ' (' && isAnchorOpen(next) && hrefOf(next.html) === href;
      const shown = label === href || openAddress(`https://${label}`)?.url.href === href;
      if (WRITTEN_SCHEME.test(href) && !shown && !follows) tail += escapeText(` (${href})`);
    }
  }
  return applyLinkRule(head + tail, policy, true, 'anchor', head.length);
}

/** Applies the link rule to Telegram HTML; see `applyLinkRule`. The default form is that of one whole message (`withoutLateTags`). */
export function filterLinks(html: string, policy: LinkPolicy, hosts: HostForm = 'anchor'): string {
  const filtered = applyLinkRule(html, policy, true, hosts);
  return hosts === 'anchor' ? withoutLateTags(filtered, policy) : filtered;
}

/** One message of an answer as the rule left it, or, with more tags than Telegram keeps, in the form it goes out in: that one may be longer. */
export function withinEntityLimit(html: string, policy: LinkPolicy): string {
  const linked = applyLinkRule(html, policy, true, 'anchor');
  const kept = withoutLateTags(linked, policy);
  return kept === linked ? html : kept;
}

/** The link rule for plain text, as sent when Telegram refuses the HTML. */
export function filterPlainLinks(text: string, policy: LinkPolicy): string {
  return decodeEntities(applyLinkRule(escapeText(text), policy, false, 'inert'));
}

/** Whether one web address, written with its scheme as a link target, stays clickable under the policy: the decision the rule makes for an `<a href>`. */
export function linkAllowed(url: string, policy: LinkPolicy): boolean {
  return (policy.open === true && openAddress(url.trim()) !== null) || trustedUrl(url.trim(), policy, true);
}

/**
 * What the markdown rule reads as one unit, first match first: a fenced block or a code span; a link whose label holds
 * no bracket or line break and whose target holds no space or unbalanced parenthesis; a bare https address.
 */
const markdownToken = (scheme: string): RegExp => new RegExp(
  [
    '^[^\\S\\n]*```[^\\n]*(?:\\n(?![^\\S\\n]*```[^\\S\\n]*$)[^\\n]*)*(?:\\n[^\\S\\n]*```[^\\S\\n]*$)?|(?<!\\\\)`[^`\\n]+`',
    '\\[([^[\\]\\n]*)\\]\\(\\s{0,9}<?((?:[^\\s()<>]|\\([^\\s()<>]*\\))*)>?(?:\\s{1,9}"[^"\\n]*")?\\s{0,9}\\)',
    `(?<![\\p{L}\\p{N}@])(${scheme}:\\/\\/)(?=${ADDRESS_CHAR})`,
  ].join('|'),
  'gimu',
);
const MARKDOWN_TOKEN = markdownToken('https');
/** The same for an answer, where an http address is a link too. */
const OPEN_MARKDOWN_TOKEN = markdownToken('https?');

/** A unit of markdown with its range: a written link, a bare address (`bare`), or code. */
interface MarkdownUnit {
  from: number;
  to: number;
  label?: string;
  target?: string;
  bare?: true;
}

/** The units of a markdown text in order; a bare address runs to its end (`addressEnd`), and the next unit may start right there. */
function* markdownUnits(text: string, token: RegExp): Generator<MarkdownUnit> {
  const next = new RegExp(token);
  for (let match = next.exec(text); match !== null; match = next.exec(text)) {
    const from = match.index;
    if (match[3] === undefined) yield { from, to: next.lastIndex, label: match[1], target: match[2] };
    else {
      const to = addressEnd(text, from);
      // Nothing inside a refused, too long address is an address of its own.
      next.lastIndex = to - from > MAX_LINK_CHARS ? to + /^[^\s<>"'`()[\]{},;!]*/.exec(text.slice(to))![0].length : to;
      yield { from, to, bare: true };
    }
  }
}

/** The ranges of the written links, the bare addresses and the code (`code`) of a markdown text, in order. */
export const markdownSpans = (text: string): { from: number; to: number; code: boolean }[] =>
  [...markdownUnits(text, OPEN_MARKDOWN_TOKEN)].map(({ from, to, label, bare }) => ({ from, to, code: label === undefined && bare !== true }));

/** The address a markdown target opens, or null when it is refused or, outside an answer, not https. */
function webTarget(target: string, policy: LinkPolicy): URL | null {
  const open = policy.open === true ? openAddress(target.trim()) : null;
  if (open !== null) return open.url;
  if (!linkAllowed(target, policy)) return null;
  const url = new URL(target.trim());
  return url.protocol === 'https:' ? url : null;
}

/** A bare address without the sentence punctuation and emphasis markers after it. */
function withoutTail(address: string): string {
  let end = address.length;
  while (end > 0 && /[.,;:!?'*_]/.test(address[end - 1]!)) end -= 1;
  return address.slice(0, end);
}

/** Dots of other scripts and symbols that read as a dot between two letters. */
const DOT_LOOKALIKE = /[\u00B7\u0701\u0702\u2024\u2027\u22C5\u30FB\uA4F8\uA60E\u{10A50}]|\u{1D16D}/gu;

/** A name such as "Node.js": no site ends like this. Endings that are also a country's (".py", ".md") stay judged. */
const SCRIPT_NAME = /^[\p{L}\p{N}-]+\.(?:js|ts)[:.?]*$/iu;

/** Whether a label names another site than the one its link opens, a trusted one too, or holds an @; formatting never hides one. */
function labelMisleads(label: string, url: URL): boolean {
  const site = siteOf(url.hostname);
  const written = label.normalize('NFKC').replace(DOT_LOOKALIKE, '.');
  const seen = written.replace(/[*_~]/g, '');
  const namesSite = (piece: string): boolean => {
    const [start, stop] = candidateRange(piece);
    const named = parsedCandidate(piece.slice(start, stop));
    return named !== null && named.scheme === undefined && siteOf(named.host) === site;
  };
  const misleads = (text: string): boolean => pieces(text).some((piece) => linkLike(piece.text) && !namesSite(piece.text) && !SCRIPT_NAME.test(piece.text));
  // The page shows a marker that closes nothing, so the label is judged with its markers too.
  return seen === '' || seen.includes('@') || misleads(seen) || misleads(written);
}

/**
 * The label of a written link, without the brackets, backticks, backslashes and pipes that could end the link or a
 * table cell early. The site the link opens is the label instead when there is no other, or when the given one holds an
 * @ or an address that names another site, a trusted one too; formatting never hides such an address.
 */
function markdownLabel(raw: string, url: URL): string {
  const clean = raw.replace(/[`\\[\]]/g, '').replaceAll('|', '-').trim();
  if (labelMisleads(clean, url)) return siteOf(url.hostname);
  return clean;
}

/** The one form a link is written in, `[label](https target)`, or null when it is refused or too long for the pages. */
function markdownLink(label: string, target: string, policy: LinkPolicy): string | null {
  const url = webTarget(target, policy);
  if (url === null) return null;
  const href = encodedHref(url);
  const text = markdownLabel(label, url);
  return Math.max(href.length, text.length) > MAX_LINK_CHARS ? null : `[${text}](${href})`;
}

/** Text that holds no written link, under the plain rule, with no `://` left in it for the pages to link. */
const withoutAddresses = (text: string, policy: LinkPolicy): string => filterPlainLinks(text, policy).replaceAll('://', '[:]//');

/** Rounds of unwrapping: a refused link around another comes out after the inner one is gone. One left after them is made inert as text. */
const MARKDOWN_UNWRAP_ROUNDS = 8;

/**
 * The link rule for model markdown shown outside Telegram. Every link the pages may show is written here, in one form:
 * an allowed markdown link (`linkAllowed`), a bare allowed https address, named by its site, and a bare host of a vouched
 * address. A refused link keeps
 * only its label. All other text passes the plain rule (`filterPlainLinks`) and holds neither `](` nor `://` after it,
 * so nothing in it can be read as a link, however a page reads markdown; in code `](` stays, as code. Invisible
 * characters are removed first. In an answer (`LinkPolicy.open`) every http or https address is allowed, a bare one of any
 * site is written as a link, code stands as written, and what is left follows the closed rule.
 */
export function filterMarkdownLinks(markdown: string, policy: LinkPolicy): string {
  const open = policy.open === true;
  const closed: LinkPolicy = { ...policy, open: undefined };
  const token = open ? OPEN_MARKDOWN_TOKEN : MARKDOWN_TOKEN;
  const clean = normalized([markdown])[0]!;
  let text = open ? readableEmails(clean) : clean;
  for (let round = 0; round < MARKDOWN_UNWRAP_ROUNDS; round += 1) {
    let next = '';
    let done = 0;
    for (const { from, to, label, target } of markdownUnits(text, token)) {
      if (label === undefined || webTarget(target!, policy) !== null) continue;
      next += text.slice(done, from) + label;
      done = to;
    }
    next += text.slice(done);
    if (next === text) break;
    text = next;
  }
  const plain = (from: number, to: number): string => withoutAddresses(text.slice(from, to), closed).replaceAll('](', '] (');
  let out = '';
  let last = 0;
  let afterLink = false;
  const put = (from: number, to: number, written: string, isLink: boolean): void => {
    const before = plain(last, from);
    // A backslash right before a written link would escape its bracket.
    // Links that touch would read as one label.
    out += (isLink ? before.replace(/\\+$/, '') : before) + (afterLink && isLink && /^[*_~\\]*$/.test(before) ? ' ' : '') + written;
    afterLink = isLink;
    last = to;
  };
  // The bare hosts of vouched addresses, and in an answer every bare address, in text that holds no link and no code.
  const linkHosts = (to: number): void => {
    const line = pieces(text.slice(last, to), open).map((found) => ({ ...found, at: found.at + last }));
    for (const [index, piece] of line.entries()) {
      const host = vouchedHost(text, piece, policy) ?? (open ? bareAddress(text.slice(0, to), piece) : null);
      const written = host === null ? null : markdownLink(text.slice(host.from, host.to), host.url.href, policy);
      if (written === null) continue;
      put(host!.from, host!.to, written, true);
      passAddress(line, index, last);
    }
  };
  for (const { from, to, label, target, bare } of markdownUnits(text, token)) {
    // An address cut short by a backtick or a backslash is another address than the one written, and so is one with a user name.
    if (bare && (/[`\\]/.test(text[to] ?? '') || matchAt(USER_NAME, text, from) !== '')) continue;
    const whole = text.slice(from, to);
    const address = bare ? withoutTail(whole) : target;
    // The address stands as written. A link written in code loses its form: a page that ends the code earlier shows no label for it.
    const code = open ? whole.replace(/\]\((?=\s*<?https?:)/gi, '] (') : withoutAddresses(whole, closed);
    const written = address === undefined ? code : markdownLink(label ?? '', address, policy);
    if (written === null) continue;
    linkHosts(from);
    put(from, bare ? from + address!.length : to, written, address !== undefined);
  }
  linkHosts(text.length);
  return out + plain(last, text.length);
}

/** An address as this rule used to write it (`anna[@]example[.]com`), alone between spaces, brackets, quotes or marks. */
const INERT_EMAIL =
  /(?<![^\s()<>{}"'`*_«»,;\u201C\u201E\u2018])[\w+-]{1,64}(?:(?:\[\.\]|\.)[\w+-]{1,64}){0,10}\[@\][\w-]{1,64}(?:(?:\[\.\]|\.)[\w-]{1,64}){1,10}(?![\w/#@-]|\[[.@:/]\]|[:?][^\s()<>"'*_.,!\u201D\u2019])/g;

const MAIL_LINK = /\[([^[\]\n]{1,200})\]\(mailto:([^()\s?]{3,254})(?:\?[^()\s]{0,2000})?\)/gi;

/** Text of the model with the addresses it copied from older messages in the inert form written normally. */
export function normalEmails(text: string): string {
  return text.replace(INERT_EMAIL, (shown) => {
    const written = shown.replaceAll('[@]', '@').replaceAll('[.]', '.');
    return emailWithin(written) === null ? shown : written;
  });
}

/** An answer with its email addresses written normally, also those in mail links, which no surface shows. */
export function readableEmails(text: string): string {
  return normalEmails(text).replace(MAIL_LINK, (link, label: string, address: string) => {
    if (!EMAIL.test(address)) return link;
    return label.replace(/^[*_~`]+|(?<![*_~`])[*_~`]+$/g, '') === address ? label : `${label} (${address})`;
  });
}

/**
 * The link to a message in a supergroup: https://t.me/c/<chat id without the
 * -100 prefix>/<topic>/<message>, or without the topic part for a null topic
 * (a supergroup without topics). Null for a chat id that is not a supergroup's.
 */
export function groupMessageUrl(chatId: number, topicId: number | null, messageId: number): string | null {
  const id = String(chatId);
  if (!/^-100\d+$/.test(id)) return null;
  return topicId === null ? `https://t.me/c/${id.slice(4)}/${messageId}` : `https://t.me/c/${id.slice(4)}/${topicId}/${messageId}`;
}
