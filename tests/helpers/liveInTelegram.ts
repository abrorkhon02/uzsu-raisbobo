import { decodeEntities } from '../../src/format/links';

// What Telegram could still act on in an HTML message the link rule passed: a handle, a t.me address or a tg: scheme
// that stands outside every link and code tag, and the target of a link that leads to another chat or to tg:.

const LINK_OR_CODE = /<(a|code|pre)\b[^>]*>[\s\S]*?<\/\1>/g;
const LIVE = /@[a-z0-9_]{2,}|(?:t\.me|telegram\.(?:me|dog))(?![a-z0-9])[^\s<]*|\btg:[^\s<]*/gi;
const HREF = /<a href="([^"]*)"/g;
const TELEGRAM_TARGET = /^(?:tg:|https?:\/\/(?:[^/?#]*\.)?(?:t\.me|telegram\.me|telegram\.dog)\.?(?:[:/?#]|$))/i;

/** Everything Telegram could act on; `ownChats` are the link targets that open our own chats. */
export function liveInTelegram(html: string, ownChats: readonly string[] = []): string[] {
  const targets = [...html.matchAll(HREF)].map((match) => decodeEntities(match[1]!)).filter((href) => TELEGRAM_TARGET.test(href) && !ownChats.includes(href));
  const bare = decodeEntities(html.replace(LINK_OR_CODE, ' ').replace(/<[^>]*>/g, ''));
  return [...targets, ...(bare.match(LIVE) ?? [])];
}
