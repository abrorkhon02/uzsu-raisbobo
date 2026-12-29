import { addDays, berlinDate, type IsoDate } from '../clock';
import { mayAsk, type QuestionRole } from '../questions/rules';

/** How far ahead a reminder may be asked for. */
export const MAX_AHEAD_DAYS = 60;
/** The hours of the receiver's country in which a reminder goes out; outside them it waits for the first. */
export const FIRST_HOUR = 8;
export const LAST_HOUR = 21;
/** A reminder already due still goes this long after the last hour. */
export const AFTER_HOURS_MS = 10 * 60 * 1000;
/** Asked reminders one person gets on one day, from everybody together. */
export const MOST_A_DAY = 5;
/** The hour of "tomorrow" in the app. */
export const TOMORROW_HOUR = 9;
/** A time this far back still counts as now: the card waited for its press. */
export const PAST_GRACE_MS = 5 * 60 * 1000;
/** Days a reminder's row is kept. */
export const NUDGE_KEEP_DAYS = 30;

export type Zone = 'Europe/Berlin' | 'Europe/London';

export const zoneOf = (country: 'DE' | 'UK' | null): Zone => (country === 'UK' ? 'Europe/London' : 'Europe/Berlin');

/** Who may remind whom: oneself always, others by the one rule of questions. */
export const mayRemind = (asker: QuestionRole, asked: QuestionRole): boolean => asker.userId === asked.userId || mayAsk(asker, asked);

const formatters = new Map<Zone, Intl.DateTimeFormat>();

/** The date and the minutes since midnight of an instant in a zone. */
export function localTime(instant: Date, zone: Zone): { date: IsoDate; minutes: number } {
  let formatter = formatters.get(zone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    formatters.set(zone, formatter);
  }
  const parts = formatter.formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)!.value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

/** The instant at which the clock of a zone shows this time of this date. Both zones are UTC+0, +1 or +2. */
export function instantAt(date: IsoDate, minutes: number, zone: Zone): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(year, month - 1, day, 0, minutes);
  for (const offset of [0, 1, 2]) {
    const candidate = new Date(wall - offset * 3_600_000);
    const shown = localTime(candidate, zone);
    if (shown.date === date && shown.minutes === minutes) return candidate;
  }
  // A time the clocks skip lands an hour later.
  return new Date(wall - (zone === 'Europe/Berlin' ? 3_600_000 : 0));
}

/** Whether the receiver's clock is inside the hours reminders go out in. */
export function inHours(instant: Date, zone: Zone): boolean {
  const { minutes } = localTime(instant, zone);
  return minutes >= FIRST_HOUR * 60 && minutes <= LAST_HOUR * 60;
}

/** The instant a reminder asked for `at` goes out in the receiver's zone: then, or at the next first hour. */
export function sendTime(at: Date, zone: Zone): Date {
  if (inHours(at, zone)) return at;
  const { date, minutes } = localTime(at, zone);
  return instantAt(minutes < FIRST_HOUR * 60 ? date : addDays(date, 1), FIRST_HOUR * 60, zone);
}

const WHEN = /^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)$/;

/** `now`, `tomorrow` or a time on the asker's clock as "2027-01-02 10:00"; null for anything else. `at` null is now. */
export function parseWhen(value: string, zone: Zone, now: Date): { at: Date | null } | null {
  if (value === 'now') return { at: null };
  if (value === 'tomorrow') return { at: instantAt(addDays(localTime(now, zone).date, 1), TOMORROW_HOUR * 60, zone) };
  const match = WHEN.exec(value);
  if (!match) return null;
  const at = instantAt(match[1]!, Number(match[2]) * 60 + Number(match[3]), zone);
  // A date that does not exist comes back as another one.
  return addDays(match[1]!, 0) === match[1] ? { at } : null;
}

/** The day that counts for the limits: the Berlin date of the sending. */
export const dayOfSend = (at: Date): IsoDate => berlinDate(at);
