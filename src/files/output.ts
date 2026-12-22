import { MAX_TEXT_CHARS, Refusal } from './types';

// Where the text of a file is collected, line by line, up to the limit.

/**
 * Everything that ends a line besides LF: CR, VT, FF, NEL and the two Unicode separators. LF is left out: replacing each of
 * the millions in a large file by itself fills the worker's heap.
 */
const LINE_ENDS = /\r\n?|[\v\f\u0085\u2028\u2029]/g;
/** Control and format characters, bidi overrides and zero-width ones included, except tab and line feed. */
const INVISIBLE = /(?![\t\n])[\p{Cc}\p{Cf}]/gu;
/** PEM and PGP keys, and the first line of a PuTTY key. */
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|PuTTY-User-Key-File-/;

/** Text on one line, for a cell or a name: nothing in it can start a line of its own. */
export function oneLine(text: string): string {
  return text.replace(LINE_ENDS, '\n').replace(/\n+/g, ' ');
}

/** Refuses text that holds a private key. */
export function refusePrivateKey(text: string): void {
  if (PRIVATE_KEY.test(text)) throw new Refusal('secret');
}

/** Adds to a text until it is longer than anything that is shown: the rest would only fill the memory. */
export function append(text: string, more: string): string {
  return text.length > MAX_TEXT_CHARS ? text : text + more;
}

export class TextOutput {
  private readonly lines: string[] = [];
  private length = 0;
  /** Something did not fit. Nothing is added after that. */
  truncated = false;

  /** Adds a line; text with line breaks counts as several. */
  add(text: string): void {
    refusePrivateKey(text);
    if (this.truncated) return;
    const clean = text.replace(LINE_ENDS, '\n').replace(INVISIBLE, '');
    let from = 0;
    while (!this.truncated) {
      const end = clean.indexOf('\n', from);
      this.push(clean.slice(from, end === -1 ? undefined : end));
      if (end === -1) return;
      from = end + 1;
    }
  }

  private push(line: string): void {
    const separator = this.lines.length === 0 ? 0 : 1;
    if (this.length + separator + line.length <= MAX_TEXT_CHARS) {
      this.lines.push(line);
      this.length += separator + line.length;
      return;
    }
    this.truncated = true;
    // One line longer than the whole limit has no line end to cut at.
    if (!this.lines.some((earlier) => earlier !== '')) this.lines.push(cutLine(line, Math.max(0, MAX_TEXT_CHARS - this.length - separator)));
  }

  /** Adds everything another output holds, its cut included. */
  addAll(other: TextOutput): void {
    for (const line of other.lines) if (!this.truncated) this.push(line);
    if (other.truncated) this.truncated = true;
  }

  /** Half a surrogate pair in a file becomes U+FFFD: the model API refuses a request with one. */
  text(): string {
    return this.lines.join('\n').trimEnd().toWellFormed();
  }
}

/** The start of a line, never ending in half a surrogate pair. */
function cutLine(line: string, max: number): string {
  const last = line.charCodeAt(max - 1);
  return line.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * Puts paragraphs, table rows and notes of a document into lines. Paragraphs can sit inside a table cell or a note,
 * and tables inside a cell, so what is open is kept on stacks.
 */
export class Flow {
  /** Whether any text came out, headings the reader adds itself not counted. */
  hasText = false;
  private readonly paragraphs: string[] = [];
  private readonly boxes: string[][] = [];
  private readonly rows: string[][] = [];
  private notes: string[] = [];
  private noteCount = 0;

  constructor(private readonly out: TextOutput) {}

  openParagraph(): void {
    this.paragraphs.push('');
  }

  /** Text for the open paragraph; outside of one it is dropped. */
  add(text: string): void {
    const last = this.paragraphs.length - 1;
    if (last >= 0) this.paragraphs[last] = append(this.paragraphs[last]!, text);
  }

  closeParagraph(prefix = ''): void {
    const text = (this.paragraphs.pop() ?? '').trim();
    if (text !== '') this.emit(text, prefix);
  }

  /** Opens a table cell, a note or a sheet cell: what closes inside it is collected instead of written out. */
  openBox(): void {
    this.boxes.push([]);
  }

  /** The text collected since `openBox`, on one line. */
  closeBox(): string {
    return oneLine((this.boxes.pop() ?? []).join(' '));
  }

  openRow(): void {
    this.rows.push([]);
  }

  closeCell(): void {
    this.rows.at(-1)?.push(this.closeBox());
  }

  closeRow(): void {
    const cells = this.rows.pop() ?? [];
    if (cells.some((cell) => cell !== '')) this.emit(cells.join(' | '), '');
  }

  /** A footnote: a mark at this place and its text right after the paragraph or row that holds the mark. */
  note(text: string): void {
    this.noteCount += 1;
    this.add(`[^${this.noteCount}]`);
    this.notes.push(`[^${this.noteCount}]: ${text}`);
  }

  /** What the speaker of a slide has noted for it, as one line. */
  speakerNotes(text: string): void {
    if (text !== '') this.emit(text, 'Notes: ');
  }

  private emit(text: string, prefix: string): void {
    const box = this.boxes.at(-1);
    if (box !== undefined) {
      box.push(text);
      return;
    }
    this.hasText = true;
    this.out.add(prefix + text);
    const notes = this.notes;
    this.notes = [];
    for (const note of notes) this.out.add(note);
  }
}

/** The line above the text of a slide. */
export function slideHeading(number: number, hidden: boolean): string {
  return `## Slide ${number}${hidden ? ' (hidden)' : ''}`;
}
