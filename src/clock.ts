// Calendar helpers. Budget months and "today" are Europe/Berlin calendar
// days. Linear due dates are timeless YYYY-MM-DD dates, so day arithmetic
// runs on UTC midnights and never meets a daylight-saving change.

import type { Language } from './language';

export const TIME_ZONE = 'Europe/Berlin';

export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

/** A calendar date, YYYY-MM-DD. */
export type IsoDate = string;

const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const hourFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  hourCycle: 'h23',
});

/** The Berlin wall-clock hour of an instant, 0 to 23. */
export function berlinHour(instant: Date): number {
  return Number(hourFormatter.format(instant));
}

const partsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Berlin calendar date of an instant. */
export function berlinDate(instant: Date): IsoDate {
  return dateFormatter.format(instant);
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function berlinParts(instant: Date): WallClock {
  const parts = partsFormatter.formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value ?? '0');
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

/** Offset of Berlin wall-clock time from UTC at an instant, in ms. */
function berlinOffsetMs(instant: Date): number {
  const p = berlinParts(instant);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(instant.getTime() / 1000) * 1000;
}

/**
 * The instant the current Berlin calendar month began. Daylight-saving
 * changes happen on the last Sunday of March and October, never on the 1st,
 * so the offset at the UTC midnight of the 1st is the offset at Berlin midnight.
 */
export function berlinMonthStart(instant: Date): Date {
  const p = berlinParts(instant);
  const utcMidnight = Date.UTC(p.year, p.month - 1, 1);
  return new Date(utcMidnight - berlinOffsetMs(new Date(utcMidnight)));
}

/**
 * The instant a Berlin calendar day began. Daylight-saving changes happen at
 * night, after midnight, so the offset at the UTC midnight of the day is the
 * offset at Berlin midnight.
 */
export function berlinDayStart(date: IsoDate): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const utcMidnight = Date.UTC(y, m - 1, d);
  return new Date(utcMidnight - berlinOffsetMs(new Date(utcMidnight)));
}

/** Berlin date and time of an instant as "YYYY-MM-DD HH:MM". */
export function berlinDateTime(instant: Date): string {
  const p = berlinParts(instant);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${p.year}-${two(p.month)}-${two(p.day)} ${two(p.hour)}:${two(p.minute)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const SPOKEN_MONTHS: Record<Language, readonly string[]> = {
  en: MONTHS,
  de: ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.'],
  ru: ['янв.', 'февр.', 'мар.', 'апр.', 'мая', 'июн.', 'июл.', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'],
  uz: ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'],
};

/** A Berlin date and time as a sentence in `language` names it: "22 Dec, 16:54", with the year when it is not that of `now`. */
export function spokenDateTime(instant: Date, now: Date, language: Language): string {
  const p = berlinParts(instant);
  const two = (n: number): string => String(n).padStart(2, '0');
  const year = p.year === berlinParts(now).year ? undefined : p.year;
  return `${withYear(spokenDay(p.day, p.month, language), year, language)}, ${two(p.hour)}:${two(p.minute)}`;
}

function spokenDay(day: number, month: number, language: Language): string {
  const name = SPOKEN_MONTHS[language][month - 1]!;
  if (language === 'uz') return `${day}-${name}`;
  return `${day}${language === 'de' ? '.' : ''} ${name}`;
}

function withYear(date: string, year: number | undefined, language: Language): string {
  if (year === undefined) return date;
  return language === 'uz' ? `${year}-yil ${date}` : `${date} ${year}`;
}

/**
 * One calendar day, or a span of days with both ends included, as a sentence in `language` names it: "22 Dec",
 * "20 to 22 Dec". The year stands when it is not that of `now`, and on both ends of a span that crosses a new year.
 */
export function spokenDays(first: IsoDate, last: IsoDate, now: Date, language: Language): string {
  const [from, to] = [first, last].map((date) => {
    const [year, month, day] = date.split('-').map(Number) as [number, number, number];
    return { year, month, day };
  }) as [{ year: number; month: number; day: number }, { year: number; month: number; day: number }];
  const thisYear = berlinParts(now).year;
  const crosses = from.year !== to.year;
  const endYear = crosses || to.year !== thisYear ? to.year : undefined;
  const end = spokenDay(to.day, to.month, language);
  if (first === last) return withYear(end, endYear, language);
  // Within one month the month is named once, except in Uzbek, whose endings need it on both days.
  const shared = !crosses && from.month === to.month && language !== 'uz';
  const full = spokenDay(from.day, from.month, language);
  const start = withYear(shared ? `${from.day}${language === 'de' ? '.' : ''}` : full, crosses ? from.year : undefined, language);
  switch (language) {
    case 'en':
      return `${start} to ${withYear(end, endYear, language)}`;
    case 'de':
      return `${start} bis ${withYear(end, endYear, language)}`;
    case 'ru':
      return `${from.day === 2 ? 'со' : 'с'} ${start} по ${withYear(end, endYear, language)}`;
    case 'uz': {
      // The year of a span within one year leads it and is said once.
      const span = `${start}dan ${crosses ? withYear(end, endYear, language) : end}gacha`;
      return crosses ? span : withYear(span, endYear, language);
    }
  }
}

const londonFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/**
 * An instant as people read it on a card: "22 Dec 2026, 18:27 Berlin". With `uk` the time in the UK stands beside it:
 * "22 Dec 2026, 18:27 Berlin (17:27 UK)". The two clocks are an hour apart all year; shortly after a Berlin midnight
 * the UK is still on the day before, and the note says so.
 */
export function cardDateTime(instant: Date, uk = false): string {
  const p = berlinParts(instant);
  const two = (n: number): string => String(n).padStart(2, '0');
  const berlin = `${p.day} ${MONTHS[p.month - 1]} ${p.year}, ${two(p.hour)}:${two(p.minute)} Berlin`;
  if (!uk) return berlin;
  return `${berlin} (${londonFormatter.format(instant)} UK${p.hour === 0 ? ', the day before' : ''})`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** An instant in Berlin time with its weekday, as "Fri 29 Jan 2027, 10:00". */
export function weekdayDateTime(instant: Date): string {
  const p = berlinParts(instant);
  const two = (n: number): string => String(n).padStart(2, '0');
  const weekday = WEEKDAYS[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()]!;
  return `${weekday} ${p.day} ${MONTHS[p.month - 1]} ${p.year}, ${two(p.hour)}:${two(p.minute)}`;
}

/** Berlin time of day and UTC offset of an instant, as "HH:MM, UTC+01:00". */
export function berlinClockLabel(instant: Date): string {
  const p = berlinParts(instant);
  const two = (n: number): string => String(n).padStart(2, '0');
  const offsetMinutes = Math.round(berlinOffsetMs(instant) / 60000);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  return `${two(p.hour)}:${two(p.minute)}, UTC${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a well-formed, real calendar date. */
export function isIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const back = new Date(Date.UTC(y, m - 1, d));
  return back.getUTCFullYear() === y && back.getUTCMonth() === m - 1 && back.getUTCDate() === d;
}

const DATE_AND_TIME = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * A date as people read it, "25 Dec 2026", from "2026-12-25", "2026-12-25 18:00" (Berlin) or a timestamp. Anything
 * else stays as it is.
 */
export function readableDate(value: string): string {
  if (TIMESTAMP.test(value)) return cardDateTime(new Date(value));
  const match = DATE_AND_TIME.exec(value);
  if (!match || !isIsoDate(match[1]!)) return value;
  const [y, m, d] = match[1]!.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}${match[2] === undefined ? '' : `, ${match[2]}`}`;
}

/** The date `days` after a date. */
export function addDays(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * The instant `days` Berlin calendar days after `instant`, at the same Berlin wall-clock time. A wall time the
 * clocks skip (spring forward) lands an hour later; one they repeat (fall back) takes its first occurrence.
 * Chaining from the result keeps the shifted time (a 02:30 repeat that crossed the gap stays 03:30 afterwards);
 * callers that need the original wall time count from the first due time instead.
 */
export function addBerlinDays(instant: Date, days: number): Date {
  const p = berlinParts(instant);
  const wall = Date.UTC(p.year, p.month - 1, p.day + days, p.hour, p.minute, p.second) + (instant.getTime() % 1000);
  const early = berlinOffsetMs(new Date(wall - 2 * 3600 * 1000));
  const late = berlinOffsetMs(new Date(wall - early));
  // early < late: the wall time falls in the skipped hour, so the earlier offset places it an hour later.
  return new Date(wall - (early < late ? early : late));
}
