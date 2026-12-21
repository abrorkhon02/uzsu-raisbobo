// The answer page of the Telegram Mini App. The stored Markdown is parsed into a plain node tree
// and mounted with createElement, createElementNS, setAttribute and createTextNode only: answer
// text is never handed to an HTML parser, so it cannot become markup.

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_LIST_DEPTH = 6;
const MAX_INLINE_DEPTH = 4;
const SCAN_WINDOW = 2000;
const AVATAR_SRC = '/a/assets/rais.svg';
const ESCAPABLE = '\\`*_[]()#+-.!|{}>~';

const HTML_TAGS = new Set([
  'main', 'section', 'div', 'span', 'p', 'h1', 'h2', 'h3', 'b', 'strong', 'em', 'code', 'pre', 'a', 'br',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'time', 'img', 'button',
]);
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'polyline']);
const ATTRS = new Set([
  'class', 'href', 'rel', 'src', 'alt', 'width', 'height', 'scope', 'data-l', 'datetime', 'tabindex', 'type',
  'role', 'aria-hidden', 'aria-label', 'viewBox', 'd', 'fill', 'stroke', 'stroke-width', 'stroke-linecap',
  'stroke-linejoin', 'cx', 'cy', 'r', 'points',
]);

/** The href of a link only when it is https without credentials, otherwise null. */
function safeHref(raw) {
  if (/[\s\u0000-\u001f]/.test(raw)) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hostname === '') return null;
  return raw;
}

function hostOf(href) {
  try {
    return new URL(href).hostname;
  } catch {
    return '';
  }
}

function link(href, children) {
  return { tag: 'a', attrs: { href, rel: 'noopener noreferrer' }, children };
}

function textOf(nodes) {
  return nodes.map((node) => (typeof node === 'string' ? node : textOf(node.children ?? []))).join('');
}

// Inline Markdown

/** The index of the closing marker for an emphasis run, or -1. */
function findClosing(src, from, marker, wordBoundary) {
  const window = src.slice(from, from + SCAN_WINDOW);
  let at = window.indexOf(marker);
  while (at !== -1) {
    const before = window[at - 1];
    const after = window[at + marker.length];
    const touchesSame = after === marker[0];
    const boundaryOk = !wordBoundary || after === undefined || !/[\p{L}\p{N}_]/u.test(after);
    if (at > 0 && !/\s/.test(before) && boundaryOk && (marker.length === 2 || (!touchesSame && before !== marker))) {
      let end = at;
      if (marker.length === 2) while (window[end + 2] === marker[0]) end += 1;
      return from + end;
    }
    at = window.indexOf(marker, at + 1);
  }
  return -1;
}

/** `[text](url)` at src[start], or null when it is not a complete link. */
function readLink(src, start) {
  let depth = 1;
  let close = -1;
  for (let k = start + 1; k < src.length && k < start + SCAN_WINDOW; k += 1) {
    if (src[k] === '\n') return null;
    if (src[k] === '[') depth += 1;
    else if (src[k] === ']') {
      depth -= 1;
      if (depth === 0) {
        close = k;
        break;
      }
    }
  }
  if (close === -1 || src[close + 1] !== '(') return null;
  let parens = 1;
  for (let k = close + 2; k < src.length && k < close + SCAN_WINDOW; k += 1) {
    const c = src[k];
    if (/\s/.test(c)) return null;
    if (c === '(') parens += 1;
    else if (c === ')') {
      parens -= 1;
      if (parens === 0) return { text: src.slice(start + 1, close), url: src.slice(close + 2, k), end: k + 1 };
    }
  }
  return null;
}

/** The bare https URL at src[start] with trailing punctuation left out, or null. */
function readBareUrl(src, start) {
  const match = /^https:\/\/[^\s<>"]+/.exec(src.slice(start, start + SCAN_WINDOW));
  if (match === null) return null;
  let url = match[0];
  const count = (char) => url.split(char).length - 1;
  while (/[.,;:!?'*_\]]$/.test(url) || (url.endsWith(')') && count('(') < count(')'))) url = url.slice(0, -1);
  return url.length > 'https://'.length && safeHref(url) !== null ? url : null;
}

function parseInline(src, links = true, depth = 0) {
  const out = [];
  let buf = '';
  const flush = () => {
    if (buf !== '') out.push(buf);
    buf = '';
  };
  const nest = depth < MAX_INLINE_DEPTH;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') {
      flush();
      out.push({ tag: 'br' });
      i += 1;
      continue;
    }
    if (ch === '\\' && i + 1 < src.length && ESCAPABLE.includes(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = src.slice(i + 1, i + SCAN_WINDOW).indexOf('`');
      if (end > 0 && !src.slice(i + 1, i + 1 + end).includes('\n')) {
        flush();
        out.push({ tag: 'code', children: [src.slice(i + 1, i + 1 + end)] });
        i += end + 2;
        continue;
      }
    }
    if (ch === '[' && links && nest) {
      const found = readLink(src, i);
      if (found !== null) {
        const href = safeHref(found.url);
        if (href === null) {
          buf += src.slice(i, found.end);
        } else {
          flush();
          out.push(link(href, found.text === '' ? [href] : parseInline(found.text, false, depth + 1)));
        }
        i = found.end;
        continue;
      }
    }
    if ((ch === '*' || ch === '_') && nest) {
      const marker = src.startsWith(ch + ch, i) ? ch + ch : ch;
      const opensWord = ch === '*' || i === 0 || !/[\p{L}\p{N}_]/u.test(src[i - 1]);
      const next = src[i + marker.length];
      if (opensWord && next !== undefined && !/\s/.test(next) && next !== ch) {
        const close = findClosing(src, i + marker.length, marker, ch === '_');
        if (close !== -1) {
          flush();
          const children = parseInline(src.slice(i + marker.length, close), links, depth + 1);
          out.push({ tag: marker.length === 2 ? 'strong' : 'em', children });
          i = close + marker.length;
          continue;
        }
      }
    }
    if (ch === 'h' && links && src.startsWith('https://', i) && (i === 0 || !/[\p{L}\p{N}]/u.test(src[i - 1]))) {
      const url = readBareUrl(src, i);
      if (url !== null) {
        flush();
        out.push(link(url, [url]));
        i += url.length;
        continue;
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
  return out;
}

// Blocks

const FENCE_OPEN = /^\s*```/;
const FENCE_CLOSE = /^\s*```\s*$/;
const HEADING = /^(#{1,6})\s+(.+?)\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const BOLD_ONLY = /^\*\*([^*\n]+?)\*\*\s*:?$/;

const isBlank = (line) => line.trim() === '';
const isItem = (line) => ITEM.test(line) && !RULE.test(line);
const startsTable = (line, next) => line.includes('|') && next !== undefined && next.includes('|') && TABLE_RULE.test(next);
const startsBlock = (line, next) => FENCE_OPEN.test(line) || HEADING.test(line) || isItem(line) || RULE.test(line) || startsTable(line, next);

function splitRow(line) {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  const cells = [];
  let cell = '';
  for (let k = 0; k < row.length; k += 1) {
    if (row[k] === '\\' && row[k + 1] === '|') {
      cell += '|';
      k += 1;
    } else if (row[k] === '|') {
      cells.push(cell.trim());
      cell = '';
    } else cell += row[k];
  }
  cells.push(cell.trim());
  return cells;
}

function tableNode(header, rows) {
  const width = header.length;
  const head = { tag: 'tr', children: header.map((cell) => ({ tag: 'th', attrs: { scope: 'col' }, children: parseInline(cell) })) };
  const body = rows.map((row) => ({
    tag: 'tr',
    children: Array.from({ length: width }, (_unused, at) => {
      const children = parseInline(row[at] ?? '');
      return at === 0
        ? { tag: 'th', attrs: { scope: 'row' }, children }
        : { tag: 'td', attrs: { 'data-l': textOf(parseInline(header[at])) }, children };
    }),
  }));
  return {
    tag: 'div',
    attrs: { class: 'tbl', tabindex: '0' },
    children: [{ tag: 'table', children: [{ tag: 'thead', children: [head] }, { tag: 'tbody', children: body }] }],
  };
}

/** A list node starting at entries[start]; items deeper than the first nest, to MAX_LIST_DEPTH levels. */
function buildList(entries, start, depth) {
  const first = entries[start];
  const items = [];
  let at = start;
  while (at < entries.length) {
    const entry = entries[at];
    if (entry.indent < first.indent) break;
    if (entry.indent === first.indent) {
      if (entry.ordered !== first.ordered) break;
      items.push({ tag: 'li', children: parseInline(entry.text) });
      at += 1;
    } else if (depth >= MAX_LIST_DEPTH) {
      items.push({ tag: 'li', children: parseInline(entry.text) });
      at += 1;
    } else {
      const nested = buildList(entries, at, depth + 1);
      items[items.length - 1].children.push(nested.node);
      at = nested.next;
    }
  }
  return { node: { tag: first.ordered ? 'ol' : 'ul', children: items }, next: at };
}

/** Flat entries and blocks in document order: openers (h1, h2, bold-only paragraph) and ready nodes. */
function readBlocks(markdown) {
  const lines = markdown.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i += 1;
    } else if (FENCE_OPEN.test(line)) {
      const code = [];
      i += 1;
      while (i < lines.length && !FENCE_CLOSE.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push({ node: { tag: 'pre', attrs: { tabindex: '0' }, children: [{ tag: 'code', children: [code.join('\n')] }] } });
    } else if (RULE.test(line)) {
      i += 1;
    } else if (HEADING.test(line)) {
      const [, hashes, raw] = HEADING.exec(line);
      const text = raw.replace(/\s+#+$/, '');
      if (hashes.length <= 2) blocks.push({ opener: text });
      else blocks.push({ node: { tag: 'h3', children: parseInline(text) } });
      i += 1;
    } else if (startsTable(line, lines[i + 1])) {
      const header = splitRow(line);
      const rows = [];
      i += 2;
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push({ node: tableNode(header, rows) });
    } else if (isItem(line)) {
      const entries = [];
      while (i < lines.length) {
        const current = lines[i];
        if (isItem(current)) {
          const [, indent, marker, text] = ITEM.exec(current);
          entries.push({ indent: indent.length, ordered: /\d/.test(marker), text: text.trim() });
          i += 1;
        } else if (isBlank(current)) {
          let ahead = i + 1;
          while (ahead < lines.length && isBlank(lines[ahead])) ahead += 1;
          if (ahead < lines.length && isItem(lines[ahead])) i = ahead;
          else break;
        } else if (/^\s+\S/.test(current) && !FENCE_OPEN.test(current)) {
          entries[entries.length - 1].text += ` ${current.trim()}`;
          i += 1;
        } else break;
      }
      let at = 0;
      while (at < entries.length) {
        const built = buildList(entries, at, 1);
        blocks.push({ node: built.node });
        at = built.next;
      }
    } else {
      const text = [];
      while (i < lines.length && !isBlank(lines[i]) && (text.length === 0 || !startsBlock(lines[i], lines[i + 1]))) {
        text.push(lines[i].trim());
        i += 1;
      }
      const joined = text.join('\n');
      const bold = text.length === 1 ? BOLD_ONLY.exec(joined) : null;
      if (bold !== null) blocks.push({ opener: bold[1].replace(/\s*:$/, '') });
      else blocks.push({ node: { tag: 'p', children: parseInline(joined) } });
    }
  }
  return blocks;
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

// Mount

function checkAttribute(name, value) {
  if (name.startsWith('on') || name === 'style' || !ATTRS.has(name)) throw new Error(`mount: attribute not allowed: ${name}`);
  if (typeof value !== 'string') throw new Error(`mount: attribute value must be text: ${name}`);
  if (name === 'href' && safeHref(value) === null) throw new Error('mount: href must be https');
  if (name === 'src' && value !== AVATAR_SRC) throw new Error('mount: src not allowed');
  if (name === 'tabindex' && value !== '0') throw new Error('mount: tabindex must be 0');
  if (name === 'type' && value !== 'button') throw new Error('mount: type must be button');
}

/** Builds the DOM for a tree with the document's own create calls; a tag or attribute outside the allowlist throws. */
export function mount(doc, node) {
  if (typeof node === 'string') return doc.createTextNode(node);
  const isSvg = SVG_TAGS.has(node.tag);
  if (!isSvg && !HTML_TAGS.has(node.tag)) throw new Error(`mount: tag not allowed: ${node.tag}`);
  const element = isSvg ? doc.createElementNS(SVG_NS, node.tag) : doc.createElement(node.tag);
  for (const [name, value] of Object.entries(node.attrs ?? {})) {
    checkAttribute(name, value);
    element.setAttribute(name, value);
  }
  for (const child of node.children ?? []) element.appendChild(mount(doc, child));
  return element;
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
