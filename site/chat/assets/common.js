// What the Mini App's pages share: the node-tree helpers, the Telegram theme and the signed POST call. Trees are put
// on the page through the Markdown module's mount, which uses createElement and textContent only.

export const el = (tag, attrs, ...children) => ({ tag, ...(attrs === null ? {} : { attrs }), children });

export function icon(name, size = 20, width = '1.75') {
  return {
    tag: 'svg',
    attrs: {
      width: String(size),
      height: String(size),
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': width,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    },
    children: [{ tag: 'use', attrs: { href: `#i-${name}` } }],
  };
}

/** The painted object of a place, or the face of Rais or of Mosh (D-236). chat.css holds the pictures and their sizes. */
export const art = (place, small = false) => el('span', { class: `art art-${place}${small ? ' art-sm' : ''}`, 'aria-hidden': 'true' });

const arch = () => el('span', { class: 'plarch', 'aria-hidden': 'true' });

/** A tile in the colour of its place, with the pointed arch its picture stands in. The words come before the picture. */
export const placeTile = (place, tag, attrs, ...words) =>
  el(tag, { ...attrs, class: `pltile pl-${place}${attrs.class === undefined ? '' : ` ${attrs.class}`}` }, arch(), ...words, art(place));

/** Where the tile of a page will stand while it loads: its colour and its arch alone. */
export const placeWait = (place) => el('span', { class: `plwait pltile pl-${place}`, 'aria-hidden': 'true' }, arch());

/** The one button under a load that failed: a reload arrow named "Try again". press.css holds its look. */
export const reloadButton = (attrs = {}) => el('button', { class: 'reload', type: 'button', 'aria-label': 'Try again', ...attrs }, icon('retry'));

/**
 * Turns a reload button until `load` has settled; a press meanwhile does nothing. Where the load takes the button
 * away and the focus with it, `lost()` gives the focus its next place.
 */
export async function reloading(button, load, lost) {
  if (button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  button.setAttribute('aria-disabled', 'true');
  try {
    await load();
  } finally {
    button.removeAttribute('aria-busy');
    button.removeAttribute('aria-disabled');
    const active = button.ownerDocument.activeElement;
    if ((!button.isConnected || button.hidden) && (active === button || active === button.ownerDocument.body)) lost?.();
  }
}

/** A centred state, such as not available or failed to load: the icon tile, the title and what follows it. */
export function centered(glyph, title, more = []) {
  return [el('div', { class: 'bigtile', 'aria-hidden': 'true' }, glyph), el('h2', null, title), ...more];
}

/** Light or dark as Telegram says, else as the device does; Telegram's own bars are painted to match. */
export function applyTheme(webApp) {
  const dark = typeof webApp?.colorScheme === 'string' ? webApp.colorScheme === 'dark' : globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches === true;
  document.documentElement.dataset.scheme = dark ? 'dark' : 'light';
  if (webApp === null) return;
  try {
    webApp.setHeaderColor(dark ? '#121212' : '#ffffff');
    webApp.setBackgroundColor(dark ? '#000000' : '#ffffff');
  } catch {
    // Older clients lack the call or refuse the value; the page colors are already set.
  }
}

/**
 * The POST call of the Mini App: a JSON body that carries the launch data, resolving to { status, body }. The status
 * is 0 for a network failure and the body null when it is not JSON.
 */
export function caller(initData) {
  return async (path, fields, signal, keepalive) => {
    try {
      // `keepalive` lets the call go out while the page is closing.
      // This page draws the line about waiting questions under an answer, so a send may take the day's one.
      const headers = { 'content-type': 'application/json', ...(path === '/api/chat/send' ? { 'x-mention-line': '1' } : {}) };
      const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify({ initData, ...fields }), signal, ...(keepalive ? { keepalive: true } : {}) });
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      return { status: response.status, body };
    } catch {
      return { status: 0, body: null };
    }
  };
}

/**
 * A way out of Telegram's own that is held for as long as anyone needs it: each need is counted under its own name,
 * so that one cannot give the way back while another still holds it.
 */
const held = (hold, release) => {
  const needs = new WeakMap();
  return (webApp, on, who) => {
    if (webApp === null || webApp === undefined) return;
    const names = needs.get(webApp) ?? new Set();
    needs.set(webApp, names);
    if (on) names.add(who);
    else if (!names.delete(who)) return;
    try {
      webApp[names.size > 0 ? hold : release]?.();
    } catch {
      // Older clients lack the calls.
    }
  };
};
const swipes = held('disableVerticalSwipes', 'enableVerticalSwipes');
const closing = held('enableClosingConfirmation', 'disableClosingConfirmation');

/** Telegram takes a finger that goes down for its own way out of the app; while a sheet is open it is the sheet's. */
export function keepsVertical(webApp, on, who = 'sheet') {
  swipes(webApp, on, who);
}

/** Telegram asks before it closes the app while something here would be lost. */
export function keepsOpen(webApp, on, who) {
  closing(webApp, on, who);
}

/** The words after `/feedback` in a field, which open the feedback form instead of being sent; null for any other. */
export function feedbackWords(value) {
  // As the server takes it: also with the bot's name behind it, and with punctuation before the words.
  const command = /^\s*\/feedback(?:@\w+)?(?!\w)[\s:;,.!?\-\u2013\u2014]*([\s\S]*)$/i.exec(value);
  return command === null ? null : command[1].trim();
}

const clocks = new Map();

/** The hour and minute of a moment, as 14:24 in every language. One formatter for each time zone: making one costs far more than using it. */
export function clockOf(iso, { timeZone }) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  if (!clocks.has(timeZone)) {
    const parts = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
    try {
      clocks.set(timeZone, new Intl.DateTimeFormat('en-GB', { ...parts, timeZone }));
    } catch {
      clocks.set(timeZone, new Intl.DateTimeFormat('en-GB', parts));
    }
  }
  return clocks.get(timeZone).format(date);
}
