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
      const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData, ...fields }), signal, ...(keepalive ? { keepalive: true } : {}) });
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
