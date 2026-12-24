// The question before a link to a site that is not known (D-080): a sheet in Telegram on a phone, a dialog on a
// desktop client. Nothing is loaded from the site, and the address only ever goes into the page as text.

import { icon, keepsVertical } from './common.js?v=98a0073fd3a5';
import { CALM_MS, wayOut } from './motion.js?v=22ceab49f190';
import { sheetPull } from './sheet.js?v=f55b9ff539bd';

const SHEET_OUT_MS = 180;
const BOX_OUT_MS = 120;
const DOUBLE_TAP_MS = 400;
const TICK_MS = 2000;
const LINE_PX = 20;
const SVG_NS = 'http://www.w3.org/2000/svg';
const PHONE_CLIENTS = /^(android|android_x|ios)$/;
const DESKTOP_CLIENTS = /^(tdesktop|macos|unigram|web|weba|webk)$/;

/** The question that stands, null while there is none. */
let standing = null;
let changed = () => {};
let serial = 0;

/** The question as a layer of the page, which closes and holds it like its sheets. */
export const linkQuestion = {
  isOpen: () => standing !== null,
  /** Answers no. */
  close: () => void standing?.answer(false),
  /** The controls in order, for the page to hold Tab inside; null while there is none. */
  stops: () => standing?.stops() ?? null,
  /** `run` is called each time the question opens or closes. */
  watch: (run) => (changed = run),
};

function make(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

/** An icon of the page's sprite. */
function glyph(name, size) {
  const tree = icon(name, size);
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [attr, value] of Object.entries(tree.attrs)) svg.setAttribute(attr, value);
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

/** The text of an `xn--` label (RFC 3492), or null when it is not one that can be read. */
function punycode(input) {
  const output = [];
  const basic = input.lastIndexOf('-');
  for (let j = 0; j < basic; j += 1) output.push(input.charCodeAt(j));
  let code = 128;
  let at = 0;
  let bias = 72;
  for (let next = basic > 0 ? basic + 1 : 0; next < input.length; ) {
    const from = at;
    for (let weight = 1, k = 36; ; k += 36) {
      const char = input[next++] ?? '';
      if (!/^[a-z0-9]$/.test(char)) return null;
      const digit = char >= 'a' ? char.charCodeAt(0) - 97 : char.charCodeAt(0) - 22;
      at += digit * weight;
      const threshold = Math.min(26, Math.max(1, k - bias));
      if (digit < threshold) break;
      weight *= 36 - threshold;
    }
    const size = output.length + 1;
    let delta = from === 0 ? Math.floor((at - from) / 700) : (at - from) >> 1;
    delta += Math.floor(delta / size);
    let k = 0;
    for (; delta > 455; k += 36) delta = Math.floor(delta / 35);
    bias = Math.floor(k + (36 * delta) / (delta + 38));
    code += Math.floor(at / size);
    at %= size;
    if (code > 0x10ffff) return null;
    output.splice(at++, 0, code);
  }
  return String.fromCodePoint(...output);
}

/** The letters an own name may hold. All others, a Cyrillic or a dotless i among them, can pass for plain ones. */
const EUROPEAN = /^[a-z0-9.\-ß-öø-İĲ-ž]+$/;

/** A host name in its own letters where that differs from the `xn--` form the browser goes by, else null. */
function ownLetters(host) {
  const labels = host.split('.').map((label) => (label.startsWith('xn--') ? punycode(label.slice(4)) : label));
  if (labels.includes(null)) return null;
  const name = labels.join('.');
  if (name === host || !EUROPEAN.test(name)) return null;
  try {
    // Only a name the browser reads back as the same host is shown beside it.
    return new URL(`http://${name}`).hostname === host ? name : null;
  } catch {
    return null;
  }
}

/** The site is never shortened: one line at the largest of three sizes, else broken after a dot. */
function paintSite(node, host) {
  node.textContent = host;
  for (const size of ['', ' s22', ' s20']) {
    node.className = `lq-site one${size}`;
    if (!(node.scrollWidth > node.clientWidth)) return;
  }
  const parts = host.split('.').map((part, i, all) => (i < all.length - 1 ? `${part}.` : part));
  const draw = (list) => {
    node.textContent = '';
    node.className = 'lq-site s22';
    list.forEach((part, i) => node.append(...(i === 0 ? [] : [make('wbr', {})]), make('span', { class: 'lq-label' }, part)));
  };
  // The last two parts stay together when a line holds them.
  draw([...parts.slice(0, -2), parts.slice(-2).join('')]);
  if (node.lastElementChild.offsetWidth > node.clientWidth) draw(parts);
  for (const label of node.querySelectorAll('.lq-label')) if (label.offsetWidth > node.clientWidth) label.classList.add('long');
}

/** Lines prefer to turn after a slash, a question mark or an ampersand. */
function write(node, text) {
  node.textContent = '';
  text.split(/(?<=[/?&])/).forEach((part, i) => node.append(...(i === 0 ? [] : [make('wbr', {})]), part));
}

/** Writes the address into `node` in two lines, or as many as its site takes and one; true when it lost its middle. */
function shorten(node, url) {
  const head = `${url.protocol}//${url.host}`;
  write(node, head);
  const limit = Math.max(2, Math.round(node.offsetHeight / LINE_PX) + 1) * LINE_PX;
  write(node, url.href);
  if (node.offsetHeight <= limit) return false;
  const rest = url.href.slice(head.length);
  let low = 0;
  let high = rest.length - 1;
  let best = `${head}/…`;
  while (low <= high) {
    const keep = (low + high) >> 1;
    const front = Math.ceil(keep * 0.35);
    const cut = `${head}${rest.slice(0, front)}…${rest.slice(rest.length - (keep - front))}`;
    write(node, cut);
    if (node.offsetHeight <= limit) {
      best = cut;
      low = keep + 1;
    } else high = keep - 1;
  }
  write(node, best);
  return true;
}

/** Puts `node` in the place of `old`. */
const swap = (old, node) => {
  old.parentNode.insertBefore(node, old);
  old.remove();
  return node;
};

/** The address laid out for the width at hand: whole, or a button that shows all of a shortened one. */
function fitAddress(old, url) {
  const line = swap(old, make('p', { class: 'lq-addr' }));
  if (!shorten(line, url)) return line;
  const shown = make('span', { class: 'lq-at', 'aria-hidden': 'true' });
  const more = swap(line, make('button', { type: 'button', class: 'lq-addr', 'aria-expanded': 'false' }, shown, make('span', { class: 'vh' }, url.href), glyph('chevron', 16)));
  shorten(shown, url);
  return more;
}

/** A sheet on a phone and a dialog on a desktop client; a client that does not say which goes by its pointer. */
function asSheet(webApp) {
  const platform = webApp?.platform ?? '';
  if (PHONE_CLIENTS.test(platform)) return true;
  if (DESKTOP_CLIENTS.test(platform)) return false;
  return globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches !== true;
}

/** Asks whether `url` opens, and resolves to the answer. While one question stands, another one is answered no. */
export function askLink(webApp, url) {
  if (standing !== null) return Promise.resolve(false);
  const from = document.activeElement;
  const sheet = asSheet(webApp);
  const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const id = `lq${(serial += 1)}`;
  const button = (name, ...children) => make('button', { type: 'button', class: `lq-btn ${name}` }, ...children);

  const site = make('p', { class: 'lq-site' });
  const letters = ownLetters(url.hostname);
  let address = make('p', { class: 'lq-addr' });
  const facts = make(
    'div',
    { id: `${id}-facts` },
    site,
    ...(letters === null ? [] : [make('p', { class: 'lq-also' }, letters)]),
    ...(url.protocol === 'http:' ? [make('span', { class: 'lq-tag' }, glyph('unlock', 14), 'Unencrypted')] : []),
    address,
    make('p', { class: 'lq-note' }, 'Rais hasn’t checked this site.'),
  );
  const body = make('div', { class: 'lq-body' }, make('h2', { id: `${id}-title` }, 'Open this link?'), facts);
  const open = button('lq-open', 'Open');
  const mark = glyph('copy', 18);
  const copy = button('lq-copy', mark, make('span', {}, 'Copy link'));
  const cancel = button('lq-cancel', 'Cancel');
  const said = make('span', { class: 'vh' });
  const ask = make(
    'div',
    { class: 'lq-ask' },
    ...(sheet ? [make('i', { class: 'lq-grab', 'aria-hidden': 'true' })] : []),
    body,
    make('div', { class: 'lq-acts' }, ...(sheet ? [open, copy, cancel] : [copy, cancel, open])),
    said,
  );
  const scrim = make('div', { class: 'lq-scrim' });
  const dialog = make(
    'dialog',
    { class: sheet ? 'lq lq-sheet' : 'lq lq-box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': `${id}-title`, 'aria-describedby': `${id}-facts` },
    scrim,
    ask,
  );

  return new Promise((resolve) => {
    let done = false;
    let tick = 0;
    let grip = null;

    // A body that scrolls takes the finger itself; such a sheet is pulled by its grab alone.
    const markScroll = () => ask.classList.toggle('lq-scrolls', body.scrollHeight > body.clientHeight);
    const fit = () => {
      const whole = address.getAttribute('aria-expanded') === 'true';
      const focused = document.activeElement === address;
      paintSite(site, url.hostname);
      address = fitAddress(address, url);
      const button = address.getAttribute('aria-expanded') !== null;
      if (whole && button) expand();
      if (focused) (button ? address : cancel).focus({ preventScroll: true });
      markScroll();
    };

    /** `exit` is how a sheet that was pulled leaves. */
    const answer = (yes, exit) => {
      if (done) return;
      done = true;
      standing = null;
      window.clearTimeout(tick);
      globalThis.removeEventListener?.('resize', fit);
      const way = exit ?? wayOut(0, 0, sheet ? SHEET_OUT_MS : BOX_OUT_MS);
      const ms = reduced() ? CALM_MS : way.duration;
      // It leaves from where it stands: under a finger, or halfway in.
      for (const node of [ask, scrim]) {
        const { transform, opacity } = globalThis.getComputedStyle?.(node) ?? {};
        if (transform !== undefined) node.style.setProperty('--lq-from', transform);
        if (opacity !== undefined) node.style.setProperty('--lq-seen', opacity);
      }
      dialog.style.setProperty('--lq-ms', `${Math.round(ms)}ms`);
      dialog.style.setProperty('--lq-out', way.easing);
      grip?.drop();
      if (sheet) keepsVertical(webApp, false, 'link');
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
      dialog.classList.add('lq-leaving');
      dialog.inert = true;
      window.setTimeout(() => dialog.remove(), ms);
      // What the page held behind the question is free before the focus goes back into it.
      changed();
      if (from !== document.body && from?.isConnected) from.focus({ preventScroll: true });
      resolve(yes);
    };

    const copyAddress = async () => {
      try {
        await navigator.clipboard.writeText(url.href);
      } catch {
        // A refused clipboard shows nothing.
        return;
      }
      if (done) return;
      const use = mark.firstElementChild;
      use.setAttribute('href', '#i-check');
      said.textContent = 'Link copied';
      // The page keeps one live region; this line is an alert only while it says something.
      said.setAttribute('role', 'alert');
      window.clearTimeout(tick);
      tick = window.setTimeout(() => {
        use.setAttribute('href', '#i-copy');
        said.textContent = '';
        said.removeAttribute('role');
      }, TICK_MS);
    };

    const expand = () => {
      const all = address.getAttribute('aria-expanded') !== 'true';
      address.setAttribute('aria-expanded', String(all));
      const shown = address.querySelector('.lq-at');
      if (all) write(shown, url.href);
      else shorten(shown, url);
      markScroll();
    };

    // The page's own handlers hear nothing of the question: they would close what stands beneath it.
    dialog.addEventListener('pointerdown', (event) => event.stopPropagation());
    dialog.addEventListener('click', (event) => {
      event.stopPropagation();
      // The second half of a double tap on the link is no answer; the keyboard's clicks have no count.
      if (event.detail > 0 && Date.now() - askedAt < DOUBLE_TAP_MS) return;
      if (event.target === scrim) return answer(false);
      const pressed = event.target.closest('button');
      if (pressed === open) answer(true);
      else if (pressed === cancel) answer(false);
      else if (pressed === copy) void copyAddress();
      else if (pressed !== null && pressed === address) expand();
    });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      answer(false);
    });
    dialog.addEventListener('close', () => answer(false));

    const askedAt = Date.now();
    standing = { answer, stops: () => [...ask.querySelectorAll('button')] };
    (document.body.querySelector('.ui') ?? document.body).append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    fit();
    globalThis.addEventListener?.('resize', fit);
    if (sheet) {
      keepsVertical(webApp, true, 'link');
      grip = sheetPull({
        root: dialog,
        head: '.lq-ask:not(.lq-scrolls), .lq-grab',
        open: () => (done ? null : { sheet: ask, scrim }),
        reduced,
        taken: () => dialog.classList.add('lq-taken'),
        close: (exit) => answer(false, exit),
      });
    }
    changed();
    cancel.focus({ preventScroll: true });
    // `showModal` focuses the first button while it is still below the edge, and scrolls the layer to it.
    dialog.scrollTop = 0;
  });
}
