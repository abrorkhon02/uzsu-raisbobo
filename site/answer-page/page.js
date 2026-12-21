// The answer page of the Telegram Mini App. The stored Markdown is parsed into a plain node tree
// (the shared Markdown module) and mounted with createElement, createElementNS, setAttribute and
// createTextNode only: answer text is never handed to an HTML parser, so it cannot become markup.

import { hostOf, mount as mountTree, parseInline, readBlocks, textOf } from './markdown.js?v=3ca625fcdbb6';

const AVATAR_SRC = '/a/assets/rais.svg';

/** Builds the DOM for a tree; a tag or attribute outside the allowlist throws. */
export function mount(doc, node) {
  return mountTree(doc, node, [AVATAR_SRC]);
}

// Cards

const EMOJI = /^(\p{Extended_Pictographic}[️⃣]?(?:‍\p{Extended_Pictographic}[️]?)*)\s*/u;
const TONES = { '✨': 'hi', '\u{1F4A1}': 'tip', '⚠': 'warn' };

function svg(children, attrs = {}) {
  return {
    tag: 'svg',
    attrs: { viewBox: '0 0 24 24', width: '20', height: '20', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', ...attrs },
    children,
  };
}

const CLOCK_ICON = () => svg([{ tag: 'circle', attrs: { cx: '12', cy: '12', r: '9' } }, { tag: 'polyline', attrs: { points: '12 7 12 12 15 14' } }], { width: '14', height: '14' });
const PAGE_ICON = () => svg([{ tag: 'path', attrs: { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z' } }, { tag: 'path', attrs: { d: 'M14 3v5h5' } }]);

function cardOf(title) {
  const match = EMOJI.exec(title);
  const emoji = match === null ? null : match[1];
  const heading = parseInline(match === null ? title : title.slice(match[0].length));
  const tone = emoji === null ? null : (TONES[emoji.replace(/️/g, '')] ?? null);
  const head = [];
  if (emoji !== null) head.push({ tag: 'span', attrs: { class: 'em', 'aria-hidden': 'true' }, children: [emoji] });
  head.push({ tag: 'div', attrs: { class: 'ch-t' }, children: [{ tag: 'h2', children: heading }] });
  const sources = ['sources', 'references'].includes(textOf(heading).trim().replace(/:$/, '').toLowerCase());
  return {
    sources,
    node: {
      tag: 'section',
      attrs: { class: tone === null ? 'card' : `card ${tone} tint` },
      children: [{ tag: 'div', attrs: { class: 'ch' }, children: head }],
    },
  };
}

/** A list of sources as rows: page icon, the link as the name, its host as the meta line. */
function filesOf(list) {
  const rows = list.children.map((item) => {
    const own = (item.children ?? []).filter((child) => typeof child === 'string' || (child.tag !== 'ul' && child.tag !== 'ol'));
    const first = own.find((child) => typeof child === 'object' && child.tag === 'a');
    const linkOnly = first !== undefined && own.every((child) => child === first || (typeof child === 'string' && child.trim() === ''));
    const name = linkOnly
      ? { ...first, attrs: { ...first.attrs, class: 'file-n' } }
      : { tag: 'span', attrs: { class: 'file-n' }, children: own };
    const text = [name];
    if (first !== undefined) text.push({ tag: 'span', attrs: { class: 'file-m' }, children: [hostOf(first.attrs.href)] });
    return {
      tag: 'div',
      attrs: { class: 'file' },
      children: [{ tag: 'span', attrs: { class: 'tile' }, children: [PAGE_ICON()] }, { tag: 'span', attrs: { class: 'file-t' }, children: text }],
    };
  });
  return { tag: 'div', attrs: { class: 'files' }, children: rows };
}

/** The Markdown as a tree: a lead section before the first card, then one card per h1, h2 or bold-only paragraph. */
export function parse(markdown) {
  const lead = [];
  const cards = [];
  let current = null;
  for (const block of readBlocks(markdown)) {
    if (block.opener !== undefined) {
      current = cardOf(block.opener);
      cards.push(current.node);
    } else if (current === null) {
      lead.push(block.node.tag === 'p' ? { ...block.node, attrs: { class: 'lead' } } : block.node);
    } else {
      const node = current.sources && (block.node.tag === 'ul' || block.node.tag === 'ol') ? filesOf(block.node) : block.node;
      current.node.children.push(node);
    }
  }
  if (lead.length === 0) return cards;
  const who = {
    tag: 'div',
    attrs: { class: 'who' },
    children: [{ tag: 'img', attrs: { class: 'av', src: AVATAR_SRC, alt: '', width: '28', height: '28' } }, { tag: 'b', children: ['Rais'] }],
  };
  return [{ tag: 'section', attrs: { class: 'rais' }, children: [who, ...lead] }, ...cards];
}

/** A date in the reader's locale and time zone; the time of day only when asked for. Empty for an invalid date. */
export function formatDate(iso, locale, timeZone, withTime) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const options = { day: 'numeric', month: 'short', year: 'numeric', timeZone };
  if (withTime) Object.assign(options, { hour: '2-digit', minute: '2-digit' });
  try {
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch {
    return new Intl.DateTimeFormat(undefined, { ...options, timeZone: undefined }).format(date);
  }
}

// Screens

function centered(emoji, title, more = []) {
  return [
    { tag: 'div', attrs: { class: 'bigtile', 'aria-hidden': 'true' }, children: [emoji] },
    { tag: 'h1', attrs: { class: 'c-title' }, children: [title] },
    ...more,
  ];
}

const NOT_AVAILABLE = () => centered('\u{1F512}', 'This answer isn’t available to you.');
const REMOVED = () =>
  centered('\u{1F552}', 'This answer was removed', [
    { tag: 'p', attrs: { class: 'c-body' }, children: ['The content has been redacted after 30 days for security reasons. If you need this again, ask Rais for an update.'] },
  ]);
const FAILED = () =>
  centered('⚠️', 'Couldn’t load this answer', [{ tag: 'button', attrs: { type: 'button', class: 'btn' }, children: ['Try again'] }]);

function answerTree(answer, locale) {
  const tree = [
    { tag: 'h1', children: [answer.question] },
    { tag: 'p', attrs: { class: 'by' }, children: [{ tag: 'time', attrs: { datetime: answer.createdAt }, children: [formatDate(answer.createdAt, locale, undefined, false)] }] },
    ...parse(answer.markdown),
  ];
  const removed = formatDate(answer.removeAt, locale, undefined, true);
  if (removed !== '') {
    tree.push({
      tag: 'p',
      attrs: { class: 'gone' },
      children: [CLOCK_ICON(), { tag: 'span', children: ['Removed on ', { tag: 'time', attrs: { datetime: answer.removeAt }, children: [removed] }] }],
    });
  }
  return tree;
}

function isAnswer(value) {
  return value !== null && typeof value === 'object' && ['question', 'createdAt', 'removeAt', 'markdown'].every((key) => typeof value[key] === 'string');
}

/** One of 'answer', 'not_available', 'removed', 'failed' for the server's reply. */
async function load(id, initData) {
  try {
    const response = await fetch(`/api/answers/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ initData }),
    });
    if (response.status === 403) return { state: 'not_available' };
    if (response.status === 410) return { state: 'removed' };
    if (response.status !== 200) return { state: 'failed' };
    const answer = await response.json();
    return isAnswer(answer) ? { state: 'answer', answer } : { state: 'failed' };
  } catch {
    return { state: 'failed' };
  }
}

// Telegram

function applyTheme(webApp) {
  const root = document.documentElement;
  for (const [key, value] of Object.entries(webApp.themeParams ?? {})) {
    if (/^[a-z_]+$/.test(key) && typeof value === 'string' && /^#[0-9a-f]{3,8}$/i.test(value)) {
      root.style.setProperty(`--tg-theme-${key.replace(/_/g, '-')}`, value);
    }
  }
  const dark = typeof webApp.colorScheme === 'string' ? webApp.colorScheme === 'dark' : globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches === true;
  root.dataset.scheme = dark ? 'dark' : 'light';
  for (const set of ['setHeaderColor', 'setBackgroundColor']) {
    try {
      webApp[set]('bg_color');
    } catch {
      // Older clients lack the call or refuse the value; the page colors are already set.
    }
  }
}

function startTelegram(webApp) {
  if (webApp === null) {
    document.documentElement.dataset.scheme = globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches === true ? 'dark' : 'light';
    return;
  }
  webApp.ready();
  webApp.expand();
  webApp.BackButton?.hide();
  applyTheme(webApp);
  webApp.onEvent?.('themeChanged', () => applyTheme(webApp));
}

function boot() {
  const app = document.getElementById('app');
  if (app === null) return;
  const webApp = globalThis.Telegram?.WebApp ?? null;
  startTelegram(webApp);
  const skeleton = Array.from(app.childNodes, (child) => child.cloneNode(true));
  const id = location.pathname.split('/').filter(Boolean).pop() ?? '';

  const show = (className, tree) => {
    app.className = className;
    app.removeAttribute('aria-busy');
    app.removeAttribute('aria-label');
    app.replaceChildren(...tree.map((node) => mount(document, node)));
    window.scrollTo(0, 0);
  };
  const run = async () => {
    app.className = 'rb sk';
    app.setAttribute('aria-busy', 'true');
    app.setAttribute('aria-label', 'Loading');
    app.replaceChildren(...skeleton.map((child) => child.cloneNode(true)));
    const result = await load(id, webApp?.initData ?? '');
    if (result.state === 'answer') {
      show('rb', answerTree(result.answer, navigator.language));
    } else if (result.state === 'not_available') {
      show('rb center', NOT_AVAILABLE());
    } else if (result.state === 'removed') {
      show('rb center', REMOVED());
    } else {
      show('rb center', FAILED());
      app.querySelector('.btn')?.addEventListener('click', () => void run());
    }
  };
  app.addEventListener('click', (event) => {
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (anchor !== null && typeof webApp?.openLink === 'function') {
      event.preventDefault();
      webApp.openLink(anchor.href);
    }
  });
  void run();
}

if (typeof document !== 'undefined') boot();
