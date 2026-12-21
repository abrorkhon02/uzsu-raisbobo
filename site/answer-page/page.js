// The answer page of the Telegram Mini App. The stored Markdown is parsed into a plain node tree
// (the shared Markdown module) and mounted with createElement, createElementNS, setAttribute and
// createTextNode only: answer text is never handed to an HTML parser, so it cannot become markup.

import { hostOf, mount as mountTree, parseInline, readBlocks, textOf } from './markdown.js?v=3ca625fcdbb6';

const AVATAR_SRC = '/a/assets/rais.png';
/** The stored answer page id: 128 random bits as 22 base64url characters. */
const PAGE_ID = /^[A-Za-z0-9_-]{22}$/;
/** Where the follow-up composer leaves the question for the chat, in sessionStorage only. */
export const FOLLOWUP_KEY = 'rais.followup';
/** Where the chat marks the answer page it opened, so Back returns through history instead of replacing /app. */
export const FROM_CHAT_KEY = 'rais.fromChat';
/** The longest follow-up the server takes. */
const MAX_TEXT_CHARS = 4000;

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

/** The tree of the answer screen: the title, the date, the cards and the footer saying how long the answer is kept. */
export function answerTree(answer, locale, timeZone) {
  const tree = [
    { tag: 'h1', children: [answer.question] },
    { tag: 'p', attrs: { class: 'by' }, children: [{ tag: 'time', attrs: { datetime: answer.createdAt }, children: [formatDate(answer.createdAt, locale, timeZone, false)] }] },
    ...parse(answer.markdown),
  ];
  const keptUntil = formatDate(answer.removeAt, locale, timeZone, true);
  if (keptUntil !== '') {
    tree.push({
      tag: 'p',
      attrs: { class: 'gone' },
      children: [CLOCK_ICON(), { tag: 'span', children: ['Kept until ', { tag: 'time', attrs: { datetime: answer.removeAt }, children: [keptUntil] }] }],
    });
  }
  return tree;
}

// Follow-up

/**
 * Goes back to the chat: history when the chat marked that it opened this answer page, otherwise replaces with
 * /app and the launch hash. The mark is cleared either way, so a later arrival without the chat starts clean.
 */
/** Takes the chat's mark on arrival, so it describes only this visit: true when the chat opened this answer page. */
export function takeFromChat(storage, pageId) {
  try {
    const marked = storage?.getItem(FROM_CHAT_KEY) ?? null;
    if (marked !== null) storage.removeItem(FROM_CHAT_KEY);
    return marked === pageId;
  } catch {
    return false;
  }
}

export function backToChat({ fromChat, hash, back, replace }) {
  if (fromChat) back();
  else replace(`/app${hash}`);
}

/** Stores the follow-up and opens the chat with the launch hash: 'sent', 'empty' when there is nothing to send, or 'refused' when storage refuses it. */
export function submitFollowUp(storage, pageId, value, hash, assign = (url) => location.assign(url)) {
  if (followUpEntry(pageId, value) === null) return 'empty';
  if (!storeFollowUp(storage, pageId, value)) return 'refused';
  assign(`/app${hash}`);
  return 'sent';
}

/** The trimmed follow-up entry for one page, or null when the field is empty, over the limit or the page id is malformed. */
export function followUpEntry(pageId, value) {
  if (typeof pageId !== 'string' || !PAGE_ID.test(pageId) || typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length === 0 || text.length > MAX_TEXT_CHARS) return null;
  return { pageId, text };
}

/** Stores the follow-up in sessionStorage for the chat, never in a URL; false when there is nothing to store or storage refuses. */
export function storeFollowUp(storage, pageId, value) {
  const entry = followUpEntry(pageId, value);
  if (entry === null) return false;
  try {
    storage.setItem(FOLLOWUP_KEY, JSON.stringify(entry));
    return true;
  } catch {
    return false;
  }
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

function startTelegram(webApp, onBack) {
  if (webApp === null) {
    document.documentElement.dataset.scheme = globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches === true ? 'dark' : 'light';
    return;
  }
  webApp.ready();
  webApp.expand();
  const back = webApp.BackButton;
  if (back !== undefined && back !== null && typeof back.show === 'function') {
    back.show();
    if (typeof back.onClick === 'function') back.onClick(onBack);
    else webApp.onEvent?.('backButtonClicked', onBack);
  }
  applyTheme(webApp);
  webApp.onEvent?.('themeChanged', () => applyTheme(webApp));
}

function boot() {
  const app = document.getElementById('app');
  if (app === null) return;
  const webApp = globalThis.Telegram?.WebApp ?? null;
  const composer = document.getElementById('followup');
  const field = document.getElementById('text');
  const send = document.getElementById('go');
  const id = location.pathname.split('/').filter(Boolean).pop() ?? '';
  let storage;
  try {
    storage = globalThis.sessionStorage;
  } catch {
    storage = undefined;
  }
  const fromChat = takeFromChat(storage, id);
  startTelegram(webApp, () =>
    backToChat({
      fromChat,
      hash: location.hash,
      back: () => globalThis.history.back(),
      replace: (url) => location.replace(url),
    }),
  );
  const skeleton = Array.from(app.childNodes, (child) => child.cloneNode(true));

  const autosize = () => {
    if (field === null) return;
    field.style.height = 'auto';
    field.style.height = `${Math.min(field.scrollHeight, 144)}px`;
  };
  const syncSend = () => {
    if (field !== null && send !== null) send.hidden = field.value.trim() === '';
  };
  const measure = () => {
    if (composer === null || composer.hidden) return;
    app.style.setProperty('--bar-h', `${composer.offsetHeight}px`);
  };
  const hideComposer = () => {
    if (composer !== null) composer.hidden = true;
    app.classList.remove('has-followup');
    app.style.removeProperty('--bar-h');
  };
  const showComposer = () => {
    // The follow-up reaches the chat only through session storage: where the WebView refuses it, no composer is offered.
    if (composer === null || field === null || send === null || storage === undefined) return;
    composer.hidden = false;
    app.classList.add('has-followup');
    syncSend();
    autosize();
    measure();
  };
  if (composer !== null && field !== null && send !== null) {
    const status = document.getElementById('followup-status');
    // A follow-up the WebView refuses to hand over stays in the field, marked as not sent until it changes.
    const submit = () => {
      if (submitFollowUp(storage, id, field.value, location.hash, (url) => location.assign(url)) !== 'refused') return;
      composer.classList.add('failed');
      field.setAttribute('aria-invalid', 'true');
      if (status !== null) status.textContent = 'Follow-up wasn’t sent';
    };
    composer.addEventListener('submit', (event) => {
      event.preventDefault();
      submit();
    });
    field.addEventListener('input', () => {
      composer.classList.remove('failed');
      field.removeAttribute('aria-invalid');
      if (status !== null) status.textContent = '';
      syncSend();
      autosize();
      measure();
    });
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches === true) {
        event.preventDefault();
        submit();
      }
    });
    if (typeof globalThis.ResizeObserver === 'function') new globalThis.ResizeObserver(measure).observe(composer);
    window.addEventListener('resize', measure);
  }

  const show = (className, tree) => {
    app.className = className;
    app.removeAttribute('aria-busy');
    app.removeAttribute('aria-label');
    app.replaceChildren(...tree.map((node) => mount(document, node)));
    window.scrollTo(0, 0);
  };
  const run = async () => {
    hideComposer();
    app.className = 'rb sk';
    app.setAttribute('aria-busy', 'true');
    app.setAttribute('aria-label', 'Loading');
    app.replaceChildren(...skeleton.map((child) => child.cloneNode(true)));
    const result = await load(id, webApp?.initData ?? '');
    if (result.state === 'answer') {
      show('rb', answerTree(result.answer, navigator.language, undefined));
      showComposer();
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
