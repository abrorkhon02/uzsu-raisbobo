import { oneLine, TextOutput } from './output';
import { MAX_TEXT_CHARS } from './types';

// The rows of one sheet as CSV, the same for Excel and OpenDocument.

/** Columns of the widest sheet Excel and LibreOffice can hold (XFD). */
export const MAX_COLUMNS = 16_384;
/** Rows of the longest sheet they can hold. */
export const MAX_ROWS = 1_048_576;

/** A cell for a CSV line. Line breaks become spaces, so a row is always one line. */
function csvCell(value: string): string {
  // More than the whole text limit is never shown, and quoting it again for every row could take forever.
  const text = oneLine(value.slice(0, MAX_TEXT_CHARS + 1));
  return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The rows of a sheet. All are counted, also those that no longer fit. */
export class SheetRows {
  count = 0;
  private readonly out = new TextOutput();

  /** Adds a row with its cells by column index; a missing one is an empty column. A row without any value is no row. */
  add(cells: readonly (string | undefined)[], repeat = 1): void {
    let last = cells.length - 1;
    while (last >= 0 && (cells[last] ?? '') === '') last -= 1;
    if (last < 0) return;
    this.count = Math.min(this.count + repeat, MAX_ROWS);
    if (this.out.truncated) return;
    let line = '';
    for (let column = 0; column <= last && line.length <= MAX_TEXT_CHARS; column += 1) {
      line += (column === 0 ? '' : ',') + csvCell(cells[column] ?? '');
    }
    for (let i = 0; i < repeat && !this.out.truncated; i += 1) this.out.add(line);
  }

  /** Writes the heading and the rows. */
  writeTo(out: TextOutput, name: string, hidden: boolean): void {
    const rows = this.count === 1 ? '1 row' : `${this.count} rows`;
    out.add(`## Sheet: ${oneLine(name).replace(/\s+/g, ' ')} (${rows}${hidden ? ', hidden' : ''})`);
    out.addAll(this.out);
  }
}
