import { oneLine, type TextOutput } from './output';
import { MAX_TEXT_CHARS } from './types';

// The visible text of an HTML page, in one pass over the source. Not a full HTML parser: it knows which elements start a
// new line and which are not shown.

const NEW_LINE = new Set(
  'address article aside blockquote body br caption center dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hr html legend li main nav ol option p pre section summary table tbody tfoot thead tr ul'.split(' '),
);
/** Elements whose source up to the end tag is no visible text and is not read as HTML. */
const NOT_SHOWN = new Set(['script', 'style', 'title', 'noscript', 'iframe', 'noembed', 'noframes', 'template']);
/** Elements that never have an end tag. */
const NO_END = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));

/** Names of U+00A0 to U+00FF in order. */
const LATIN =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml';
const ENTITIES = new Map<string, string>([
  ...LATIN.split(' ').map((name, index): [string, string] => [name, String.fromCharCode(0xa0 + index)]),
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"],
  ['ndash', '\u2013'], ['mdash', '\u2014'], ['lsquo', '\u2018'], ['rsquo', '\u2019'], ['sbquo', '\u201a'],
  ['ldquo', '\u201c'], ['rdquo', '\u201d'], ['bdquo', '\u201e'], ['bull', '\u2022'], ['hellip', '\u2026'],
  ['euro', '\u20ac'], ['trade', '\u2122'], ['lsaquo', '\u2039'], ['rsaquo', '\u203a'], ['rarr', '\u2192'],
]);

function decodeEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z][a-z0-9]{1,9}));/gi, (whole, hex?: string, decimal?: string, name?: string) => {
    if (name !== undefined) return ENTITIES.get(name) ?? whole;
    const code = hex !== undefined ? parseInt(hex, 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '\ufffd';
  });
}

/** Position of the ">" that ends the tag starting at `from`, over quoted attribute values; the end of the source without one. */
function tagEnd(html: string, from: number): number {
  let before = '';
  for (let i = from; i < html.length; i += 1) {
    const char = html[i]!;
    if (char === '>') return i;
    if ((char === '"' || char === "'") && before === '=') {
      const close = html.indexOf(char, i + 1);
      if (close === -1) return html.length;
      i = close;
    }
    if (char !== ' ' && char !== '\n' && char !== '\t' && char !== '\r') before = char;
  }
  return html.length;
}

/** Whether a start tag hides its element by the hidden attribute or an inline style. */
function hides(tag: string): boolean {
  if (/\sstyle\s*=\s*(?:"[^"]*|'[^']*)(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(tag)) return true;
  return /\shidden(?=[\s=>/]|$)/i.test(tag.replace(/"[^"]*"|'[^']*'/g, '""'));
}

/** Position after the end tag that belongs to a start tag ending at `from`, or -1 when it has none. */
function afterElement(html: string, name: string, from: number): number {
  const tags = new RegExp(`<(/?)${name}(?=[\\s>/])`, 'gi');
  tags.lastIndex = from;
  let depth = 1;
  for (let match = tags.exec(html); match !== null; match = tags.exec(html)) {
    depth += match[1] === '/' ? -1 : 1;
    if (depth === 0) return tagEnd(html, tags.lastIndex) + 1;
  }
  return -1;
}

export function readHtml(html: string, out: TextOutput): void {
  let line = '';
  let prefix = '';
  let inCell = false;
  let preformatted = false;
  const flush = (): void => {
    const text = line.replace(/[^\S\n]+/g, ' ').trim();
    if (/[^\s|]/.test(text)) out.add(prefix + text);
    line = '';
    prefix = '';
  };
  const text = (source: string): void => {
    // Line breaks count in preformatted text only, and never inside a table cell, however they are written.
    const shown = decodeEntities(source);
    line += preformatted && !inCell ? shown : oneLine(shown).replace(/\s+/g, ' ');
  };

  let at = 0;
  while (at < html.length && !out.truncated) {
    if (line.length > MAX_TEXT_CHARS) flush();
    const open = html.indexOf('<', at);
    if (open === -1) {
      text(html.slice(at));
      break;
    }
    text(html.slice(at, open));
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      at = end === -1 ? html.length : end + 3;
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9-]{0,30})(?=[\s>/]|$)/i.exec(html.slice(open, open + 40))?.[1]?.toLowerCase();
    if (name === undefined) {
      const isMarkup = html[open + 1] === '!' || html[open + 1] === '?' || html[open + 1] === '/';
      if (!isMarkup) line += '<';
      at = isMarkup ? tagEnd(html, open + 1) + 1 : open + 1;
      continue;
    }
    const isEnd = html[open + 1] === '/';
    const end = tagEnd(html, open + 1 + name.length);
    at = end + 1;
    if (!isEnd && NOT_SHOWN.has(name)) {
      const closing = new RegExp(`</${name}(?=[\\s>/])`, 'gi');
      closing.lastIndex = at;
      at = closing.exec(html) === null ? html.length : tagEnd(html, closing.lastIndex) + 1;
      continue;
    }
    if (!isEnd && !NO_END.has(name) && hides(html.slice(open, end))) {
      const after = afterElement(html, name, at);
      if (after !== -1) {
        at = after;
        continue;
      }
    }
    if (name === 'pre') preformatted = !isEnd;
    if (name === 'td' || name === 'th') {
      if (!isEnd && inCell) line += ' | ';
      if (!isEnd) inCell = true;
    } else if (NEW_LINE.has(name)) {
      if (name === 'tr' || name === 'table') inCell = false;
      // Blocks inside a table cell do not break the row.
      if (inCell) line += ' ';
      else flush();
      if (!isEnd && !inCell && /^h[1-6]$/.test(name)) prefix = `${'#'.repeat(Number(name[1]))} `;
      if (!isEnd && !inCell && name === 'li') prefix = '- ';
    }
  }
  flush();
}
