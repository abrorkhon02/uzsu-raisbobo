import { isIsoDate, readableDate, type IsoDate } from '../clock';

/** The same day one year later; null for 29 February, which the next year does not have. */
function nextYear(date: IsoDate): IsoDate | null {
  const next = `${String(Number(date.slice(0, 4)) + 1).padStart(4, '0')}${date.slice(4)}`;
  return isIsoDate(next) ? next : null;
}

const daysBetween = (from: IsoDate, to: IsoDate): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/**
 * The due date a card gets for the one the model named, both against today, a Berlin day. A day before today becomes the
 * same day of the next year when that one is still to come and nearer to today: "15 January" said in December is the
 * next one. Any other past day is no due date, and `problem` says so.
 */
export function dueDateFor(due: IsoDate, today: IsoDate): { date: IsoDate } | { problem: string } {
  if (due >= today) return { date: due };
  const next = nextYear(due);
  if (next !== null && next >= today && daysBetween(today, next) < daysBetween(due, today)) return { date: next };
  return { problem: `${readableDate(due)} is in the past; today is ${readableDate(today)}. Ask the person for another date.` };
}
