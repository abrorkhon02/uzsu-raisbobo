import { addBerlinDays, addDays, berlinDate, berlinDayStart } from '../clock';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A Berlin day of 24 hours in winter time, so that minutes after its midnight are its wall clock. */
const PLAIN_DAY = '2026-01-01';

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** 1 Monday to 7 Sunday. */
const isoWeekday = (date: string): number => ((new Date(date).getUTCDay() + 6) % 7) + 1;

/** Every weekday, 1 Monday to 7 Sunday. */
export const EVERY_DAY: readonly number[] = [1, 2, 3, 4, 5, 6, 7];

export const runsOn = (days: readonly number[], date: string): boolean => days.includes(isoWeekday(date));

/** This Berlin wall-clock time on a date, by the rule of `addBerlinDays`: a time the clocks skip comes an hour later that day, one they repeat comes once. */
export function runOn(date: string, minuteOfDay: number): Date {
  const wallClock = new Date(berlinDayStart(PLAIN_DAY).getTime() + minuteOfDay * 60 * 1000);
  return addBerlinDays(wallClock, (Date.parse(date) - Date.parse(PLAIN_DAY)) / DAY_MS);
}

/** The first of these weekdays at this Berlin wall-clock time after `after`. */
export function nextRun(days: readonly number[], minuteOfDay: number, after: Date): Date {
  const today = berlinDate(after);
  // The eighth day is needed when the one weekday is today and its time has passed.
  for (let ahead = 0; ahead <= 7; ahead += 1) {
    const date = addDays(today, ahead);
    if (!runsOn(days, date)) continue;
    const at = runOn(date, minuteOfDay);
    if (at > after) return at;
  }
  throw new Error('a schedule needs a weekday');
}

export function clockTime(minuteOfDay: number): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(Math.floor(minuteOfDay / 60))}:${two(minuteOfDay % 60)}`;
}

/** "Daily 8:00", "Mon, Wed 9:30": the days and the time as a card shows them. */
export function shortTimes(days: readonly number[], minuteOfDay: number): string {
  const time = `${Math.floor(minuteOfDay / 60)}:${String(minuteOfDay % 60).padStart(2, '0')}`;
  return `${days.length === 7 ? 'Daily' : days.map((day) => WEEKDAYS[day - 1]!.slice(0, 3)).join(', ')} ${time}`;
}

/** The minutes after midnight of "09:00"; null for anything but a time written HH:MM. */
export function minuteOf(time: string): number | null {
  const [, hour, minute] = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time) ?? [];
  return hour === undefined ? null : Number(hour) * 60 + Number(minute);
}

/** The weekdays and the time a page sends, [1, 3] and "09:00"; null for anything else. */
export function readTimes(days: unknown, time: unknown): { days: number[]; minuteOfDay: number } | null {
  const minuteOfDay = typeof time === 'string' ? minuteOf(time) : null;
  if (!Array.isArray(days) || minuteOfDay === null) return null;
  const valid = days.length > 0 && new Set(days).size === days.length && days.every((day) => Number.isInteger(day) && day >= 1 && day <= 7);
  return valid ? { days: (days as number[]).toSorted((a, b) => a - b), minuteOfDay } : null;
}

/** "every day", "every Monday", "every Monday, Wednesday and Friday". */
export function everyDays(days: readonly number[]): string {
  if (days.length === 7) return 'every day';
  const names = days.map((day) => WEEKDAYS[day - 1]!);
  return `every ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`}`;
}

/** "Monday 09:00": the Berlin weekday of a date with the wall-clock time of its schedule. */
export const dayAndTime = (at: Date, minuteOfDay: number): string => `${WEEKDAYS[isoWeekday(berlinDate(at)) - 1]} ${clockTime(minuteOfDay)}`;
