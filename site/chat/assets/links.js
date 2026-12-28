// Web links of the Mini App pages: which addresses are links at all, which sites open at once, and the question before
// any other. Everything is decided from the parsed address at the moment of the tap, never from a mark in the text.
// Nothing here loads anything from a site, and no address is logged.

import { askLink } from './linkQuestion.js?v=fb4192666d5e';

export { askBrowser, askChoice, linkQuestion } from './linkQuestion.js?v=fb4192666d5e';

// The same sites as `KNOWN_SITES` in src/format/links.ts.
const KNOWN_HOSTS = ['linear.app', 'meet.google.com'];
const KNOWN_DOMAINS = ['notion.so', 'notion.com', 'notion.site', 'studentsunion.uz'];
const GOOGLE_HOSTS = ['google.com', 'www.google.com', 'docs.google.com', 'drive.google.com', 'calendar.google.com', 'mail.google.com', 'maps.google.com', 'meet.google.com'];
/** Paths of Google's own site that lead on to any other site, and those written so that they may hide one. */
const GOOGLE_REDIRECT = /^\/+(?:(?:url|amp|linkredirect|aclk|local_url)(?:\/|$)|[^/]*%)/i;
export const KNOWN_SITES = { hosts: KNOWN_HOSTS, domains: KNOWN_DOMAINS, googleHosts: GOOGLE_HOSTS, googleRedirect: GOOGLE_REDIRECT };
// Besides them a message of a group, which opens for the group's members only. The page cannot tell our own chats from
// others, so every other t.me address asks: a bot, a channel, an invite, a Mini App.
const GROUP_MESSAGE = /^\/c\/\d+\/\d+(?:\/\d+)?$/;

/** The path of one Linear task, with its identifier. */
const TASK_PATH = /^\/[^/]+\/issue\/([A-Za-z0-9]+-\d+)(?:\/[^/]*)?\/?$/;
const NOTION_DOMAINS = ['notion.so', 'notion.com', 'notion.site'];
/** A path that ends with the id of a Notion page. */
const PAGE_ID_END = /(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

/** The parsed address of a link, or null for anything but http and https written out, without a user name, whose host reads the same to the browser. */
export function webAddress(raw) {
  if (typeof raw !== 'string' || /[\s\p{Cc}\p{Cf}]/u.test(raw)) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '' || url.hostname === '') return null;
  return raw.toLowerCase().startsWith(`${url.protocol}//${url.hostname}`) ? url : null;
}

/** Whether the address opens without a question. */
export function knownSite(url) {
  if (url.protocol !== 'https:' || url.port !== '') return false;
  const host = url.hostname;
  if (host === 't.me') return GROUP_MESSAGE.test(url.pathname) && url.search === '' && url.hash === '';
  if (GOOGLE_HOSTS.includes(host)) return !GOOGLE_REDIRECT.test(url.pathname);
  return KNOWN_HOSTS.includes(host) || KNOWN_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** The identifier of the Linear task an address leads to, else null. */
export function taskKeyOf(raw) {
  const url = webAddress(raw);
  if (url === null || !knownSite(url) || url.hostname !== 'linear.app') return null;
  return TASK_PATH.exec(url.pathname)?.[1].toUpperCase() ?? null;
}

/** Whether the app may be able to show what an address leads to; the server says whether it can for this person. */
export function opensInApp(raw) {
  const url = webAddress(raw);
  if (url === null || !knownSite(url)) return false;
  if (url.hostname === 'linear.app') return taskKeyOf(raw) !== null;
  return NOTION_DOMAINS.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`)) && PAGE_ID_END.test(url.pathname);
}

/**
 * Opens a link outside the Mini App: a known site at once, any other after a yes. `leave` runs just before it opens,
 * for what stands over the page and closes then.
 */
export async function openLink(webApp, raw, leave = () => {}) {
  const url = webAddress(raw);
  if (url === null || !(knownSite(url) || (await askLink(webApp, url)))) return;
  leave();
  // Telegram opens an address of its own inside Telegram.
  if (url.protocol === 'https:' && url.host === 't.me' && typeof webApp?.openTelegramLink === 'function') webApp.openTelegramLink(url.href);
  else if (typeof webApp?.openLink === 'function') webApp.openLink(url.href);
  else window.open(url.href, '_blank', 'noopener,noreferrer');
}

/** The attributes of a mounted web link. One that asks first carries no href, so no long press or middle click gets past the question. */
export function linkAttributes(raw) {
  return knownSite(webAddress(raw)) ? { href: raw } : { role: 'link', tabindex: '0', 'data-url': raw };
}

/** The web address of the link an event came from, or null. Enter follows a link without an href as the browser follows one with it. */
export function linkOf(event) {
  if (event.type === 'keydown' && event.key !== 'Enter') return null;
  const anchor = event.target instanceof Element ? event.target.closest(event.type === 'keydown' ? 'a[data-url]' : 'a[href], a[data-url]') : null;
  const raw = anchor?.getAttribute('data-url') ?? anchor?.getAttribute('href') ?? null;
  return webAddress(raw) === null ? null : raw;
}
