import type { Api } from 'grammy';
import type { Clock } from '../clock';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import { People } from '../people';
import type { Store } from '../store/types';
import { newTaskText, privateNewTaskText } from './copy';
import { isQuietHour } from './dates';
import { departmentOf, isGroupTask, workspaceOf, type DepartmentEntry, type DepartmentsConfig } from './departments';
import { reminderDirectory, type Recipient } from './directory';
import type { LinearUsers } from './dueReads';
import type { HonkService } from './honks';
import { isOpen, listAssigned, snapshotOf } from './issues';
import { reminderKeyboard } from './keyboards';
import { endExpiredPause, isPaused, mentionOf } from './pauses';
import { sendInGroup, sendPrivately } from './privateSend';
import type { ExecGate, Member } from './members';
import { liftDoneMutes } from './reminders';
import { loadRoster } from './roster';
import type { IssueSnapshot } from './types';

export interface NewTaskServiceOptions {
  store: Store;
  linear: LinearClient;
  api: Pick<Api, 'sendMessage' | 'deleteMessage'>;
  people: People;
  /** The only person served, in owner mode. */
  only?: number;
  /** The Linear users, which tie a person to the assignee of their tasks. */
  users: Pick<LinearUsers, 'read'>;
  logger: Logger;
  clock: Clock;
  doneStateName: string;
  /** Where announcements go. */
  departments: DepartmentsConfig;
  /** Keeps track of the messages posted, so that old ones are removed. */
  honks: HonkService;
  /** With the access register: only execs in the reminders group are read from Linear and written to. */
  execGate?: ExecGate;
  botUsername: () => string | undefined;
}

/** What one poll did, in counts only. */
export interface NewTaskSummary {
  people: number;
  /** People left out because they paused their reminders. */
  paused: number;
  /** People left out because the access register denies them as an exec in the reminders group; a failed lookup counts under failures. */
  withheld: number;
  /** Notices that reached nobody: the person has not started the bot, and the task cannot go to a department topic. */
  unreached: number;
  /** People whose existing issues were recorded silently. */
  seeded: number;
  /** People who cannot be tied to one Linear user (yet), left as they are until they can. */
  unresolved: number;
  /** Private notices sent. */
  announced: number;
  /** Notices posted in a department topic instead. */
  posted: number;
  /** New tasks kept for later because of the quiet hours. */
  held: number;
  failures: number;
}

/**
 * Announces an issue newly assigned to a person of config/people.json in
 * private, or, when they have not started the bot, in the topic of their
 * department. A person's first poll only
 * records their current issues, so nobody is flooded; from then on an issue
 * the bot has not seen assigned to them is announced once. Announcing is
 * claim-then-send, like the reminders: the (person, issue) slot is taken
 * first and freed when the message was not delivered. Nothing is posted
 * between 22:00 and 08:00 Berlin time; such issues stay unseen and go out at
 * the first poll after 08:00.
 */
export class NewTaskService {
  constructor(private readonly options: NewTaskServiceOptions) {}

  async run(): Promise<NewTaskSummary> {
    const { store, people, only, logger, clock, departments } = this.options;
    const now = clock();
    const quiet = isQuietHour(now);
    const summary: NewTaskSummary = { people: 0, paused: 0, withheld: 0, unreached: 0, seeded: 0, unresolved: 0, announced: 0, posted: 0, held: 0, failures: 0 };
    const execGate = this.options.execGate;
    const roster = await loadRoster({ store, people: only === undefined ? people : new People(people.all.filter((person) => person.telegramId === only)), logger, ...(execGate ? { gate: { execGate, chatId: departments.chatId } } : {}) });
    summary.failures += roster.failures;
    summary.withheld += roster.withheld;
    const recipients = await this.recipients().catch((error: unknown) => {
      logError(logger, error, 'new_task_users_failed');
      return null;
    });
    for (const member of roster.members) {
      summary.people += 1;
      try {
        await endExpiredPause({ store, api: this.options.api, departments, logger }, member.person, member.entry, now);
        if (recipients === null) {
          summary.failures += 1;
          continue;
        }
        // Someone Linear does not know has no tasks to record yet. Seeding them now would announce
        // every task they already have as new on the day their account appears, so wait for it.
        const recipient = recipients.get(member.entry.telegramId);
        if (recipient === undefined) {
          summary.unresolved += 1;
          continue;
        }
        await this.pollPerson(member, recipient.assigneeEmail, quiet, isPaused(member.person, now), summary);
      } catch (error) {
        logError(logger, error, 'new_task_poll_failed');
        summary.failures += 1;
      }
    }
    logger.info({ event: 'new_task_poll', ...summary }, 'new task poll finished');
    return summary;
  }

  /** The people the daily run would write to, by Telegram id. */
  private async recipients(): Promise<Map<number, Recipient>> {
    const { store, people, users } = this.options;
    const { recipients } = await reminderDirectory({ store, people, users: await users.read() });
    return new Map(recipients.map((recipient) => [recipient.entry.telegramId, recipient]));
  }

  private async pollPerson(
    member: Member,
    assigneeEmail: string,
    quiet: boolean,
    paused: boolean,
    summary: NewTaskSummary,
  ): Promise<void> {
    const { store, linear, clock, doneStateName } = this.options;
    const { person } = member;
    const mine = await listAssigned(linear, assigneeEmail);
    // The daily run reads only tasks with a due date, so a task reopened without one is noticed here.
    await liftDoneMutes(store, person.id, mine, doneStateName);

    if (!person.seededAt) {
      await store.seedSeen(person.id, mine.map((issue) => issue.id), clock());
      summary.seeded += 1;
      return;
    }

    // While paused nothing is announced and nothing is forgotten: the tasks stay unseen and go out after the pause.
    if (paused) {
      summary.paused += 1;
      return;
    }

    const seen = await store.seenIssueIds(person.id);
    // An issue that left the person (reassigned, closed) is forgotten, so coming back counts as new.
    // A workspace that answered with nothing for this person is not trusted (user deactivated, removed from the workspace, key lost team access): its seen rows are kept, or its whole backlog would be announced again when its list returns. Only ids of workspaces that returned at least one issue are pruned.
    const answering = new Set(mine.map((issue) => workspaceOf(issue.id)));
    const keep = new Set(mine.map((issue) => issue.id));
    for (const id of seen) if (!answering.has(workspaceOf(id))) keep.add(id);
    await store.pruneSeen(person.id, [...keep]);
    for (const issue of mine) {
      if (seen.has(issue.id)) continue;
      if (!isOpen(issue, doneStateName)) {
        // Already in review or finished: never announced.
        await store.markSeen(person.id, issue.id);
        continue;
      }
      if (quiet) {
        summary.held += 1;
        continue;
      }
      await this.announce(member, issue, summary);
    }
  }

  private async announce(member: Member, issue: LinearIssue, summary: NewTaskSummary): Promise<void> {
    const { store, departments } = this.options;
    const { person, entry } = member;
    const snapshot = snapshotOf(issue);
    if (!(await store.claimSeen(person.id, snapshot))) return;
    const result = await sendPrivately(
      this.options,
      { telegramId: entry.telegramId, personId: person.id },
      privateNewTaskText(snapshot, issue.dueDate),
      reminderKeyboard(issue.id, snapshot.url),
    ).catch(async (error: unknown) => {
      await store.releaseSeen(person.id, issue.id);
      throw error;
    });
    if (result.outcome === 'sent') {
      summary.announced += 1;
      await this.recordNotice(person.id, issue.id, entry.telegramId, result.messageId);
      return;
    }
    if (result.outcome === 'refused') {
      await store.releaseSeen(person.id, issue.id);
      summary.failures += 1;
      return;
    }
    // Possibly delivered: never announced a second time.
    if (result.outcome === 'uncertain') return;
    const department = departmentOf(departments, entry.linearEmail);
    if (department && isGroupTask(departments, issue.id)) await this.postInGroup(member, department, issue, snapshot, summary);
    else summary.unreached += 1;
  }

  /** The buttons under the message find their person through this record. */
  private async recordNotice(personId: string, issueId: string, chatId: number, messageId: number): Promise<void> {
    await this.options.store.recordAnnouncement(personId, issueId, chatId, messageId).catch((error: unknown) => {
      logError(this.options.logger, error, 'new_task_record_failed');
    });
  }

  private async postInGroup(member: Member, department: DepartmentEntry, issue: LinearIssue, snapshot: IssueSnapshot, summary: NewTaskSummary): Promise<void> {
    const { store, clock, departments } = this.options;
    const { person, entry } = member;
    const { chatId } = departments;
    const result = await sendInGroup(this.options, { chatId, topicId: department.topicId }, newTaskText(snapshot, issue.dueDate, mentionOf(entry)), snapshot);
    if (result.outcome === 'sent') {
      summary.posted += 1;
      await this.recordNotice(person.id, issue.id, chatId, result.messageId);
      const { identifier, title, url } = snapshot;
      await this.options.honks.record({ chatId, messageId: result.messageId, personId: person.id, issueId: issue.id, kind: 'NEW_TASK', identifier, title, url, postedAt: clock() });
      return;
    }
    if (result.outcome === 'refused') {
      await store.releaseSeen(person.id, issue.id);
      summary.failures += 1;
    }
    // A bot that was removed from the group is not asked again every five minutes, and a post that may be out is never repeated.
    if (result.outcome === 'unreachable') summary.unreached += 1;
  }
}
