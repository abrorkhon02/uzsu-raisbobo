import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { readFileText, type FileText } from '../../src/files';
import { createLogger } from '../../src/logger';
import { docx, docxParts, openDocument, paragraph, pptx, xlsx, XLSX_TYPE } from '../helpers/officeFiles';
import { zip } from '../helpers/zip';

// Files that are not what they seem, are built to hurt the server, or hold what must not be read.

const read = (name: string, content: string | Uint8Array): Promise<FileText> => readFileText({ bytes: Buffer.from(content), name });
const latin1 = (text: string): Buffer => Buffer.from(text, 'latin1');
const ONE_CELL = '<row><c><v>1</v></c></row>';
const SHEET_WITH_ONE = '## Sheet: A (1 row)\n1';
const MB = 1024 * 1024;

describe('files that are not read', () => {
  it.each([
    ['a ZIP archive', 'notes.txt', zip([{ name: 'a.txt', data: 'hello' }])],
    ['a ZIP archive named as a document', 'notes.docx', zip([{ name: 'a.txt', data: 'hello' }])],
    ['a program', 'notes.txt', latin1('MZ\x90\x00\x03\x00\x00\x00This program cannot be run in DOS mode.')],
    ['a shell script', 'notes.txt', Buffer.from('#!/bin/sh\necho hi\n')],
    ['a PDF', 'notes.txt', Buffer.from('%PDF-1.7\n1 0 obj\n')],
    ['a RAR archive', 'notes.csv', latin1('Rar!\x1a\x07\x01 some text after it, long enough to look like a file of words')],
    ['other bytes that are no text', 'notes.md', latin1('\x01\x02\x03\x04abc')],
    ['a file with an unknown ending', 'setup.exe', Buffer.from('hello')],
  ])('refuses %s', async (_, name, bytes) => {
    expect(await read(name, bytes)).toEqual({ ok: false, reason: 'type' });
  });

  it('tells old Office files and workbooks locked with a password from broken ones', async () => {
    expect(await read('list.xlsx', latin1('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1\x00\x00\x00\x00'))).toEqual({ ok: false, reason: 'old_office' });
  });

  it('says that an OpenDocument file is locked with a password', async () => {
    const manifest = '<manifest:manifest xmlns:manifest="m"><manifest:file-entry><manifest:encryption-data/></manifest:file-entry></manifest:manifest>';
    const file = zip([
      { name: 'mimetype', data: 'application/vnd.oasis.opendocument.text' },
      { name: 'content.xml', data: latin1('\x8f\xe2\x01\xff\xfe\x99') },
      { name: 'META-INF/manifest.xml', data: manifest },
    ]);
    expect(await read('a.odt', file)).toEqual({ ok: false, reason: 'old_office' });
  });

  it('recognizes a Keynote file by its content', async () => {
    expect(await read('deck.zip', zip([{ name: 'Index/Document.iwa', data: 'x' }]))).toEqual({ ok: false, reason: 'apple' });
  });

  it('reads the real kind of a package, not its ending', async () => {
    expect(await read('list.docx', xlsx({ sheets: [{ name: 'A', rows: ONE_CELL }] }))).toEqual({ ok: true, format: 'XLSX', text: SHEET_WITH_ONE, truncated: false });
  });

  it.each([
    ['a text file', 'a.txt', Buffer.from(' \n\n')],
    ['a document', 'a.docx', docx({ body: '<w:p/>' })],
    ['a workbook', 'a.xlsx', xlsx({ sheets: [{ name: 'A', rows: '' }] })],
    ['a presentation', 'a.pptx', pptx([{ shapes: '' }], [0])],
  ])('says that %s has no text in it', async (_, name, bytes) => {
    expect(await read(name, bytes)).toEqual({ ok: false, reason: 'empty' });
  });

  it('calls a package that ends too early broken', async () => {
    const whole = docx({ body: paragraph('Text') });
    expect(await read('a.docx', whole.subarray(0, whole.length - 40))).toEqual({ ok: false, reason: 'broken' });
  });
});

describe('secrets', () => {
  it.each(['.env', '.env.production', 'staging.env', 'server.key', 'cert.pem', 'id_rsa', 'id_ed25519.txt'])('refuses %s by its name', async (name) => {
    expect(await read(name, 'A=1')).toEqual({ ok: false, reason: 'secret' });
  });

  it('refuses text with a private key in it', async () => {
    expect(await read('notes.txt', 'Server:\n-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n')).toEqual({ ok: false, reason: 'secret' });
  });

  it('refuses a document with a private key in it', async () => {
    const body = paragraph('Server:') + paragraph('-----BEGIN PRIVATE KEY-----');
    expect(await read('notes.docx', docx({ body }))).toEqual({ ok: false, reason: 'secret' });
  });
});

describe('macros', () => {
  const sheets = [{ name: 'A', rows: ONE_CELL }];

  it.each([
    ['a macro project', xlsx({ sheets, extra: [{ name: 'xl/vbaProject.bin', data: 'x' }] })],
    ['the content type of a macro workbook', xlsx({ sheets, mainType: 'application/vnd.ms-excel.sheet.macroEnabled.main+xml' })],
    [
      'a macro project under another name',
      docx({ body: paragraph('Text'), links: [{ id: 'v', type: 'vbaProject', target: 'data.bin' }], extra: [{ name: 'word/data.bin', data: 'x' }] }),
    ],
    ['OpenDocument macros', openDocument('text', '<text:p>Text</text:p>', { extra: [{ name: 'Basic/Standard/Module1.xml', data: 'x' }] })],
  ])('refuses a file with %s', async (_, bytes) => {
    expect(await read('list.xlsx', bytes)).toEqual({ ok: false, reason: 'macros' });
  });
});

describe('the binary workbook type SheetJS declares for every ending "bin"', () => {
  const written = { sheets: [{ name: 'A', rows: ONE_CELL }], defaults: '<Default Extension="bin" ContentType="application/vnd.ms-excel.sheet.binary.macroEnabled.main"/>' };

  it('does not keep a workbook without such a part from being read', async () => {
    expect(await read('list.xlsx', xlsx(written))).toEqual({ ok: true, format: 'XLSX', text: SHEET_WITH_ONE, truncated: false });
  });

  it('refuses a workbook with a part it applies to', async () => {
    expect(await read('list.xlsx', xlsx({ ...written, extra: [{ name: 'xl/data.BIN', data: 'x' }] }))).toEqual({ ok: false, reason: 'type' });
  });

  it('does not apply to a part that has a harmless type of its own', async () => {
    const defaults = `${written.defaults}<Override PartName="/xl/printerSettings1.bin" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings"/>`;
    const bytes = xlsx({ ...written, defaults, extra: [{ name: 'xl/printerSettings1.bin', data: 'x' }] });
    expect(await read('list.xlsx', bytes)).toEqual({ ok: true, format: 'XLSX', text: SHEET_WITH_ONE, truncated: false });
  });
});

describe('packages built to exhaust the server', () => {
  /** A document whose parts add up to exactly `size` bytes when unpacked. */
  function documentOf(size: number): Buffer {
    const parts = docxParts({ body: `${paragraph('Text')}<!---->` });
    const used = parts.reduce((sum, part) => sum + Buffer.byteLength(part.data), 0);
    return zip(parts.map((part) => (part.name === 'word/document.xml' ? { ...part, data: String(part.data).replace('<!---->', `<!--${' '.repeat(size - used)}-->`) } : part)));
  }

  it('reads a file that unpacks to exactly 50 MB', async () => {
    expect(await read('a.docx', documentOf(50 * MB))).toEqual({ ok: true, format: 'DOCX', text: 'Text', truncated: false });
  }, 20_000);

  it('refuses a file that unpacks to one byte more than 50 MB', async () => {
    expect(await read('a.docx', documentOf(50 * MB + 1))).toEqual({ ok: false, reason: 'too_big' });
  }, 20_000);

  it('counts the real bytes of a package that claims to be small', async () => {
    const parts = docxParts({ body: paragraph('Text') + ' '.repeat(60 * MB) });
    expect(await read('a.docx', zip(parts.map((part) => ({ ...part, claimedSize: 100 }))))).toEqual({ ok: false, reason: 'too_big' });
  }, 20_000);

  it('does not unpack parts it has no use for', async () => {
    const file = docx({ body: paragraph('Text'), extra: [{ name: 'word/media/image1.png', data: Buffer.alloc(60 * MB) }] });
    expect(await read('a.docx', file)).toEqual({ ok: true, format: 'DOCX', text: 'Text', truncated: false });
  }, 20_000);

  it.each([
    [1_999, { ok: true, format: 'DOCX', text: 'Text', truncated: false }],
    [2_000, { ok: true, format: 'DOCX', text: 'Text', truncated: false }],
    [2_001, { ok: false, reason: 'too_big' }],
  ])('with %d entries answers %o', async (entries, expected) => {
    const parts = docxParts({ body: paragraph('Text') });
    const filler = Array.from({ length: entries - parts.length }, (_, i) => ({ name: `word/media/${i}.png`, data: '' }));
    expect(await read('a.docx', zip([...parts, ...filler]))).toEqual(expected);
  });

  it('refuses a package with two parts of one name', async () => {
    const file = docx({ body: paragraph('One'), extra: [{ name: 'WORD/document.xml', data: '<x/>' }] });
    expect(await read('a.docx', file)).toEqual({ ok: false, reason: 'broken' });
  });

  it('refuses a document with a DOCTYPE', async () => {
    expect(await read('a.docx', docx({ prolog: '<!DOCTYPE x>', body: paragraph('Text') }))).toEqual({ ok: false, reason: 'broken' });
  });

  it.each([
    [256, { ok: true, format: 'DOCX', text: 'Text', truncated: false }],
    [257, { ok: false, reason: 'broken' }],
  ])('with elements nested %d deep answers %o', async (depth, expected) => {
    // document, body, p, r and t are five of them.
    const body = '<w:sdt>'.repeat(depth - 5) + paragraph('Text') + '</w:sdt>'.repeat(depth - 5);
    expect(await read('a.docx', docx({ body }))).toEqual(expected);
  });

  it('stops repeating a cell at the last column a sheet can have', async () => {
    const row = '<table:table-row><table:table-cell office:value-type="string" table:number-columns-repeated="999999999"><text:p>x</text:p></table:table-cell></table:table-row>';
    const result = await read('a.ods', openDocument('spreadsheet', `<table:table table:name="A">${row}</table:table>`));
    expect(result).toEqual({ ok: true, format: 'ODS', text: `## Sheet: A (1 row)\nx${',x'.repeat(16_383)}`, truncated: false });
  });

  it('stops repeating a row at the last row a sheet can have', async () => {
    const row = '<table:table-row table:number-rows-repeated="999999999"><table:table-cell office:value-type="string"><text:p>x</text:p></table:table-cell></table:table-row>';
    const result = await read('a.ods', openDocument('spreadsheet', `<table:table table:name="A">${row}</table:table>`));
    expect(result).toMatchObject({ ok: true, truncated: true });
    expect(result.ok && result.text.split('\n')[0]).toBe('## Sheet: A (1048576 rows)');
  });

  it('refuses a cell outside of the columns a sheet can have', async () => {
    const rows = '<row><c r="XFE1"><v>1</v></c></row>';
    expect(await read('a.xlsx', xlsx({ sheets: [{ name: 'A', rows }] }))).toEqual({ ok: false, reason: 'broken' });
  });
});

it('leaves out parts of a document that lie on another server', async () => {
  const links = [{ id: 'f', type: 'footnotes', target: 'http://127.0.0.1:9/footnotes.xml', external: true }];
  expect(await read('a.docx', docx({ body: paragraph('Text'), links }))).toEqual({ ok: true, format: 'DOCX', text: 'Text', truncated: false });
});

describe('the worker', () => {
  /** Takes far longer than any limit used here: every unclosed element is searched for to the end of the file. */
  const endless = Buffer.from('<div hidden>'.repeat(1_500_000));

  it('stops a file that takes too long', async () => {
    expect(await readFileText({ bytes: endless, name: 'a.html' }, { timeoutMs: 300 })).toEqual({ ok: false, reason: 'timeout' });
  });

  it('reads the next file after one that took too long', async () => {
    const [, next] = await Promise.all([readFileText({ bytes: endless, name: 'a.html' }, { timeoutMs: 300 }), read('b.txt', 'hello')]);
    expect(next).toEqual({ ok: true, format: 'TXT', text: 'hello', truncated: false });
  });

  it('ends a file that needs too much memory without ending the process', async () => {
    const strings = Array.from({ length: 400_000 }, (_, i) => `<si><t>text number ${i}</t></si>`).join('');
    const file = xlsx({ strings, sheets: [{ name: 'A', rows: ONE_CELL }] });
    const heapLimits = { maxOldGenerationSizeMb: 24, maxYoungGenerationSizeMb: 4 };
    expect(await readFileText({ bytes: file, name: 'a.xlsx' }, { heapLimits })).toEqual({ ok: false, reason: 'too_big' });
  });

  it('reads files one at a time, in the order they came', async () => {
    const finished: string[] = [];
    const slow = readFileText({ bytes: endless, name: 'a.html' }, { timeoutMs: 1_000 }).then(() => finished.push('slow'));
    const quick = read('b.txt', 'hello').then(() => finished.push('quick'));
    await Promise.all([slow, quick]);
    expect(finished).toEqual(['slow', 'quick']);
  });

  it('turns away the tenth file while nine are not done', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => read('a.txt', `file ${i}`)));
    expect(results.map((result) => (result.ok ? result.text : result.reason))).toEqual([
      'file 0', 'file 1', 'file 2', 'file 3', 'file 4', 'file 5', 'file 6', 'file 7', 'file 8', 'busy',
    ]);
  });
});

describe('the log', () => {
  /** The log entries of one file, without the level and the time. */
  async function logged(name: string, bytes: Uint8Array): Promise<unknown[]> {
    const stream = new PassThrough();
    await readFileText({ bytes, name }, { logger: createLogger('info', stream) });
    const lines = String(stream.read()).trim().split('\n');
    return lines.map((line) => {
      const { level: _level, time: _time, ...entry } = JSON.parse(line) as Record<string, unknown>;
      return entry;
    });
  }

  it('names only the format, sizes and duration of a file that was read', async () => {
    expect(await logged('anna.txt', Buffer.from('Анна'))).toEqual([
      { bytes: 8, ms: expect.any(Number) as number, format: 'TXT', characters: 4, truncated: false, msg: 'file read' },
    ]);
  });

  it('names only the reason, size and duration of a file that was not read', async () => {
    const file = zip([{ name: '[Content_Types].xml', data: `<Types><Override ContentType="${XLSX_TYPE}"></Types>` }]);
    expect(await logged('anna.xlsx', file)).toEqual([{ bytes: file.length, ms: expect.any(Number) as number, reason: 'broken', msg: 'file read' }]);
  });
});
