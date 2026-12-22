import { decodeText } from './decode';
import { readDocx } from './docx';
import { heicToJpeg } from './heic';
import { isHeic } from './heicMark';
import { readHtml } from './html';
import { readMail } from './mail';
import { openDocumentKind, readOpenDocument } from './odf';
import { APPLE_ENDINGS, endingOf, HEIC_ENDINGS, PACKAGE_FORMATS, refusedByName, TEXT_FORMATS } from './names';
import { hasContentTypes, officePackage } from './ooxml';
import { refusePrivateKey, TextOutput } from './output';
import { readPptx } from './pptx';
import { isRtf, readRtf } from './rtf';
import { Refusal, type FileInput, type FileText } from './types';
import { readXlsx } from './xlsx';
import { Package } from './zip';

// Decides what a file is and takes its text out, or makes a JPEG of a HEIC photo. Runs in the worker only.

/** First bytes of PDF, 7z, RAR, gzip, xz and Zstandard. Programs are found by the zero bytes every one of them has. */
const NO_TEXT_STARTS = ['%PDF-', '7z\xbc\xaf\x27\x1c', 'Rar!\x1a\x07', '\x1f\x8b', '\xfd7zXZ', '\x28\xb5\x2f\xfd'];
const CFB_START = '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1';
const ZIP_START = 'PK\x03\x04';

/** A file of zero bytes, or of control characters no text has. */
function isBinary(text: string): boolean {
  let controls = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0) return true;
    // Tab to carriage return belong to text, and so does the escape that colours a log.
    if (code < 0x20 && (code < 0x09 || code > 0x0d) && code !== 0x1b) controls += 1;
  }
  return controls * 100 > text.length;
}

async function readPackage(bytes: Uint8Array, ending: string, out: TextOutput): Promise<{ format: string; hasText: boolean }> {
  const pack = await Package.open(bytes);
  const open = await openDocumentKind(pack);
  if (open !== null) return { format: open, hasText: await readOpenDocument(pack, open, out) };
  if (!hasContentTypes(pack)) {
    const isApple = APPLE_ENDINGS.has(ending) || pack.names().some((name) => name.endsWith('.iwa') || name === 'index.apxl');
    throw new Refusal(isApple ? 'apple' : 'type');
  }
  const { kind, main } = await officePackage(pack);
  const read = { XLSX: readXlsx, DOCX: readDocx, PPTX: readPptx }[kind];
  return { format: kind, hasText: await read(pack, main, out) };
}

async function readPlain(bytes: Uint8Array, format: string, out: TextOutput): Promise<{ format: string; hasText: boolean }> {
  const text = decodeText(bytes);
  if (text.startsWith('#!') || isBinary(text)) throw new Refusal('type');
  refusePrivateKey(text);
  if (isRtf(bytes)) {
    readRtf(bytes, out);
    return { format: 'RTF', hasText: true };
  }
  if (format === 'EML') return { format, hasText: await readMail(bytes, out) };
  if (format === 'HTML') readHtml(text, out);
  else out.add(text.trimEnd());
  // A file with the ending of RTF and none of its marks is plain text.
  return { format: format === 'RTF' ? 'TXT' : format, hasText: true };
}

async function read({ bytes, name }: FileInput, out: TextOutput): Promise<{ format: string; hasText: boolean } | { jpeg: Uint8Array; pixels: number }> {
  const start = Buffer.from(bytes.subarray(0, 16)).toString('latin1');
  const ending = endingOf(name);
  const isPackage = start.startsWith(ZIP_START);
  const byName = refusedByName(name);
  // A package under the ending of key files may be Keynote, and one under an archive ending may be anything.
  const contentDecides = isPackage && (ending === 'key' || byName === 'type');
  if (byName !== null && !contentDecides) throw new Refusal(byName);
  if (start.startsWith(CFB_START)) throw new Refusal('old_office');
  if (isPackage) return readPackage(bytes, ending, out);
  if (isHeic(bytes)) return heicToJpeg(bytes);
  const format = TEXT_FORMATS.get(ending);
  if (format === undefined && !PACKAGE_FORMATS.has(ending) && !HEIC_ENDINGS.has(ending)) throw new Refusal('type');
  if (bytes.length === 0) throw new Refusal('empty');
  if (NO_TEXT_STARTS.some((mark) => start.startsWith(mark))) throw new Refusal('type');
  if (format === undefined) throw new Refusal('broken');
  return readPlain(bytes, format, out);
}

/** The text of a file, the JPEG of a HEIC photo, or the reason there is neither. Never throws, and never says what a parser complained about. */
export async function extract(input: FileInput): Promise<FileText> {
  const out = new TextOutput();
  try {
    const result = await read(input, out);
    if ('jpeg' in result) return { ok: true, format: 'HEIC', ...result };
    const { format, hasText } = result;
    const text = out.text();
    if (!hasText || text.trim() === '') return { ok: false, reason: 'empty' };
    return { ok: true, format, text, truncated: out.truncated };
  } catch (error) {
    if (!(error instanceof Refusal)) return { ok: false, reason: 'broken' };
    return { ok: false, reason: error.reason, ...(error.pixels === undefined ? {} : { pixels: error.pixels }) };
  }
}
