import { addDays, berlinDate, TIME_ZONE, type IsoDate } from '../clock';
import type { ReminderKind } from './types';

// Reminder days are Europe/Berlin calendar days. A Linear due date is a
// timeless calendar date, so day arithmetic runs on UTC midnights: that
// never meets a daylight-saving change, and a 23 or 25 hour day counts as
// one day. The shared calendar helpers live in ../clock.

export { addDays, berlinDate };

const timeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Berlin wall-clock time of an instant, HH:MM. */
export function berlinTime(instant: Date): string {
  return timeFormatter.format(instant);
}

/** Minutes since Berlin midnight at an instant. */
export function berlinMinutesOfDay(instant: Date): number {
  const parts = timeFormatter.formatToParts(instant);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return hour * 60 + minute;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** UTC midnight of a YYYY-MM-DD date; throws on anything that is not a real calendar date. */
function utcMidnight(date: IsoDate): number {
  const match = ISO_DATE.exec(date);
  if (!match) throw new RangeError('not a YYYY-MM-DD date');
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])] as [number, number, number];
  const time = Date.UTC(y, m - 1, d);
  const back = new Date(time);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) {
    throw new RangeError('not a real calendar date');
  }
  return time;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole calendar days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((utcMidnight(to) - utcMidnight(from)) / DAY_MS);
}

/** Days before the due date at which the early reminder goes out. */
export const DAYS_BEFORE = 3;

/** An open overdue task is asked about the day after its due date and then again every this many days. */
export const OVERDUE_EVERY_DAYS = 3;

/**
 * The reminder owed on `today` for an issue due on `dueDate`: three days
 * before, on the day, one day after and then every third day while it stays
 * open; null on every other day.
 */
export function reminderKindFor(today: IsoDate, dueDate: IsoDate): ReminderKind | null {
  const daysLeft = daysBetween(today, dueDate);
  if (daysLeft === DAYS_BEFORE) return 'BEFORE';
  if (daysLeft === 0) return 'DUE';
  if (daysLeft < 0 && (-daysLeft - 1) % OVERDUE_EVERY_DAYS === 0) return 'OVERDUE';
  return null;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A due date for people: "Fri 31 Oct". */
export function formatDueDate(date: IsoDate): string {
  const time = new Date(utcMidnight(date));
  return `${WEEKDAYS[time.getUTCDay()]} ${time.getUTCDate()} ${MONTHS[time.getUTCMonth()]}`;
}

/**
 * The instant at which the Berlin clock shows `hour`:00 on `date`. Used for
 * the end of a pause, which is the reminder hour of its last day.
 */
export function berlinInstant(date: IsoDate, hour: number): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  // Berlin is UTC+1 (CET) or UTC+2 (CEST); the offset whose wall clock matches is the right one.
  for (const offset of [1, 2]) {
    const candidate = new Date(Date.UTC(year, month - 1, day, hour - offset));
    if (berlinDate(candidate) === date && berlinMinutesOfDay(candidate) === hour * 60) return candidate;
  }
  return new Date(Date.UTC(year, month - 1, day, hour - 1));
}

/** A due date as day and month: "31 Oct". */
export function formatDayMonth(date: IsoDate): string {
  const time = new Date(utcMidnight(date));
  return `${time.getUTCDate()} ${MONTHS[time.getUTCMonth()]}`;
}

/** New-task messages are held from 22:00 until 08:00 Berlin time. */
export const QUIET_FROM_HOUR = 22;
export const QUIET_UNTIL_HOUR = 8;

/** Whether the Berlin clock is inside the quiet hours at an instant. */
export function isQuietHour(instant: Date): boolean {
  const minutes = berlinMinutesOfDay(instant);
  return minutes >= QUIET_FROM_HOUR * 60 || minutes < QUIET_UNTIL_HOUR * 60;
}
