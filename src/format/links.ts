import { escapeText } from './html';

/**
 * The one owner of the link rule for model text sent to Telegram. A link
 * stays clickable only when it points to a trusted site (linear.app; Notion:
 * notion.so, notion.site and their subdomains; studentsunion.uz and its
 * subdomains) or to one of our own Telegram chats, or when the asker wrote
 * that exact link in their own message. Every other link, in an `<a href>`
 * or written bare, becomes plain text Telegram does not link ("evil[.]com").
 * An @handle pings only when the asker wrote it; any other gets a zero-width
 * joiner after the @, so Telegram neither links nor notifies.
 *
 * The rule works on the visible text, as Telegram reads it: entities decoded
 * and formatting tags ignored, so a link split by bold or written with
 * entities is still found.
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
  /** What the asker wrote for this turn; empty when no one asked (a mail summary). */
  asker: string;
}

const TRUSTED_DOMAINS = ['notion.so', 'notion.site', 'studentsunion.uz'];
const TRUSTED_HOSTS = ['linear.app'];
const TELEGRAM_HOST = 't.me';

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
    else if (/^[a-z0-9_]{4,32}$/i.test(first) && first.toLowerCase() !== 'c' && first.toLowerCase() !== 's') usernames.add(first.toLowerCase());
  }
  return { chatIds: [...new Set(chatIds)], usernames: [...usernames], invites: [...invites] };
}

/** The same targets with the bot's own username added. */
export function withBotUsername(targets: TelegramTargets, botUsername: string | undefined): TelegramTargets {
  if (botUsername === undefined || botUsername.length === 0) return targets;
  return { ...targets, usernames: [...new Set([...targets.usernames, botUsername.toLowerCase()])] };
}

// A link candidate Telegram could resolve one way and the URL parser another is
// never trusted: only plain ASCII hosts and a narrow set of path characters.
const CLEAN_URL = /^(?:(https?):\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)\.?(?::\d{1,5})?(?:[/?#][A-Za-z0-9\-._~%/=?&#+]*)?$/i;

function trustedTelegramPath(url: URL, targets: TelegramTargets): boolean {
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  const [first, second] = segments;
  if (first === undefined) return false;
  if (first === 'c') {
    return second !== undefined && /^\d+$/.test(second) && targets.chatIds.some((id) => String(id) === `-100${second}`);
  }
  if (first.startsWith('+')) return targets.invites.includes(`/${first}`);
  if (first.toLowerCase() === 'joinchat') return second !== undefined && targets.invites.includes(`/joinchat/${second}`);
  const username = (first === 's' ? second : first)?.toLowerCase();
  return username !== undefined && targets.usernames.includes(username);
}

/** Whether a URL, written as text or in an href, points to a trusted site or one of our chats. */
function trustedUrl(candidate: string, targets: TelegramTargets, hrefOnly: boolean): boolean {
  const match = CLEAN_URL.exec(candidate);
  if (match === null) return false;
  if (hrefOnly && match[1] === undefined) return false;
  const host = match[2]!.toLowerCase();
  let url: URL;
  try {
    url = new URL(match[1] === undefined ? `https://${candidate}` : candidate);
  } catch {
    return false;
  }
  // The URL parser must read the same host the pattern did, with no userinfo.
  if (url.hostname.replace(/\.$/, '') !== host || url.username !== '' || url.password !== '') return false;
  if (TRUSTED_HOSTS.includes(host)) return true;
  if (TRUSTED_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))) return true;
  return host === TELEGRAM_HOST && trustedTelegramPath(url, targets);
}

const DOT = /[.。．｡]/;
// Characters that end a link for this rule. A host never contains one, so a
// link Telegram would find always sits whole inside one piece.
const DELIMITER = /[\s\p{Z}<>"'`()[\]{}|\\^«»,;!]/u;
const LINK_LIKE = [
  /:\/\//,
  new RegExp(`[\\p{L}\\p{N}_-]${DOT.source}(?:\\p{L}{2,}|xn--)`, 'iu'),
  new RegExp(`\\d{1,3}(?:${DOT.source}\\d{1,3}){3}`, 'u'),
];
const ZERO_WIDTH_JOINER = '‍';

/** Whether Telegram could read the piece as a link. Invisible format characters do not hide one. */
function linkLike(piece: string): boolean {
  const visible = piece.replace(/\p{Cf}/gu, '');
  return LINK_LIKE.some((pattern) => pattern.test(visible));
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

/** The link candidates and @handles the asker wrote, so they pass unchanged. */
function askerWrote(asker: string): { links: Set<string>; handles: Set<string> } {
  const links = new Set<string>();
  for (const piece of pieces(asker)) {
    if (!linkLike(piece.text)) continue;
    const [start, end] = candidateRange(piece.text);
    const candidate = piece.text.slice(start, end);
    links.add(candidate);
    if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
      links.add(`https://${candidate}`);
      links.add(`http://${candidate}`);
    }
  }
  const handles = new Set([...asker.matchAll(/@([A-Za-z0-9_]+)/g)].map((match) => match[1]!.toLowerCase()));
  return { links, handles };
}

/** The visible text with every link and @handle the rule refuses made inert. */
function defangVisible(text: string, policy: LinkPolicy, wrote: ReturnType<typeof askerWrote>): string[] {
  // Indexed by UTF-16 unit, like `text`; a replaced unit holds its new text.
  const chars = text.split('');
  const result = chars.slice();
  const defangMentions = (from: number, to: number): void => {
    for (let i = from; i < to; i += 1) {
      if (chars[i] !== '@') continue;
      const handle = /^[A-Za-z0-9_]+/.exec(text.slice(i + 1, to))?.[0];
      if (handle === undefined || wrote.handles.has(handle.toLowerCase())) continue;
      result[i] = `@${ZERO_WIDTH_JOINER}`;
    }
  };
  for (const piece of pieces(text)) {
    const end = piece.at + piece.text.length;
    if (!linkLike(piece.text)) {
      defangMentions(piece.at, end);
      continue;
    }
    const [start, stop] = candidateRange(piece.text);
    const candidate = piece.text.slice(start, stop);
    if (wrote.links.has(candidate) || trustedUrl(candidate, policy.telegram, false)) {
      defangMentions(piece.at, piece.at + start);
      defangMentions(piece.at + stop, end);
      continue;
    }
    for (let i = piece.at; i < end; i += 1) {
      const char = chars[i]!;
      if (DOT.test(char)) result[i] = '[.]';
      else if (char === ':') result[i] = '[:]';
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
  const wrote = askerWrote(policy.asker);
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
      const trusted = wrote.links.has(href) || trustedUrl(href, policy.telegram, true);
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
  const texts = kept.flatMap((token, index) => (token.kind === 'text' ? [{ index, text: token.text }] : []));
  const visible = texts.map((entry) => entry.text).join('');
  const shown = defangVisible(visible, policy, wrote);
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
