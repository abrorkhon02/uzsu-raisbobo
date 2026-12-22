// Web links of the Mini App pages: which addresses are links at all, which sites open at once, and the question before
// any other. Everything is decided from the parsed address at the moment of the tap, never from a mark in the text.
// Nothing here loads anything from a site, and no address is logged.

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

const TITLE = 'Open this link?';
const NOTICE = "Rais hasn't checked this site.";
/** The longest message Telegram's pop-up takes. */
const MAX_MESSAGE_CHARS = 256;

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

/** An address in at most `room` characters, cut in the middle and never inside its site; null when that is not possible. */
function shortened(url, room) {
  const address = url.href;
  if (address.length <= room) return address;
  const site = `${url.protocol}//${url.host}/`.length;
  const tail = Math.floor((room - 1 - site) / 2);
  if (tail < 4) return null;
  return `${address.slice(0, room - 1 - tail)}…${address.slice(-tail)}`;
}

/** What the question says: the site whole, the address below it, and the notice, as far as they fit. */
function questionOf(url) {
  const address = shortened(url, MAX_MESSAGE_CHARS - url.host.length - NOTICE.length - 3);
  if (address !== null) return `${url.host}\n${address}\n\n${NOTICE}`;
  const short = `${url.host}\n\n${NOTICE}`;
  return short.length <= MAX_MESSAGE_CHARS ? short : url.host;
}

/** Asks before an address opens and resolves to the answer. The one place that asks: another form of the question replaces only this function. */
export function askToOpen(webApp, url) {
  const message = questionOf(url);
  if (typeof webApp?.showPopup !== 'function' || webApp.isVersionAtLeast?.('6.2') === false) return Promise.resolve(window.confirm(`${TITLE}\n\n${message}`));
  return new Promise((resolve) => {
    try {
      webApp.showPopup(
        { title: TITLE, message, buttons: [{ id: 'open', type: 'default', text: 'Open' }, { id: 'copy', type: 'default', text: 'Copy link' }, { type: 'cancel' }] },
        (button) => {
          // The clipboard may be refused inside the webview; nothing opens either way.
          if (button === 'copy') void navigator.clipboard?.writeText(url.href).catch(() => {});
          resolve(button === 'open');
        },
      );
    } catch {
      // Telegram refuses a second pop-up while one is open.
      resolve(false);
    }
  });
}

/** Opens a link outside the Mini App: a known site at once, any other after a yes. */
export async function openLink(webApp, raw) {
  const url = webAddress(raw);
  if (url === null || !(knownSite(url) || (await askToOpen(webApp, url)))) return;
  if (typeof webApp?.openLink === 'function') webApp.openLink(url.href);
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
