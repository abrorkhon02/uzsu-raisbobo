import { TELEGRAM_MAX_TEXT } from '../text';

// Splits Telegram HTML (as toTelegramHtml writes it) into parts of at most
// `limit` visible characters. A cut prefers a paragraph break, then a line
// break, then a space, in the second half of a part; it is never inside a tag
// or an entity, and a label stays in one part with the address written out after
// it, unless the two are longer than a part. Tags open at a cut are closed at the end of the part and
// reopened at the start of the next one.

const TOKEN = /<\/?[a-z][a-z-]*(?: [^>]*)?>|&(?:amp|lt|gt|quot);|[\s\S]/gu;
const OPENING = /^<([a-z][a-z-]*)(?: [^>]*)?>$/;

interface Cut {
  /** Index of the first token of the break, which is dropped. */
  index: number;
  stack: string[];
}

function weight(token: string): number {
  return token.startsWith('<') && token.length > 1 ? 0 : token.startsWith('&') && token.length > 1 ? 1 : token.length;
}

function closing(opening: string): string {
  return `</${OPENING.exec(opening)![1]!}>`;
}

const ANCHOR = /^<a /;

/** Where the link that opens at `at` ends: after its label, or after the address written out behind it, `label (address)`. */
function linkEnd(tokens: readonly string[], at: number): { end: number; addressed: boolean } {
  const label = tokens.indexOf('</a>', at) + 1;
  if (label === 0) return { end: tokens.length, addressed: false };
  if (tokens[label] !== ' ' || tokens[label + 1] !== '(' || tokens[label + 2] !== tokens[at]) return { end: label, addressed: false };
  const address = tokens.indexOf('</a>', label + 2) + 1;
  return address > 0 && tokens[address] === ')' ? { end: address + 1, addressed: true } : { end: label, addressed: false };
}

export function splitHtml(html: string, limit = TELEGRAM_MAX_TEXT): string[] {
  const tokens = html.match(TOKEN) ?? [];
  const parts: string[] = [];
  let start = 0;
  let stack: string[] = [];
  const emit = (end: number, openAtEnd: string[]): void => {
    const body = tokens.slice(start, end).join('').trimEnd();
    if (body.trim().length > 0 && /[^\s]/.test(body.replace(/<[^>]*>/g, ''))) {
      parts.push(`${stack.join('')}${body}${[...openAtEnd].reverse().map(closing).join('')}`);
    }
  };

  // Whitespace at the start of a part goes (ASCII only: a no-break space is an indent we wrote), except inside a pre, which keeps its indentation.
  const skipBreak = (afterCut: boolean): void => {
    while (start < tokens.length && /^[ \t\n\r]$/.test(tokens[start]!)) {
      if (stack.at(-1) === '<pre>') {
        // Inside a pre only newlines that made the cut go (both of a blank-line break); spaces and indentation stay.
        if (afterCut && tokens[start] === '\n') {
          start += 1;
          continue;
        }
        return;
      }
      start += 1;
    }
  };

  while (start < tokens.length) {
    skipBreak(false);
    const partStack = [...stack];
    let visible = 0;
    const current = [...stack];
    const cuts: { paragraph?: Cut; line?: Cut; space?: Cut; link?: Cut | undefined } = {};
    // Where the last link that fits in a part ends, and up to where no cut is taken: inside a label with its address.
    let linkStop = start;
    let whole = start;
    let end = start;
    let done = true;
    for (; end < tokens.length; end += 1) {
      const token = tokens[end]!;
      const width = weight(token);
      // A tag that opens exactly at the limit would be left open at the cut: it goes to the next part instead.
      const opens = token.startsWith('<') && token.length > 1 && !token.startsWith('</');
      if (visible + width > limit || (opens && visible >= limit)) {
        done = false;
        break;
      }
      if (ANCHOR.test(token) && end >= whole) {
        const link = linkEnd(tokens, end);
        if (tokens.slice(end, link.end).reduce((sum, part) => sum + weight(part), 0) <= limit) {
          // The bracket before a link goes with it, unless it is all that stands before.
          const bracket = tokens[end - 1] === '(' ? 1 : 0;
          cuts.link = visible > bracket ? { index: end - bracket, stack: [...current] } : undefined;
          linkStop = link.end;
          if (link.addressed) whole = link.end;
        }
      }
      if (end < whole) {
        // Inside a label with its address.
      } else if (token === '\n') {
        const snapshot = { index: end, stack: [...current] };
        if (visible >= limit / 2) cuts.line = snapshot;
        if (tokens[end + 1] === '\n' && visible >= limit / 2) cuts.paragraph = snapshot;
      } else if (token === ' ' && visible >= limit / 2) {
        cuts.space = { index: end, stack: [...current] };
      }
      visible += width;
      if (token.startsWith('<') && token.length > 1) {
        if (token.startsWith('</')) current.pop();
        else current.push(token);
      }
    }
    if (done) {
      stack = partStack;
      emit(tokens.length, current);
      break;
    }
    const cut = cuts.paragraph ?? cuts.line ?? cuts.space ?? (end < linkStop ? cuts.link : undefined) ?? { index: Math.max(end, start + 1), stack: [...current] };
    stack = partStack;
    emit(cut.index, cut.stack);
    start = cut.index;
    stack = cut.stack;
    // Tags that close right at the cut need not be reopened.
    for (;;) {
      skipBreak(true);
      const next = tokens[start];
      if (next !== undefined && next.startsWith('</') && stack.length > 0 && closing(stack[stack.length - 1]!) === next) {
        stack.pop();
        start += 1;
      } else break;
    }
  }
  return parts;
}
