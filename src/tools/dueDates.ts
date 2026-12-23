import { isIsoDate, readableDate, type IsoDate } from '../clock';

/** The same day one year later; null for 29 February, which the next year does not have. */
function nextYear(date: IsoDate): IsoDate | null {
  const next = `${String(Number(date.slice(0, 4)) + 1).padStart(4, '0')}${date.slice(4)}`;
  return isIsoDate(next) ? next : null;
}

const daysBetween = (from: IsoDate, to: IsoDate): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/**
 * Why a due date cannot be set: it lies before today, a Berlin day. Null for today, a later day, or no date. The same
 * day of the next year is named when it is still to come and nearer to today than the past one, as "15 January" is when
 * said in December.
 */
export function pastDueProblem(due: IsoDate | null | undefined, today: IsoDate): string | null {
  if (due == null || due >= today) return null;
  const past = `${readableDate(due)} is in the past; today is ${readableDate(today)}.`;
  const next = nextYear(due);
  if (next === null || next < today || daysBetween(today, next) >= daysBetween(due, today)) return `${past} Ask the person for another date.`;
  return `${past} If the person means the next one, call again with ${next}; if they name a past date on purpose, ask them for another.`;
}
