// Markdown for the Telegram Mini App pages, shared by the answer page and the chat. Stored Markdown is parsed
// into a plain node tree and mounted with createElement, createElementNS, setAttribute and createTextNode only:
// answer text is never handed to an HTML parser, so it cannot become markup.

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_LIST_DEPTH = 6;
const MAX_INLINE_DEPTH = 4;
const SCAN_WINDOW = 2000;
const ESCAPABLE = '\\`*_[]()#+-.!|{}>~';

const HTML_TAGS = new Set([
  'main', 'section', 'div', 'span', 'p', 'h1', 'h2', 'h3', 'b', 'strong', 'em', 'code', 'pre', 'a', 'br',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'time', 'img', 'button', 'i', 'header',
]);
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'polyline', 'use']);
const ATTRS = new Set([
  'class', 'href', 'rel', 'src', 'alt', 'width', 'height', 'scope', 'data-l', 'datetime', 'tabindex', 'type',
  'role', 'aria-hidden', 'aria-label', 'viewBox', 'd', 'fill', 'stroke', 'stroke-width', 'stroke-linecap',
  'stroke-linejoin', 'cx', 'cy', 'r', 'points', 'data-action', 'data-id', 'aria-checked', 'aria-pressed',
  'aria-modal', 'aria-labelledby', 'aria-busy', 'aria-live', 'aria-expanded', 'aria-disabled', 'disabled', 'id',
]);
/** An answer page of this site, opened inside the Mini App. */
const PAGE_HREF = /^\/a\/[A-Za-z0-9_-]{8,64}$/;
/** A symbol of the icon sprite in the page shell. */
const ICON_HREF = /^#i-[a-z-]{1,24}$/;
const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;

/** Only an address written with its scheme in full: the link rule judges those, and a URL parser reads others too. */
function safeHref(raw) {
  if (/[\s\p{Cc}]/u.test(raw) || !/^https:\/\/[^\\/]/i.test(raw)) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hostname === '') return null;
  return raw;
}

export function hostOf(href) {
  try {
    return new URL(href).hostname;
  } catch {
    return '';
  }
}

export function link(href, children) {
  return { tag: 'a', attrs: { href, rel: 'noopener noreferrer' }, children };
}

/** The name of the site an address opens, as a reader knows it. */
export function siteOf(href) {
  return hostOf(href).replace(/^www\./, '');
}

/** What a link shows: its label, or the site when there is no label but the address. */
function linkNode(href, label) {
  const shown = textOf(label).trim();
  return link(href, shown === '' || /^https?:\/\/\S+$/i.test(shown) ? [siteOf(href)] : label);
}

export function textOf(nodes) {
  return nodes.map((node) => (typeof node === 'string' ? node : textOf(node.children ?? []))).join('');
}

// Inline Markdown

// `readCode`, `labelEnd` and `bareEnd` are the page's half of the link rule: src/format/markdownReader.ts reads the same
// links before the text is sent, so a change here is made there too.

/** What a bare address never holds. */
const BARE_STOP = /[\s<>"`\\|[\]«»“”„…]/;
/** Punctuation after a bare address that is not part of it. */
const BARE_TAIL = /[.,;:!?'*_]/;

const escapeAt = (src, at) => src[at] === '\\' && at + 1 < src.length && ESCAPABLE.includes(src[at + 1]);

/** The end of the code span that opens at the backtick `at`, or null. */
function readCode(src, at) {
  const inner = src.slice(at + 1, at + SCAN_WINDOW);
  const length = inner.indexOf('`');
  return length > 0 && !/[\n\r]/.test(inner.slice(0, length)) ? at + length + 2 : null;
}

/** The index of the bracket that closes the label opened at `at`, or null: brackets nest, escapes and code spans are skipped. */
function labelEnd(src, at) {
  let depth = 1;
  for (let k = at + 1; k < src.length && k < at + SCAN_WINDOW; k += 1) {
    const char = src[k];
    if (char === '\n' || char === '\r') return null;
    if (escapeAt(src, k)) k += 1;
    else if (char === '`') k = (readCode(src, k) ?? k + 1) - 1;
    else if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) return k;
    }
  }
  return null;
}

/** The end of the bare web address at `at`, without the punctuation after it; null when it is too long to read. */
function bareEnd(src, at) {
  let end = at;
  let open = 0;
  let closed = 0;
  while (end < src.length && !BARE_STOP.test(src[end])) {
    if (src[end] === '(') open += 1;
    else if (src[end] === ')') closed += 1;
    end += 1;
    if (end - at >= SCAN_WINDOW) return null;
  }
  for (;;) {
    if (src[end - 1] === ')' && open < closed) closed -= 1;
    else if (!BARE_TAIL.test(src[end - 1])) return end;
    end -= 1;
  }
}

/** `[text](url)` at src[start], or null when it is not a complete link to an https address. */
function readLink(src, start) {
  const close = labelEnd(src, start);
  if (close === null || src[close + 1] !== '(') return null;
  let parens = 1;
  for (let k = close + 2; k < src.length && k < close + 2 + SCAN_WINDOW; k += 1) {
    const c = src[k];
    if (/\s/.test(c)) return null;
    if (c === '(') parens += 1;
    else if (c === ')') {
      parens -= 1;
      if (parens === 0) {
        const href = safeHref(src.slice(close + 2, k));
        return href === null ? null : { kind: 'link', text: src.slice(start + 1, close), href, end: k + 1 };
      }
    }
  }
  return null;
}

/** The escape, code span, link or bare https address at src[at], or null. Emphasis and table cells never cut one. */
function readAtom(src, at, links) {
  const ch = src[at];
  if (escapeAt(src, at)) return { kind: 'text', text: src[at + 1], end: at + 2 };
  if (ch === '`') {
    const end = readCode(src, at);
    return end === null ? null : { kind: 'code', text: src.slice(at + 1, end - 1), end };
  }
  if (!links) return null;
  if (ch === '[') return readLink(src, at);
  if (ch === 'h' && src.startsWith('https://', at) && (at === 0 || !/[\p{L}\p{N}]/u.test(src[at - 1]))) {
    const end = bareEnd(src, at);
    const href = end === null ? null : safeHref(src.slice(at, end));
    return href === null ? null : { kind: 'link', text: '', href, end };
  }
  return null;
}

/** The index of the closing marker for an emphasis run, or -1. `atomAt` gives the atom at an index, which is stepped over. */
function findClosing(src, from, marker, wordBoundary, atomAt) {
  let at = from;
  while (at < src.length && at < from + SCAN_WINDOW) {
    const atom = atomAt(at);
    if (atom !== null) {
      at = atom.end;
      continue;
    }
    if (src.startsWith(marker, at)) {
      const before = src[at - 1];
      const after = src[at + marker.length];
      const boundaryOk = !wordBoundary || after === undefined || !/[\p{L}\p{N}_]/u.test(after);
      if (at > from && !/\s/.test(before) && boundaryOk && (marker.length === 2 || (after !== marker && before !== marker))) {
        let end = at;
        if (marker.length === 2) while (src[end + 2] === marker[0]) end += 1;
        return end;
      }
    }
    at += 1;
  }
  return -1;
}

export function parseInline(src, links = true, depth = 0) {
  const out = [];
  let buf = '';
  const flush = () => {
    if (buf !== '') out.push(buf);
    buf = '';
  };
  const nest = depth < MAX_INLINE_DEPTH;
  const atoms = new Map();
  const atomAt = (at) => {
    if (!atoms.has(at)) atoms.set(at, readAtom(src, at, links));
    return atoms.get(at);
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') {
      flush();
      out.push({ tag: 'br' });
      i += 1;
      continue;
    }
    const atom = atomAt(i);
    if (atom !== null) {
      if (atom.kind === 'text') buf += atom.text;
      else {
        flush();
        out.push(atom.kind === 'code' ? { tag: 'code', children: [atom.text] } : linkNode(atom.href, parseInline(atom.text, false, depth + 1)));
      }
      i = atom.end;
      continue;
    }
    if ((ch === '*' || ch === '_') && nest) {
      const marker = src.startsWith(ch + ch, i) ? ch + ch : ch;
      const opensWord = ch === '*' || i === 0 || !/[\p{L}\p{N}_]/u.test(src[i - 1]);
      const next = src[i + marker.length];
      if (opensWord && next !== undefined && !/\s/.test(next) && next !== ch) {
        const close = findClosing(src, i + marker.length, marker, ch === '_', atomAt);
        if (close !== -1) {
          flush();
          const children = parseInline(src.slice(i + marker.length, close), links, depth + 1);
          out.push({ tag: marker.length === 2 ? 'strong' : 'em', children });
          i = close + marker.length;
          continue;
        }
      }
    }
    // A line of a list item joined to the one before it: a space to the reader, a line end to links and code.
    buf += ch === '\r' ? ' ' : ch;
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
    const atom = row[k] === '\\' ? null : readAtom(row, k, true);
    if (atom !== null) {
      cell += row.slice(k, atom.end).replaceAll('\\|', '|');
      k = atom.end - 1;
    } else if (row[k] === '\\' && row[k + 1] === '|') {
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
export function readBlocks(markdown) {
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
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|') && !FENCE_OPEN.test(lines[i])) {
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
          entries[entries.length - 1].text += `\r${current.trim()}`;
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

// Web sources

const LINK_SEPARATOR = /^\s*(?:[,;·|/]|and|&)?\s*$/;
const isLink = (node) => typeof node === 'object' && node.tag === 'a';
const isSeparator = (node) => (typeof node === 'string' ? LINK_SEPARATOR.test(node) : node.tag === 'br');
const isEmpty = (nodes) => nodes.every((node) => (typeof node === 'string' ? /^[\s.,;:!?]*$/.test(node) : node.tag === 'br'));

/** The index of the text that closes a group of nothing but links whose opening parenthesis ends nodes[at], or -1. */
function groupEnd(nodes, at) {
  let k = at + 1;
  if (nodes[k] === undefined || !isLink(nodes[k])) return -1;
  while (k < nodes.length) {
    if (typeof nodes[k] === 'string' && /^\s*\)/.test(nodes[k])) return k;
    if (!isLink(nodes[k]) && !isSeparator(nodes[k])) return -1;
    k += 1;
  }
  return -1;
}

/**
 * Takes every group in parentheses made only of links out of a tree, with the space before it: `links` gets them in
 * order. A paragraph or list item left empty goes too; a table cell that would be left empty keeps its links.
 */
export function takeSources(nodes, links) {
  const out = [];
  const rest = [...nodes];
  for (let at = 0; at < rest.length; at += 1) {
    const node = rest[at];
    if (typeof node === 'string') {
      const end = /\($/.test(node) ? groupEnd(rest, at) : -1;
      if (end === -1) {
        if (node !== '') out.push(node);
        continue;
      }
      links.push(...rest.slice(at + 1, end).filter(isLink));
      const before = node.slice(0, -1).trimEnd();
      const after = rest[end].replace(/^\s*\)/, '');
      const starts = before === '' && (out.length === 0 || out[out.length - 1].tag === 'br');
      const joined = starts ? after.trimStart() : `${before}${before !== '' && node.length - 1 > before.length && /^[\p{L}\p{N}(]/u.test(after) ? ' ' : ''}${after}`;
      // The joined text is read again: another group may open in it.
      rest[end] = joined;
      at = end - 1;
    } else if (node.children === undefined || node.tag === 'code' || node.tag === 'pre' || node.tag === 'a') out.push(node);
    else {
      const found = [];
      const children = takeSources(node.children, found);
      if (found.length > 0 && isEmpty(children)) {
        if (node.tag === 'td' || node.tag === 'th') out.push(node);
        else links.push(...found);
        continue;
      }
      links.push(...found);
      out.push(found.length > 0 ? { ...node, children } : node);
    }
  }
  return out;
}

// Mount

function checkAttribute(tag, name, value, srcs) {
  if (name.startsWith('on') || name === 'style' || !ATTRS.has(name)) throw new Error(`mount: attribute not allowed: ${name}`);
  if (typeof value !== 'string') throw new Error(`mount: attribute value must be text: ${name}`);
  if (name === 'href') {
    const sprite = tag === 'use' && ICON_HREF.test(value);
    const page = tag === 'a' && PAGE_HREF.test(value);
    if (!sprite && !page && safeHref(value) === null) throw new Error('mount: href must be https');
  }
  if (name === 'src' && !srcs.includes(value)) throw new Error('mount: src not allowed');
  if (name === 'tabindex' && value !== '0') throw new Error('mount: tabindex must be 0');
  if (name === 'type' && value !== 'button') throw new Error('mount: type must be button');
  if (name === 'data-id' && !TOKEN.test(value)) throw new Error('mount: data-id must be a plain token');
  if (name === 'id' && !TOKEN.test(value)) throw new Error('mount: id must be a plain token');
  if (name === 'data-action' && !TOKEN.test(value)) throw new Error('mount: data-action must be a plain token');
}

/**
 * Builds the DOM for a tree with the document's own create calls; a tag or attribute outside the allowlist throws.
 * An img may load only one of `srcs`.
 */
export function mount(doc, node, srcs = []) {
  if (typeof node === 'string') return doc.createTextNode(node);
  const isSvg = SVG_TAGS.has(node.tag);
  if (!isSvg && !HTML_TAGS.has(node.tag)) throw new Error(`mount: tag not allowed: ${node.tag}`);
  const element = isSvg ? doc.createElementNS(SVG_NS, node.tag) : doc.createElement(node.tag);
  for (const [name, value] of Object.entries(node.attrs ?? {})) {
    checkAttribute(node.tag, name, value, srcs);
    element.setAttribute(name, value);
  }
  for (const child of node.children ?? []) element.appendChild(mount(doc, child, srcs));
  return element;
}
