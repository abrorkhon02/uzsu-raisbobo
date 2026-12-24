import { TIME_ZONE } from '../clock';
import { briefText } from '../copy';
import { DAYS_BEFORE } from '../reminders/dates';
import { safeUrl } from '../reminders/html';
import { singleLine } from '../text';
import type { BriefCard, BriefData, BriefIssueLine, BriefMeeting, BriefTeamGroup } from './types';

const LONDON = 'Europe/London';
/** Rows of one section; the rest is a count. */
const ROWS = 8;
const SPECIAL = /[\\`*_[\]>#~|]/g;

/** Ends the date line of a card. It shows nothing, and no other answer opens with it. */
const CARD_MARK = '\u2060';
const CARD_HEAD = new RegExp(`^### [^\\n]*${CARD_MARK}(?:\\n|$)`);

/** Whether every bracket has its partner; the page ends the label of a link at one that has none, escaped or not. */
function paired(value: string): boolean {
  let open = 0;
  for (const mark of value.replace(/[^[\]]/g, '')) if ((open += mark === '[' ? 1 : -1) < 0) return false;
  return open === 0;
}

/** Text from outside that stays text: no markup, and an address in it is no link, which the word joiner takes care of. */
function plain(value: string): string {
  const line = singleLine(value);
  return (paired(line) ? line : line.replaceAll('[', '\uFF3B').replaceAll(']', '\uFF3D')).replace(SPECIAL, '\\$&').replace(/https?:(?=\/\/)/g, '$&\u2060');
}
const days = (count: number): string => `${count} ${count === 1 ? 'day' : 'days'}`;

/** "10:00" where the reader is: London for the UK, Berlin for everyone else. */
export function meetingTime(meeting: BriefMeeting, uk: boolean): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: uk ? LONDON : TIME_ZONE, hour: '2-digit', minute: '2-digit' }).format(meeting.startAt);
}

/**
 * The brief as the app shows it: the date, then a list per section. A row starts with its time in bold and ends with its
 * detail in italics, which the page puts to the left and under the title. Every value from outside is escaped.
 */
export function briefCard(data: BriefData, now: Date): BriefCard {
  const linked = (title: string, address: string | null): string => {
    const url = address === null ? null : safeUrl(address);
    return url === null || /[()\s]/.test(url) ? plain(title) : `[${plain(title)}](${url})`;
  };
  const row = (title: string, address: string | null, detail?: string): string => `- ${linked(title, address)}${detail === undefined ? '' : ` *${plain(detail)}*`}`;
  const section = (name: string, rows: readonly string[], more = 0): string[] => {
    const left = more + Math.max(0, rows.length - ROWS);
    return rows.length === 0 ? [] : [`#### ${name}\n${[...rows.slice(0, ROWS), ...(left > 0 ? [`- ${left} more`] : [])].join('\n')}`];
  };
  const issues = (name: string, groups: readonly BriefTeamGroup[], age?: (line: BriefIssueLine) => number | undefined): string[] => {
    const lines = groups.flatMap((group) => group.lines).toSorted((a, b) => (age?.(b) ?? 0) - (age?.(a) ?? 0));
    const rows = lines.map((line) => {
      const count = age?.(line);
      return row(line.title, line.url, count === undefined ? undefined : days(count));
    });
    return section(name, rows, groups.reduce((sum, group) => sum + group.more, 0));
  };

  const { linear, today } = data;
  const repos = data.github.repos;
  const sections = [
    ...section(briefText.card.today, (today?.meetings ?? []).map((meeting) => `- **${meetingTime(meeting, today?.uk === true)}** ${linked(meeting.title, meeting.meetLink)}`)),
    ...(linear === null
      ? []
      : [
          ...issues(briefText.headings.dueToday, [...linear.dueToday, ...linear.snoozed]),
          ...issues(briefText.card.late, linear.overdue, (line) => line.daysLate),
          ...issues(briefText.card.soon(DAYS_BEFORE), linear.dueSoon),
          ...issues(briefText.headings.stuck, linear.stuck, (line) => line.daysStuck),
        ]),
    ...section(briefText.card.review, repos.flatMap((repo) => repo.reviews.map((pull) => row(pull.title, pull.url, pull.author)))),
    ...section(briefText.card.also, notes(data).map((note) => `- ${plain(note)}`)),
  ];
  const date = new Intl.DateTimeFormat('en-GB', { timeZone: today?.uk === true ? LONDON : TIME_ZONE, weekday: 'long', day: 'numeric', month: 'long' });
  const parts = Object.fromEntries(date.formatToParts(now).map(({ type, value }) => [type, value]));
  const head = `### ${parts.weekday}, ${parts.day} ${parts.month}${CARD_MARK}`;
  return { markdown: [head, ...(sections.length === 0 ? [briefText.card.nothing] : sections)].join('\n\n') };
}

/** Whether an answer is the brief card, which its reader gets whole however busy the day is. */
export const isBriefCard = (markdown: string): boolean => CARD_HEAD.test(markdown);

/** What is not a task: services that need a look, and what could not be read. */
function notes({ linear, today, github, health, mail, unreached = [] }: BriefData): string[] {
  const { headings, unreadable, card } = briefText;
  return [
    ...(today !== undefined && !today.complete ? [card.meetingsOpen] : []),
    ...(linear === null ? [`${headings.linear} ${unreadable}`] : linear.workspaces.some(({ matched }) => !matched) ? [card.unmatched] : []),
    ...(mail?.mailboxes ?? []).flatMap(({ label, unread }) => (unread === null ? [`${headings.mail} ${label} ${unreadable}`] : unread.unread === 0 ? [] : [`${headings.mail} ${label}: ${unread.unread} unread`])),
    ...github.repos.flatMap(({ repo, ok, ciFailing, branch }) => (!ok ? [`${repo} ${unreadable}`] : ciFailing ? [`${repo}: checks fail on ${branch ?? 'the main branch'}`] : [])),
    ...(health === null ? [`${headings.health} ${unreadable}`] : health.filter(({ ok }) => !ok).map(({ label, detail }) => `${label} ${detail}`)),
    ...(unreached.length === 0 ? [] : [card.unreached(unreached.join(', '))]),
  ];
}
