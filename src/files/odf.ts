import { Flow, slideHeading, type TextOutput } from './output';
import { MAX_COLUMNS, MAX_ROWS, SheetRows } from './sheet';
import { Refusal } from './types';
import { attribute, count, readXml, type XmlHandler, type XmlTag } from './xml';
import type { Package } from './zip';

// OpenDocument files of LibreOffice and others. All text is in content.xml.

export type OpenKind = 'ODS' | 'ODT' | 'ODP';

const KINDS: Readonly<Record<string, OpenKind>> = { spreadsheet: 'ODS', text: 'ODT', presentation: 'ODP' };
const MEDIA_TYPE = 'application/vnd.oasis.opendocument.';
const MANIFEST = 'META-INF/manifest.xml';
/** Longest run of spaces that is kept; a file can ask for a billion. */
const MAX_SPACES = 100;
const MAX_HEADING = 9;

/** Deleted text, comments, labels, link descriptions, embedded data and page numbers. */
const SKIPPED = new Set(['tracked-changes', 'annotation', 'note-citation', 'shapes', 'forms', 'binary-data', 'page-number']);

function isSkipped(tag: XmlTag): boolean {
  return SKIPPED.has(tag.name) || tag.raw === 'svg:title' || tag.raw === 'svg:desc';
}

/** Kind of an OpenDocument package by its media type, null when it is none that is read. */
export async function openDocumentKind(pack: Package): Promise<OpenKind | null> {
  if (!pack.has('mimetype')) return null;
  let type = '';
  await pack.read('mimetype', (chunk) => {
    if (type.length < 200) type += chunk.subarray(0, 200).toString('latin1');
  });
  type = type.trim();
  if (!type.startsWith(MEDIA_TYPE)) return null;
  return KINDS[type.slice(MEDIA_TYPE.length).replace(/-template$/, '')] ?? null;
}

/** Whether the parts are encrypted with a password. */
async function isLocked(pack: Package): Promise<boolean> {
  let locked = false;
  if (!pack.has(MANIFEST)) return locked;
  await readXml(pack, MANIFEST, {
    open(tag) {
      if (tag.name === 'encryption-data') locked = true;
    },
  });
  return locked;
}

/** Names of the automatic styles that hide the table or the slide that uses them. */
function hiddenStyles(): { names: ReadonlySet<string>; open(tag: XmlTag): void } {
  const names = new Set<string>();
  let current = '';
  return {
    names,
    open(tag) {
      if (tag.name === 'style') current = attribute(tag, 'name') ?? '';
      const hidesTable = tag.name === 'table-properties' && attribute(tag, 'display') === 'false';
      const hidesSlide = tag.name === 'drawing-page-properties' && attribute(tag, 'visibility') === 'hidden';
      if (hidesTable || hidesSlide) names.add(current);
    },
  };
}

/** Handles the elements of running text. */
function textHandler(flow: Flow): Required<Pick<XmlHandler, 'open' | 'text' | 'close'>> {
  let listDepth = 0;
  let itemOpen = false;
  const headings: number[] = [];

  const prefix = (): string => {
    const heading = headings.pop() ?? 0;
    // A paragraph inside another one, such as a note, leaves the mark of the item to the outer one.
    const first = itemOpen && headings.length === 0;
    if (first) itemOpen = false;
    if (heading > 0) return `${'#'.repeat(heading)} `;
    return first ? `${'  '.repeat(Math.max(listDepth - 1, 0))}- ` : '';
  };
  return {
    open(tag) {
      if (tag.name === 'p' || tag.name === 'h') {
        flow.openParagraph();
        headings.push(tag.name === 'h' ? count(tag, 'outline-level', 1, MAX_HEADING) : 0);
      } else if (tag.name === 's') flow.add(' '.repeat(count(tag, 'c', 1, MAX_SPACES)));
      else if (tag.name === 'tab') flow.add('\t');
      else if (tag.name === 'line-break') flow.add('\n');
      else if (tag.name === 'list') listDepth += 1;
      else if (tag.name === 'list-item') itemOpen = true;
      else if (tag.name === 'note-body' || tag.name === 'table-cell' || tag.name === 'covered-table-cell') flow.openBox();
      else if (tag.name === 'table-row') flow.openRow();
    },
    text(value) {
      flow.add(value.replace(/[ \t\r\n]+/g, ' '));
    },
    close(name) {
      if (name === 'p' || name === 'h') flow.closeParagraph(prefix());
      else if (name === 'list') listDepth -= 1;
      else if (name === 'list-item') itemOpen = false;
      else if (name === 'note-body') flow.note(flow.closeBox());
      else if (name === 'table-cell' || name === 'covered-table-cell') flow.closeCell();
      else if (name === 'table-row') flow.closeRow();
    },
  };
}

async function readTextDocument(pack: Package, out: TextOutput): Promise<boolean> {
  const flow = new Flow(out);
  await readXml(pack, 'content.xml', { skip: isSkipped, ...textHandler(flow) });
  return flow.hasText;
}

async function readPresentation(pack: Package, out: TextOutput): Promise<boolean> {
  const flow = new Flow(out);
  const text = textHandler(flow);
  const hidden = hiddenStyles();
  let slide = 0;
  await readXml(pack, 'content.xml', {
    skip: isSkipped,
    open(tag, parent) {
      hidden.open(tag);
      if (tag.name === 'page' && parent === 'presentation') {
        slide += 1;
        out.add(slideHeading(slide, hidden.names.has(attribute(tag, 'style-name') ?? '')));
      } else if (tag.name === 'notes') flow.openBox();
      else text.open(tag, parent);
    },
    text: text.text,
    close(name) {
      if (name === 'notes') flow.speakerNotes(flow.closeBox());
      else text.close(name);
    },
  });
  return flow.hasText;
}

/** A stored time such as PT14H30M00S as a clock time. */
function clockTime(value: string): string {
  const parts = /^PT(\d{1,6})H(\d{1,2})M(\d{1,2})(?:[.,]\d{1,12})?S$/.exec(value);
  return parts === null ? value : parts.slice(1, 4).map((part) => part.padStart(2, '0')).join(':');
}

/** The stored value of a cell; `text` is what the cell shows. */
function cellValue(cell: XmlTag, text: string): string {
  switch (attribute(cell, 'value-type')) {
    case 'float':
    case 'percentage':
    case 'currency':
      return attribute(cell, 'value') ?? text;
    case 'date':
      return (attribute(cell, 'date-value') ?? text).replace(/\.\d{1,12}$/, '');
    case 'time':
      return clockTime(attribute(cell, 'time-value') ?? text);
    case 'boolean':
      return attribute(cell, 'boolean-value') === 'true' ? 'TRUE' : 'FALSE';
    default:
      return text;
  }
}

async function readSpreadsheet(pack: Package, out: TextOutput): Promise<boolean> {
  const flow = new Flow(out);
  const inCell = textHandler(flow);
  const hidden = hiddenStyles();
  let hasText = false;
  let table: { name: string; hidden: boolean; rows: SheetRows } | null = null;
  let cells: string[] = [];
  let column = 0;
  let rowRepeat = 1;
  let cell: XmlTag | null = null;
  await readXml(pack, 'content.xml', {
    // LibreOffice keeps copies of the workbooks a file links to as extra tables of this style.
    skip: (tag) => isSkipped(tag) || (tag.name === 'table' && attribute(tag, 'style-name') === 'ta_extref'),
    open(tag, parent) {
      hidden.open(tag);
      if (tag.name === 'table' && parent === 'spreadsheet') {
        table = { name: attribute(tag, 'name') ?? '', hidden: hidden.names.has(attribute(tag, 'style-name') ?? ''), rows: new SheetRows() };
      } else if (cell !== null) inCell.open(tag, parent);
      else if (tag.name === 'table-row') {
        cells = [];
        column = 0;
        rowRepeat = count(tag, 'number-rows-repeated', 1, MAX_ROWS);
      } else if (tag.name === 'table-cell' || tag.name === 'covered-table-cell') {
        cell = tag;
        flow.openBox();
      }
    },
    text(value, element) {
      if (cell !== null) inCell.text(value, element);
    },
    close(name) {
      if (cell !== null && (name === 'table-cell' || name === 'covered-table-cell')) {
        const value = cellValue(cell, flow.closeBox());
        // Empty cells to the edge of the sheet and rows to its end are written as one with a repeat count.
        const end = Math.min(column + count(cell, 'number-columns-repeated', 1, MAX_COLUMNS), MAX_COLUMNS);
        if (value !== '') cells.length = column;
        for (; value !== '' && column < end; column += 1) cells[column] = value;
        column = end;
        cell = null;
      } else if (cell !== null) inCell.close(name);
      else if (name === 'table-row') table?.rows.add(cells, rowRepeat);
      else if (name === 'table' && table !== null) {
        table.rows.writeTo(out, table.name, table.hidden);
        hasText ||= table.rows.count > 0;
        table = null;
      }
    },
  });
  return hasText;
}

/** Writes the text of an OpenDocument file. Returns whether it held any. */
export async function readOpenDocument(pack: Package, kind: OpenKind, out: TextOutput): Promise<boolean> {
  if (pack.names().some((name) => name.startsWith('basic/') || name.startsWith('scripts/'))) throw new Refusal('macros');
  const read = { ODS: readSpreadsheet, ODT: readTextDocument, ODP: readPresentation }[kind];
  try {
    return await read(pack, out);
  } catch (error) {
    // An encrypted part is no XML. The manifest is read only then: older programs give it a DOCTYPE, which is refused.
    if (!(error instanceof Refusal) && (await isLocked(pack))) throw new Refusal('old_office');
    throw error;
  }
}
