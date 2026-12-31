import { InlineKeyboard } from 'grammy';
import { addDays, type IsoDate } from '../clock';
import { NO_LINEAR_ACCOUNT } from '../copy';
import { escapeHtml } from '../text';
import { bold, link } from '../reminders/html';
import { localTime, type Zone } from './rules';
import type { Nudge, NudgeDropReason } from './types';

// Every word of asked reminders that is not a button of the reminders.

export const TAKE_BACK_PREFIX = 'u:';
export const TAKE_BACK_BUTTON = 'Take back';

export const takeBackKeyboard = (batch: string): InlineKeyboard => new InlineKeyboard().text(TAKE_BACK_BUTTON, `${TAKE_BACK_PREFIX}${batch}`);

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const parts = (date: IsoDate): { weekday: string; day: number; month: string } => {
  const at = new Date(`${date}T00:00:00.000Z`);
  return { weekday: WEEKDAYS[at.getUTCDay()]!, day: at.getUTCDate(), month: MONTHS[at.getUTCMonth()]! };
};

/** "8 January". */
export const longDay = (date: IsoDate): string => `${parts(date).day} ${parts(date).month}`;

/** "today 10:00", "tomorrow 10:00" or "Fri 2 Jan, 10:00", on the clock of `zone`. */
export function when(at: Date, now: Date, zone: Zone): string {
  const { date, minutes } = localTime(at, zone);
  const today = localTime(now, zone).date;
  const two = (n: number): string => String(n).padStart(2, '0');
  const time = `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
  if (date === today) return `today ${time}`;
  if (date === addDays(today, 1)) return `tomorrow ${time}`;
  const { weekday, day, month } = parts(date);
  return `${weekday} ${day} ${month.slice(0, 3)}, ${time}`;
}

export const joined = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

export const nudgeCopy = {
  header: 'Reminder',
  unchecked: 'Rais could not check this just now. Try again.',
  passed: 'That time has passed.',
  tooFar: 'A reminder is set at most 60 days ahead.',
  noTask: 'That task cannot be seen with your access.',
  unlinked: `Not set: ${NO_LINEAR_ACCOUNT}`,
  otherCountry: 'You can remind only on tasks of your own country.',
  closed: (identifier: string): string => `${identifier} is done or cancelled.`,
  nobody: (identifier: string): string => `Nobody is assigned to ${identifier}.`,
  notTheirs: (identifier: string): string => `${identifier} is not assigned to them.`,
  notAll: (identifier: string): string => `${identifier} is not open for everybody named.`,
  notStarted: (name: string): string => `${name} has not started Rais.`,
  notAllowed: (name: string): string => `You cannot remind ${name}.`,
  paused: (name: string): string => `${name} has reminders paused.`,
  already: (name: string, identifier: string, today: boolean): string =>
    today ? `${name} already has a reminder of ${identifier} today. Tomorrow morning is the next chance.` : `${name} already has a reminder of ${identifier} that day.`,
  full: (name: string, free: IsoDate | null): string => `${name} has 5 reminders that day already.${free === null ? '' : ` The next free day is ${longDay(free)}.`}`,
  /** One sentence for everybody whose time the hours moved, those with the same time named together. */
  moved: (people: readonly { name: string; at: string }[]): string => {
    const times = [...new Set(people.map(({ at }) => at))].map((at) => {
      const names = people.filter((person) => person.at === at).map(({ name }) => name);
      return `${joined(names)} ${names.length === 1 ? 'gets' : 'get'} it ${at}`;
    });
    return `${joined(times)}, as reminders go out from 8 to 21.`;
  },
  line: (names: readonly string[], title: string, at: string): string => `Remind ${joined(names)} of ${title}, ${at}`,
  takenBack: 'Reminder taken back.',
  nothingToTakeBack: 'Nothing left to take back.',
  reminded: 'Reminded',
  set: (at: string): string => `Reminder set for ${at}.`,
  notSet: 'Reminder not set.',
  notSent: (name: string, identifier: string, reason: NudgeDropReason): string => `⚠️ Reminder to ${name} about ${identifier} was not sent: ${DROPPED[reason]}.`,
  /** For an asker to whom the task is not open now. */
  notSentUnnamed: '⚠️ A reminder you asked for was not sent.',
};

const DROPPED: Readonly<Record<NudgeDropReason, string>> = {
  closed: 'the task is done or cancelled',
  moved: 'the task is with somebody else now',
  right: 'you may no longer remind them',
  paused: 'they have reminders paused',
  already: 'they were already reminded of it today',
  unreachable: 'Rais cannot write to them',
  late: 'it could not be sent on its day',
  left: 'somebody left UzSU',
};

/** The private message to whoever is reminded. `asker` is null for one's own reminder. */
export function nudgeText(asker: string | null, task: { identifier: string; title: string; url: string }, dueDate: IsoDate | null): string {
  const lead = asker === null ? 'Your reminder:' : `${escapeHtml(asker)} asks about`;
  return `${lead} ${link(task.url, task.identifier)} ${escapeHtml(task.title)}${dueDate === null ? '' : `, due ${longDay(dueDate)}`}`;
}

function status(row: Nudge): string {
  if (row.state === 'sent' || row.state === 'claimed') return `✅ ${nudgeCopy.reminded}`;
  if (row.state === 'canceled') return nudgeCopy.takenBack;
  if (row.state === 'dropped') return `⚠️ Not sent: ${DROPPED[row.reason!]}.`;
  return 'Waiting';
}

/** The card after its press, and every time one of its reminders moves on. */
export function nudgeCard(rows: readonly Nudge[]): string {
  const states = rows.map((row) => (rows.length === 1 ? status(row) : `${escapeHtml(row.name)}: ${status(row)}`));
  return [bold(nudgeCopy.header), '', escapeHtml(rows[0]!.line), '', ...states].join('\n');
}

/** The same card for an asker to whom the task is not open now: neither the task nor anybody of it. */
export function unnamedCard(rows: readonly Nudge[]): string {
  const states = rows.map((row) => (row.state === 'dropped' ? nudgeCopy.notSentUnnamed : status(row)));
  return [bold(nudgeCopy.header), '', ...new Set(states)].join('\n');
}
