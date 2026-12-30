// Whether a stored answer holds the words a person quotes from the page that shows it. The pages draw the Markdown with
// their own reader (`site/chat/assets/markdown.js`), so the two are compared as that reader shows them: without markup,
// list markers, link addresses and the spaces between blocks.

const FENCE_OPEN = /^\s*```/;
const FENCE_CLOSE = /^\s*```\s*$/;
const QUOTE_MARK = /^ {0,3}> ?/;
/** How deep a quote in a quote is read, as the pages do. */
const MAX_QUOTE_DEPTH = 6;
const HEADING = /^#{1,6}\s+(.+?)(?:\s+#+)?\s*$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const ITEM_MARKER = /^\s*(?:[-*+]|\d{1,9}[.)])\s+/;
/** A paragraph of bold text alone is a title, which loses its closing colon. */
const BOLD_TITLE = /^\s*\*\*([^*\n]+?)\s*:?\*\*\s*:?\s*$/;
/** Code, an escaped mark, a link by its label and address, and bold or italic text. */
const INLINE =
  /`([^`\n]+)`|\\([\\`*_[\]()#+\-.!|{}>~])|\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\((https?:(?:[^\s()]|\([^\s()]*\))*)\)|\*\*(?![\s*])(.+?)(?<!\s)\*\*(?!\*)|\*(?![\s*])(.+?)(?<![\s*])\*(?!\*)/g;

/** White space within a line; the two separators a dot does not match either stay as they are. */
const SPACES = /[^\S\r\n\u2028\u2029]+/g;

/**
 * A run of spaces as the reading below takes it: one space. Before a quote sign the number decides whether it is one, so
 * up to five stay, and a run with a tab stays one, as the pages read a tab as four spaces.
 */
const shortened = (run: string, at: number, text: string): string => (text[at + run.length] !== '>' ? ' ' : /^ *$/.test(run) ? run.slice(0, 5) : '\t');

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === '';
const isItem = (line: string): boolean => ITEM_MARKER.test(line) && !RULE.test(line);
const withoutMarker = (line: string): string => (isItem(line) ? line.replace(ITEM_MARKER, '') : line);
const startsTable = (line: string, next: string | undefined): boolean => line.includes('|') && next !== undefined && next.includes('|') && TABLE_RULE.test(next);

/** The text of a line without its inline markup. */
function shown(line: string): string {
  return line.replace(INLINE, (_whole, code?: string, escaped?: string, label?: string, address?: string, strong?: string, italic?: string) => {
    if (code !== undefined) return code;
    if (escaped !== undefined) return escaped;
    return label === undefined ? shown(strong ?? italic ?? '') : shown(label) || (address ?? '');
  });
}

/** The cells of a table row, apart from each other; an escaped bar is text. */
const cellsOf = (row: string): string => row.replace(/\\?\|/g, (bar) => (bar === '|' ? ' ' : bar));

/**
 * Text without white space and marks. Between two digits they stand for something: a space stays one, so "10 30" is not
 * "1030", and a mark that is shown there, as in "1_000", stays as it is.
 */
function bare(text: string): string {
  const isDigit = (char: string | undefined): boolean => char !== undefined && /\d/.test(char);
  return text.replace(/[\s\\`*_]+/g, (run, at: number) => (isDigit(text[at - 1]) && isDigit(text[at + run.length]) ? (/\s/.test(run) ? ' ' : run) : ''));
}

/** The text of an answer as the pages show it, a line for each of its lines. */
export function shownText(markdown: string, depth = 0): string {
  const lines = markdown.split(/\r\n?|\n/);
  const out: string[] = [];
  let within: 'code' | 'table' | 'list' | 'text' | undefined;
  /** The first line after the quote read last; its lines are not read again. */
  let past = 0;
  for (const [at, line] of lines.entries()) {
    if (at < past) continue;
    const next = lines[at + 1];
    if (within === 'code') {
      if (FENCE_CLOSE.test(line)) within = undefined;
      else out.push(line);
    } else if (isBlank(line)) within = undefined;
    else if (within === 'list' && (isItem(line) || (/^\s/.test(line) && !FENCE_OPEN.test(line)))) {
      // An indented line goes on with the item above it, whatever it looks like; any other line ends the list.
      out.push(shown(withoutMarker(line)));
    } else if (within === 'table' && line.includes('|')) {
      if (!startsTable(lines[at - 1] ?? '', line)) out.push(shown(cellsOf(line)));
    } else if (QUOTE_MARK.test(line) && depth < MAX_QUOTE_DEPTH) {
      past = at;
      while (QUOTE_MARK.test(lines[past] ?? '')) past += 1;
      within = undefined;
      out.push(shownText(lines.slice(at, past).map((quoted) => quoted.replace(QUOTE_MARK, '')).join('\n'), depth + 1));
    } else if (FENCE_OPEN.test(line)) within = 'code';
    else if (RULE.test(line)) within = undefined;
    else if (HEADING.test(line)) {
      within = undefined;
      out.push(shown(HEADING.exec(line)?.[1] ?? ''));
    } else if (startsTable(line, next)) {
      within = 'table';
      out.push(shown(cellsOf(line)));
    } else if (isItem(line)) {
      within = 'list';
      out.push(shown(withoutMarker(line)));
    } else {
      const alone = within !== 'text' && (isBlank(next) || startsBlock(next ?? '', lines[at + 2]));
      const title = alone ? BOLD_TITLE.exec(line)?.[1] : undefined;
      within = 'text';
      out.push(shown(title ?? line));
    }
  }
  return out.join('\n');
}

/** Whether a line reads as a title: a heading, or bold text alone. */
export const isTitleLine = (line: string): boolean => HEADING.test(line) || BOLD_TITLE.test(line);

/** How many titles a text has: headings, and paragraphs of bold text alone. */
export function titleCount(markdown: string): number {
  const lines = markdown.split(/\r\n?|\n/);
  return lines.filter((line, at) => HEADING.test(line) || (BOLD_TITLE.test(line) && isBlank(lines[at - 1]) && (isBlank(lines[at + 1]) || startsBlock(lines[at + 1] ?? '', lines[at + 2])))).length;
}

const startsBlock = (line: string, next: string | undefined): boolean => FENCE_OPEN.test(line) || QUOTE_MARK.test(line) || HEADING.test(line) || isItem(line) || RULE.test(line) || startsTable(line, next);

/** Whether a stored answer shows the quoted words, whatever its Markdown and line breaks. */
export function holdsQuote(markdown: string, quote: string): boolean {
  const words = bare(quote);
  // A long run of spaces shows as one, and several of the patterns above would go back and forth over it.
  return words !== '' && bare(shownText(markdown.replace(SPACES, shortened))).includes(words);
}

/** What the text of a Notion page writes for a box, a table line and a sub page, and the icons only the app draws. */
const PAGE_MARKS = /\[[ x]\]|\||Page: |\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\u200D|\uFE0F/gu;

/** Whether the text of a Notion page, which is no Markdown, holds the quoted words, whatever its line breaks. */
export function pageHoldsQuote(text: string, quote: string): boolean {
  const plain = (words: string): string => bare(words.replace(PAGE_MARKS, ' '));
  const words = plain(quote);
  // No column takes a zero character.
  return words !== '' && !quote.includes('\0') && plain(text).includes(words);
}
