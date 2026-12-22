// Excel keeps dates and times as day numbers; only the number format of the cell tells them from other numbers.

export type DateKind = 'date' | 'datetime' | 'time' | 'elapsed';

/** Formats that every workbook has without declaring them. 27 to 36 and 50 to 58 are the East Asian ones. */
export function builtInDateKind(id: number): DateKind | null {
  if ((id >= 14 && id <= 17) || (id >= 27 && id <= 31) || id === 36 || (id >= 50 && id <= 54) || id === 57 || id === 58) return 'date';
  if ((id >= 18 && id <= 21) || (id >= 32 && id <= 35) || id === 45 || id === 47 || id === 55 || id === 56) return 'time';
  if (id === 22) return 'datetime';
  return id === 46 ? 'elapsed' : null;
}

/**
 * What a custom format shows, from its first section. Quoted and escaped text, colours, conditions and currency tags do
 * not count. An "m" is a month on its own and minutes next to hours or seconds.
 */
export function customDateKind(code: string): DateKind | null {
  let date = false;
  let month = false;
  let time = false;
  for (let i = 0; i < code.length && code[i] !== ';'; i += 1) {
    const char = code[i]!.toLowerCase();
    if (char === '"' || char === '[') {
      const end = code.indexOf(char === '"' ? '"' : ']', i + 1);
      if (end === -1) break;
      if (char === '[' && /^(?:h{1,9}|m{1,9}|s{1,9})$/i.test(code.slice(i + 1, end))) return 'elapsed';
      i = end;
    } else if (char === '\\' || char === '_' || char === '*') i += 1;
    else if (char === 'y' || char === 'd') date = true;
    else if (char === 'h' || char === 's') time = true;
    else if (char === 'm') month = true;
  }
  if (date) return time ? 'datetime' : 'date';
  if (time) return 'time';
  return month ? 'date' : null;
}

const DAY_SECONDS = 86_400;
/** 9999-12-31, the last day Excel knows. */
const LAST_DAY = Date.UTC(9999, 11, 31);

function two(value: number): string {
  return String(value).padStart(2, '0');
}

function clock(seconds: number): string {
  return `${two(Math.floor(seconds / 3600))}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
}

/** The calendar day of a day number, null when it has none. */
function isoDay(day: number, date1904: boolean): string | null {
  if (!date1904) {
    if (day === 0) return null;
    // The 1900 system has a 29 February 1900 that never was; every day after it is one number too high.
    if (day === 60) return '1900-02-29';
  }
  const start = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, day < 60 ? 31 : 30);
  const time = start + day * DAY_SECONDS * 1000;
  return time > LAST_DAY ? null : new Date(time).toISOString().slice(0, 10);
}

/** A stored day number as an ISO date or time, null when it is none and the number itself should be shown. */
export function isoDate(serial: number, kind: DateKind, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 0) return null;
  const total = Math.round(serial * DAY_SECONDS);
  if (kind === 'elapsed') return clock(total);
  const seconds = total % DAY_SECONDS;
  if (kind === 'time') return clock(seconds);
  const day = isoDay(Math.floor(total / DAY_SECONDS), date1904);
  if (day === null) return null;
  return kind === 'date' ? day : `${day}T${clock(seconds)}`;
}
