import type { InlineKeyboard } from 'grammy';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import * as copy from './copy';
import { addDays } from './dates';
import type { Recipient } from './directory';
import { firstName, isAssignedTo, isOpen, isRemoved } from './issues';
import { listKeyboard, reminderKeyboard, walkKeyboard, withApp } from './keyboards';
import type { TaskPosts } from './posts';
import type { SharedTasks } from './sharedTasks';
import type { IsoDate, PersonRecord, ReminderKind, ReminderRecord } from './types';

export interface WalkDeps {
  store: Store;
  linear: LinearClient;
  logger: Logger;
  doneStateName: string;
  posts: Pick<TaskPosts, 'links' | 'appLink' | 'appLinks'>;
  /** Says who else has a part of a task for several people. */
  shared: Pick<SharedTasks, 'others'>;
}

/** The person whose list it is, with the email of their tasks in Linear. */
export interface Walker extends Recipient {
  person: PersonRecord;
}

/** What the message shows after a press. */
export interface Screen {
  text: string;
  keyboard?: InlineKeyboard;
}

/** Whether the task still has the deadline it was listed for. An overdue task is listed under the day of asking. */
function hasMoved({ kind, dueDate }: ReminderRecord, issue: LinearIssue): boolean {
  if (kind === 'SNOOZE') return false;
  if (kind === 'OVERDUE') return issue.dueDate === null || issue.dueDate >= dueDate;
  return issue.dueDate !== dueDate;
}

/** What the task is on the day of the press, which may be days after the message. */
function kindNow({ kind, dueDate: slot }: ReminderRecord, { dueDate }: LinearIssue, today: IsoDate): ReminderKind {
  if (dueDate === null || (kind === 'SNOOZE' && slot === today)) return kind;
  if (dueDate === today) return 'DUE';
  return dueDate < today ? 'OVERDUE' : 'BEFORE';
}

/**
 * Going through the tasks of one morning message, one at a time in the same
 * message. The tasks are the delivered reminders of that message in the
 * database and the place is in the button, so a restart changes nothing and a
 * repeated press shows the same again. Each task is read from Linear when it
 * comes up; one that is finished, moved or no longer the person's is skipped
 * with a line that says so.
 */
export class Walk {
  constructor(private readonly deps: WalkDeps) {}

  /** The tasks of the message in its order; fewer than two mean it is no list. */
  tasks(personId: string, chatId: number, messageId: number): Promise<ReminderRecord[]> {
    return this.deps.store.listMessageReminders(personId, chatId, messageId);
  }

  /** The first task from place `from` on that is still the person's to do. `notes` go above it. Throws when Linear does not answer. */
  async show(walker: Walker, tasks: readonly ReminderRecord[], from: number, today: IsoDate, notes: readonly string[] = []): Promise<Screen> {
    const lines = [...notes];
    const handled = await this.handled(walker, today);
    for (let place = from; place < tasks.length; place += 1) {
      const task = tasks[place]!;
      const looked = await this.look(walker, task, handled);
      if (looked.issue === null) {
        lines.push(looked.note);
        continue;
      }
      const { issue } = looked;
      const others = await this.deps.shared.others(issue, walker.entry.telegramId);
      const links = await this.deps.posts.links(walker, [issue]);
      return {
        text: copy.walkText(place + 1, tasks.length, { issue, kind: kindNow(task, issue, today), ...(others === undefined ? {} : { others }) }, today, lines, links),
        keyboard: withApp(walkKeyboard(place + 1 < tasks.length ? place + 1 : null, { issueId: issue.id, url: issue.url }), this.deps.posts.appLink(issue))!,
      };
    }
    return { text: copy.walkEndText(lines), keyboard: walkKeyboard(null) };
  }

  /** What follows a press on the task at `place`: the next one, or, when Linear does not answer, only what the press did and the way on. */
  async after(walker: Walker, tasks: readonly ReminderRecord[], place: number, today: IsoDate, note: string): Promise<Screen> {
    try {
      return await this.show(walker, tasks, place + 1, today, [note]);
    } catch (error) {
      logError(this.deps.logger, error, 'reminder_walk_failed');
      return { text: copy.walkStalledText([note]), keyboard: walkKeyboard(place + 1) };
    }
  }

  /** The list again, without the tasks that are finished, moved or handled. Throws when Linear does not answer. */
  async list(walker: Walker, tasks: readonly ReminderRecord[], today: IsoDate): Promise<Screen> {
    const handled = await this.handled(walker, today);
    const looked = await Promise.all(tasks.map(async (task) => ({ task, issue: (await this.look(walker, task, handled)).issue })));
    const open = await Promise.all(
      looked.flatMap(({ task, issue }) => {
        if (issue === null) return [];
        return [this.deps.shared.others(issue, walker.entry.telegramId).then((others) => ({ kind: kindNow(task, issue, today), issue, ...(others === undefined ? {} : { others }) }))];
      }),
    );
    if (open.length === 0) return { text: copy.listEmptyText };
    const [first] = open;
    const issues = open.map(({ issue }) => issue);
    const links = await this.deps.posts.links(walker, issues);
    const keyboard =
      open.length === 1
        ? withApp(reminderKeyboard(first!.issue.id, first!.issue.url), this.deps.posts.appLink(first!.issue))
        : withApp(listKeyboard(), await this.deps.posts.appLinks(issues, links));
    return { text: copy.privateReminderText(open, today, [], links), keyboard: keyboard! };
  }

  /** The person's own earlier presses: mutes by reason, and the tasks put off until after today. */
  private async handled({ person }: Walker, today: IsoDate): Promise<{ stopped: Set<string>; done: Set<string>; snoozed: Set<string> }> {
    const mutes = await this.deps.store.listMutes(person.id);
    const snoozes = await this.deps.store.listSnoozes(person.id, addDays(today, 1));
    const muted = (reason: 'STOPPED' | 'DONE'): Set<string> => new Set(mutes.filter((mute) => mute.reason === reason).map((mute) => mute.issueId));
    return { stopped: muted('STOPPED'), done: muted('DONE'), snoozed: new Set(snoozes.filter((snooze) => snooze.sendOn > today).map((snooze) => snooze.issueId)) };
  }

  /** The task as it is in Linear now, or the line that says why it is skipped. */
  private async look(
    { entry, assigneeEmail }: Walker,
    task: ReminderRecord,
    handled: { stopped: Set<string>; done: Set<string>; snoozed: Set<string> },
  ): Promise<{ issue: LinearIssue } | { issue: null; note: string }> {
    const issue = await this.deps.linear.getIssue(task.issueId);
    const skip = (note: string): { issue: null; note: string } => ({ issue: null, note });
    if (issue === null || isRemoved(issue)) return skip(copy.goneNote(task));
    // From here on the words are the morning's: the title may have changed after the task went to somebody else.
    if (!isAssignedTo(issue, assigneeEmail)) return skip(copy.reassignedNote(task));
    if (!isOpen(issue, this.deps.doneStateName)) return skip(handled.done.has(task.issueId) ? copy.doneText(task, entry.name) : copy.alreadyClosedText(task));
    if (hasMoved(task, issue)) return skip(copy.movedNote(task, issue.dueDate));
    if (handled.stopped.has(task.issueId)) return skip(copy.stoppedText(task));
    if (handled.snoozed.has(task.issueId)) return skip(copy.snoozedText(firstName(entry.name), task));
    return { issue };
  }
}
