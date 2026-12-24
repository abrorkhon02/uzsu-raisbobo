import { addBerlinDays, addDays, berlinDate, berlinDayStart } from '../clock';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A Berlin day of 24 hours in winter time, so that minutes after its midnight are its wall clock. */
const PLAIN_DAY = '2026-01-01';

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** 1 Monday to 7 Sunday. */
const isoWeekday = (date: string): number => ((new Date(date).getUTCDay() + 6) % 7) + 1;

/**
 * The first of these weekdays at this Berlin wall-clock time after `after`, by the rule of `addBerlinDays`: a time the
 * clocks skip comes an hour later that day, one they repeat comes once.
 */
export function nextRun(days: readonly number[], minuteOfDay: number, after: Date): Date {
  const wallClock = new Date(berlinDayStart(PLAIN_DAY).getTime() + minuteOfDay * 60 * 1000);
  const today = berlinDate(after);
  // The eighth day is needed when the one weekday is today and its time has passed.
  for (let ahead = 0; ahead <= 7; ahead += 1) {
    const date = addDays(today, ahead);
    if (!days.includes(isoWeekday(date))) continue;
    const at = addBerlinDays(wallClock, (Date.parse(date) - Date.parse(PLAIN_DAY)) / DAY_MS);
    if (at > after) return at;
  }
  throw new Error('a schedule needs a weekday');
}

export function clockTime(minuteOfDay: number): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(Math.floor(minuteOfDay / 60))}:${two(minuteOfDay % 60)}`;
}

/** The minutes after midnight of "09:00"; null for anything but a time written HH:MM. */
export function minuteOf(time: string): number | null {
  const [, hour, minute] = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time) ?? [];
  return hour === undefined ? null : Number(hour) * 60 + Number(minute);
}

/** "every day", "every Monday", "every Monday, Wednesday and Friday". */
export function everyDays(days: readonly number[]): string {
  if (days.length === 7) return 'every day';
  const names = days.map((day) => WEEKDAYS[day - 1]!);
  return `every ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`}`;
}

/** "Monday 09:00": the Berlin weekday of a date with the wall-clock time of its schedule. */
export const dayAndTime = (at: Date, minuteOfDay: number): string => `${WEEKDAYS[isoWeekday(berlinDate(at)) - 1]} ${clockTime(minuteOfDay)}`;
