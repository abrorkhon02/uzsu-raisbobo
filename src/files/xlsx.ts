import { builtInDateKind, customDateKind, isoDate, type DateKind } from './cellDates';
import { relationshipId, relationships } from './ooxml';
import { MAX_COLUMNS, SheetRows } from './sheet';
import { append, type TextOutput } from './output';
import { Refusal } from './types';
import { attribute, count, readXml } from './xml';
import type { Package } from './zip';

// Excel workbooks: the values stored in the cells, never the formulas.

interface Workbook {
  sheets: { name: string; hidden: boolean; relationship: string | undefined }[];
  date1904: boolean;
}

/** Characters that XML cannot hold are written as _x000D_. */
function unescapeCell(text: string): string {
  return text.includes('_x') ? text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) : text;
}

async function readWorkbook(pack: Package, part: string): Promise<Workbook> {
  const workbook: Workbook = { sheets: [], date1904: false };
  await readXml(pack, part, {
    open(tag, parent) {
      if (tag.name === 'workbookPr') workbook.date1904 = ['1', 'true'].includes(attribute(tag, 'date1904') ?? '');
      if (tag.name !== 'sheet' || parent !== 'sheets') return;
      const state = attribute(tag, 'state') ?? 'visible';
      workbook.sheets.push({ name: attribute(tag, 'name') ?? '', hidden: state !== 'visible', relationship: relationshipId(tag) });
    },
  });
  return workbook;
}

/** Texts shared between cells, by index. Reading aids above East Asian text are left out. */
async function readSharedStrings(pack: Package, part: string): Promise<string[]> {
  const strings: string[] = [];
  let text = '';
  await readXml(pack, part, {
    skip: (tag) => tag.name === 'rPh',
    text(value, element) {
      if (element === 't') text = append(text, value);
    },
    close(name) {
      if (name !== 'si') return;
      strings.push(unescapeCell(text));
      text = '';
    },
  });
  return strings;
}

/** The kind of date each cell style shows, null for every other number. */
async function readDateStyles(pack: Package, part: string): Promise<(DateKind | null)[]> {
  const custom = new Map<number, DateKind | null>();
  const styles: (DateKind | null)[] = [];
  await readXml(pack, part, {
    open(tag, parent) {
      const id = count(tag, 'numFmtId', 0, Number.MAX_SAFE_INTEGER);
      if (tag.name === 'numFmt' && parent === 'numFmts') custom.set(id, customDateKind(attribute(tag, 'formatCode') ?? ''));
      if (tag.name === 'xf' && parent === 'cellXfs') styles.push(custom.has(id) ? custom.get(id)! : builtInDateKind(id));
    },
  });
  return styles;
}

/** Column index of a cell reference such as "AB12". */
function columnOf(reference: string): number {
  const letters = /^\$?([A-Za-z]{1,3})\$?\d{1,7}$/.exec(reference)?.[1];
  if (letters === undefined) throw new Refusal('broken');
  let column = 0;
  for (const letter of letters.toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64;
  return column - 1;
}

/** A stored number with the 15 digits Excel shows, so 19.99 does not come out as 19.989999999999998. */
function numberText(stored: string): string {
  const value = Number(stored);
  if (stored.trim() === '' || !Number.isFinite(value) || /^-?\d+$/.test(stored)) return stored;
  return String(Number(value.toPrecision(15)));
}

async function readRows(
  pack: Package,
  part: string,
  strings: readonly string[],
  styles: readonly (DateKind | null)[],
  date1904: boolean,
): Promise<SheetRows> {
  const rows = new SheetRows();
  let cells: string[] = [];
  let next = 0;
  let inCell = false;
  let column = 0;
  let type = 'n';
  let style = 0;
  let stored = '';

  const cellText = (): string => {
    if (stored === '') return '';
    if (type === 's') {
      const text = strings[Number(stored)];
      if (text === undefined) throw new Refusal('broken');
      return text;
    }
    if (type === 'b') return stored.trim() === '1' || stored.trim() === 'true' ? 'TRUE' : 'FALSE';
    if (type === 'str' || type === 'inlineStr') return unescapeCell(stored);
    // "d" holds an ISO date and "e" an error such as #N/A.
    if (type !== 'n') return stored;
    const kind = styles[style] ?? null;
    return (kind === null ? null : isoDate(Number(stored), kind, date1904)) ?? numberText(stored);
  };

  await readXml(pack, part, {
    skip: (tag) => tag.name === 'rPh' || tag.name === 'extLst',
    open(tag, parent) {
      if (tag.name === 'row') {
        cells = [];
        next = 0;
      } else if (tag.name === 'c' && parent === 'row') {
        const reference = attribute(tag, 'r');
        column = reference === undefined ? next : columnOf(reference);
        if (column >= MAX_COLUMNS) throw new Refusal('broken');
        next = column + 1;
        type = attribute(tag, 't') ?? 'n';
        style = count(tag, 's', 0, Number.MAX_SAFE_INTEGER);
        stored = '';
        inCell = true;
      }
    },
    text(value, element) {
      if (inCell && (element === 'v' || (element === 't' && type === 'inlineStr'))) stored = append(stored, value);
    },
    close(name) {
      if (name === 'c' && inCell) {
        inCell = false;
        cells[column] = cellText();
      } else if (name === 'row') rows.add(cells);
    },
  });
  return rows;
}

/** Writes every sheet in the order of the workbook. Returns whether any cell held a value. */
export async function readXlsx(pack: Package, main: string, out: TextOutput): Promise<boolean> {
  const workbook = await readWorkbook(pack, main);
  const parts = await relationships(pack, main);
  const stringsPart = parts.find((part) => part.type === 'sharedStrings');
  const stylesPart = parts.find((part) => part.type === 'styles');
  const strings = stringsPart === undefined ? [] : await readSharedStrings(pack, stringsPart.target);
  const styles = stylesPart === undefined ? [] : await readDateStyles(pack, stylesPart.target);
  let hasText = false;
  for (const sheet of workbook.sheets) {
    if (out.truncated) break;
    const part = parts.find((candidate) => candidate.id === sheet.relationship);
    if (part === undefined) throw new Refusal('broken');
    // A sheet that is only a chart has no cells.
    if (part.type !== 'worksheet') continue;
    const rows = await readRows(pack, part.target, strings, styles, workbook.date1904);
    rows.writeTo(out, sheet.name, sheet.hidden);
    if (rows.count > 0) hasText = true;
  }
  return hasText;
}
