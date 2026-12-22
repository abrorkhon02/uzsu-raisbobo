// How the Mini App pages read links in Markdown, for the link rule that runs before the text reaches them.
// The page's own reader is site/chat/assets/markdown.js (`readCode`, `labelEnd`, `bareEnd`); the two must stay the
// same, so a change here is made there too. tests/unit/markdownLinks.test.ts compares them on generated text.

/** No code span, label or address longer than this is read. */
export const SCAN_WINDOW = 2000;
const ESCAPABLE = '\\`*_[]()#+-.!|{}>~';
/** What a bare address never holds. */
const BARE_STOP = /[\s<>"`\\|[\]«»“”„…]/;
/** Punctuation after a bare address that is not part of it. */
const BARE_TAIL = /[.,;:!?'*_]/;
const FENCE_OPEN = /^\s*```/;
const FENCE_CLOSE = /^\s*```\s*$/;

/** Whether a backslash escape starts at `at`. */
export function escapeAt(src: string, at: number): boolean {
  return src[at] === '\\' && at + 1 < src.length && ESCAPABLE.includes(src[at + 1]!);
}

/** The end of the code span that opens at the backtick `at`, or null. */
export function readCode(src: string, at: number): number | null {
  const inner = src.slice(at + 1, at + SCAN_WINDOW);
  const length = inner.indexOf('`');
  return length > 0 && !/[\n\r]/.test(inner.slice(0, length)) ? at + length + 2 : null;
}

/** The index of the bracket that closes the label opened at `at`, or null: brackets nest, escapes and code spans are skipped. */
export function labelEnd(src: string, at: number): number | null {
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
export function bareEnd(src: string, at: number): number | null {
  let end = at;
  let open = 0;
  let closed = 0;
  while (end < src.length && !BARE_STOP.test(src[end]!)) {
    if (src[end] === '(') open += 1;
    else if (src[end] === ')') closed += 1;
    end += 1;
    if (end - at >= SCAN_WINDOW) return null;
  }
  for (;;) {
    if (src[end - 1] === ')' && open < closed) closed -= 1;
    else if (!BARE_TAIL.test(src[end - 1]!)) return end;
    end -= 1;
  }
}

export interface MarkdownLink {
  label: string;
  target: string;
  end: number;
}

const TITLE = /\s+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\))/y;
const SPACE = /\s*/y;

function skip(pattern: RegExp, src: string, at: number): number {
  pattern.lastIndex = at;
  return at + (pattern.exec(src)?.[0].length ?? 0);
}

/**
 * The link that opens at the bracket `at`, or null. Wider than the page on purpose: a model may write the target in
 * angle brackets, with spaces around it or a title after it, and the rule writes every link it keeps in the one form
 * the page reads, `[label](target)`.
 */
export function readMarkdownLink(src: string, at: number): MarkdownLink | null {
  const close = labelEnd(src, at);
  if (close === null || src[close + 1] !== '(') return null;
  const from = skip(SPACE, src, close + 2);
  let to = from;
  let target: string;
  if (src[from] === '<') {
    to = src.indexOf('>', from);
    if (to < 0 || /[<\n]/.test(src.slice(from + 1, to))) return null;
    target = src.slice(from + 1, to);
    to += 1;
  } else {
    let depth = 0;
    for (; to < src.length && !/\s/.test(src[to]!); to += 1) {
      if (src[to] === '(') depth += 1;
      else if (src[to] === ')') {
        if (depth === 0) break;
        depth -= 1;
      }
    }
    if (depth > 0) return null;
    target = src.slice(from, to);
  }
  const end = skip(SPACE, src, skip(TITLE, src, to));
  return src[end] === ')' ? { label: src.slice(at + 1, close), target, end: end + 1 } : null;
}

/** The text cut into runs of whole lines, fenced code blocks (their fence lines included) apart from the rest. An unclosed fence runs to the end. */
export function fencedRuns(text: string): { code: boolean; text: string }[] {
  const runs: { code: boolean; lines: string[] }[] = [];
  let inside = false;
  for (const line of text.split('\n')) {
    const opens = !inside && FENCE_OPEN.test(line);
    const last = runs.at(-1);
    if (opens || last === undefined || last.code !== inside) runs.push({ code: inside || opens, lines: [line] });
    else last.lines.push(line);
    if (opens) inside = true;
    else if (inside && FENCE_CLOSE.test(line)) inside = false;
  }
  return runs.map((run) => ({ code: run.code, text: run.lines.join('\n') }));
}
