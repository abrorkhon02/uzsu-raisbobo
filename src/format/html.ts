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

function escapeAttribute(text: string): string {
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

/** The index of the `_` that closes an italic opened at `from`, or -1. */
function italicEnd(text: string, from: number): number {
  for (let j = from + 1; j < text.length; j += 1) {
    if (text[j] === '\n') return -1;
    if (text[j] !== '_') continue;
    const content = text.slice(from + 1, j);
    if (content.length === 0 || /^\s|\s$/.test(content)) continue;
    if (isWord(text[j + 1])) continue;
    return j;
  }
  return -1;
}

function inline(text: string, open: Open): string {
  let out = '';
  let i = 0;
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
      const end = italicEnd(text, i);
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
// A line that is one bold span and nothing else opens a section.
const BOLD_TITLE = /^\s*\*\*[^*\n]+\*\*:?\s*$/;
// A short label at the start of a list item: at most 4 words and 40 characters, ending in a colon.
const ITEM_LABEL = /^([^\s:*_`[\]<>][^:*_`[\]<>\n]{0,38}:)(?=\s|$)/;
const SUB_ITEM_INDENT = '\u00a0\u00a0\u00a0\u00a0';

/** Whether a list item's indentation puts it one level below its parent. */
function isSubIndent(indent: string): boolean {
  return indent.includes('\t') || indent.length >= 2;
}

function isSectionTitle(line: string): boolean {
  return HEADING.test(line) || BOLD_TITLE.test(line);
}

function itemText(text: string): string {
  const plain = { bold: false, italic: false, link: false, spoiler: false };
  const label = ITEM_LABEL.exec(text)?.[1];
  if (label === undefined || label.length > 40 || label.slice(0, -1).trim().split(/\s+/).length > 4 || /:\/\//.test(label)) {
    return inline(text, plain);
  }
  return `<b>${inline(label, { ...plain, bold: true })}</b>${inline(text.slice(label.length), plain)}`;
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
  const item = LIST_ITEM.exec(line);
  if (item) return `${afterItem && isSubIndent(item[1]!) ? `${SUB_ITEM_INDENT}◦` : '•'} ${itemText(item[2]!)}`;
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
      } else {
        fence.push(line);
      }
      continue;
    }
    if (isOpeningFence(line)) {
      fence = [];
      continue;
    }
    const converted = convertLine(line.trimEnd(), afterItem);
    if (converted === null) continue;
    if (converted !== '' && isSectionTitle(line) && lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
    lines.push(converted);
    afterItem = LIST_ITEM.test(line);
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
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (fence) {
      if (isClosingFence(line)) {
        fence = false;
        continue;
      }
      lines.push(line);
      continue;
    }
    if (isOpeningFence(line)) {
      fence = true;
      continue;
    }
    if (line.trim() === DETAILS_MARKER) continue;
    const item = LIST_ITEM.exec(line);
    const sub = afterItem && item !== null && isSubIndent(item[1]!);
    afterItem = item !== null;
    const text = (sub ? `${SUB_ITEM_INDENT}◦ ${item[2]!}` : (spoilerLine(line) ?? line))
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/\[([^\][\n]+)\]\((https?:\/\/[^\s()<>]+)\)/g, '$1 ($2)')
        .replace(/\*\*([^\n]+?)\*\*/g, '$1')
        .replace(/`([^`\n]+)`/g, '$1')
        .replace(/(^|[^\p{L}\p{N}])_([^_\n\s](?:[^_\n]*[^_\n\s])?)_(?![\p{L}\p{N}])/gu, '$1$2');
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
    .replace(/<a href="([^"]*)">(.*?)<\/a>/gs, (_whole, url: string, title: string) => `${title} (${url})`)
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}
