// What the pages of the tasks share: the names of statuses and priorities, their marks, initials and the days a deadline
// is chosen from, all counted as in Berlin.

import { icon } from './common.js?v=d2b1d9a14eb6';

/** What the pages say when the server's limit refused a call. */
export const LIMIT_LINE = 'Too many at once, try later';
/** Said where a task was asked about that Linear no longer gives this person. */
export const GONE_LINE = 'This task is not there any more.';

export const STATUS_NAMES = { progress: 'In progress', review: 'In review', todo: 'To do', backlog: 'Backlog', done: 'Done', canceled: 'Canceled' };
/** A status as every page says it: a team's own name, or the app's words where that name differs from them only in spelling. */
export function stateName(name) {
  const same = (words) => words.toLowerCase().replace(/[\s-]/g, '').replace('cancelled', 'canceled');
  return Object.values(STATUS_NAMES).find((words) => same(words) === same(name)) ?? name;
}
export const PRIORITY_NAMES = { 0: 'No priority', 1: 'Urgent', 2: 'High', 3: 'Medium', 4: 'Low' };
const PRIORITY_MARKS = { 0: 'none', 1: 'urgent', 2: 'high', 3: 'medium', 4: 'low' };

/** The mark of a status, as the list, the task and the choice of a status draw it. */
export function statusMark(status, size) {
  const mark = icon(`st-${status}`, size, '2.4');
  mark.attrs.class = `tkmark is-${status}`;
  return mark;
}

/** Whether the window is used with a mouse. */
export const finePointer = () => globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches === true;

/** A task in this status is over: it is never late and never the first one. */
export const isClosed = (status) => status === 'done' || status === 'canceled';

/** The part of a task for several people in this status counts as done: finished, or in review. */
export const isFinished = (status) => status === 'done' || status === 'review';

/** Priority marks carry no colour. */
export function priorityMark(priority, size = 16) {
  const mark = icon(`pr-${PRIORITY_MARKS[priority] ?? 'none'}`, size);
  mark.attrs.class = 'ta-pr';
  return mark;
}

/** The first letter or digit of each of the first two words that have one. */
export const initials = (name) =>
  String(name ?? '')
    .split(/\s+/)
    .flatMap((word) => word.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? [])
    .slice(0, 2)
    .join('');

/** Today as the server counts what is late. */
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());

/** The day `days` after this one, both `YYYY-MM-DD`. */
export function addDays(day, days) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The first Monday after this day. */
export const nextMonday = (day) => addDays(day, (8 - new Date(`${day}T00:00:00Z`).getUTCDay()) % 7 || 7);

export const weekday = (day) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${day}T00:00:00Z`));

/** How many days late a due day is on `now`; 0 when it is not. */
export const lateDays = (due, now) => (due === null || due >= now ? 0 : Math.round((Date.parse(now) - Date.parse(due)) / 86_400_000));

/**
 * A task as it was read with what was changed since lying over it (`over`), and how late that leaves it on `day`. The
 * list, its first card and the menu of a task all take it from here.
 */
export function mergedTask(task, over, day) {
  const due = 'due' in over ? over.due : task.due;
  const status = over.state?.key ?? task.status;
  return {
    ...task,
    due,
    status,
    late: isClosed(status) ? 0 : lateDays(due, day),
    priority: over.priority ?? task.priority,
    urgent: over.priority === undefined ? task.urgent : over.priority === 1,
    title: over.title ?? task.title,
    ...(over.labels === undefined ? {} : { labels: over.labels }),
  };
}
