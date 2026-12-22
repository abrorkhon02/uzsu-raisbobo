import { pdfTooLongLine } from '../copy';
import { fitTexts, MAX_PDF_PAGES, MAX_TURN_BYTES, type AttachedFile } from '../model/files';
import { totalBytesRefusal, type PrepareDeps } from './attachments';

/** A downloaded file of a turn: `replied` marks one that is dropped before the asker's own files are. */
export interface LoadedFile {
  file?: AttachedFile | undefined;
  bytes: number;
  replied?: boolean;
}

/** The limit a dropped file is over. */
export type TurnLimit = 'turn_total' | 'turn_pages';

const pagesOf = ({ file }: LoadedFile): number => (file?.kind === 'pdf' ? file.pages : 0);

/**
 * The one rule for what fits a turn once it is downloaded: total bytes, total PDF pages, then the room for text. A
 * replied-to, forwarded or opened file over a limit is left out and named to `onDrop`; one with no room left for its
 * text is left out too. The asker's own files alone over a limit give the line that refuses them.
 */
export function fitLoaded<T extends LoadedFile>(
  loaded: readonly T[],
  tier: 'exec' | 'member',
  onDrop: (limit: TurnLimit) => void,
  deps: Pick<PrepareDeps, 'logger' | 'pick'>,
): { fitted: T[] } | { line: string } {
  const kept = fitTurn(loaded, (entry) => [entry.bytes, pagesOf(entry)], [MAX_TURN_BYTES, MAX_PDF_PAGES[tier]], (at) => onDrop(at === 0 ? 'turn_total' : 'turn_pages'));
  const heavy = totalBytesRefusal(kept.reduce((sum, entry) => sum + entry.bytes, 0), deps);
  if (heavy !== null) return { line: heavy.line };
  const pages = kept.reduce((sum, entry) => sum + pagesOf(entry), 0);
  if (pages > MAX_PDF_PAGES[tier]) {
    deps.logger.info({ event: 'file_refused', kind: 'pdf', reason: 'pages', pages }, 'file refused');
    return { line: pdfTooLongLine(MAX_PDF_PAGES[tier]) };
  }
  return { fitted: fitTexts(kept).filter((entry) => entry !== null) };
}

/**
 * The files of one turn that fit its limits, in arrival order: every file of the asker's own, then replied-to or
 * forwarded ones while every total stays within its limit. The asker's own files are never dropped here: when they
 * alone are over a limit the caller refuses the turn. `onDrop` gets the position of the limit a dropped file is over.
 */
export function fitTurn<T extends { replied?: boolean }>(
  items: readonly T[],
  measure: (item: T) => number[],
  limits: readonly number[],
  onDrop: (limit: number) => void,
): T[] {
  const totals = limits.map((_, at) => items.reduce((sum, item) => sum + (item.replied === true ? 0 : measure(item)[at]!), 0));
  return items.filter((item) => {
    if (item.replied !== true) return true;
    const sizes = measure(item);
    const over = sizes.findIndex((size, at) => totals[at]! + size > limits[at]!);
    if (over !== -1) {
      onDrop(over);
      return false;
    }
    sizes.forEach((size, at) => (totals[at]! += size));
    return true;
  });
}
