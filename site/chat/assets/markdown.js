// Markdown for the Telegram Mini App pages, shared by the answer page and the chat. Stored Markdown is parsed
// into a plain node tree and mounted with createElement, createElementNS, setAttribute and createTextNode only:
// answer text is never handed to an HTML parser, so it cannot become markup.

import { linkAttributes, taskKeyOf, webAddress } from './links.js?v=de05b181a43f';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_LIST_DEPTH = 6;
const MAX_INLINE_DEPTH = 4;
const SCAN_WINDOW = 2000;
const ESCAPABLE = '\\`*_[]()#+-.!|{}>~';

const HTML_TAGS = new Set([
  'main', 'section', 'div', 'span', 'p', 'h1', 'h2', 'h3', 'b', 'strong', 'em', 'code', 'pre', 'a', 'br',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'time', 'img', 'button', 'i', 'header', 'blockquote',
]);
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'polyline', 'use']);
const ATTRS = new Set([
  'class', 'href', 'rel', 'src', 'alt', 'width', 'height', 'scope', 'data-l', 'datetime', 'tabindex', 'type',
  'role', 'aria-hidden', 'aria-label', 'title', 'viewBox', 'd', 'fill', 'stroke', 'stroke-width', 'stroke-linecap',
  'stroke-linejoin', 'cx', 'cy', 'r', 'points', 'data-action', 'data-id', 'aria-checked', 'aria-pressed',
  'aria-modal', 'aria-labelledby', 'aria-busy', 'aria-live', 'aria-expanded', 'aria-disabled', 'disabled', 'id', 'data-url', 'data-deck', 'data-run', 'data-n', 'data-time', 'aria-haspopup',
]);
/** An answer page of this site, opened inside the Mini App. */
const PAGE_HREF = /^\/a\/[A-Za-z0-9_-]{8,64}$/;
/** A symbol of the icon sprite in the page shell. */
const ICON_HREF = /^#i-[a-z-]{1,24}$/;
const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;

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

export function textOf(nodes) {
  return nodes.map((node) => (typeof node === 'string' ? node : textOf(node.children ?? []))).join('');
}

// The task keys of an answer

/** Where a key stays text: in a link already, in code, and in a control. */
const KEYLESS = new Set(['a', 'code', 'pre', 'button', 'svg']);
/** What may be a key, standing as a word of its own. */
const KEY_WORD = /(?<![\p{L}\p{N}_-])([A-Z][A-Z0-9]*-\d+)(?![\p{L}\p{N}_-])/u;

const workspaceOf = (url) => (url === undefined ? null : new URL(url).pathname.split('/')[1].toLowerCase());

/**
 * The tree with every task key that one of `sources` gives the Linear address of made a link to it. Every other key, and
 * a key in code or in a link, stays as it is.
 */
export function keyLinks(nodes, sources = []) {
  const addresses = new Map();
  for (const { url } of sources) {
    const key = taskKeyOf(url);
    if (key === null) continue;
    const same = !addresses.has(key) || workspaceOf(addresses.get(key)) === workspaceOf(url);
    // A key that two workspaces share names no one task.
    addresses.set(key, same ? url : undefined);
  }
  if (addresses.size === 0) return nodes;
  const linked = (node) => {
    if (typeof node !== 'string') return node.children === undefined || KEYLESS.has(node.tag) ? [node] : [{ ...node, children: node.children.flatMap(linked) }];
    const out = [];
    let text = '';
    node.split(KEY_WORD).forEach((part, index) => {
      // Splitting by a group puts what matched at the odd places.
      const address = index % 2 === 1 ? addresses.get(part) : undefined;
      if (address === undefined) text += part;
      else {
        out.push(...(text === '' ? [] : [text]), link(address, [part]));
        text = '';
      }
    });
    return text === '' ? out : [...out, text];
  };
  return nodes.flatMap(linked);
}

// The numbers of sources in an answer

/**
 * While a text is parsed, a number stands in it as one character no text may hold: U+FDD0 plus the number, a Unicode
 * noncharacter. Every one the text brings itself is taken out first.
 */
const FIRST_NUMBER = 0xfdd0;
const MAX_NUMBER = 31;
const NUMBERS = /[\uFDD0-\uFDEF]+/g;

const unnumbered = (text) => text.replace(NUMBERS, '');
/** Whether an entry of a list of sources can be shown: with a title, and an address the pages open. */
export const isSource = (source) => typeof source?.url === 'string' && typeof source.title === 'string' && webAddress(source.url) !== null;

/** Where a source leads, as its second line says it. Only the server knows which pages are ours (`ours`): a Notion address may be anyone's. */
export const siteOf = ({ url, ours }) => (ours === true ? { kind: 'file', site: 'UzSU page' } : { kind: 'globe', site: new URL(url).hostname.replace(/^www\./, '') });

/** The second line of a source, left out where the title already says it. */
export const under = (title, site) => (title.toLowerCase().replace(/^www\./, '') === site.toLowerCase() ? [] : [site]);

/** The marks that have a place in the text and a source in the list, in order; none when a source of the list is not shown, as the numbers count them all. */
function usableMarks(text, { sources, marks }) {
  if (!Array.isArray(sources) || !Array.isArray(marks) || !sources.every(isSource)) return [];
  const last = Math.min(sources.length, MAX_NUMBER);
  const splitsCharacter = (at) => /^[\uDC00-\uDFFF]/.test(text.slice(at, at + 1));
  return marks
    .filter((mark) => Number.isInteger(mark?.at) && mark.at > 0 && mark.at <= text.length && !splitsCharacter(mark.at) && Number.isInteger(mark.n) && mark.n > 0 && mark.n <= last)
    .sort((one, two) => one.at - two.at || one.n - two.n);
}

function numberedText(text, marks) {
  let out = '';
  let from = 0;
  for (const { at, n } of marks) {
    out += unnumbered(text.slice(from, at)) + String.fromCharCode(FIRST_NUMBER + n);
    from = at;
  }
  return out + unnumbered(text.slice(from));
}

const withAttrs = (node, change) => (node.attrs === undefined ? node : { ...node, attrs: Object.fromEntries(Object.entries(node.attrs).map(([name, value]) => [name, change(value)])) });

/** A tree without the characters of numbers and the empty texts they leave. */
function unnumberedTree(nodes) {
  return nodes.flatMap((node) => {
    if (typeof node === 'string') return unnumbered(node) === '' ? [] : [unnumbered(node)];
    const clean = withAttrs(node, unnumbered);
    return [node.children === undefined ? clean : { ...clean, children: unnumberedTree(node.children) }];
  });
}

/** The number of one or more sources behind a sentence. It holds no text, so neither a copy nor a quote ever has it. */
function numberNode(numbers, sources) {
  const spoken = (source) => [source.title, ...(source.ours === true ? [] : under(source.title, siteOf(source).site))];
  const label = numbers.map((n) => [`Source ${n}`, ...spoken(sources[n - 1])].join(', ')).join('; ');
  return { tag: 'span', attrs: { class: 'cite', role: 'button', tabindex: '0', 'data-n': numbers.join(', '), 'aria-label': label }, children: [] };
}

/** A tree with a node for every run of number characters; code and links hold none. */
function numberedTree(nodes, sources) {
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length > 0) out.push(numberNode([...new Set(run)].sort((one, two) => one - two), sources));
    run = [];
  };
  for (const node of nodes) {
    if (typeof node !== 'string') {
      flush();
      const whole = node.children === undefined || ['a', 'code', 'pre'].includes(node.tag);
      out.push(...(whole ? unnumberedTree([node]) : [{ ...withAttrs(node, unnumbered), children: numberedTree(node.children, sources) }]));
      continue;
    }
    for (const part of node.split(/([\uFDD0-\uFDEF]+)/)) {
      if (part === '') continue;
      if (unnumbered(part) === '') run.push(...[...part].map((char) => char.charCodeAt(0) - FIRST_NUMBER));
      else {
        flush();
        out.push(part);
      }
    }
  }
  flush();
  return out;
}

/**
 * What `draw` makes of an answer, with the numbers of its sources where `cited.marks` puts them. The numbers change
 * nothing else: where the tree would not be the one without them, it is drawn without them. `draw` runs last on the
 * text without numbers.
 */
export function drawNumbered(text, cited, draw) {
  const marks = usableMarks(text, cited);
  const numbered = marks.length === 0 ? null : draw(numberedText(text, marks));
  const plain = draw(unnumbered(text));
  if (numbered === null || JSON.stringify(unnumberedTree(numbered)) !== JSON.stringify(unnumberedTree(plain))) return plain;
  return numberedTree(numbered, cited.sources);
}

/** The number a click, Enter or Space presses, or null. */
export function numberOf(event) {
  if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return null;
  return event.target instanceof Element ? event.target.closest('.cite') : null;
}

/** The sources a number names. */
export const sourcesOf = (node) => node.getAttribute('data-n').split(', ').map(Number);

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

/** The bare web address at src[start] with trailing punctuation left out, or null. */
function readBareUrl(src, start) {
  const match = /^https?:\/\/[^\s<>"\uFDD0-\uFDEF]+/.exec(src.slice(start, start + SCAN_WINDOW));
  if (match === null) return null;
  let url = match[0];
  const count = (char) => url.split(char).length - 1;
  while (/[.,;:!?'*_\]]$/.test(url) || (url.endsWith(')') && count('(') < count(')'))) url = url.slice(0, -1);
  return webAddress(url) !== null ? url : null;
}

/** A link as the link rule writes it. */
const WRITTEN_LINK = /\[[^[\]\n]*\]\(https?:[^\s()]*\)/g;

export function parseInline(src, links = true, depth = 0) {
  // Emphasis never closes inside a link, whatever its address holds.
  const outsideLinks = src.replace(WRITTEN_LINK, (whole) => `${'['.padEnd(whole.length - 1, 'x')})`);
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
        const href = found.url;
        if (webAddress(href) === null) {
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
        const close = findClosing(outsideLinks, i + marker.length, marker, ch === '_');
        if (close !== -1) {
          flush();
          const children = parseInline(src.slice(i + marker.length, close), links, depth + 1);
          out.push({ tag: marker.length === 2 ? 'strong' : 'em', children });
          i = close + marker.length;
          continue;
        }
      }
    }
    // An address after `](` is the target of a link that is not shown as one, never a bare address.
    if (ch === 'h' && links && /^https?:\/\//.test(src.slice(i, i + 8)) && src.slice(i - 2, i) !== '](' && (i === 0 || !/[\p{L}\p{N}]/u.test(src[i - 1]))) {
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
/** The sign of a quoted line, with the one space after it. */
const QUOTE_MARK = /^ {0,3}> ?/;
const FENCE_CLOSE = /^\s*```\s*$/;
/** A fence that names none of these holds code. */
const PROSE_LANGUAGES = new Set(['', 'text', 'txt', 'md', 'markdown']);
/** A line that draws columns: a tab, two or more spaces between words but not after a sentence, or a box or block character. */
const COLUMNS = /\t|[^\s.!?:] {2,}\S|[\u2500-\u259F]/;
/** Whether a block draws columns. One `|` is a signature; a line that starts with it, or two lines that hold it, are a table. */
const drawsColumns = (code) => code.some((row) => COLUMNS.test(row) || row.trimStart().startsWith('|')) || code.filter((row) => row.includes('|')).length > 1;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const BOLD_ONLY = /^\*\*([^*\n]+?)\*\*([\uFDD0-\uFDEF]*)\s*:?([\uFDD0-\uFDEF]*)$/;

/** The most columns and cells, the head included, a table is drawn with. */
const TABLE_COLUMNS = 20;
const TABLE_CELLS = 2000;

/** The marks and the text of a heading, or null. In steps, not one pattern, whose time would grow with the cube of a run of spaces. */
function headingOf(line) {
  const hashes = /^#{1,6}(?=\s)/.exec(line)?.[0];
  const raw = hashes === undefined ? '' : line.slice(hashes.length).trim();
  if (raw === '' || /[\r\u2028\u2029]/.test(raw)) return null;
  // Closing marks go, the source numbers after them stay.
  let end = raw.length;
  while (/[\uFDD0-\uFDEF]/.test(raw[end - 1] ?? '')) end -= 1;
  let mark = end;
  while (raw[mark - 1] === '#') mark -= 1;
  const closed = mark < end && /\s/.test(raw[mark - 1] ?? '');
  return { level: hashes.length, text: closed ? raw.slice(0, mark).trimEnd() + raw.slice(end) : raw };
}

const isBlank = (line) => line.trim() === '';
const isItem = (line) => ITEM.test(line) && !RULE.test(line);
const startsTable = (line, next) => line.includes('|') && next !== undefined && next.includes('|') && TABLE_RULE.test(next);
const startsBlock = (line, next) => FENCE_OPEN.test(line) || QUOTE_MARK.test(line) || headingOf(line) !== null || isItem(line) || RULE.test(line) || startsTable(line, next);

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

/** The cells of a row in a table of this many columns; the last one drawn holds the columns past the limit as text. */
function cellsOf(line, columns) {
  const cells = splitRow(line).slice(0, columns);
  return cells.length <= TABLE_COLUMNS ? cells : [...cells.slice(0, TABLE_COLUMNS - 1), cells.slice(TABLE_COLUMNS - 1).join(' | ')];
}

function tableNode(header, rows) {
  const width = header.length;
  const labels = header.map((cell) => textOf(parseInline(cell)));
  const head = { tag: 'tr', children: header.map((cell) => ({ tag: 'th', attrs: { scope: 'col' }, children: parseInline(cell) })) };
  const body = rows.map((row) => ({
    tag: 'tr',
    children: Array.from({ length: width }, (_unused, at) => {
      const children = parseInline(row[at] ?? '');
      return at === 0
        ? { tag: 'th', attrs: { scope: 'row' }, children }
        : { tag: 'td', attrs: { 'data-l': labels[at] }, children };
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

/** The cells left to draw; one budget serves all texts of a page. */
export const tableBudget = () => ({ cells: TABLE_CELLS });

/** Flat entries and blocks in document order: openers (h1, h2, bold-only paragraph) and ready nodes. */
export function readBlocks(markdown, budget = tableBudget(), depth = 0) {
  let heading = null;
  const typed = markdown.replace(/\r\n?/g, '\n').split('\n');
  const lines = typed.map((line) => line.replace(/\t/g, '    '));
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i += 1;
    } else if (FENCE_OPEN.test(line)) {
      const language = line.trim().slice(3).trim().split(' ')[0].toLowerCase();
      // As it was typed, tabs and all, less the indent of the fence, as a block in a list has: this is what a copy takes.
      const indent = /^\s*/.exec(typed[i])[0];
      const code = [];
      i += 1;
      while (i < lines.length && !FENCE_CLOSE.test(lines[i])) {
        let cut = 0;
        while (cut < indent.length && typed[i][cut] === indent[cut]) cut += 1;
        code.push(typed[i].slice(cut));
        i += 1;
      }
      i += 1;
      // Words wrap; code and drawings keep their lines and scroll.
      const wraps = PROSE_LANGUAGES.has(language) && !drawsColumns(code);
      blocks.push({ node: { tag: 'pre', attrs: { ...(wraps ? { class: 'wrap' } : {}), tabindex: '0' }, children: [{ tag: 'code', children: [code.join('\n')] }] } });
    } else if (RULE.test(line)) {
      i += 1;
    } else if ((heading = headingOf(line)) !== null) {
      const { level, text } = heading;
      if (level <= 2) blocks.push({ opener: text });
      else blocks.push({ node: { tag: 'h3', children: parseInline(text) } });
      i += 1;
    } else if (startsTable(line, lines[i + 1])) {
      const columns = splitRow(line).length;
      const header = cellsOf(line, columns);
      const mostRows = Math.floor(budget.cells / header.length) - 1;
      // With no room left for a head, the whole table stays text.
      const rows = [];
      const rest = mostRows < 0 ? [line.trim(), lines[i + 1].trim()] : [];
      i += 2;
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) {
        if (rows.length < mostRows) rows.push(cellsOf(lines[i], columns));
        else rest.push(lines[i].trim());
        i += 1;
      }
      if (mostRows >= 0) {
        budget.cells -= (rows.length + 1) * header.length;
        blocks.push({ node: tableNode(header, rows) });
      }
      if (rest.length > 0) blocks.push({ node: { tag: 'p', children: parseInline(rest.join('\n')) } });
    } else if (QUOTE_MARK.test(line) && depth < MAX_LIST_DEPTH) {
      const quoted = [];
      while (i < lines.length && QUOTE_MARK.test(lines[i])) {
        quoted.push(typed[i].replace(QUOTE_MARK, ''));
        i += 1;
      }
      const inside = readBlocks(quoted.join('\n'), budget, depth + 1).map((block) => (block.opener === undefined ? block.node : { tag: 'p', children: [{ tag: 'strong', children: parseInline(block.opener) }] }));
      if (inside.length > 0) blocks.push({ node: { tag: 'blockquote', children: inside } });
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
      if (bold !== null) blocks.push({ opener: bold[1].replace(/\s*:([\uFDD0-\uFDEF]*)$/, '$1') + bold[2] + bold[3] });
      else blocks.push({ node: { tag: 'p', children: parseInline(joined) } });
    }
  }
  return blocks;
}

// Text made for copying

/** How long the check mark stands on a copy button. */
const COPIED_MS = 1500;
const copiedTimers = new WeakMap();

const sprite = (name) => ({
  tag: 'svg',
  attrs: { width: '18', height: '18', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
  children: [{ tag: 'use', attrs: { href: `#i-${name}` } }],
});

const copyBlockButton = () => ({
  tag: 'button',
  attrs: { type: 'button', class: 'pcopy', 'aria-label': 'Copy', 'data-action': 'pre-copy' },
  children: [{ tag: 'span', attrs: { class: 'icw' }, children: [sprite('copy'), sprite('check')] }],
});

/** A tree of an answer with a copy button on every block of text made for copying. */
export function withCopy(nodes) {
  return nodes.map((node) => {
    if (typeof node === 'string' || node.children === undefined) return node;
    if (node.tag === 'pre') return { tag: 'div', attrs: { class: 'codebox' }, children: [node, copyBlockButton()] };
    return { ...node, children: withCopy(node.children) };
  });
}

/** A press on a copy button of `withCopy`: the text of its block goes to the clipboard, and the check mark says so. */
export async function copyBlock(button, clipboard = navigator.clipboard) {
  try {
    await clipboard.writeText(button.parentNode.querySelector('pre').textContent);
  } catch {
    // The clipboard may be refused inside the webview; the button simply does not confirm.
    return;
  }
  const pair = button.querySelector('.icw');
  const paint = (on) => {
    pair.classList.toggle('on', on);
    pair.classList.toggle('swap', on);
    pair.classList.toggle('swapback', !on);
  };
  paint(true);
  globalThis.clearTimeout(copiedTimers.get(button));
  copiedTimers.set(button, globalThis.setTimeout(() => paint(false), COPIED_MS));
}

// Web sources

const LINK_SEPARATOR = /^\s*(?:[,;·|/]|and|&)?\s*$/;
const isLink = (node) => typeof node === 'object' && node.tag === 'a';
const isSeparator = (node) => (typeof node === 'string' ? LINK_SEPARATOR.test(unnumbered(node)) : node.tag === 'br');
const isEmpty = (nodes) => nodes.every((node) => (typeof node === 'string' ? /^[\s.,;:!?]*$/.test(unnumbered(node)) : node.tag === 'br'));

/** The index of the text that closes a group of nothing but links whose opening parenthesis ends nodes[at], or -1. */
function groupEnd(nodes, at) {
  let k = at + 1;
  if (nodes[k] === undefined || !isLink(nodes[k])) return -1;
  while (k < nodes.length) {
    if (typeof nodes[k] === 'string' && /^\s*\)/.test(unnumbered(nodes[k]))) return k;
    if (!isLink(nodes[k]) && !isSeparator(nodes[k])) return -1;
    k += 1;
  }
  return -1;
}

/**
 * Takes every group in parentheses made only of links out of a tree, with the space before it: `links` gets them in
 * order. A paragraph left empty goes too; a list item or table cell that would be left empty keeps its links.
 */
export function takeSources(nodes, links) {
  const out = [];
  const rest = [...nodes];
  for (let at = 0; at < rest.length; at += 1) {
    const node = rest[at];
    if (typeof node === 'string') {
      // After a colon or another parenthesis the links are what the sentence is about, and stay in it.
      const end = /\($/.test(node) && !/[:(]\s*\($/.test(unnumbered(node)) ? groupEnd(rest, at) : -1;
      if (end === -1) {
        if (node !== '') out.push(node);
        continue;
      }
      links.push(...rest.slice(at + 1, end).filter(isLink));
      const before = node.slice(0, -1).trimEnd();
      const after = rest[end].replace(/^[\s\uFDD0-\uFDEF]*\)/, '');
      // The numbers inside the group stay, behind the words before it.
      const inside = rest.slice(at + 1, end).concat(/^[^)]*/.exec(rest[end])).filter((part) => typeof part === 'string').flatMap((part) => part.match(NUMBERS) ?? []).join('');
      const starts = before === '' && (out.length === 0 || out[out.length - 1].tag === 'br');
      const joined = starts ? after.replace(/^[\s\uFDD0-\uFDEF]+/, '') : `${before}${inside}${node.length - 1 > before.length && /^[\p{L}\p{N}(]/u.test(after) ? ' ' : ''}${after}`;
      // The joined text is read again: another group may open in it.
      rest[end] = joined;
      at = end - 1;
    } else if (node.children === undefined || node.tag === 'code' || node.tag === 'pre' || node.tag === 'a') out.push(node);
    else {
      const found = [];
      const children = takeSources(node.children, found);
      if (found.length > 0 && isEmpty(children)) {
        if (node.tag === 'td' || node.tag === 'th' || node.tag === 'li') out.push(node);
        else links.push(...found);
        continue;
      }
      links.push(...found);
      out.push(found.length > 0 ? { ...node, children } : node);
    }
  }
  return out;
}

// Cards: a full answer as the answer page and a thread show it

function cardIcon(children) {
  return {
    tag: 'svg',
    attrs: { viewBox: '0 0 24 24', width: '20', height: '20', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    children,
  };
}

const EMOJI = /^(\p{Extended_Pictographic}[️⃣]?(?:‍\p{Extended_Pictographic}[️]?)*)\s*/u;
const TONES = { '✨': 'hi', '\u{1F4A1}': 'tip', '⚠': 'warn' };

const PAGE_ICON = () => cardIcon([{ tag: 'path', attrs: { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z' } }, { tag: 'path', attrs: { d: 'M14 3v5h5' } }]);

function cardOf(title) {
  const match = EMOJI.exec(title);
  const emoji = match === null ? null : match[1];
  const heading = parseInline(match === null ? title : title.slice(match[0].length));
  const tone = emoji === null ? null : (TONES[emoji.replace(/️/g, '')] ?? null);
  const head = [];
  if (emoji !== null) head.push({ tag: 'span', attrs: { class: 'em', 'aria-hidden': 'true' }, children: [emoji] });
  head.push({ tag: 'div', attrs: { class: 'ch-t' }, children: [{ tag: 'h2', children: heading }] });
  const sources = ['sources', 'references'].includes(unnumbered(textOf(heading)).trim().replace(/:$/, '').toLowerCase());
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
    const linkOnly = first !== undefined && own.every((child) => child === first || (typeof child === 'string' && unnumbered(child).trim() === ''));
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

/**
 * The Markdown as a tree: a lead section before the first card, then one card per h1, h2 or bold-only paragraph. With the
 * `sources` and `marks` of the answer their numbers stand in it.
 */
export const cards = (markdown, avatarSrc, cited = {}) => drawNumbered(markdown, cited, (text) => cardsOf(text, avatarSrc));

/** The tree of `cards` without numbers; with no `avatarSrc` the lead stands without the name over it, as in the chat. */
export function cardsOf(markdown, avatarSrc) {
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
  if (avatarSrc === undefined) return [{ tag: 'section', attrs: { class: 'rais' }, children: lead }, ...cards];
  const who = {
    tag: 'div',
    attrs: { class: 'who' },
    children: [{ tag: 'img', attrs: { class: 'av', src: avatarSrc, alt: '', width: '28', height: '28' } }, { tag: 'b', children: ['Rais'] }],
  };
  return [{ tag: 'section', attrs: { class: 'rais' }, children: [who, ...lead] }, ...cards];
}

// Mount

function checkAttribute(tag, name, value, srcs) {
  if (name.startsWith('on') || name === 'style' || !ATTRS.has(name)) throw new Error(`mount: attribute not allowed: ${name}`);
  if (typeof value !== 'string') throw new Error(`mount: attribute value must be text: ${name}`);
  if (name === 'href') {
    const sprite = tag === 'use' && ICON_HREF.test(value);
    const page = tag === 'a' && PAGE_HREF.test(value);
    if (!sprite && !page && webAddress(value) === null) throw new Error('mount: href must be a web address');
  }
  if (name === 'data-url' && webAddress(value) === null) throw new Error('mount: data-url must be a web address');
  if (name === 'src' && !srcs.includes(value)) throw new Error('mount: src not allowed');
  if (name === 'tabindex' && value !== '0') throw new Error('mount: tabindex must be 0');
  if (name === 'type' && value !== 'button') throw new Error('mount: type must be button');
  if (name === 'data-id' && !TOKEN.test(value)) throw new Error('mount: data-id must be a plain token');
  if (name === 'id' && !TOKEN.test(value)) throw new Error('mount: id must be a plain token');
  if (name === 'data-action' && !TOKEN.test(value)) throw new Error('mount: data-action must be a plain token');
}

/**
 * Builds the DOM for a tree with the document's own create calls; a tag or attribute outside the allowlist throws.
 * An img may load only one of `srcs`. A link to a site that is not known is mounted without its href (`linkAttributes`).
 */
export function mount(doc, node, srcs = []) {
  if (typeof node === 'string') return doc.createTextNode(node);
  const isSvg = SVG_TAGS.has(node.tag);
  if (!isSvg && !HTML_TAGS.has(node.tag)) throw new Error(`mount: tag not allowed: ${node.tag}`);
  const element = isSvg ? doc.createElementNS(SVG_NS, node.tag) : doc.createElement(node.tag);
  const { href, ...others } = node.attrs ?? {};
  const attrs = node.tag === 'a' && webAddress(href) !== null ? { ...others, ...linkAttributes(href) } : (node.attrs ?? {});
  for (const [name, value] of Object.entries(attrs)) {
    checkAttribute(node.tag, name, value, srcs);
    element.setAttribute(name, value);
  }
  for (const child of node.children ?? []) element.appendChild(mount(doc, child, srcs));
  return element;
}
