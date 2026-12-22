import { addDays, berlinDate } from '../../src/clock';

/** The Berlin day `offset` days from now, as YYYY-MM-DD. */
export const dayAt = (now: Date, offset: number): string => addDays(berlinDate(now), offset);

/** An instant `daysAgo` days before now, moved by minutes. */
export const ago = (now: Date, days: number, minutes = 0): Date => new Date(now.getTime() - days * 86_400_000 + minutes * 60_000);

/** Fills `{+3}` and `{-2}` in a text with that day, written as in "Sat 3 Jan". */
export function dated(text: string, now: Date): string {
  return text.replace(/\{([+-]\d+)\}/g, (_all, offset: string) =>
    new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/Berlin' }).format(ago(now, -Number(offset))).replace(',', ''),
  );
}
