import { DAYS_BEFORE, daysBetween, formatDayMonth, formatDueDate } from './dates';
import { orderTasks } from './issues';
import { withShownLabels } from '../linear/identifier';
import type { LinearIssue } from '../linear/types';
import { bold, cutTitle, escapeHtml, link, oneLine, truncate } from './html';
import type { IsoDate, IssueSnapshot, ReminderKind } from './types';

// Every word the reminder features say, in one place. English, British
// spelling. The wording is the Deadline Goose's, with the speaker changed to
// RaisBobo (the honk became a psst). Text that carries Linear or user data
// goes through escapeHtml (directly or via link) before it is sent in HTML
// parse mode.

/** Telegram allows 200 characters in the text of a callback answer. */
export const TOAST_MAX = 200;

export const MAX_TASKS_LISTED = 15;
const MAX_TITLE = 200;

/** The command menu of the Superheroes group: the commands that act on the sender. */
export const groupCommands = [
  { command: 'pause', description: 'Pause your reminders for a few days' },
  { command: 'resume', description: 'Switch your reminders back on' },
  { command: 'tasks', description: 'Your open Linear tasks' },
  { command: 'board', description: 'Refresh the board of this topic' },
  { command: 'whatsnew', description: 'What is new in Rais' },
  { command: 'help', description: 'What the commands do' },
];

export const groupHelp = [
  bold('Commands in this group'),
  'They act on you only, and the answer disappears after a minute.',
  '/pause: no reminders for 7 days, or 1 to 14 days with /pause 3d',
  '/resume: end your pause early',
  '/tasks: your open tasks',
  '/board: refresh the board of this topic',
  '/whatsnew: what is new in Rais (or a version such as 0.1)',
  '/help: this message',
].join('\n');

export const boardHint = 'Use /board in a department topic.';

export const button = {
  done: '✅ Done',
  gotIt: '👍 Got it',
  tomorrow: '💤 Tomorrow',
  stop: '🔕 Stop for this task',
  walk: 'Go through them',
  next: 'Next',
  backToList: 'Back to the list',
  openRais: 'Open Rais',
  openInLinear: 'Open in Linear',
  openInGroup: 'Open in group',
  openInRais: 'Open in Rais',
};

export const notForYou = 'This bot is for UzSU executives only.';

export function help(reminderHour: number, doneStateName: string): string {
  const hour = String(reminderHour).padStart(2, '0');
  return [
    bold('Task reminders'),
    `Every day at ${hour}:00 (Berlin time) you get one private message with your Linear tasks that are due in ${DAYS_BEFORE} days, due today, or late. Late ones come back every third day until they are done or moved. New tasks are announced here too.`,
    '',
    "If you have not pressed Start in the private chat, they are posted in your department's topic of the group instead.",
    '',
    `${escapeHtml(button.walk)} shows the tasks of a list one by one.`,
    '',
    'Under one task:',
    `• ${escapeHtml(button.done)} moves the task to ${bold(escapeHtml(doneStateName))} in Linear and adds a comment.`,
    `• ${escapeHtml(button.gotIt)} says you saw it; the reminders go on.`,
    `• ${escapeHtml(button.tomorrow)} repeats the reminder tomorrow at ${hour}:00.`,
    `• ${escapeHtml(button.stop)} switches reminders off for that task.`,
    '',
    'Commands:',
    '/tasks: your open tasks, soonest deadline first',
    '/pause: no reminders and no new-task messages for 7 days, or for 1 to 14 days with /pause 3d',
    '/resume: end the pause early',
    '/help: this message',
  ].join('\n');
}

export const tasksLinearDown = 'Linear is not reachable right now. Please try /tasks again in a few minutes.';
export const tasksNone = 'You have no open tasks in Linear.';

export interface TaskLine extends Pick<IssueSnapshot, 'identifier' | 'title' | 'url'> {
  dueDate: IsoDate | null;
}

export function tasksList(lines: readonly TaskLine[], total: number, today: IsoDate): string {
  const rows = lines.map((task) => {
    const label = task.dueDate
      ? `${formatDueDate(task.dueDate)}${task.dueDate < today ? ' (overdue)' : ''}`
      : 'no deadline';
    return `• ${label}: ${taskLink(task)}`;
  });
  const more = total > lines.length ? [`and ${total - lines.length} more in Linear`] : [];
  return [bold('Your open tasks'), ...rows, ...more].join('\n');
}

function taskLink(task: Pick<IssueSnapshot, 'identifier' | 'title' | 'url'>): string {
  return link(task.url, `${task.identifier} ${truncate(oneLine(task.title), MAX_TITLE)}`);
}

/** The task link of a message in the group: the title is cut short so the line stays on one row. */
function groupTaskLink(task: Pick<IssueSnapshot, 'identifier' | 'title' | 'url'>): string {
  return link(task.url, `${task.identifier} ${cutTitle(task.title)}`);
}

/** The second line of the day-after reminder: a nudge, not a reprimand. */
const OVERDUE_HINT = 'If not, maybe move the deadline in Linear.';

/** "tomorrow", or "in 3 days", counted from today. */
const inDays = (dueDate: IsoDate | null, today: IsoDate): string => {
  const days = dueDate === null ? DAYS_BEFORE : daysBetween(today, dueDate);
  return days === 1 ? 'tomorrow' : `in ${days} days`;
};

const KIND_LINE: Record<Exclude<ReminderKind, 'BEFORE'>, string> = {
  DUE: 'Due today',
  OVERDUE: 'Was this one finished?',
  SNOOZE: 'Snoozed from yesterday:',
};

/** Mentions the assignee on a line of their own, by Telegram id, so the mention keeps notifying after a username change. */
export function mention(name: string, telegramId: number): string {
  return `<a href="tg://user?id=${telegramId}">${escapeHtml(oneLine(name).split(' ')[0] ?? '')}</a>`;
}

export function reminderText(kind: ReminderKind, issue: IssueSnapshot, dueDate: IsoDate | null, mentionHtml: string, today: IsoDate, after: readonly string[] = []): string {
  return [
    `🕵️ ${bold(`Psst. ${kind === 'BEFORE' ? `Due ${inDays(dueDate, today)}` : KIND_LINE[kind]}`)}`,
    mentionHtml,
    groupTaskLink(issue),
    `Team: ${escapeHtml(oneLine(issue.teamName))} · ${dueDate ? `Due: ${formatDayMonth(dueDate)}` : 'No deadline'}`,
    ...after,
    ...(kind === 'OVERDUE' ? ['', OVERDUE_HINT] : []),
  ].join('\n');
}

/** What a message shrinks to when its task has left the person's open work and Telegram will not delete it. */
export function closedHonkText(honk: Pick<IssueSnapshot, 'identifier' | 'title' | 'url'>): string {
  return `✅ ${groupTaskLink(honk)} · closed in Linear`;
}

/** What a message shrinks to when a newer one replaced it and Telegram will not delete it. */
export function replacedHonkText(honk: Pick<IssueSnapshot, 'identifier' | 'title' | 'url'>): string {
  return `↪️ ${groupTaskLink(honk)} · see the newer reminder`;
}

/** What a message shrinks to when its task may no longer be shown in the chat and Telegram will not delete it: nothing of the task stays. */
export const movedHonkText = '↪️ This task has moved.';

/** One task of a person's morning message. */
export interface DueTask {
  issue: LinearIssue;
  kind: ReminderKind;
  /** The first names of the others, on a part of a task for several people. */
  others?: string[];
}

const PRIVATE_LINE: Record<Exclude<ReminderKind, 'BEFORE'>, string> = {
  DUE: 'Due today.',
  OVERDUE: 'Is this one finished?',
  SNOOZE: 'Back from yesterday.',
};

const privateLine = ({ kind, issue }: DueTask, today: IsoDate): string => (kind === 'BEFORE' ? `Due ${inDays(issue.dueDate, today)}.` : PRIVATE_LINE[kind]);

/** The order of the kinds in a list. */
const KIND_ORDER: readonly ReminderKind[] = ['DUE', 'BEFORE', 'OVERDUE', 'SNOOZE'];

function headingOf({ kind, issue }: DueTask, today: IsoDate): string {
  if (kind === 'BEFORE') {
    const when = inDays(issue.dueDate, today);
    return when.charAt(0).toUpperCase() + when.slice(1);
  }
  return { DUE: 'Today', OVERDUE: 'Late', SNOOZE: 'Back from yesterday' }[kind];
}

const COUNT_WORDS = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

/** The tasks in the order the morning message lists them. */
export function inMessageOrder(tasks: readonly DueTask[]): DueTask[] {
  return KIND_ORDER.flatMap((kind) => {
    const byIssue = new Map(tasks.filter((task) => task.kind === kind).map((task) => [task.issue, task]));
    return orderTasks([...byIssue.keys()]).map((issue) => byIssue.get(issue)!);
  });
}

/** The links to the posts about tasks in a group, by issue id. */
export type PostLinks = ReadonlyMap<string, string>;
const NO_POSTS: PostLinks = new Map();

function postLine({ id }: LinearIssue, posts: PostLinks): string[] {
  const url = posts.get(id);
  return url === undefined ? [] : [link(url, button.openInGroup)];
}

/** The last line of a morning message that is missing a workspace. */
const unreadLine = (workspaces: readonly string[]): string => `I could not read ${workspaces.map((label) => escapeHtml(withShownLabels(label))).join(' and ')} today.`;

/**
 * The morning message: the one task, or all of them by section, at most
 * MAX_TASKS_LISTED (Telegram allows 100 links and bold parts). `unread`: the
 * workspaces that did not answer. `posts`: the links to the posts about the
 * tasks in a group, by issue id.
 */
export function privateReminderText(tasks: readonly DueTask[], today: IsoDate, unread: readonly string[] = [], posts: PostLinks = NO_POSTS): string {
  const note = unread.length === 0 ? [] : [unreadLine(unread)];
  const [first] = tasks;
  if (tasks.length === 1 && first) return [taskCard(`PSST. ${privateLine(first, today)}`, first, posts), ...note].join('\n\n');
  const sections = new Map<string, string[]>();
  for (const task of inMessageOrder(tasks).slice(0, MAX_TASKS_LISTED)) {
    const { issue } = task;
    const heading = headingOf(task, today);
    sections.set(heading, [...(sections.get(heading) ?? []), `• ${groupTaskLink(issue)} · ${issue.dueDate ? formatDayMonth(issue.dueDate) : 'no deadline'}`, ...withLine(task.others), ...postLine(issue, posts)]);
  }
  const blocks = [...sections].map(([heading, lines]) => [bold(heading), ...lines].join('\n'));
  const more = tasks.length - MAX_TASKS_LISTED;
  return [`🕵️ ${bold(`PSST. ${COUNT_WORDS[tasks.length - 2] ?? tasks.length} things of yours.`)}`, ...blocks, ...(more > 0 ? [`and ${more} more in Linear`] : []), ...note].join('\n\n');
}

/** One task under its headline. */
function taskCard(headline: string, { issue, kind, others }: DueTask, posts: PostLinks): string {
  return [
    `🕵️ ${bold(headline)}`,
    groupTaskLink(issue),
    `${escapeHtml(oneLine(issue.team.name))} · ${issue.dueDate ? formatDueDate(issue.dueDate) : 'No deadline'}`,
    ...withLine(others),
    ...postLine(issue, posts),
    ...(kind === 'OVERDUE' ? ['', OVERDUE_HINT] : []),
  ].join('\n');
}

/** Most lines above a task about the ones before it; the rest are counted. */
const MAX_NOTES = 5;

function notesBlock(notes: readonly string[]): string[] {
  if (notes.length === 0) return [];
  const more = notes.length - MAX_NOTES;
  return [[...notes.slice(0, MAX_NOTES), ...(more > 0 ? [`and ${more} more done or moved`] : [])].join('\n')];
}

/** One task of a list, "1 of 3", under what became of the ones before it. */
export function walkText(place: number, total: number, task: DueTask, today: IsoDate, notes: readonly string[], posts: PostLinks = NO_POSTS): string {
  return [...notesBlock(notes), taskCard(`${place} of ${total}. ${privateLine(task, today)}`, task, posts)].join('\n\n');
}

/** Behind the last task of a list. */
export const walkEndText = (notes: readonly string[]): string => [...notesBlock(notes), `🕵️ ${bold('That was the last one.')}`].join('\n\n');

/** A press was carried out and the task after it could not be read. */
export const walkStalledText = (notes: readonly string[]): string => [...notesBlock(notes), 'Linear did not answer for the next one.'].join('\n\n');

/** The list when nothing on it is left. */
export const listEmptyText = `🕵️ ${bold('All of these are done or moved.')}`;

/** What became of a task on the list; the words are those of the morning, never a new title or a new assignee. */
export const goneNote = (issue: IssueSnapshot): string => `🗑 ${groupTaskLink(issue)} · no longer in Linear`;
export const reassignedNote = (issue: IssueSnapshot): string => `↪️ ${groupTaskLink(issue)} · no longer yours`;
export const movedNote = (issue: IssueSnapshot, dueDate: IsoDate | null): string =>
  `📅 ${groupTaskLink(issue)} · ${dueDate ? `moved to ${formatDueDate(dueDate)}` : 'deadline removed'}`;

/** Ends the first message a person ever gets. */
export const privateIntro = '<i>I write here when your Linear tasks need you. /pause stops me for a week.</i>';

/** What "Got it" leaves of the message: one line, no buttons. `dueDate` undefined leaves the date out. */
export function ackText(name: string, issue: IssueSnapshot, dueDate: IsoDate | null | undefined): string {
  const when = dueDate === undefined ? '' : ` · ${dueDate ? formatDueDate(dueDate) : 'no deadline'}`;
  return `👍 ${escapeHtml(name)} saw it: ${groupTaskLink(issue)}${when}`;
}

/** What "Tomorrow" leaves of the message: one line, no buttons. */
export function snoozedText(name: string, issue: IssueSnapshot): string {
  return `💤 ${escapeHtml(name)} snoozed ${groupTaskLink(issue)} until tomorrow`;
}

/** What "Done" leaves of the message: one line, no buttons. */
export function doneText(issue: Pick<IssueSnapshot, 'identifier' | 'title' | 'url'>, name: string): string {
  return `✅ ${groupTaskLink(issue)} · done by ${escapeHtml(oneLine(name).split(' ')[0] ?? '')}`;
}

/** What "Done" leaves when someone else had already closed the task: no name, nothing claimed. */
export function alreadyClosedText(issue: Pick<IssueSnapshot, 'identifier' | 'title' | 'url'>): string {
  return `✅ ${groupTaskLink(issue)} · already closed`;
}

/** What "Stop" leaves of the message: one line, no buttons. */
export function stoppedText(issue: Pick<IssueSnapshot, 'identifier' | 'title' | 'url'>): string {
  return `🔕 Reminders off · ${groupTaskLink(issue)}`;
}

export function newTaskText(issue: IssueSnapshot, dueDate: IsoDate | null, mentionHtml: string): string {
  return [
    `🕵️ Psst. ${bold('New task for you:')}`,
    mentionHtml,
    groupTaskLink(issue),
    `Team: ${escapeHtml(oneLine(issue.teamName))}`,
    dueDate ? `Due: ${formatDueDate(dueDate)}` : 'No deadline',
  ].join('\n');
}

/** "Bek", "Bek and Dilnoza", "Bek, Dilnoza and Aziz". */
export const joinNames = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** The line under a part of a task for several people: who else has one. */
const withLine = (others: readonly string[] = []): string[] => (others.length === 0 ? [] : [`With ${escapeHtml(joinNames(others))}`]);

/** A person on the post of a task for several people, as markup: their mention or their first name. */
export interface SharedName {
  html: string;
  done: boolean;
}

/** The one post of a task for several people: the new-task post with all of them on the mention line, ticked as they finish. */
export function sharedTaskText(issue: IssueSnapshot, dueDate: IsoDate | null, people: readonly SharedName[]): string {
  const { names, count } = sharedLines(people);
  return [newTaskText(issue, dueDate, names), ...count].join('\n');
}

/** The one reminder post of a day for such a task: the reminder with all of them on the mention line. */
export function sharedReminderText(kind: ReminderKind, issue: IssueSnapshot, dueDate: IsoDate, people: readonly SharedName[], day: IsoDate): string {
  const { names, count } = sharedLines(people);
  return reminderText(kind, issue, dueDate, names, day, count);
}

/** The people of such a post, the done ones ticked, and how many are done once one is. */
function sharedLines(people: readonly SharedName[]): { names: string; count: string[] } {
  const done = people.filter((person) => person.done).length;
  const names = people.map((person) => (person.done ? `✅ ${person.html}` : person.html)).join(', ');
  return { names, count: done === 0 ? [] : [`${done} of ${people.length} done`] };
}

/** The line to whoever asked, once the last part is done. */
export function sharedDoneText(task: Pick<IssueSnapshot, 'identifier' | 'title' | 'url'>, people: number): string {
  const all = people === 2 ? 'both' : `all ${COUNT_WORDS[people - 2]?.toLowerCase() ?? people}`;
  return `✅ ${groupTaskLink(task)}, done${people < 2 ? '' : ` by ${all}`}`;
}

export function privateNewTaskText(issue: IssueSnapshot, dueDate: IsoDate | null, others?: readonly string[]): string {
  return [
    `🕵️ ${bold('PSST. New task for you.')}`,
    groupTaskLink(issue),
    `${escapeHtml(oneLine(issue.teamName))} · ${dueDate ? formatDueDate(dueDate) : 'No deadline'}`,
    ...withLine(others),
  ].join('\n');
}

/** New tasks that are posted in their groups: one line per task, linked to its post. */
export function privateNewTaskPostsText(tasks: readonly { issue: IssueSnapshot; dueDate: IsoDate | null; postUrl: string; others?: readonly string[] | undefined }[]): string {
  const more = tasks.length - MAX_TASKS_LISTED;
  return [
    `🕵️ ${bold(tasks.length === 1 ? 'PSST. New task for you.' : `PSST. ${tasks.length} new tasks for you.`)}`,
    ...tasks
      .slice(0, MAX_TASKS_LISTED)
      .flatMap(({ issue, dueDate, postUrl, others }) => [`${groupTaskLink({ ...issue, url: postUrl })} · ${dueDate ? formatDueDate(dueDate) : 'No deadline'}`, ...withLine(others)]),
    ...(more > 0 ? [`and ${more} more in Linear`] : []),
  ].join('\n');
}

/** The post in the department topic when a person pauses; the mention puts it in their mentions. */
export const pausedPost = (mentionHtml: string, until: IsoDate): string => `⏸ ${mentionHtml} paused reminders until ${formatDueDate(until)}.`;
export const resumedPost = (mentionHtml: string): string => `▶️ ${mentionHtml}'s reminders are back.`;

export const pauseUsage = 'Use /pause for 7 days, or /pause 3d for 1 to 14 days.';
export function pauseConfirmed(until: IsoDate, reminderHour: number): string {
  return `Reminders are paused until ${formatDueDate(until)}, ${String(reminderHour).padStart(2, '0')}:00 Berlin time. No reminders and no new-task messages until then. /resume ends the pause early.`;
}
export const resumeConfirmed = 'Reminders are back on.';
export const notPaused = 'Reminders are not paused.';

export const doneComment = (name: string): string => `Marked done from Telegram by ${name}.`;

export const toast = {
  stale: 'This button is out of date.',
  done: 'Marked as done in Linear.',
  alreadyDone: 'This task is already done in Linear.',
  /** Refusal for anyone but the person the task is assigned to. */
  only: (firstName: string): string => truncate(`Only ${firstName} can do this.`, TOAST_MAX),
  issueGone: 'This task could not be found in Linear. Nothing was changed.',
  linearFailed: 'Linear did not answer. Nothing was changed. Please try again later.',
  /** Done was sent and Linear's answer was lost, so the task may have moved. */
  linearUnknown: 'Linear did not answer. Check the task in Linear before pressing again.',
  failed: 'Something went wrong. Nothing was changed. Please try again later.',
  stopped: 'Reminders are off for this task.',
  acknowledged: 'Noted.',
  snoozed: 'You will be reminded tomorrow.',
  noDoneState: (teamName: string, stateName: string): string =>
    truncate(`The team ${oneLine(teamName)} has no state named ${stateName}. Nothing was changed.`, TOAST_MAX),
};

// Department boards.

export const board = {
  inProgress: { emoji: '🛠', label: 'In progress' },
  inReview: { emoji: '👀', label: 'In review' },
  todo: { emoji: '📝', label: 'To do' },
  nothing: 'Nothing open. 🕵️',
};

export interface BoardLine extends Pick<IssueSnapshot, 'title' | 'url'> {
  /** First name of the assignee. */
  assignee: string;
  dueDate: IsoDate | null;
}

export interface BoardSection {
  heading: { emoji: string; label: string };
  /** The lines shown, at most the cap. */
  lines: BoardLine[];
  /** All tasks in the section. */
  total: number;
}

/** One task on one row: due date in bold (overdue marked), the title as the link, the assignee. */
function boardLine(line: BoardLine, today: IsoDate): string {
  const overdue = line.dueDate !== null && line.dueDate < today;
  const when = line.dueDate === null ? 'No date' : line.dueDate === today ? 'Today' : formatDayMonth(line.dueDate);
  return `${overdue ? '⚠️ ' : ''}${bold(when)} · ${link(line.url, cutTitle(line.title))} · ${escapeHtml(line.assignee)}`;
}

/** The board without its footer: the part whose change makes the message worth editing. Empty sections are left out. */
export function boardBody(department: { name: string }, sections: readonly BoardSection[], today: IsoDate): string {
  const open = sections.reduce((sum, section) => sum + section.total, 0);
  const title = `📋 ${bold(escapeHtml(oneLine(department.name).toUpperCase()))} · ${open} open`;
  const blocks = sections
    .filter((section) => section.total > 0)
    .map((section) =>
      [
        `${section.heading.emoji} ${bold(escapeHtml(section.heading.label))}`,
        ...section.lines.map((line) => boardLine(line, today)),
        ...(section.total > section.lines.length ? [`and ${section.total - section.lines.length} more in Linear`] : []),
      ].join('\n'),
    );
  return [title, ...(blocks.length > 0 ? blocks : [board.nothing])].join('\n\n');
}

export const boardFooter = (time: string): string => `<i>Updated ${time}</i>`;
