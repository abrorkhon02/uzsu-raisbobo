// What a tap on a link may ask before it opens: the question before a site that is not known (D-080), a sheet in
// Telegram on a phone and a dialog on a desktop client, and where a task or a page the app can show opens, a sheet or a
// small window at the link. Nothing is loaded from the site, and an address only ever goes into the page as text.

import { icon, keepsVertical } from './common.js?v=7b3fe16f990a';
import { CALM_MS, CURVE, holdUntilDrawn, spendTap, wayOut } from './motion.js?v=3b9f05f6c709';
import { sheetPull } from './sheet.js?v=35121cd8a32a';

const BOX_OUT_MS = 120;
const DOUBLE_TAP_MS = 400;
const TICK_MS = 2000;
const LINE_PX = 20;
/** Room between the small window and the edges of the screen, and between it and its link. */
const EDGE = 12;
const GAP = 8;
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

/** An icon tree as `icon` makes it, on the page. */
function drawn(tree) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [attr, value] of Object.entries(tree.attrs)) svg.setAttribute(attr, value);
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', tree.children[0].attrs.href);
  svg.append(use);
  return svg;
}

/** An icon of the page's sprite. */
const glyph = (name, size) => drawn(icon(name, size));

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

/**
 * Stands one layer over the page: a sheet, a dialog or a small window, with `ask` in it. It resolves to the value
 * `pressed(button)` gives for one of its buttons, or to null when it is left in any other way. `fit` lays it out, also as
 * the window changes, `gone` runs as it closes, `first` takes the focus and `from` gets it back.
 */
function stand({ webApp, kind, labels, ask, first, from, pressed, fit = () => {}, gone = () => {} }) {
  const sheet = kind === 'sheet';
  const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const scrim = make('div', { class: 'lq-scrim' });
  const dialog = make('dialog', { class: `lq lq-${kind}`, role: 'dialog', 'aria-modal': 'true', ...labels }, scrim, ask);

  return new Promise((resolve) => {
    let done = false;
    let grip = null;

    /** `exit` is how a sheet that was pulled leaves. */
    const answer = (value, exit) => {
      if (done) return;
      done = true;
      standing = null;
      gone();
      if (dialog.parentElement) spendTap(dialog.parentElement);
      globalThis.removeEventListener?.('resize', fit);
      const way = exit ?? (sheet ? wayOut() : { duration: BOX_OUT_MS, easing: CURVE });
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
      dialog.classList.remove('held');
      dialog.classList.add('lq-leaving');
      dialog.inert = true;
      window.setTimeout(() => dialog.remove(), ms);
      // What the page held behind the layer is free before the focus goes back into it.
      changed();
      if (from !== document.body && from?.isConnected) from.focus({ preventScroll: true });
      resolve(value);
    };

    // The page's own handlers hear nothing of the layer: they would close what stands beneath it.
    dialog.addEventListener('pointerdown', (event) => event.stopPropagation());
    dialog.addEventListener('click', (event) => {
      event.stopPropagation();
      // The second half of a double tap on the link is no answer; the keyboard's clicks have no count.
      if (event.detail > 0 && Date.now() - askedAt < DOUBLE_TAP_MS) return;
      if (event.target === scrim) return answer(null);
      const button = event.target.closest('button');
      const value = button === null ? undefined : pressed(button);
      if (value !== undefined) answer(value);
    });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      answer(null);
    });
    dialog.addEventListener('close', () => answer(null));

    const askedAt = Date.now();
    standing = { answer: () => answer(null), stops: () => [...ask.querySelectorAll('button')] };
    (document.body.querySelector('.ui') ?? document.body).append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    fit();
    globalThis.addEventListener?.('resize', fit);
    if (sheet) {
      holdUntilDrawn(dialog);
      keepsVertical(webApp, true, 'link');
      grip = sheetPull({
        root: dialog,
        head: '.lq-ask:not(.lq-scrolls), .lq-grab',
        open: () => (done ? null : { sheet: ask, scrim }),
        reduced,
        taken: () => dialog.classList.add('lq-taken'),
        close: (exit) => answer(null, exit),
      });
    }
    changed();
    first.focus({ preventScroll: true });
    // `showModal` focuses the first button while it is still below the edge, and scrolls the layer to it.
    dialog.scrollTop = 0;
  });
}

const grabTree = () => make('i', { class: 'lq-grab', 'aria-hidden': 'true' });
const buttonOf = (name, ...children) => make('button', { type: 'button', class: `lq-btn ${name}` }, ...children);

/** Says `words`, with a way on in the browser, and resolves to whether that was taken. While one layer stands, it is not said. */
export function askBrowser(webApp, words) {
  if (standing !== null) return Promise.resolve(false);
  const sheet = asSheet(webApp);
  const id = `lq${(serial += 1)}`;
  const open = buttonOf('lq-open', 'Open in browser');
  const close = buttonOf('lq-cancel', 'Close');
  const body = make('div', { class: 'lq-body' }, make('p', { class: 'lq-name', id: `${id}-title` }, words));
  const acts = make('div', { class: 'lq-acts' }, ...(sheet ? [open, close] : [close, open]));
  const ask = make('div', { class: 'lq-ask', tabindex: '-1' }, ...(sheet ? [grabTree()] : []), body, acts);
  return stand({
    webApp,
    kind: sheet ? 'sheet' : 'box',
    labels: { 'aria-labelledby': `${id}-title` },
    ask,
    // It opens with no tap before it, and a focused button would wear the keyboard's ring.
    first: ask,
    from: document.activeElement,
    pressed: (button) => button === open,
  }).then((taken) => taken === true);
}

/** Asks whether `url` opens, and resolves to the answer. While one layer stands, another question is answered no. */
export function askLink(webApp, url) {
  if (standing !== null) return Promise.resolve(false);
  const sheet = asSheet(webApp);
  const id = `lq${(serial += 1)}`;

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
  const open = buttonOf('lq-open', 'Open');
  const mark = glyph('copy', 18);
  const copy = buttonOf('lq-copy', mark, make('span', {}, 'Copy link'));
  const cancel = buttonOf('lq-cancel', 'Cancel');
  const said = make('span', { class: 'vh' });
  const ask = make(
    'div',
    { class: 'lq-ask' },
    ...(sheet ? [grabTree()] : []),
    body,
    make('div', { class: 'lq-acts' }, ...(sheet ? [open, copy, cancel] : [copy, cancel, open])),
    said,
  );

  let done = false;
  let tick = 0;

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

  return stand({
    webApp,
    kind: sheet ? 'sheet' : 'box',
    labels: { 'aria-labelledby': `${id}-title`, 'aria-describedby': `${id}-facts` },
    ask,
    first: cancel,
    from: document.activeElement,
    fit,
    gone: () => {
      done = true;
      window.clearTimeout(tick);
    },
    pressed: (button) => {
      if (button === open) return true;
      if (button === cancel) return false;
      if (button === copy) void copyAddress();
      else if (button === address) expand();
      return undefined;
    },
  }).then((value) => value === true);
}

/** Puts the small window below its link, or above where there is no room, and inside the screen either way. */
function placeAt(ask, at) {
  const width = document.documentElement.clientWidth || globalThis.innerWidth;
  const height = globalThis.innerHeight;
  const left = Math.max(EDGE, Math.min(at.left, width - ask.offsetWidth - EDGE));
  const below = at.bottom + GAP;
  const up = below + ask.offsetHeight > height - EDGE && at.top - GAP - ask.offsetHeight >= EDGE;
  const top = up ? at.top - GAP - ask.offsetHeight : Math.max(EDGE, Math.min(below, height - ask.offsetHeight - EDGE));
  ask.style.left = `${left}px`;
  ask.style.top = `${top}px`;
  ask.style.transformOrigin = `${Math.max(0, at.left - left + at.width / 2)}px ${up ? '100%' : '0'}`;
}

/**
 * Asks where the task or the page behind `link` opens: `mark` is its icon tree, `name` and `line` what it is called.
 * Resolves to 'rais', to 'browser', or to null when neither was chosen. `at` is where the link stood when it was tapped.
 */
export function askChoice(webApp, link, at, { mark, name, line }) {
  if (standing !== null) return Promise.resolve(null);
  const sheet = asSheet(webApp);
  const id = `lq${(serial += 1)}`;
  const own = buttonOf('lq-own', 'Open in Rais');
  const out = buttonOf('lq-out', 'Open in browser');
  const ask = make(
    'div',
    { class: 'lq-ask' },
    ...(sheet ? [grabTree()] : []),
    make(
      'div',
      { class: 'lq-head' },
      make('span', { class: 'lq-mark', 'aria-hidden': 'true' }, drawn(mark)),
      make('div', { class: 'lq-words' }, make('h2', { class: 'lq-name', id: `${id}-title`, title: name }, name), make('p', { class: 'lq-sub', id: `${id}-facts` }, line)),
    ),
    make('div', { class: 'lq-two' }, own, out),
  );
  return stand({
    webApp,
    kind: sheet ? 'sheet' : 'pop',
    labels: { 'aria-labelledby': `${id}-title`, 'aria-describedby': `${id}-facts` },
    ask,
    first: own,
    from: link,
    fit: sheet ? undefined : () => placeAt(ask, link.isConnected ? link.getBoundingClientRect() : at),
    pressed: (button) => (button === own ? 'rais' : button === out ? 'browser' : undefined),
  });
}
