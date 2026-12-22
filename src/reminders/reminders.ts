import { randomUUID } from 'node:crypto';
import type { Api } from 'grammy';
import { GrammyError } from 'grammy';
import type { AccessStatus } from '../access';
import type { Clock } from '../clock';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import { inMessageOrder, privateReminderText, reminderText, type DueTask } from './copy';
import { berlinDate, berlinMinutesOfDay, reminderKindFor } from './dates';
import { departmentOf, type DepartmentEntry, type DepartmentsConfig } from './departments';
import { reminderDirectory, type Recipient } from './directory';
import { DueReader, type DueRead } from './dueReads';
import type { HonkService } from './honks';
import { HTML_OPTIONS } from './html';
import { isAssignedTo, isOpen, listAssigned, snapshotOf } from './issues';
import { listKeyboard, reminderKeyboard } from './keyboards';
import type { ExecGate, Member } from './members';
import { morningOf, noteUnreached, runKey, takeOver } from './morningBrief';
import { endExpiredPause, isPaused, mentionOf } from './pauses';
import { groupKeyboard, sendPrivately } from './privateSend';

/** After a run with failures, the next attempt waits at least this long. */
export const RETRY_DELAY_MS = 10 * 60 * 1000;

export { runKey };

/** The job-run key of one person's reminders on one Berlin day. */
export const personKey = (date: string, personId: string): string => `reminders:${date}:${personId}`;

/** Written at the first start in a mode, for good. */
export const startedKey = (mode: ReminderMode): string => `reminders-started:${mode}`;

/** `owner`: only the register's owner, in private. `all`: everyone, with the department topics as the way back. */
export type ReminderMode = 'owner' | 'all';

const REGISTER_LIMIT = 5000;

/**
 * Ends the Done mutes whose task is open again under another due date than
 * the one it had at the press (a task that gained or lost a date counts as
 * changed). A task still in the done state, closed, or back with the same
 * date stays muted; Stop mutes are never touched.
 */
export async function liftDoneMutes(store: Store, personId: string, issues: LinearIssue[], doneStateName: string): Promise<void> {
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  for (const mute of await store.listMutes(personId)) {
    if (mute.reason !== 'DONE') continue;
    const issue = byId.get(mute.issueId);
    if (issue && isOpen(issue, doneStateName) && issue.dueDate !== mute.dueDate) {
      await store.unmuteIssue(personId, mute.issueId);
    }
  }
}

export interface RunSummary {
  /** The Berlin date the run was for. */
  date: string;
  /** People with something due who may use the bot and have not paused. */
  people: number;
  /** People left out because two of them match one Linear user, or nothing proves the match. */
  unproven: number;
  /** People left out because they paused their reminders. */
  paused: number;
  /** People left out because the access register denies them; a failed lookup counts under failures. */
  withheld: number;
  /** People who had the morning brief instead. */
  briefed: number;
  /** People who wait for a workspace that did not answer, or for a morning brief that may still come. */
  waiting: number;
  /** Private messages sent, one per person. */
  sent: number;
  /** Posts in a department topic, one per task, for people who cannot be reached in private. */
  posted: number;
  /** People who got nothing at all: not reachable in private, and no post in a department topic either. */
  unreached: number;
  /** Messages whose connection broke halfway; never repeated. */
  uncertain: number;
  /** People who already had their reminders today. */
  duplicates: number;
  /** Workspaces and people that failed and are tried again. */
  failures: number;
}

export interface ReminderServiceOptions {
  store: Store;
  linear: LinearClient;
  /** One client per workspace, for reads that survive the failure of another. */
  workspaces: readonly LinearClient[];
  api: Pick<Api, 'sendMessage' | 'deleteMessage'>;
  people: People;
  logger: Logger;
  clock: Clock;
  doneStateName: string;
  reminderHour: number;
  mode: ReminderMode;
  /** The register's owner; the only recipient in owner mode. */
  owner?: number;
  /** In `all` mode these people have the morning brief instead, on every day it brings their tasks. */
  briefRecipients: readonly number[];
  /** The Berlin hour of the morning brief. */
  briefHour: number;
  /** The department topics; without departments nothing is posted in the group. */
  departments: DepartmentsConfig;
  /** Keeps track of the messages posted, so that old ones are removed. */
  honks: HonkService;
  /** Whether a person may use the bot right now, asked past the cache. */
  mayUse: (telegramId: number) => Promise<AccessStatus>;
  /** With the access register: only an exec in the reminders group is posted there. */
  execGate?: ExecGate;
  botUsername: () => string | undefined;
}

type Delivery = 'done' | 'retry';

/** What claiming one person's tasks came to. */
interface Claimed {
  claims: string[];
  tasks: DueTask[];
  /** Slots an earlier run already holds. */
  taken: number;
  /** Ids of the issues whose claim could not be written. */
  failed: Set<string>;
}

/**
 * The daily reminder run: one private message per person with every open task
 * that is due in three days, due today, or overdue on a day it is asked about
 * (see reminderKindFor), and the snoozed ones. Someone who has not started the
 * bot gets one post per task in their department's topic instead.
 *
 * Claim-then-send: the person's day and each (person, issue, kind, date) slot
 * are written first and freed only when the message was certainly not
 * delivered. A crash between claim and send loses that person's reminders of
 * the day rather than sending them twice.
 */
export class ReminderService {
  private chain: Promise<unknown> = Promise.resolve();
  private lastFailedAttempt: number | null = null;
  private started = false;
  private readonly reader: DueReader;

  constructor(private readonly options: ReminderServiceOptions) {
    this.reader = new DueReader(options.workspaces, options.logger);
  }

  /**
   * Runs when the day's run is owed (the reminder hour has begun and no run
   * has completed today, by the day's job-run row), and does nothing otherwise. Called once at
   * startup, which is the catch-up, and by a timer every minute, which
   * starts the regular run and repeats one that had failures. Calls never
   * overlap. Returns the summary, or null when no run was owed. The first
   * start ever in a mode, when it falls after the hour, sends nothing that
   * day: the previous bot has already written to people.
   */
  runIfDue(): Promise<RunSummary | null> {
    return this.serial(async () => {
      const { store, clock, reminderHour } = this.options;
      const now = clock();
      await this.firstStart(now);
      if (berlinMinutesOfDay(now) < reminderHour * 60) return null;
      if (this.lastFailedAttempt !== null && now.getTime() - this.lastFailedAttempt < RETRY_DELAY_MS) return null;
      // The day's job-run row is the guard: a new key claims the run, a failed one is retried,
      // a finished or running one means the day is done or in hand.
      const key = runKey(berlinDate(now));
      if (!(await store.claimJobRun(key, now)) && !(await store.retryJobRun(key, now))) return null;
      let summary: RunSummary;
      try {
        summary = await this.execute(now);
      } catch (error) {
        await store.failJobRun(key).catch((failure: unknown) => logError(this.options.logger, failure, 'reminder_run_state_failed'));
        throw error;
      }
      if (summary.failures === 0) {
        this.lastFailedAttempt = null;
        await store.finishJobRun(key, clock());
      } else {
        this.lastFailedAttempt = now.getTime();
        await store.failJobRun(key);
      }
      return summary;
    });
  }

  /** One run for the current Berlin date, whether or not it is owed. Does not touch the last-run date. */
  run(): Promise<RunSummary> {
    return this.serial(() => this.execute(this.options.clock()));
  }

  /** Resolves when every run queued so far has finished, however it ended. */
  idle(): Promise<void> {
    return this.chain.then(() => undefined);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.chain.then(work, work);
    this.chain = result.catch(() => undefined);
    return result;
  }

  private async firstStart(now: Date): Promise<void> {
    if (this.started) return;
    const { store, mode, reminderHour, logger } = this.options;
    if ((await store.jobRunStatus(startedKey(mode))) === null) {
      if (berlinMinutesOfDay(now) >= reminderHour * 60) {
        const key = runKey(berlinDate(now));
        if ((await store.claimJobRun(key, now)) || (await store.retryJobRun(key, now))) await store.finishJobRun(key, now);
        logger.info({ event: 'reminders_start_tomorrow' }, 'first start after the reminder hour: reminders begin tomorrow');
      }
      await store.finishJobRuns([startedKey(mode)], now);
    }
    this.started = true;
  }

  private async execute(now: Date): Promise<RunSummary> {
    const { store, people, logger, mode, owner } = this.options;
    const today = berlinDate(now);
    const summary: RunSummary = { date: today, people: 0, unproven: 0, paused: 0, withheld: 0, briefed: 0, waiting: 0, sent: 0, posted: 0, unreached: 0, uncertain: 0, duplicates: 0, failures: 0 };
    const read = await this.reader.read(today);
    summary.failures += read.failed.length;
    const waits = await this.waiting(read);
    const directory = await reminderDirectory({ store, people, users: read.users });
    summary.unproven = directory.unproven;
    for (const recipient of directory.recipients) {
      const { telegramId } = recipient.entry;
      if (mode === 'owner' && telegramId !== owner) continue;
      await this.liftMutes(recipient);
      if (waits(recipient)) {
        summary.waiting += 1;
        continue;
      }
      try {
        if (!(await this.reminds(recipient, today, now, summary))) continue;
        await this.remindPerson(recipient, read.tasks.get(recipient.assigneeEmail) ?? [], today, now, summary);
      } catch (error) {
        logError(logger, error, 'reminder_person_failed');
        summary.failures += 1;
      }
    }
    logger.info({ event: 'reminder_run', ...summary }, 'reminder run finished');
    return summary;
  }

  /** Ends the Done mutes of tasks reopened without a deadline, which the read of due tasks does not see. */
  private async liftMutes({ entry, assigneeEmail }: Recipient): Promise<void> {
    const { store, linear, logger, doneStateName } = this.options;
    try {
      const person = await store.findPersonByEmail(entry.linearEmail);
      if (person === null || !(await store.listMutes(person.id)).some((mute) => mute.reason === 'DONE')) return;
      await liftDoneMutes(store, person.id, await listAssigned(linear, assigneeEmail), doneStateName);
    } catch (error) {
      logError(logger, error, 'reminder_mute_lift_failed');
    }
  }

  private hasBrief(telegramId: number): boolean {
    return this.options.mode === 'all' && this.options.briefRecipients.includes(telegramId);
  }

  /** Whether this run looks after the person, or the morning brief does. */
  private async reminds({ entry }: Recipient, today: string, now: Date, summary: RunSummary): Promise<boolean> {
    if (!this.hasBrief(entry.telegramId)) return true;
    const { store, briefHour } = this.options;
    const morning = await morningOf(store, entry.telegramId, now, briefHour);
    if (morning === 'reminder') return true;
    if (morning === 'wait') {
      // A failure keeps the run open, so the next attempt asks again.
      summary.waiting += 1;
      summary.failures += 1;
      return false;
    }
    summary.briefed += 1;
    // The brief showed the tasks put off until today, so they are over.
    const person = await store.findPersonByEmail(entry.linearEmail);
    if (person !== null) for (const { issueId } of await store.listSnoozes(person.id, today)) await store.deleteSnooze(person.id, issueId);
    return false;
  }

  /**
   * Who may have tasks in a workspace that did not answer. When its users were
   * never read, the register's Linear id tells the home workspace, and people
   * without one wait too.
   */
  private async waiting(read: DueRead): Promise<(recipient: Recipient) => boolean> {
    if (read.failed.length === 0) return () => false;
    const homes = new Map<number, string>();
    if (read.failed.some((workspace) => workspace.emails === null)) {
      for (const person of await this.options.store.findRegisterPeople({ limit: REGISTER_LIMIT })) {
        if (person.telegramId !== null && person.linearId !== null) homes.set(person.telegramId, person.linearId.split(':')[0]!);
      }
    }
    return ({ entry, assigneeEmail }) =>
      read.failed.some(({ label, emails }) => (emails === null ? (homes.get(entry.telegramId) ?? label) === label : emails.has(assigneeEmail)));
  }

  private async remindPerson(recipient: Recipient, issues: LinearIssue[], today: string, now: Date, summary: RunSummary): Promise<void> {
    const { store, api, logger, departments, doneStateName, mayUse } = this.options;
    const { entry, assigneeEmail } = recipient;
    const known = await store.findPersonByEmail(entry.linearEmail);
    const snoozed = known === null ? [] : await store.listSnoozes(known.id, today);
    const regular = issues.filter((issue) => isOpen(issue, doneStateName) && issue.dueDate !== null && reminderKindFor(today, issue.dueDate) !== null);
    if (regular.length === 0 && snoozed.length === 0 && (known === null || known.pausedUntil === null)) return;

    const access = await mayUse(entry.telegramId);
    if (access !== 'allowed') {
      if (access === 'denied') summary.withheld += 1;
      else summary.failures += 1;
      return;
    }
    const person = known ?? (await store.ensurePerson(entry.linearEmail));
    await endExpiredPause({ store, api, departments, logger }, person, entry, now);
    if (isPaused(person, now)) {
      // A snooze that falls into a pause is dropped, not postponed.
      for (const snooze of snoozed) await store.deleteSnooze(person.id, snooze.issueId);
      summary.paused += 1;
      return;
    }

    // A snoozed task may have no due date or a later one, so it is read by itself.
    const byId = new Map(issues.map((issue) => [issue.id, issue]));
    for (const { issueId } of snoozed) {
      const issue = byId.get(issueId) ?? (await this.options.linear.getIssue(issueId));
      if (issue && isAssignedTo(issue, assigneeEmail)) byId.set(issueId, issue);
    }
    await liftDoneMutes(store, person.id, [...byId.values()], doneStateName);
    const muted = await store.mutedIssueIds(person.id);
    const tasks: DueTask[] = regular
      .filter((issue) => !muted.has(issue.id))
      .map((issue) => ({ issue, kind: reminderKindFor(today, issue.dueDate!)! }));
    const taken = new Set(tasks.map((task) => task.issue.id));
    for (const { issueId } of snoozed) {
      const issue = byId.get(issueId);
      // Done, closed, muted or reassigned since, or reminded today anyway: the snooze is over.
      if (issue && isOpen(issue, doneStateName) && !muted.has(issueId) && !taken.has(issueId)) tasks.push({ issue, kind: 'SNOOZE' });
      else await store.deleteSnooze(person.id, issueId);
    }
    if (tasks.length === 0) return;
    summary.people += 1;

    const key = personKey(today, person.id);
    const fresh = await store.claimJobRun(key, now);
    if (!fresh && !(await store.retryJobRun(key, now))) {
      summary.duplicates += 1;
      return;
    }
    let claimed: Claimed;
    let delivery: Delivery;
    try {
      if (this.hasBrief(entry.telegramId) && !(await takeOver(store, entry.telegramId, now))) {
        summary.waiting += 1;
        summary.failures += 1;
        await store.failJobRun(key);
        return;
      }
      claimed = await this.claimTasks({ person, entry }, inMessageOrder(tasks), today, summary);
      delivery = await this.deliver({ person, entry }, claimed, today, fresh, summary);
    } catch (error) {
      await store.failJobRun(key);
      throw error;
    }
    if (delivery === 'retry') {
      await store.failJobRun(key);
      return;
    }
    // A snoozed task that could not be claimed was not in the message, so its snooze stays for the next day.
    for (const { kind, issue } of tasks) if (kind === 'SNOOZE' && !claimed.failed.has(issue.id)) await store.deleteSnooze(person.id, issue.id);
    await store.finishJobRun(key, this.options.clock());
  }

  private claimTask(member: Member, task: DueTask, today: string, chatId: number, id: string = randomUUID()) {
    // An overdue task is asked about more than once, so its slot is the day of asking, not the due date.
    const slot = task.kind === 'BEFORE' || task.kind === 'DUE' ? task.issue.dueDate! : today;
    return this.options.store.claimReminder({ id, ...snapshotOf(task.issue), kind: task.kind, dueDate: slot, personId: member.person.id, chatId });
  }

  /** A task whose claim cannot be written is left out and counted; the person's other tasks still go out. */
  private async claimTasks(member: Member, all: DueTask[], today: string, summary: RunSummary): Promise<Claimed> {
    const claimed: Claimed = { claims: [], tasks: [], taken: 0, failed: new Set() };
    // The ids count up within the message, so its tasks can be read back in their order.
    const base = randomUUID().slice(0, -4);
    for (const [place, task] of all.entries()) {
      try {
        const claim = await this.claimTask(member, task, today, member.entry.telegramId, `${base}${place.toString(16).padStart(4, '0')}`);
        if (claim === null) {
          claimed.taken += 1;
          continue;
        }
        claimed.claims.push(claim.id);
        claimed.tasks.push(task);
      } catch (error) {
        logError(this.options.logger, error, 'reminder_claim_failed');
        summary.failures += 1;
        claimed.failed.add(task.issue.id);
      }
    }
    return claimed;
  }

  private async deliver(member: Member, { claims, tasks, taken }: Claimed, today: string, fresh: boolean, summary: RunSummary): Promise<Delivery> {
    const { store, logger, clock, departments } = this.options;
    const { person, entry } = member;
    const release = async (): Promise<void> => {
      for (const id of claims) await store.releaseReminder(id);
    };
    if (tasks.length === 0 && taken === 0) return 'retry';
    // Slots taken under a fresh day claim are what a crash left behind: a message may be out, so no second one goes.
    if (tasks.length === 0 || (fresh && taken > 0)) {
      await release();
      summary.duplicates += 1;
      return 'done';
    }

    const only = tasks.length === 1 ? tasks[0]!.issue : undefined;
    const result = await sendPrivately(
      this.options,
      { telegramId: entry.telegramId, personId: person.id },
      privateReminderText(tasks),
      only === undefined ? listKeyboard() : reminderKeyboard(only.id, only.url),
    ).catch(async (error: unknown) => {
      await release();
      throw error;
    });
    if (result.outcome === 'sent') {
      summary.sent += 1;
      for (const id of claims) {
        // The message is out: the claim stays even when recording the delivery fails.
        await store.markReminderSent(id, result.messageId, clock()).catch((error: unknown) => logError(logger, error, 'reminder_mark_sent_failed'));
      }
      return 'done';
    }
    if (result.outcome === 'uncertain') {
      summary.uncertain += 1;
      return 'done';
    }
    await release();
    if (result.outcome === 'refused') {
      summary.failures += 1;
      return 'retry';
    }
    const department = departmentOf(departments, entry.linearEmail);
    const posted = summary.posted;
    const delivery = department === undefined ? 'done' : await this.postInGroup(member, department, tasks, today, summary);
    // Neither in private nor in the group: the owner's next brief names them.
    if (delivery === 'done' && summary.posted === posted) {
      summary.unreached += 1;
      await noteUnreached(store, today, person.id, clock()).catch((error: unknown) => logError(logger, error, 'reminder_unreached_failed'));
    }
    return delivery;
  }

  /** The way back for someone who has not started the bot: one post per task in their department's topic. */
  private async postInGroup(member: Member, department: DepartmentEntry, tasks: DueTask[], today: string, summary: RunSummary): Promise<Delivery> {
    const { execGate, departments, logger } = this.options;
    const status = execGate ? await execGate(member.entry.telegramId, departments.chatId) : 'allowed';
    if (status !== 'allowed') {
      if (status === 'denied') summary.withheld += 1;
      else summary.failures += 1;
      return status === 'denied' ? 'done' : 'retry';
    }
    let delivery: Delivery = 'done';
    for (const task of tasks) {
      try {
        if (!(await this.post(member, department, task, today, summary))) delivery = 'retry';
      } catch (error) {
        // One task that cannot be recorded must not stop the person's other reminders.
        logError(logger, error, 'reminder_failed');
        summary.failures += 1;
        delivery = 'retry';
      }
    }
    return delivery;
  }

  /** False when the post failed and may be tried again. */
  private async post(member: Member, department: DepartmentEntry, task: DueTask, today: string, summary: RunSummary): Promise<boolean> {
    const { store, api, logger, clock, departments, botUsername } = this.options;
    const { chatId } = departments;
    const { issue, kind } = task;
    const snapshot = snapshotOf(issue);
    const claim = await this.claimTask(member, task, today, chatId);
    if (claim === null) return true;
    let messageId: number;
    try {
      // Silent for the group; the mention still lands in the assignee's mentions.
      const sent = await api.sendMessage(chatId, reminderText(kind, snapshot, issue.dueDate, mentionOf(member.entry)), {
        ...HTML_OPTIONS,
        message_thread_id: department.topicId,
        disable_notification: true,
        reply_markup: groupKeyboard(issue.id, snapshot.url, botUsername()),
      });
      messageId = sent.message_id;
    } catch (error) {
      await store.releaseReminder(claim.id);
      logError(logger, error, 'reminder_send_failed');
      // A bot that was removed from the group (403) cannot be helped by trying again within the day.
      if (error instanceof GrammyError && error.error_code === 403) return true;
      summary.failures += 1;
      return false;
    }
    summary.posted += 1;
    await store.markReminderSent(claim.id, messageId, clock()).catch((error: unknown) => logError(logger, error, 'reminder_mark_sent_failed'));
    const { identifier, title, url } = snapshot;
    await this.options.honks.record({ chatId, messageId, personId: member.person.id, issueId: issue.id, kind, identifier, title, url, postedAt: clock() });
    return true;
  }
}
