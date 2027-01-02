// The answer page of the Telegram Mini App. The stored Markdown is parsed into a plain node tree
// (the shared Markdown module) and mounted with createElement, createElementNS, setAttribute and
// createTextNode only: answer text is never handed to an HTML parser, so it cannot become markup.

import { feedbackWords, reloadButton, reloading } from './common.js?v=d2b1d9a14eb6';
import './press.js?v=9c4bf0f99266';
import { linkOf, linkQuestion, opensInApp, openLink } from './links.js?v=de05b181a43f';
import { farewell } from './motion.js?v=3b9f05f6c709';
import { cards, copyBlock, mount as mountTree, withCopy } from './markdown.js?v=f8b54a388319';
import { CAME_KEY, FOLLOWUP_KEY, followUpEntry, keyShaped, STARTED_KEY, takeCame, takeFromChat } from './handoff.js?v=837359d504e4';
import { pageHold } from './layers.js?v=18e5f0c1c4dc';
import { sourceLayers, sourceRow } from './sources.js?v=1dc2801d399d';
import { answerText, placeOf, quoteAt, quoting, replyBar, replying, selectionPop } from './quote.js?v=1f1044da0681';

export { FOLLOWUP_KEY, FROM_CHAT_KEY, followUpEntry, takeFromChat } from './handoff.js?v=837359d504e4';

const AVATAR_SRC = '/a/assets/rais.png?v=670f9e33f46a';

/** Builds the DOM for a tree; a tag or attribute outside the allowlist throws. */
export function mount(doc, node) {
  return mountTree(doc, node, [AVATAR_SRC]);
}

// Cards

function svg(children, attrs = {}) {
  return {
    tag: 'svg',
    attrs: { viewBox: '0 0 24 24', width: '20', height: '20', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', ...attrs },
    children,
  };
}

const CLOCK_ICON = () => svg([{ tag: 'circle', attrs: { cx: '12', cy: '12', r: '9' } }, { tag: 'polyline', attrs: { points: '12 7 12 12 15 14' } }], { width: '14', height: '14' });

/** The Markdown as a tree: a lead section before the first card, then one card per h1, h2 or bold-only paragraph. `cited` holds the sources and marks of its numbers. */
export const parse = (markdown, cited) => cards(markdown, AVATAR_SRC, cited);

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
  centered('⚠️', 'Couldn’t load this answer', [reloadButton()]);

/** The tree of the answer screen: the title, the date, the cards and the footer saying how long the answer is kept. */
export function answerTree(answer, locale, timeZone) {
  const tree = [
    { tag: 'h1', children: [answer.question] },
    { tag: 'p', attrs: { class: 'by' }, children: [{ tag: 'time', attrs: { datetime: answer.createdAt }, children: [formatDate(answer.createdAt, locale, timeZone, false)] }] },
    ...withCopy(parse(answer.markdown, answer)),
  ];
  const sources = sourceRow(answer.sources);
  if (sources !== null) tree.push(sources);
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

/** Goes back to the chat: history when the chat marked that it opened this answer page, otherwise replaces with /app and the launch hash. */
export function backToChat({ fromChat, hash, back, replace }) {
  if (fromChat) back();
  else replace(`/app${hash}`);
}

/**
 * The value that starts the app at a link it may show, by the rule of `startValue` in src/format/appLinks.ts; null when
 * the address has none.
 */
export function startOf(address) {
  if (!opensInApp(address)) return null;
  const url = new URL(address);
  if (url.hostname === 'linear.app') {
    const [, workspace, , identifier] = url.pathname.split('/');
    const value = `t_${workspace.toLowerCase()}_${identifier.toUpperCase()}`;
    return value.length <= 64 && /^t_[a-z0-9-]+_[A-Z0-9]+-\d+$/.test(value) ? value : null;
  }
  // `p` opens a second page over the one in the path.
  return url.searchParams.has('p') ? null : `n_${url.pathname.replace(/\/$/, '').replaceAll('-', '').slice(-32).toLowerCase()}`;
}

/**
 * Goes to the app at what a link leads to, with the launch hash; false where it cannot: outside Telegram, for an address
 * without a start value, or while storage refuses, which the app needs to open it. `from` is this page, which the app
 * leads back to.
 */
function openInApp(webApp, storage, address, from) {
  const value = startOf(address);
  if (value === null || !webApp?.initData || storage === undefined) return false;
  const { start_param: param, auth_date: at } = webApp.initDataUnsafe ?? {};
  try {
    // The app keeps one note of what a launch has started. It names the launch's own value again, so that the app is not
    // sent back to where that led and opens the same link a second time.
    if (param === value) storage.removeItem(STARTED_KEY);
    else storage.setItem(STARTED_KEY, `${param}@${at}`);
    storage.setItem(CAME_KEY, JSON.stringify({ ...from, target: value }));
  } catch {
    return false;
  }
  location.replace(`/app?target=${value}${location.hash}`);
  return true;
}

/** Stores the follow-up, with `quote` as the place of the quoted words, and opens the chat with the launch hash: 'sent', 'empty' when there is nothing to send, or 'refused' when storage refuses it. */
export function submitFollowUp(storage, pageId, value, hash, replace = (url) => location.replace(url), quote = undefined) {
  const entry = followUpEntry(pageId, value, quote);
  if (entry === null) return 'empty';
  if (storage === undefined) return 'refused';
  try {
    storage.setItem(FOLLOWUP_KEY, JSON.stringify(entry));
  } catch {
    return 'refused';
  }
  replace(`/app${hash}`);
  return 'sent';
}

/** Sends the reader to the chat with the feedback form open. Only that much is stored, never what was written. */
export function openFeedback(storage, hash, go = (url) => location.assign(url)) {
  try {
    storage.setItem(FOLLOWUP_KEY, JSON.stringify({ feedback: true }));
  } catch {
    return 'refused';
  }
  go(`/app${hash}`);
  return 'sent';
}

/** Whether feedback is on for this person; null when that cannot be told. */
async function feedbackOn(initData) {
  try {
    const response = await fetch('/api/chat/conversations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData }) });
    return response.status === 200 ? (await response.json()).feedback === true : null;
  } catch {
    return null;
  }
}

/** Whether a text holds an access key; true when that cannot be told. */
async function holdsKey(initData, text) {
  try {
    const response = await fetch('/api/chat/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData, op: 'check', text }) });
    return response.status !== 200 || (await response.json()).holds !== false;
  } catch {
    return true;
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
  const slot = document.getElementById('replyslot');
  const id = location.pathname.split('/').filter(Boolean).pop() ?? '';
  let storage;
  try {
    storage = globalThis.sessionStorage;
  } catch {
    storage = undefined;
  }
  const fromChat = takeFromChat(storage, id);
  // Back from a task or a page that a link of this answer opened, where the reader stood.
  const came = takeCame(storage);
  let standing = came !== null && came.target === null && came.page === location.pathname ? came.y : 0;
  let holdPage = () => {};
  /** A link of the answer or of its sources: to the app where that can show it, else as every link. */
  const openAt = (address, leave) => {
    if (!openInApp(webApp, storage, address, { page: location.pathname, y: window.scrollY, chat: fromChat })) void openLink(webApp, address, leave);
  };
  const sources = sourceLayers({ host: document.body, webApp, changed: () => holdPage(), go: (row, address, leave) => openAt(address, leave) });
  // Telegram's Back closes the question about a link first, then the sources, then leaves the page.
  startTelegram(webApp, () => {
    if (linkQuestion.isOpen()) return linkQuestion.close();
    if (sources.isOpen()) return sources.close();
    backToChat({
      fromChat,
      hash: location.hash,
      back: () => globalThis.history.back(),
      replace: (url) => location.replace(url),
    });
  });
  holdPage = pageHold({ sheet: () => linkQuestion.stops() ?? sources.stops(), menu: () => null, behindBoth: [app, composer], behindSheet: [] });
  linkQuestion.watch(() => holdPage());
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
    pop.clear();
    quote(null);
    app.classList.remove('has-followup');
    app.style.removeProperty('--bar-h');
  };

  const build = (nodes) => nodes.map((node) => mount(document, node));
  /** The plain text of the answer on screen. */
  let words = '';
  /** What the bar above the field quotes, and its place in that text. */
  let quoted = null;
  const quote = (next) => {
    quoted = next;
    slot?.replaceChildren(...(quoted === null ? [] : build([replyBar(quoted)])));
    measure();
  };
  const pop = selectionPop({
    build,
    parting: (node) => farewell(node, { reduced: () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true }),
    // Without a composer there is nothing to quote for.
    hostOf: (element) => (composer !== null && !composer.hidden && app.contains(element) ? app : null),
    pick: (host, range) => {
      const at = placeOf(host, range, words);
      return at === null ? null : { at, words: quoteAt(words, at) };
    },
    clips: () => true,
    bounds: () => ({ top: 0, bottom: composer?.getBoundingClientRect().top ?? globalThis.innerHeight }),
  });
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
    const unsent = () => {
      composer.classList.add('failed');
      field.setAttribute('aria-invalid', 'true');
      if (status !== null) status.textContent = 'Follow-up wasn’t sent';
    };
    let asking = false;
    const submit = async () => {
      if (asking) return;
      const value = field.value;
      const command = feedbackWords(value) !== null;
      if (command || keyShaped(value) !== null) {
        asking = true;
        const initData = webApp?.initData ?? '';
        const on = await feedbackOn(initData);
        // Ordinary words can look like a key, so the server is asked.
        const stays = on !== false && (command || on === null || (await holdsKey(initData, value)));
        asking = false;
        if (field.value !== value) return;
        // While feedback is on neither is handed over through storage: the command opens the form empty, and a key stays.
        if (stays) {
          if (!(on === true && command && openFeedback(storage, location.hash) === 'sent')) unsent();
          return;
        }
      }
      if (submitFollowUp(storage, id, value, location.hash, (url) => location.replace(url), quoted?.at) === 'refused') unsent();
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
  /** With `again` the failed screen stands, its button turning, until the answer. */
  const run = async (again = false) => {
    hideComposer();
    if (!again) {
      app.className = 'rb sk';
      app.setAttribute('aria-busy', 'true');
      app.setAttribute('aria-label', 'Loading');
      app.replaceChildren(...skeleton.map((child) => child.cloneNode(true)));
    }
    const result = await load(id, webApp?.initData ?? '');
    if (result.state === 'answer') {
      words = answerText(result.answer.markdown);
      show('rb', answerTree(result.answer, navigator.language, undefined));
      showComposer();
      if (standing > 0) window.scrollTo(0, standing);
      standing = 0;
    } else if (result.state === 'not_available') {
      show('rb center', NOT_AVAILABLE());
    } else if (result.state === 'removed') {
      show('rb center', REMOVED());
    } else if (!again) {
      show('rb center', FAILED());
      const button = app.querySelector('.reload');
      button?.addEventListener('click', () => void reloading(button, () => run(true)));
    }
  };
  const follow = (event) => {
    if (sources.press(event)) return;
    const address = linkOf(event);
    if (address === null) return;
    event.preventDefault();
    openAt(address);
  };
  document.addEventListener('click', (event) => {
    const control = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    const action = control?.dataset.action;
    if (action === 'pre-copy') {
      void copyBlock(control);
      return;
    }
    if (action === 'cancel-reply') quote(null);
    else if (action === 'quote-sel' || action === 'reply-sel') {
      const picked = pop.take();
      if (picked === null) return;
      quote({ ...(action === 'quote-sel' ? quoting : replying)(picked.words), at: picked.at });
    } else return;
    field?.focus();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || (!linkQuestion.isOpen() && !sources.isOpen() && !pop.isOpen() && quoted === null)) return;
    event.preventDefault();
    if (linkQuestion.isOpen()) linkQuestion.close();
    else if (sources.isOpen()) sources.close();
    else if (pop.isOpen()) pop.take();
    else quote(null);
  });
  app.addEventListener('click', follow);
  app.addEventListener('keydown', follow);
  void run();
}

if (typeof document !== 'undefined') boot();
