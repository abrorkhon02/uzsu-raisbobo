import { describe, expect, it } from 'vitest';
import { readFileText } from '../../src/files';
import { docx, openDocument, paragraph, pptx, shape, xlsx } from '../helpers/officeFiles';

// What comes out of a readable file. Every file is built here; the people in them are invented.

/** The text of a file that has to be readable and fit whole. */
async function textOf(name: string, content: string | Uint8Array): Promise<string> {
  const result = await readFileText({ bytes: Buffer.from(content), name }, { person: 1 });
  expect(result).toMatchObject({ ok: true, truncated: false });
  return 'text' in result ? result.text : '';
}

const latin1 = (text: string): Buffer => Buffer.from(text, 'latin1');

describe('text files', () => {
  it.each([
    ['notes.txt', 'TXT'],
    ['notes.md', 'MD'],
    ['list.csv', 'CSV'],
    ['list.tsv', 'TSV'],
    ['bot.log', 'LOG'],
    ['data.json', 'JSON'],
    ['data.xml', 'XML'],
    ['data.yaml', 'YAML'],
    ['data.YML', 'YAML'],
    ['event.ics', 'ICS'],
    ['person.vcf', 'VCF'],
  ])('reads %s as %s', async (name, format) => {
    expect(await readFileText({ bytes: Buffer.from('one\r\ntwo\r\n'), name }, { person: 1 })).toEqual({ ok: true, format, text: 'one\ntwo', truncated: false });
  });

  it('reads a CSV saved by a Russian Excel in windows-1251', async () => {
    // "Имя;Город" and "Анна;Бонн", ANSI bytes.
    const bytes = latin1('\xc8\xec\xff;\xc3\xee\xf0\xee\xe4\r\n\xc0\xed\xed\xe0;\xc1\xee\xed\xed\r\n');
    expect(await textOf('members.csv', bytes)).toBe('Имя;Город\nАнна;Бонн');
  });

  it('reads German text in windows-1252', async () => {
    expect(await textOf('list.csv', latin1('M\xfcller;K\xf6ln;5 \x80'))).toBe('Müller;Köln;5 €');
  });

  it('reads UTF-16 with a little-endian byte order mark', async () => {
    expect(await textOf('list.txt', Buffer.from('\ufeffАнна\tBonn', 'utf16le'))).toBe('Анна\tBonn');
  });

  it('reads UTF-16 with a big-endian byte order mark', async () => {
    expect(await textOf('list.txt', Buffer.from('\ufeffАнна', 'utf16le').swap16())).toBe('Анна');
  });

  it('keeps the tabs between the columns of a TSV file', async () => {
    expect(await textOf('list.tsv', 'Anna\t\tBonn')).toBe('Anna\t\tBonn');
  });

  it('removes characters that hide or reorder text', async () => {
    expect(await textOf('a.txt', 'pay\u202e me\u200b now')).toBe('pay me now');
  });
});

describe('HTML', () => {
  it('leaves out scripts, styles and comments', async () => {
    const html = '<title>T</title><style>p { color: red }</style><p>Seen</p><script>if (a < b) { x("</p>") }</script><!-- <p>note</p> --><p>End</p>';
    expect(await textOf('page.html', html)).toBe('Seen\nEnd');
  });

  it('leaves out elements hidden by an attribute or an inline style', async () => {
    const html = '<p>Seen</p><div hidden>no <div>nor this</div> no</div><span style="color:red; display: none">no</span><p class="hidden">Kept</p>';
    expect(await textOf('page.htm', html)).toBe('Seen\nKept');
  });

  it('puts headings, list items and table rows on lines of their own', async () => {
    const html = '<h2>Team</h2><ul><li>Anna<li>Oleg</ul><table><tr><th><p>Name</p></th><th>City</th></tr><tr><td>Anna</td><td>Bonn</td></tr></table>';
    expect(await textOf('page.html', html)).toBe('## Team\n- Anna\n- Oleg\nName | City\nAnna | Bonn');
  });

  it('decodes named and numbered characters', async () => {
    expect(await textOf('page.html', '<a title="a > b">M&uuml;ller &amp; &#1040;&#x43d;на &lt;b&gt;</a>')).toBe('Müller & Анна <b>');
  });
});

describe('RTF', () => {
  it('turns half a surrogate pair into U+FFFD', async () => {
    expect(await textOf('a.rtf', String.raw`{\rtf1 a\u-10240?b}`)).toBe('a\ufffdb');
  });


  it('reads letters in the code page of their font', async () => {
    const rtf = "{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fcharset0 Arial;}{\\f1\\fcharset204 Arial;}}\\f0 M\\'fcller\\par\\f1 \\'c0\\'ed\\'ed\\'e0\\par}";
    expect(await textOf('letter.rtf', rtf)).toBe('Müller\nАнна');
  });

  it('reads numbered letters once, without their stand-ins', async () => {
    expect(await textOf('letter.rtf', "{\\rtf1\\uc1 \\u1040?\\u1085\\'3f\\uc0\\u1085\\u1072  ok}")).toBe('Анна ok');
  });

  it('leaves out embedded objects and deleted text', async () => {
    const rtf = '{\\rtf1 Kept{\\object{\\*\\objdata 0105}{\\result picture}}{\\deleted  gone} text\\bin3 }{x more}';
    expect(await textOf('letter.rtf', rtf)).toBe('Kept text more');
  });

  it('puts the cells of a table row on one line', async () => {
    expect(await textOf('letter.rtf', '{\\rtf1\\trowd Anna\\cell Bonn\\cell\\row\\pard After\\par}')).toBe('Anna | Bonn\nAfter');
  });
});

describe('e-mail', () => {
  const HTML = '<p>Seen.</p><p style="display:none">Hidden.</p>';
  const mail = (type: string, ...body: string[]): string => ['Subject: Plan', 'MIME-Version: 1.0', `Content-Type: ${type}`, '', ...body].join('\r\n');
  const part = (type: string, content: string): string => ['--X', `Content-Type: text/${type}; charset=utf-8`, '', content].join('\r\n');

  it('reads an e-mail of HTML alone as a page, without its hidden text', async () => {
    expect(await textOf('a.eml', mail('text/html; charset=utf-8', HTML))).toBe('Subject: Plan\n\nSeen.');
  });

  it('reads an e-mail sent as plain text and HTML once, without the hidden text', async () => {
    const eml = mail('multipart/alternative; boundary=X', part('plain', 'Seen.'), part('html', HTML), '--X--');
    expect(await textOf('a.eml', eml)).toBe('Subject: Plan\n\nSeen.');
  });

  it('reads an HTML part that stands beside a plain part of its own, without its hidden text', async () => {
    const eml = mail('multipart/mixed; boundary=X', part('plain', 'First.'), part('html', HTML), '--X--');
    expect(await textOf('a.eml', eml)).toBe('Subject: Plan\n\nFirst.\nSeen.');
  });

  it('reads a message and the list footer behind it once each, in order', async () => {
    const both = ['--X', 'Content-Type: multipart/alternative; boundary=Y', '', part('plain', 'Anna, Bek').replace('--X', '--Y'), part('html', '<p>Anna, Bek</p>').replace('--X', '--Y'), '--Y--', ''].join('\r\n');
    const eml = mail('multipart/mixed; boundary=X', both, part('plain', 'Footer.'), '--X--');
    expect(await textOf('a.eml', eml)).toBe('Subject: Plan\n\nAnna, Bek\nFooter.');
  });

  it('reads the HTML of a message once when it has a line break before a new line', async () => {
    const eml = mail('multipart/alternative; boundary=X', part('plain', 'Anna\r\nBek'), part('html', '<p>Anna<br/>\r\nBek</p>'), '--X--');
    expect(await textOf('a.eml', eml)).toBe('Subject: Plan\n\nAnna\nBek');
  });

  it('reads the HTML of every part of an e-mail, without its hidden text', async () => {
    const eml = mail('multipart/mixed; boundary=X', part('html', HTML), part('html', '<p>Second.</p><div hidden>Also hidden.</div>'), '--X--');
    expect(await textOf('a.eml', eml)).toBe('Subject: Plan\n\nSeen.\nSecond.');
  });


  it('names the attachments of an e-mail without opening them', async () => {
    const eml = [
      'From: Anna Beispiel <anna@example.org>',
      'To: ops@example.org',
      'Date: Tue, 22 Dec 2026 10:00:00 +0100',
      'Subject: =?utf-8?B?0J/Qu9Cw0L0=?=',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary=X',
      '',
      '--X',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'See the list.',
      '--X',
      'Content-Type: text/csv; name=list.csv',
      'Content-Disposition: attachment; filename=list.csv',
      '',
      'inside;the;file',
      '--X--',
    ].join('\r\n');
    expect(await textOf('mail.eml', eml)).toBe(
      'From: "Anna Beispiel" <anna@example.org>\nTo: ops@example.org\nDate: 2026-12-22T09:00:00.000Z\nSubject: План\nAttachments, not opened: list.csv\n\nSee the list.',
    );
  });
});

describe('Excel workbooks', () => {
  it('heads every sheet with its name and row count, in the order of the workbook', async () => {
    const book = xlsx({
      strings: '<si><t>Имя</t></si><si><r><t>Ан</t></r><r><t>на</t></r></si>',
      sheets: [
        { name: 'Члены', rows: '<row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row>' },
        { name: 'Empty', rows: '<row r="1"><c r="A1" s="0"/></row>' },
        { name: 'Q&amp;A', rows: '<row r="4"><c r="A4"><v>7</v></c></row>' },
      ],
    });
    expect(await textOf('members.xlsx', book)).toBe('## Sheet: Члены (2 rows)\nИмя\nАнна\n## Sheet: Empty (0 rows)\n## Sheet: Q&A (1 row)\n7');
  });

  it.each([
    ['NEL', '&#x85;'],
    ['U+2028', '&#x2028;'],
  ])('lets no %s in a cell or a sheet name form a line of its own', async (_name, mark) => {
    const book = xlsx({ sheets: [{ name: `A${mark}B`, rows: `<row><c t="inlineStr"><is><t>one${mark}two</t></is></c></row>` }] });
    expect(await textOf('a.xlsx', book)).toBe('## Sheet: A B (1 row)\none two');
  });

  // A vertical tab cannot stand in XML, so Excel writes it as an escape, and only in cells.
  it('lets no vertical tab in a cell form a line of its own', async () => {
    const book = xlsx({ sheets: [{ name: 'A', rows: '<row><c t="inlineStr"><is><t>one_x000B_two</t></is></c></row>' }] });
    expect(await textOf('a.xlsx', book)).toBe('## Sheet: A (1 row)\none two');
  });

  it('reads hidden sheets and marks them', async () => {
    const rows = '<row><c><v>1</v></c></row>';
    const book = xlsx({ sheets: [{ name: 'A', rows, state: 'hidden' }, { name: 'B', rows, state: 'veryHidden' }] });
    expect(await textOf('a.xlsx', book)).toBe('## Sheet: A (1 row, hidden)\n1\n## Sheet: B (1 row, hidden)\n1');
  });

  it('keeps the columns aligned over empty cells', async () => {
    const book = xlsx({ sheets: [{ name: 'A', rows: '<row r="1"><c r="B1"><v>1</v></c><c r="AA1"><v>2</v></c></row>' }] });
    expect(await textOf('a.xlsx', book)).toBe(`## Sheet: A (1 row)\n,1${','.repeat(25)}2`);
  });

  it('shows the stored value of a formula and nothing when there is none', async () => {
    const book = xlsx({ sheets: [{ name: 'A', rows: '<row><c><f>1+1</f><v>2</v></c><c><f>SUM(A1:A9)</f></c><c t="str"><f>"x"</f><v>x</v></c></row>' }] });
    expect(await textOf('a.xlsx', book)).toBe('## Sheet: A (1 row)\n2,,x');
  });

  it('reads inline texts, truth values and errors', async () => {
    const rows = '<row><c t="inlineStr"><is><t>Anna</t></is></c><c t="b"><v>1</v></c><c t="b"><v>0</v></c><c t="e"><v>#N/A</v></c></row>';
    expect(await textOf('a.xlsx', xlsx({ sheets: [{ name: 'A', rows }] }))).toBe('## Sheet: A (1 row)\nAnna,TRUE,FALSE,#N/A');
  });

  it('quotes commas and quotes, and keeps a cell with line breaks on one line', async () => {
    const rows = '<row><c t="inlineStr"><is><t>Bonn, "Mitte"</t></is></c><c t="inlineStr"><is><t>a\nb</t></is></c></row>';
    expect(await textOf('a.xlsx', xlsx({ sheets: [{ name: 'A', rows }] }))).toBe('## Sheet: A (1 row)\n"Bonn, ""Mitte""",a b');
  });

  it('shows numbers with the 15 digits Excel shows', async () => {
    const rows = '<row><c><v>19.989999999999998</v></c><c><v>4.915112345678E+12</v></c></row>';
    expect(await textOf('a.xlsx', xlsx({ sheets: [{ name: 'A', rows }] }))).toBe('## Sheet: A (1 row)\n19.99,4915112345678');
  });

  it.each([
    ['yyyy-mm-dd', 59, '1900-02-28'],
    ['yyyy-mm-dd', 60, '1900-02-29'],
    ['yyyy-mm-dd', 61, '1900-03-01'],
    ['dd.mm.yyyy\\ "г."', 46378, '2026-12-22'],
    ['[$-419]mmmm yyyy', 46378, '2026-12-22'],
    ['dd.mm.yy hh:mm', 46378.75, '2026-12-22T18:00:00'],
    ['h:mm AM/PM', 0.604166666666667, '14:30:00'],
    ['[h]:mm', 1.5, '36:00:00'],
    ['yyyy-mm-dd', 2958465, '9999-12-31'],
    ['yyyy-mm-dd', 2958466, '2958466'],
    ['#,##0.00 "days"', 46378, '46378'],
    ['[Red]0', 46378, '46378'],
  ])('shows a cell formatted as %s with %d as %s', async (format, stored, shown) => {
    const styles = `<numFmts><numFmt numFmtId="164" formatCode="${format.replace(/"/g, '&quot;')}"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs>`;
    const book = xlsx({ styles, sheets: [{ name: 'A', rows: `<row><c s="1"><v>${stored}</v></c></row>` }] });
    expect(await textOf('a.xlsx', book)).toBe(`## Sheet: A (1 row)\n${shown}`);
  });

  it('shows dates of the built-in formats', async () => {
    const styles = '<cellXfs><xf numFmtId="14"/><xf numFmtId="22"/><xf numFmtId="20"/><xf numFmtId="4"/></cellXfs>';
    const rows = '<row><c s="0"><v>46378</v></c><c s="1"><v>46378.5</v></c><c s="2"><v>0.5</v></c><c s="3"><v>46378</v></c></row>';
    expect(await textOf('a.xlsx', xlsx({ styles, sheets: [{ name: 'A', rows }] }))).toBe('## Sheet: A (1 row)\n2026-12-22,2026-12-22T12:00:00,12:00:00,46378');
  });

  it('counts dates from 1904 when the workbook says so', async () => {
    const styles = '<cellXfs><xf numFmtId="14"/></cellXfs>';
    const rows = '<row><c s="0"><v>0</v></c><c s="0"><v>44916</v></c></row>';
    expect(await textOf('a.xlsx', xlsx({ styles, date1904: true, sheets: [{ name: 'A', rows }] }))).toBe('## Sheet: A (1 row)\n1904-01-01,2026-12-22');
  });
});

describe('OpenDocument spreadsheets', () => {
  const cell = (text: string, attributes = 'office:value-type="string"'): string => `<table:table-cell ${attributes}><text:p>${text}</text:p></table:table-cell>`;
  const row = (cells: string, attributes = ''): string => `<table:table-row ${attributes}>${cells}</table:table-row>`;

  it('reads the stored values of the cells', async () => {
    const cells = [
      cell('Анна'),
      cell('19,99 €', 'office:value-type="currency" office:value="19.99"'),
      cell('22.12.26', 'office:value-type="date" office:date-value="2026-12-22"'),
      cell('14:30', 'office:value-type="time" office:time-value="PT14H30M00S"'),
      cell('WAHR', 'office:value-type="boolean" office:boolean-value="true"'),
    ];
    const book = openDocument('spreadsheet', `<table:table table:name="Члены">${row(cells.join(''))}</table:table>`);
    expect(await readFileText({ bytes: book, name: 'a.ods' }, { person: 1 })).toEqual({
      ok: true,
      format: 'ODS',
      text: '## Sheet: Члены (1 row)\nАнна,19.99,2026-12-22,14:30:00,TRUE',
      truncated: false,
    });
  });

  it('counts repeated cells and rows and ignores the empty rest of the sheet', async () => {
    const rows =
      row(`${cell('a')}<table:table-cell table:number-columns-repeated="2"/>${cell('b', 'office:value-type="string" table:number-columns-repeated="2"')}<table:table-cell table:number-columns-repeated="16379"/>`) +
      row(cell('c'), 'table:number-rows-repeated="3"') +
      row('<table:table-cell table:number-columns-repeated="16384"/>', 'table:number-rows-repeated="1048572"');
    const book = openDocument('spreadsheet', `<table:table table:name="A">${rows}</table:table>`);
    expect(await textOf('a.ods', book)).toBe('## Sheet: A (4 rows)\na,,,b,b\nc\nc\nc');
  });

  it('marks hidden sheets', async () => {
    const styles = '<style:style style:name="ta2"><style:table-properties table:display="false"/></style:style>';
    const book = openDocument('spreadsheet', `<table:table table:name="A" table:style-name="ta2">${row(cell('a'))}</table:table>`, { styles });
    expect(await textOf('a.ods', book)).toBe('## Sheet: A (1 row, hidden)\na');
  });

  it('leaves out comments on cells and copies of linked workbooks', async () => {
    const noted = '<table:table-cell office:value-type="string"><office:annotation><text:p>note</text:p></office:annotation><text:p>a</text:p></table:table-cell>';
    const linked = `<table:table table:name="'file:///other.ods'#$A" table:style-name="ta_extref">${row(cell('other'))}</table:table>`;
    const book = openDocument('spreadsheet', `<table:table table:name="A">${row(noted)}</table:table>${linked}`);
    expect(await textOf('a.ods', book)).toBe('## Sheet: A (1 row)\na');
  });
});

describe('Word documents', () => {
  it('marks headings by their style, whatever the style is called in the language of Word', async () => {
    const styles =
      '<w:style w:styleId="berschrift2"><w:name w:val="heading 2"/></w:style><w:style w:styleId="Eigene"><w:name w:val="Eigene"/><w:basedOn w:val="berschrift2"/></w:style>';
    const body = paragraph('Plan', '<w:pStyle w:val="berschrift2"/>') + paragraph('Ziele', '<w:pStyle w:val="Eigene"/>') + paragraph('Text');
    expect(await textOf('a.docx', docx({ body, parts: { styles } }))).toBe('## Plan\n## Ziele\nText');
  });

  it('labels list items as Word does', async () => {
    const level = (ilvl: number, format: string, label: string): string =>
      `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${label}"/></w:lvl>`;
    const numbering =
      `<w:abstractNum w:abstractNumId="0">${level(0, 'decimal', '%1.')}${level(1, 'lowerLetter', '%1.%2)')}</w:abstractNum>` +
      `<w:abstractNum w:abstractNumId="1">${level(0, 'bullet', '•')}</w:abstractNum>` +
      '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>';
    const item = (text: string, list: number, ilvl: number): string =>
      paragraph(text, `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${list}"/></w:numPr>`);
    const body = [item('one', 1, 0), item('two', 1, 0), item('sub', 1, 1), item('sub', 1, 1), item('three', 1, 0), item('sub', 1, 1), item('dot', 2, 0)];
    expect(await textOf('a.docx', docx({ body: body.join(''), parts: { numbering } }))).toBe(
      '1. one\n2. two\n  2.a) sub\n  2.b) sub\n3. three\n  3.a) sub\n- dot',
    );
  });

  it('puts table rows on one line, in their place in the document', async () => {
    const cell = (content: string): string => `<w:tc>${content}</w:tc>`;
    const table = `<w:tbl><w:tr>${cell(paragraph('Имя'))}${cell(paragraph('Город'))}</w:tr><w:tr>${cell(paragraph('Анна') + paragraph('Б.'))}${cell('<w:p/>')}</w:tr></w:tbl>`;
    expect(await textOf('a.docx', docx({ body: paragraph('Before') + table + paragraph('After') }))).toBe('Before\nИмя | Город\nАнна Б. | \nAfter');
  });

  it('leaves out deleted and moved-away text and keeps inserted text', async () => {
    const run = (text: string): string => `<w:r><w:t>${text}</w:t></w:r>`;
    const body = `<w:p>${run('A')}<w:del><w:r><w:delText>old</w:delText></w:r></w:del><w:ins>${run('B')}</w:ins><w:moveFrom>${run('moved')}</w:moveFrom></w:p>`;
    expect(await textOf('a.docx', docx({ body }))).toBe('AB');
  });

  it('puts a footnote after the paragraph that refers to it', async () => {
    const footnotes = `<w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote><w:footnote w:id="2">${paragraph('The source.')}</w:footnote>`;
    const body = `<w:p><w:r><w:t>Fact</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>${paragraph('Next')}`;
    expect(await textOf('a.docx', docx({ body, parts: { footnotes } }))).toBe('Fact[^1]\n[^1]: The source.\nNext');
  });

  it('reads text that a newer and an older version of Word hold twice only once', async () => {
    const box = (text: string): string => `<w:txbxContent>${paragraph(text)}</w:txbxContent>`;
    const body = `<w:p><w:r><mc:AlternateContent xmlns:mc="x"><mc:Choice>${box('Box')}</mc:Choice><mc:Fallback>${box('Box')}</mc:Fallback></mc:AlternateContent></w:r></w:p>`;
    expect(await textOf('a.docx', docx({ body }))).toBe('Box');
  });
});

describe('OpenDocument texts', () => {
  it('reads headings, lists, tables and notes in document order', async () => {
    const body = [
      '<text:h text:outline-level="2">План</text:h>',
      '<text:p>One<text:s text:c="2"/>two<text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>Source</text:p></text:note-body></text:note></text:p>',
      '<text:list><text:list-item><text:p>a</text:p><text:list><text:list-item><text:p>b</text:p></text:list-item></text:list></text:list-item></text:list>',
      '<table:table><table:table-row><table:table-cell><text:p>x</text:p></table:table-cell><table:table-cell><text:p>y</text:p></table:table-cell></table:table-row></table:table>',
    ];
    expect(await readFileText({ bytes: openDocument('text', body.join('\n')), name: 'a.odt' }, { person: 1 })).toEqual({
      ok: true,
      format: 'ODT',
      text: '## План\nOne  two[^1]\n[^1]: Source\n- a\n  - b\nx | y',
      truncated: false,
    });
  });

  it('leaves out deleted text', async () => {
    const deleted = '<text:tracked-changes><text:changed-region><text:deletion><text:p>old</text:p></text:deletion></text:changed-region></text:tracked-changes>';
    expect(await textOf('a.odt', openDocument('text', `${deleted}<text:p>new</text:p>`))).toBe('new');
  });
});

describe('presentations', () => {
  it('numbers the slides in the order of the show and adds the speaker notes', async () => {
    const slides = [
      { shapes: shape(['Last']) },
      { shapes: shape(['Title'], 'title') + shape(['7'], 'sldNum'), notes: shape(['Say hello', 'and smile'], 'body') + shape(['1'], 'sldNum') },
      { shapes: shape(['Spare']), hidden: true },
    ];
    expect(await readFileText({ bytes: pptx(slides, [1, 2, 0]), name: 'a.pptx' }, { person: 1 })).toEqual({
      ok: true,
      format: 'PPTX',
      text: '## Slide 1\nTitle\nNotes: Say hello and smile\n## Slide 2 (hidden)\nSpare\n## Slide 3\nLast',
      truncated: false,
    });
  });

  it('reads the slides and notes of an OpenDocument presentation', async () => {
    const page = (text: string, notes: string): string =>
      `<draw:page><draw:frame><draw:text-box><text:p>${text}</text:p></draw:text-box></draw:frame><presentation:notes><draw:frame><draw:text-box><text:p>${notes}</text:p></draw:text-box></draw:frame></presentation:notes></draw:page>`;
    expect(await readFileText({ bytes: openDocument('presentation', page('One', 'Say hello') + page('Two', '')), name: 'a.odp' }, { person: 1 })).toEqual({
      ok: true,
      format: 'ODP',
      text: '## Slide 1\nOne\nNotes: Say hello\n## Slide 2\nTwo',
      truncated: false,
    });
  });
});

describe('the length limit', () => {
  const lines = (last: number): string => `${`${'a'.repeat(99)}\n`.repeat(999)}${'b'.repeat(last)}`;

  it.each([
    [99_999, 99],
    [100_000, 100],
  ])('keeps a text of %d characters whole', async (length, last) => {
    const result = await readFileText({ bytes: Buffer.from(lines(last)), name: 'a.txt' }, { person: 1 });
    expect(result).toEqual({ ok: true, format: 'TXT', text: lines(last), truncated: false });
    expect('text' in result && result.text.length).toBe(length);
  });

  it('cuts a text of 100,001 characters at the last line end that fits', async () => {
    const result = await readFileText({ bytes: Buffer.from(lines(101)), name: 'a.txt' }, { person: 1 });
    expect(result).toEqual({ ok: true, format: 'TXT', text: `${`${'a'.repeat(99)}\n`.repeat(998)}${'a'.repeat(99)}`, truncated: true });
  });

  it('reads the first part of 20 MB of short lines', async () => {
    const result = await readFileText({ bytes: Buffer.alloc(20 * 1024 * 1024, 'a,b\n'), name: 'a.csv' }, { person: 1 });
    expect(result).toEqual({ ok: true, format: 'CSV', text: Array<string>(25_000).fill('a,b').join('\n'), truncated: true });
  });

  it('cuts one long line before a surrogate pair rather than through it', async () => {
    const result = await readFileText({ bytes: Buffer.from(`${'a'.repeat(99_999)}😀`), name: 'a.txt' }, { person: 1 });
    expect(result).toEqual({ ok: true, format: 'TXT', text: 'a'.repeat(99_999), truncated: true });
  });

  it('counts all rows of a sheet that is cut', async () => {
    const rows = `<row><c t="inlineStr"><is><t>${'x'.repeat(99)}</t></is></c></row>`.repeat(1_500);
    const result = await readFileText({ bytes: xlsx({ sheets: [{ name: 'A', rows }] }), name: 'a.xlsx' }, { person: 1 });
    expect(result).toEqual({ ok: true, format: 'XLSX', text: `## Sheet: A (1500 rows)${`\n${'x'.repeat(99)}`.repeat(999)}`, truncated: true });
  });
});
