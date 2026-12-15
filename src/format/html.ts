/**
 * Converts the small Markdown subset the model is asked to write into
 * Telegram HTML. Everything is escaped first; only `<b>`, `<i>`, `<code>` and
 * `<a href>` (https and http links only) are ever produced, always balanced,
 * so model text can never inject another tag or attribute. Markers without a
 * partner stay literal text.
 */

/** Escapes text for Telegram HTML; quotes only matter inside an attribute. */
export function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttribute(text: string): string {
  return escapeText(text).replace(/"/g, '&quot;');
}

const LINK = /^\[([^\][\n]+)\]\((https?:\/\/[^\s()<>]+)\)/;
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

/**
 * The index of the `||` that closes a spoiler opened at `from`, or -1. Code
 * spans and links are skipped whole, so bars inside them never close it; the
 * content stays on one line and has no space at either end.
 */
function spoilerEnd(text: string, from: number): number {
  let j = from + 2;
  while (j < text.length) {
    const char = text[j]!;
    if (char === '\n') return -1;
    if (char === '`') {
      const close = text.indexOf('`', j + 1);
      if (close > j && !text.slice(j + 1, close).includes('\n')) {
        j = close + 1;
        continue;
      }
    } else if (char === '[') {
      const match = LINK.exec(text.slice(j));
      if (match) {
        j += match[0].length;
        continue;
      }
    } else if (char === '|' && text[j + 1] === '|') {
      const content = text.slice(from + 2, j);
      return content.length > 0 && !/^\s|\s$/.test(content) ? j : -1;
    }
    j += 1;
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
    } else if (char === '|' && text[i + 1] === '|' && !open.spoiler) {
      const end = spoilerEnd(text, i);
      if (end > 0) {
        out += `<tg-spoiler>${inline(text.slice(i + 2, end), { ...open, spoiler: true })}</tg-spoiler>`;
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
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^[\s|:-]+$/;
const LIST_ITEM = /^\s*(?:-|•)\s+(.*)$/;

/** A table row: bars that remain once the line's spoilers are taken out. */
function isTableRow(line: string): boolean {
  return TABLE_ROW.test(line) && TABLE_ROW.test(stripSpoilers(line));
}

/** The text with spoiler markers removed; bars in code spans, links and lone bars stay. */
function stripSpoilers(line: string): string {
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] === '[') {
      const match = LINK.exec(line.slice(i));
      if (match) {
        out += match[0];
        i += match[0].length;
        continue;
      }
    }
    if (line[i] === '`') {
      const close = line.indexOf('`', i + 1);
      if (close > i) {
        out += line.slice(i, close + 1);
        i = close + 1;
        continue;
      }
    }
    if (line[i] === '|' && line[i + 1] === '|') {
      const end = spoilerEnd(line, i);
      if (end > 0) {
        out += stripSpoilers(line.slice(i + 2, end));
        i = end + 2;
        continue;
      }
    }
    out += line[i];
    i += 1;
  }
  return out;
}

function convertLine(line: string): string | null {
  const heading = HEADING.exec(line);
  if (heading) {
    const title = heading[1]!.replace(/\*\*/g, '').trim();
    return title.length === 0 ? '' : `<b>${inline(title, { bold: true, italic: false, link: false, spoiler: false })}</b>`;
  }
  if (isTableRow(line)) {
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
  if (item) return `• ${inline(item[1]!, { bold: false, italic: false, link: false, spoiler: false })}`;
  return inline(line, { bold: false, italic: false, link: false, spoiler: false });
}

/** Telegram HTML for a piece of model Markdown. */
export function toTelegramHtml(markdown: string): string {
  const lines: string[] = [];
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const converted = convertLine(line.trimEnd());
    if (converted !== null) lines.push(converted);
  }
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
  return markdown
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => line.trim() !== DETAILS_MARKER)
    .map((line) =>
      stripSpoilers(line)
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/\[([^\][\n]+)\]\((https?:\/\/[^\s()<>]+)\)/g, '$1 ($2)')
        .replace(/\*\*([^\n]+?)\*\*/g, '$1')
        .replace(/`([^`\n]+)`/g, '$1')
        .replace(/(^|[^\p{L}\p{N}])_([^_\n\s](?:[^_\n]*[^_\n\s])?)_(?![\p{L}\p{N}])/gu, '$1$2'),
    )
    .join('\n')
    .trim();
}

/** The line that ends the summary of an answer. */
export const DETAILS_MARKER = '---details---';

/** Visible text of a piece of our own HTML, links kept as "title (url)"; for the plain fallback. */
export function htmlToPlain(html: string): string {
  return html
    .replace(/<blockquote(?: expandable)?>(.*?)<\/blockquote>/gs, (_whole, quoted: string) => quoted.split('\n').map((line) => `> ${line}`).join('\n'))
    .replace(/<a href="([^"]*)">(.*?)<\/a>/gs, (_whole, url: string, title: string) => `${title} (${url})`)
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}
