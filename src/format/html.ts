/**
 * Converts the small Markdown subset the model is asked to write into
 * Telegram HTML. Everything is escaped first; only `<b>`, `<i>`, `<code>`,
 * `<pre>` and `<a href>` (https and http links only) are ever produced, always
 * balanced, so model text can never inject another tag or attribute. Markers
 * without a partner stay literal text.
 */

/** Escapes text for Telegram HTML; quotes only matter inside an attribute. */
export function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttribute(text: string): string {
  return escapeText(text).replace(/"/g, '&quot;');
}

const LINK = /^\[([^\][\n]+)\]\((https?:\/\/[^\s()<>]+|tg:\/\/user\?id=\d{1,15})\)/;
const WORD = /[\p{L}\p{N}]/u;

interface Open {
  bold: boolean;
  italic: boolean;
  link: boolean;
  spoiler: boolean;
}

function isWord(char: string | undefined): boolean {
  return char !== undefined && WORD.test(char);
}

/**
 * For each index, the first `_` at or after it that can close an italic on the
 * same line, or -1. Made in one pass, so a text full of `_` that close nothing
 * is not searched again from every one of them.
 */
function italicClosers(text: string): Int32Array {
  const next = new Int32Array(text.length + 1).fill(-1);
  for (let j = text.length - 1; j >= 0; j -= 1) {
    if (text[j] === '\n') continue;
    const closes = text[j] === '_' && !/\s/.test(text[j - 1] ?? '') && !isWord(text[j + 1]);
    next[j] = closes ? j : next[j + 1]!;
  }
  return next;
}

/** The index of the `_` that closes an italic opened at `from`, or -1. Its content is not empty and has no space at either end. */
function italicEnd(text: string, from: number, closers: Int32Array): number {
  return /\s/.test(text[from + 1] ?? '') ? -1 : (closers[from + 2] ?? -1);
}

function inline(text: string, open: Open): string {
  let out = '';
  let i = 0;
  let closers: Int32Array | undefined;
  while (i < text.length) {
    const char = text[i]!;
    if (char === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1 && !text.slice(i + 1, end).includes('\n')) {
        // Telegram refuses code inside bold, italic and links: the text stays, the backticks go.
        const code = escapeText(text.slice(i + 1, end));
        out += open.bold || open.italic || open.link || open.spoiler ? code : `<code>${code}</code>`;
        i = end + 1;
        continue;
      }
    } else if (char === '[' && !open.link) {
      const match = LINK.exec(text.slice(i));
      if (match) {
        out += `<a href="${escapeAttribute(match[2]!)}">${inline(match[1]!, { ...open, link: true })}</a>`;
        i += match[0].length;
        continue;
      }
    } else if (char === '*' && text[i + 1] === '*' && !open.bold) {
      const end = text.indexOf('**', i + 2);
      const content = end > i + 2 ? text.slice(i + 2, end) : '';
      if (content.length > 0 && !content.includes('\n') && !/^\s|\s$/.test(content)) {
        out += `<b>${inline(content, { ...open, bold: true })}</b>`;
        i = end + 2;
        continue;
      }
    } else if (char === '_' && !open.italic && !isWord(text[i - 1])) {
      const end = italicEnd(text, i, (closers ??= italicClosers(text)));
      if (end > 0) {
        out += `<i>${inline(text.slice(i + 1, end), { ...open, italic: true })}</i>`;
        i = end + 1;
        continue;
      }
    }
    out += escapeText(char);
    i += 1;
  }
  return out;
}

const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/;
// A table row starts with exactly one bar and ends with one; a line that starts
// with two bars is never a table, so spoilers and tables cannot be confused.
const TABLE_ROW = /^\s*\|(?!\|).*\|\s*$/;
const TABLE_RULE = /^[\s|:-]+$/;
const LIST_ITEM = /^(\s*)(?:-|•)\s+(.*)$/;
// A converted line that is one bold span and nothing else (optionally a colon after it) opens a section.
const TITLE_HTML = /^<b>(.+)<\/b>:?$/;
// A short label at the start of a list item: at most 4 words and 40 characters, ending in a colon.
const ITEM_LABEL = /^([^\s:*_`[\]<>][^:*_`[\]<>\n]{0,38}:)(?=\s|$)/;
const SUB_ITEM_INDENT = '\u00a0\u00a0\u00a0\u00a0';
// A label that is a URL scheme ("https:") is a link start, never a label.
const SCHEME_LABEL = /^(?:https?|ftp|tg|mailto|file|javascript|data):$/i;

/** Whether a list item's indentation puts it one level below its parent. */
function isSubIndent(indent: string): boolean {
  return indent.includes('\t') || indent.length >= 2;
}

/** A converted line that is exactly one non-empty bold span. */
function isTitleHtml(converted: string): boolean {
  const content = TITLE_HTML.exec(converted)?.[1];
  return content !== undefined && !content.includes('<b>') && !content.includes('</b>') && content.replace(/<[^>]*>/g, '').trim().length > 0;
}

type LineKind = { kind: 'marker' } | { kind: 'item'; indent: string; body: string } | { kind: 'text' };

/** One decision per line, shared by the HTML and the plain converter: the details marker, a list item (from the trimmed line), or text. */
function classifyLine(line: string): LineKind {
  const trimmed = line.trimEnd();
  if (trimmed.trim() === DETAILS_MARKER) return { kind: 'marker' };
  const item = LIST_ITEM.exec(trimmed);
  return item ? { kind: 'item', indent: item[1]!, body: item[2]! } : { kind: 'text' };
}

/** Whether an item is a sub-item: indented, and directly after an emitted list item. */
function isSubItem(item: { indent: string }, afterItem: boolean): boolean {
  return afterItem && isSubIndent(item.indent);
}

// The label rule accepts clauses such as "If you come:" as labels; that false positive is cheaper than a stricter grammar.
function itemText(text: string): string {
  const plain = { bold: false, italic: false, link: false, spoiler: false };
  const label = ITEM_LABEL.exec(text)?.[1];
  if (label === undefined || !isLabel(label)) return inline(text, plain);
  return `<b>${inline(label, { ...plain, bold: true })}</b>${inline(text.slice(label.length), plain)}`;
}

function isLabel(label: string): boolean {
  const name = label.slice(0, -1);
  if (name.trim().split(/\s+/).length > 4 || SCHEME_LABEL.test(label) || /[./@]/.test(name) || /^[-•]/.test(name)) return false;
  return (name.match(/\(/g)?.length ?? 0) <= (name.match(/\)/g)?.length ?? 0);
}

// A fenced code block opens on a line holding three backticks, optionally
// followed by a language word, and closes on the next line holding exactly
// three backticks. Both lines may be indented by up to three spaces. Inside,
// nothing is converted: spaces, indentation, pipes and markers stay as
// written, only HTML-escaped.
const FENCE_OPEN = /^```(?:[ \t]*[A-Za-z0-9_+#.-]+)?$/;
const FENCE_CLOSE = '```';

/** The trimmed line when its indentation is at most three spaces, else null. */
function fenceLine(line: string): string | null {
  return line.length - line.trimStart().length <= 3 ? line.trim() : null;
}

export function isOpeningFence(line: string): boolean {
  const trimmed = fenceLine(line);
  return trimmed !== null && FENCE_OPEN.test(trimmed);
}

/** Whether a Markdown text holds a fenced code block. */
export const hasCodeBlock = (markdown: string): boolean => markdown.split(/\r\n?|\n/).some(isOpeningFence);

export function isClosingFence(line: string): boolean {
  return fenceLine(line) === FENCE_CLOSE;
}

function preBlock(lines: readonly string[]): string {
  return `<pre>${lines.map(escapeText).join('\n')}</pre>`;
}

/** Whether a fenced block opened in `text` is still open at its end. */
export function hasOpenFence(text: string): boolean {
  let open = false;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (open) {
      if (isClosingFence(line)) open = false;
    } else if (isOpeningFence(line)) open = true;
  }
  return open;
}

// A spoiler is a whole line wrapped in two bars, nothing else on the line:
// `||(am I?)||`. Its text neither starts nor ends with a bar, nor holds two in
// a row. Bars anywhere else stay literal text.
const SPOILER_LINE = /^\s*\|\|(?!\|)(.+?)(?<!\|)\|\|\s*$/;

/** The hidden text of a whole-line spoiler, or null when the line is not one. */
function spoilerLine(line: string): string | null {
  const content = SPOILER_LINE.exec(line)?.[1];
  if (content === undefined || content.includes('||') || /^\s|\s$/.test(content)) return null;
  return content;
}

function convertLine(line: string, afterItem: boolean): string | null {
  const hidden = spoilerLine(line);
  if (hidden !== null) return `<tg-spoiler>${inline(hidden, { bold: false, italic: false, link: false, spoiler: true })}</tg-spoiler>`;
  const heading = HEADING.exec(line);
  if (heading) {
    const title = heading[1]!.replace(/\*\*/g, '').trim();
    return title.length === 0 ? '' : `<b>${inline(title, { bold: true, italic: false, link: false, spoiler: false })}</b>`;
  }
  if (TABLE_ROW.test(line)) {
    if (TABLE_RULE.test(line)) return null;
    const cells = line
      .trim()
      .slice(1, -1)
      .split('|')
      .map((cell) => cell.trim())
      .filter((cell) => cell.length > 0);
    return cells.length === 0 ? null : `• ${inline(cells.join(' · '), { bold: false, italic: false, link: false, spoiler: false })}`;
  }
  const item = classifyLine(line);
  if (item.kind === 'item') return `${isSubItem(item, afterItem) ? `${SUB_ITEM_INDENT}◦` : '•'} ${itemText(item.body)}`;
  return inline(line, { bold: false, italic: false, link: false, spoiler: false });
}

/** Telegram HTML for a piece of model Markdown. */
export function toTelegramHtml(markdown: string): string {
  const lines: string[] = [];
  let fence: string[] | null = null;
  let afterItem = false;
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (fence !== null) {
      if (isClosingFence(line)) {
        lines.push(preBlock(fence));
        fence = null;
        afterItem = false;
      } else {
        fence.push(line);
      }
      continue;
    }
    if (isOpeningFence(line)) {
      fence = [];
      afterItem = false;
      continue;
    }
    const trimmed = line.trimEnd();
    const converted = convertLine(trimmed, afterItem);
    const kind = classifyLine(trimmed).kind;
    afterItem = converted !== null && kind === 'item';
    if (converted === null) continue;
    if (isTitleHtml(converted) && lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
    lines.push(converted);
  }
  // An unclosed fence closes at the end of the text.
  if (fence !== null) lines.push(preBlock(fence));
  const html = lines.join('\n').trim();
  // Input with text that renders to nothing visible (a lone table rule) is shown as written, never dropped.
  if (markdown.trim().length > 0 && html.replace(/<[^>]*>/g, '').trim().length === 0) return escapeText(markdown.trim());
  return html;
}

/**
 * Telegram HTML folded into an expandable quote. Telegram does not nest
 * quotes, so a quote already inside the text is flattened.
 */
export function expandableQuote(html: string): string {
  return `<blockquote expandable>${html.replace(/<\/?blockquote(?: [^>]*)?>/g, '')}</blockquote>`;
}

/** The same text without markers, for a message Telegram refused as HTML. */
export function toPlainText(markdown: string): string {
  const lines: string[] = [];
  let fence = false;
  let afterItem = false;
  // The details marker already separates its two sides, so a title right after it needs no blank line of its own.
  let afterMarker = false;
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (fence) {
      if (isClosingFence(line)) {
        fence = false;
        afterItem = false;
        continue;
      }
      lines.push(line);
      continue;
    }
    if (isOpeningFence(line)) {
      fence = true;
      afterItem = false;
      continue;
    }
    const trimmed = line.trimEnd();
    const classified = classifyLine(trimmed);
    if (classified.kind === 'marker') {
      afterItem = false;
      afterMarker = true;
      continue;
    }
    const sub = classified.kind === 'item' && isSubItem(classified, afterItem);
    afterItem = classified.kind === 'item';
    const text = (sub ? `${SUB_ITEM_INDENT}◦ ${classified.body.trim()}` : (spoilerLine(line) ?? line))
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/\[([^\][\n]+)\]\((https?:\/\/[^\s()<>]+)\)/g, '$1 ($2)')
        .replace(/\*\*([^\n]+?)\*\*/g, '$1')
        .replace(/`([^`\n]+)`/g, '$1')
        .replace(/(^|[^\p{L}\p{N}])_([^_\n\s](?:[^_\n]*[^_\n\s])?)_(?![\p{L}\p{N}])/gu, '$1$2');
    const converted = convertLine(trimmed, false);
    if (!afterMarker && converted !== null && isTitleHtml(converted) && lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
    afterMarker = false;
    lines.push(text);
  }
  return lines.join('\n').trim();
}

/** The line that ends the summary of an answer. */
export const DETAILS_MARKER = '---details---';

/** Visible text of a piece of our own HTML, links kept as "title (url)"; for the plain fallback. */
export function htmlToPlain(html: string): string {
  return html
    // A pre keeps its line breaks, indentation and spaces; only its tags come off with the rest.
    .replace(/<pre>(.*?)<\/pre>/gs, (_whole, pre: string) => pre)
    .replace(/<blockquote(?: expandable)?>(.*?)<\/blockquote>/gs, (_whole, quoted: string) => quoted.split('\n').map((line) => `> ${line}`).join('\n'))
    // An address stands once: after the label it follows already, or alone where it is its own label.
    .replace(/<a href="([^"]*)">([^<]*)<\/a> \(<a href="\1">\1<\/a>\)/g, '$2 ($1)')
    .replace(/<a href="([^"]*)">\1<\/a>/g, '$1')
    .replace(/<a href="([^"]*)">(.*?)<\/a>/gs, (_whole, url: string, title: string) => `${title} (${url})`)
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}
