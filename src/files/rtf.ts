import { oneLine, type TextOutput } from './output';
import { MAX_TEXT_CHARS, Refusal } from './types';

// The text of an RTF file. Letters outside ASCII come as bytes in the code page of the current font or as \u numbers.

const MAX_GROUPS = 1_000;

/** Groups that hold no text of the document. Embedded objects are among them. */
const NO_TEXT = new Set(
  'fonttbl colortbl stylesheet info pict object header headerl headerr headerf footer footerl footerr footerf filetbl listtable listoverridetable revtbl rsidtbl generator xmlnstbl nonesttables fldinst'.split(' '),
);
const SYMBOLS: Readonly<Record<string, string>> = {
  par: '\n', line: '\n', sect: '\n', page: '\n', row: '\n', tab: '\t', cell: ' | ', nestcell: ' | ', nestrow: '\n',
  emdash: '\u2014', endash: '\u2013', bullet: '\u2022', lquote: '\u2018', rquote: '\u2019', ldblquote: '\u201c', rdblquote: '\u201d',
};
/** Encodings by the character set number of a font. Others use the code page of the document. */
const CHARSETS: Readonly<Record<number, string>> = {
  77: 'macintosh', 128: 'shift_jis', 129: 'euc-kr', 134: 'gbk', 136: 'big5', 161: 'windows-1253', 162: 'windows-1254',
  163: 'windows-1258', 177: 'windows-1255', 178: 'windows-1256', 186: 'windows-1257', 204: 'windows-1251', 238: 'windows-1250',
};

interface Group {
  /** Its text is left out. */
  silent: boolean;
  fontTable: boolean;
  deleted: boolean;
  font: number;
  /** Characters after each \u number that repeat it for older programs. */
  fallback: number;
}

export function isRtf(bytes: Uint8Array): boolean {
  return Buffer.from(bytes.subarray(0, 5)).toString('latin1') === '{\\rtf';
}

function codePage(number: number): string {
  if (number >= 1250 && number <= 1258) return `windows-${number}`;
  if (number === 866) return 'ibm866';
  if (number === 65001) return 'utf-8';
  return 'windows-1252';
}

export function readRtf(bytes: Uint8Array, out: TextOutput): void {
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  const fonts = new Map<number, string>();
  const groups: Group[] = [];
  let group: Group = { silent: false, fontTable: false, deleted: false, font: 0, fallback: 1 };
  let documentEncoding = 'windows-1252';
  let line = '';
  let pending: number[] = [];
  let toSkip = 0;

  const decodePending = (): void => {
    if (pending.length === 0) return;
    const encoding = fonts.get(group.font) ?? documentEncoding;
    line += new TextDecoder(encoding).decode(Uint8Array.from(pending));
    pending = [];
  };
  const isShown = (): boolean => !group.silent && !group.deleted;
  const add = (text: string): void => {
    if (!isShown()) return;
    decodePending();
    line += text;
  };
  const addByte = (byte: number): void => {
    if (toSkip > 0) toSkip -= 1;
    else if (isShown()) pending.push(byte);
  };
  const endLine = (): void => {
    decodePending();
    // The mark after the last cell of a row separates nothing.
    out.add(oneLine(line).trim().replace(/ \|$/, ''));
    line = '';
  };

  const control = (word: string, value: number | undefined): void => {
    if (word === 'u' && value !== undefined) {
      add(String.fromCharCode(value & 0xffff));
      toSkip = group.fallback;
      return;
    }
    toSkip = 0;
    if (NO_TEXT.has(word)) {
      group.silent = true;
      group.fontTable = word === 'fonttbl';
    } else if (word === 'ansicpg') documentEncoding = codePage(value ?? 1252);
    else if (word === 'uc') group.fallback = value ?? 1;
    else if (word === 'f' || word === 'deff') {
      decodePending();
      group.font = value ?? 0;
    } else if (word === 'fcharset' && group.fontTable) {
      const encoding = CHARSETS[value ?? 0];
      if (encoding !== undefined) fonts.set(group.font, encoding);
    } else if (word === 'deleted') group.deleted = value !== 0;
    else if (word === 'plain') group.deleted = false;
    else {
      const symbol = SYMBOLS[word];
      if (symbol === '\n') {
        if (isShown()) endLine();
      } else if (symbol !== undefined) add(symbol);
    }
  };

  const word = /([a-zA-Z]{1,32})(-?\d{1,10})? ?/y;
  let at = 0;
  while (at < source.length && !out.truncated) {
    if (line.length + pending.length > MAX_TEXT_CHARS) endLine();
    const char = source[at]!;
    if (char === '{') {
      decodePending();
      if (groups.length >= MAX_GROUPS) throw new Refusal('broken');
      groups.push(group);
      group = { ...group };
      toSkip = 0;
      at += 1;
    } else if (char === '}') {
      decodePending();
      group = groups.pop() ?? group;
      toSkip = 0;
      at += 1;
    } else if (char === '\r' || char === '\n') at += 1;
    else if (char !== '\\') {
      addByte(source.charCodeAt(at));
      at += 1;
    } else {
      const next = source[at + 1] ?? '';
      word.lastIndex = at + 1;
      const match = word.exec(source);
      if (match !== null) {
        const value = match[2] === undefined ? undefined : Number(match[2]);
        at = word.lastIndex;
        // Raw bytes follow, which could look like anything.
        if (match[1] === 'bin') at += Math.max(value ?? 0, 0);
        else control(match[1]!, value);
        continue;
      }
      at += 2;
      if (next === "'") {
        const byte = parseInt(source.slice(at, at + 2), 16);
        at += 2;
        if (!Number.isNaN(byte)) addByte(byte);
      } else if (next === '*') group.silent = true;
      else if (next === '~') add(' ');
      else if (next === '_') add('-');
      else if (next === '\r' || next === '\n') {
        if (isShown()) endLine();
      } else if (next === '\\' || next === '{' || next === '}') addByte(next.charCodeAt(0));
    }
  }
  if (line !== '' || pending.length > 0) endLine();
}
