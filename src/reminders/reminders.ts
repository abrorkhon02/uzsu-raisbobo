import { randomUUID } from 'node:crypto';
import type { Api } from 'grammy';
import type { AccessStatus } from '../access';
import type { Clock } from '../clock';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import { REMINDER_POST_PREFIX, type Store } from '../store/types';
import { inMessageOrder, privateReminderText, reminderText, type DueTask } from './copy';
import { addDays, berlinDate, berlinMinutesOfDay, reminderKindFor } from './dates';
import { lacksDepartment, workspaceOf, type DepartmentsConfig, type Place } from './departments';
import { personByTelegramId, reminderDirectory, type Directory, type Recipient } from './directory';
import { DueReader, groupByAssignee, type DueRead } from './dueReads';
import { BOARD_ISSUE_LIMIT, hasSameAssignee, isAssignedTo, isOpen, snapshotOf } from './issues';
import { listKeyboard, reminderKeyboard, withApp } from './keyboards';
import type { Member } from './members';
import { forgetUnreached, morningOf, noteUnreached, runKey, takeOver } from './morningBrief';
import { endExpiredPause, isPaused, mentionOf } from './pauses';
import type { TaskPosts } from './posts';
import { sendPrivately } from './privateSend';
import { quietKey, withoutMainTasks, type SharedTasks } from './sharedTasks';

/** After a run with failures, the next attempt waits at least this long. */
export const RETRY_DELAY_MS = 10 * 60 * 1000;

/** From the reminder hour on, a workspace that does not answer holds a person's message back for this long at most. */
export const WORKSPACE_HOLD_MINUTES = 30;

/** No reminder goes out at or after this Berlin hour; the next morning tells what was left. */
export const LAST_REMINDER_HOUR = 20;

export { runKey };

/** The job-run key of one person's reminders on one Berlin day. */
export const personKey = (date: string, personId: string): string => `reminders:${date}:${personId}`;

/** A post is claimed per day, so its row is of no use after it. */
const POST_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** The job-run key of the group post about one task for one person on one Berlin day. */
export const postKey = (date: string, telegramId: number, issueId: string): string => `${REMINDER_POST_PREFIX}${date}:${telegramId}:${issueId}`;

/** Written at the first start in a mode, for good. */
export const startedKey = (mode: ReminderMode): string => `reminders-started:${mode}`;

/** `owner`: only the register's owner, in private. `all`: everyone, with a post in the group of each task beside the private message. */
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
  /** Posts in the groups, one per task; a task for several people has one for all of them. */
  posted: number;
  /** People with a task that reached them neither in private nor in a group. */
  unreached: number;
  /** People with a task of a configured group that knows no department for them. */
  unplaced: number;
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
  /** The Berlin hour of the morning brief for whoever set no time of their own. */
  briefHour: number;
  /** The groups that show tasks; without any nothing is posted. */
  departments: DepartmentsConfig;
  posts: TaskPosts;
  /** The tasks for several people, whose parts are reminded of in one post. */
  shared: Pick<SharedTasks, 'mainOf' | 'remind' | 'others'>;
  /** Whether a person may use the bot right now, asked past the cache. */
  mayUse: (telegramId: number) => Promise<AccessStatus>;
}

type Delivery = 'done' | 'retry';

/** What the posts of one person came to. */
interface Posted {
  /** Ids of the tasks whose post is out, or may be. */
  told: Set<string>;
  /** The person may not be posted about in a group of theirs. */
  withheld: boolean;
  /** A later run of the day may still make a post that did not go out. */
  open: boolean;
}

/** What one run knows about one person. */
interface PersonDay {
  today: string;
  now: Date;
  /** The person's tasks due by the early-reminder day or overdue. */
  issues: LinearIssue[];
  /** The workspaces that did not answer. */
  failed: ReadonlySet<string>;
  /** Those of them where the person may have tasks. */
  unread: readonly string[];
  /** Yesterday's run ended with something left to do. */
  yesterdayOpen: boolean;
  /** `message`: the run writes to the person. Else only the posts are its work: the brief brought the tasks, or may still. */
  morning: 'message' | 'instead' | 'briefed' | 'waiting';
}

/** What claiming one person's tasks came to. */
interface Claimed {
  claims: string[];
  tasks: DueTask[];
  /** Slots an earlier run already holds. */
  taken: number;
  /** Those of them that only a run of this day can have claimed. */
  takenToday: number;
  /** Ids of the issues whose claim could not be written. */
  failed: Set<string>;
}

/**
 * The daily reminder run: one private message per person with every open task
 * that is due in three days, due today, or overdue on a day it is asked about
 * (see reminderKindFor), and the snoozed ones. Each task that has a place in a
 * group is posted there first, silently, and the private message links the post.
 *
 * Claim-then-send: the person's day and each (person, issue, kind, date) slot
 * are written first and freed only when the message was certainly not
 * delivered. A crash between claim and send loses that person's reminders of
 * the day rather than sending them twice. Nothing goes out from
 * LAST_REMINDER_HOUR on; whoever was not reached by then hears the next
 * morning also what was due to be said that day.
 */
export class ReminderService {
  private chain: Promise<unknown> = Promise.resolve();
  private lastFailedAttempt: number | null = null;
  private started = false;
  private readonly reader: DueReader;
  /** The posts of today that a group without the bot did not take: trying again within the day cannot help. */
  private readonly givenUp = new Set<string>();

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
      if (this.isOver(berlinDate(now))) {
        // A day nothing ran on is left open, so the next morning tells what was due to be said on it.
        const missed = runKey(berlinDate(now));
        if (await store.claimJobRun(missed, now)) await store.failJobRun(missed);
        return null;
      }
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

  /** Runs work between two runs, on their queue: what else reminds somebody does it here, so that no two send at once. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    return this.serial(work);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.chain.then(work, work);
    this.chain = result.catch(() => undefined);
    return result;
  }

  /** Whether the time for the reminders of `date` has passed. */
  private isOver(date: string): boolean {
    const now = this.options.clock();
    return berlinDate(now) !== date || berlinMinutesOfDay(now) >= LAST_REMINDER_HOUR * 60;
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
      // Another mode left yesterday open, or the previous bot did its work: its tasks are not told again.
      const before = runKey(addDays(berlinDate(now), -1));
      await store.retryJobRun(before, now);
      await store.finishJobRun(before, now);
      await store.finishJobRuns([startedKey(mode)], now);
    }
    this.started = true;
  }

  private async execute(now: Date): Promise<RunSummary> {
    const { store, people, logger, mode, owner, reminderHour } = this.options;
    const today = berlinDate(now);
    const summary: RunSummary = { date: today, people: 0, unproven: 0, paused: 0, withheld: 0, briefed: 0, waiting: 0, sent: 0, posted: 0, unreached: 0, unplaced: 0, uncertain: 0, duplicates: 0, failures: 0 };
    const read = await this.reader.read(today);
    summary.failures += read.failed.length;
    const failed = new Set(read.failed.map((workspace) => workspace.label));
    const unreadOf = await this.unreadWorkspaces(read);
    const holding = berlinMinutesOfDay(now) < reminderHour * 60 + WORKSPACE_HOLD_MINUTES;
    const yesterday = await store.jobRunStatus(runKey(addDays(today, -1)));
    const yesterdayOpen = yesterday === 'failed' || yesterday === 'running';
    const directory = await reminderDirectory({ store, people, users: read.users, linear: this.options.linear });
    summary.unproven = directory.unproven;
    // Whose address Linear did not say may have a task due, so the run stays open for them.
    summary.failures += directory.unread.filter((telegramId) => mode !== 'owner' || telegramId === owner).length;

    const ready: { recipient: Recipient; unread: string[] }[] = [];
    for (const recipient of directory.recipients) {
      if (mode === 'owner' && recipient.entry.telegramId !== owner) continue;
      const unread = unreadOf(recipient);
      // Without any workspace that answered there is nothing to tell yet.
      const known = read.answered.some(({ emails }) => emails.has(recipient.assigneeEmail));
      if (unread.length > 0 && (holding || !known)) summary.waiting += 1;
      else ready.push({ recipient, unread });
    }
    await this.liftMutes(ready.map(({ recipient }) => recipient), read);
    for (const { recipient, unread } of ready) {
      try {
        const morning = await this.morning(recipient, now, summary);
        const issues = read.tasks.get(recipient.assigneeEmail) ?? [];
        await this.remindPerson(recipient, { today, now, issues, failed, unread, yesterdayOpen, morning }, summary);
      } catch (error) {
        logError(logger, error, 'reminder_person_failed');
        summary.failures += 1;
      }
    }
    for (const key of this.givenUp) if (!key.startsWith(`${REMINDER_POST_PREFIX}${today}:`)) this.givenUp.delete(key);
    await store.pruneJobRuns(REMINDER_POST_PREFIX, new Date(now.getTime() - POST_KEEP_MS));
    await this.noteNoEmail(directory.noEmail, read, today, summary);
    logger.info({ event: 'reminder_run', ...summary }, 'reminder run finished');
    return summary;
  }

  /** Someone with a task to be reminded of and no email has no place for their state, so the owner hears of them instead. */
  private async noteNoEmail(persons: Directory['noEmail'], read: DueRead, today: string, summary: RunSummary): Promise<void> {
    const { store, logger, clock, mode, owner, mayUse, doneStateName } = this.options;
    for (const { id, telegramId, assigneeEmail } of persons) {
      if (mode === 'owner' && telegramId !== owner) continue;
      const issues = read.tasks.get(assigneeEmail) ?? [];
      if (!issues.some((issue) => isOpen(issue, doneStateName) && issue.dueDate !== null && reminderKindFor(today, issue.dueDate) !== null)) continue;
      try {
        if ((await mayUse(telegramId)) === 'denied') continue;
        summary.unreached += 1;
        await noteUnreached(store, today, id, clock());
      } catch (error) {
        logError(logger, error, 'reminder_unreached_failed');
      }
    }
  }

  /**
   * Ends the Done mutes of tasks reopened without a deadline, which the read of
   * due tasks does not see: one read per workspace that answered, for everybody.
   */
  private async liftMutes(recipients: readonly Recipient[], read: DueRead): Promise<void> {
    const { store, logger, doneStateName } = this.options;
    try {
      const muted: { personId: string; assigneeEmail: string }[] = [];
      for (const { entry, assigneeEmail } of recipients) {
        const person = await store.findPersonByEmail(entry.linearEmail);
        if (person !== null && (await store.listMutes(person.id)).some((mute) => mute.reason === 'DONE')) muted.push({ personId: person.id, assigneeEmail });
      }
      if (muted.length === 0) return;
      const open = new Map<string, LinearIssue[]>();
      const lists = await Promise.allSettled(read.answered.map(({ client }) => client.listIssues({ openOnly: true, limit: BOARD_ISSUE_LIMIT })));
      for (const list of lists) {
        if (list.status === 'fulfilled') groupByAssignee(list.value, open);
        else logError(logger, list.reason, 'reminder_mute_lift_failed');
      }
      for (const { personId, assigneeEmail } of muted) await liftDoneMutes(store, personId, open.get(assigneeEmail) ?? [], doneStateName);
    } catch (error) {
      logError(logger, error, 'reminder_mute_lift_failed');
    }
  }

  private hasBrief(telegramId: number): boolean {
    return this.options.mode === 'all' && this.options.briefRecipients.includes(telegramId);
  }

  /** Whether this run writes to the person, `instead` of a brief that did not go out or by itself, or the morning brief does. */
  private async morning({ entry }: Recipient, now: Date, summary: RunSummary): Promise<PersonDay['morning']> {
    if (!this.hasBrief(entry.telegramId)) return 'message';
    const { store, briefHour, reminderHour } = this.options;
    const morning = await morningOf(store, entry.telegramId, now, { brief: briefHour, reminder: reminderHour });
    if (morning === 'beside') return 'message';
    if (morning === 'instead') return 'instead';
    if (morning === 'wait') {
      // A failure keeps the run open, so the next attempt asks again.
      summary.waiting += 1;
      summary.failures += 1;
      return 'waiting';
    }
    summary.briefed += 1;
    return 'briefed';
  }

  /**
   * The workspaces that did not answer and may hold tasks of the person. When
   * the users of one were never read, the register's Linear id tells the home
   * workspace, and it counts for people without one too.
   */
  private async unreadWorkspaces(read: DueRead): Promise<(recipient: Recipient) => string[]> {
    if (read.failed.length === 0) return () => [];
    const homes = new Map<number, string>();
    if (read.failed.some((workspace) => workspace.emails === null)) {
      for (const person of await this.options.store.findRegisterPeople({ limit: REGISTER_LIMIT })) {
        if (person.telegramId !== null && person.linearId !== null) homes.set(person.telegramId, person.linearId.split(':')[0]!);
      }
    }
    return ({ entry, assigneeEmail }) =>
      read.failed
        .filter(({ label, emails }) => (emails === null ? (homes.get(entry.telegramId) ?? label) === label : emails.has(assigneeEmail)))
        .map(({ label }) => label)
        .sort();
  }

  private async remindPerson(recipient: Recipient, day: PersonDay, summary: RunSummary): Promise<void> {
    const { today, now, morning } = day;
    const { store, api, logger, departments, doneStateName, mayUse } = this.options;
    const { entry, assigneeEmail } = recipient;
    const known = await store.findPersonByEmail(entry.linearEmail);
    // Asked after the state was read: a card may have moved it to another e-mail since the run read the register.
    if (await this.emailChanged(entry)) {
      summary.failures += 1;
      return;
    }
    const snoozed = known === null ? [] : await store.listSnoozes(known.id, today);
    // Noted before a snooze is dropped below, so that a post made for somebody else never calls this one due.
    await store.finishJobRuns(snoozed.map(({ issueId }) => quietKey(today, issueId)), now);
    const issues = await withoutMainTasks(this.options, day.issues);
    const missed = day.yesterdayOpen && (await this.missedYesterday(known?.id, today));
    // Yesterday's slot may be taken by the post that did go out, so a task put off until today is left to its snooze.
    const putOff = new Set(snoozed.map(({ issueId }) => issueId));
    const regular = issues.flatMap((issue): DueTask[] => {
      if (!isOpen(issue, doneStateName) || issue.dueDate === null) return [];
      const kind = reminderKindFor(today, issue.dueDate) ?? (missed && !putOff.has(issue.id) ? reminderKindFor(addDays(today, -1), issue.dueDate) : null);
      return kind === null ? [] : [{ issue, kind }];
    });
    if (regular.length === 0 && snoozed.length === 0 && (known === null || known.pausedUntil === null)) return;

    const access = await mayUse(entry.telegramId);
    if (access !== 'allowed') {
      if (access === 'denied') summary.withheld += 1;
      else summary.failures += 1;
      return;
    }
    // The access check takes a while, and a row written under an e-mail given up meanwhile would belong to nobody.
    if (known === null && (await this.emailChanged(entry))) {
      summary.failures += 1;
      return;
    }
    const person = known ?? (await store.ensurePerson(entry.linearEmail));
    await endExpiredPause({ store, api, departments, logger }, person, entry, now, assigneeEmail);
    if (isPaused(person, now)) {
      // A snooze that falls into a pause is dropped, not postponed.
      for (const snooze of snoozed) await store.deleteSnooze(person.id, snooze.issueId);
      summary.paused += 1;
      return;
    }

    // A snoozed task may have no due date or a later one, so it is read by itself. One of a workspace that did not answer keeps its snooze.
    const readable = snoozed.filter(({ issueId }) => !day.failed.has(workspaceOf(issueId)));
    const byId = new Map(issues.map((issue) => [issue.id, issue]));
    for (const { issueId } of readable) {
      const issue = byId.get(issueId) ?? (await this.options.linear.getIssue(issueId));
      if (issue && isAssignedTo(issue, assigneeEmail)) byId.set(issueId, issue);
    }
    await liftDoneMutes(store, person.id, [...byId.values()], doneStateName);
    const muted = await store.mutedIssueIds(person.id);
    const tasks = regular.filter(({ issue }) => !muted.has(issue.id));
    const taken = new Set(tasks.map((task) => task.issue.id));
    for (const { issueId } of readable) {
      const issue = byId.get(issueId);
      // Done, closed, muted or reassigned since, or reminded today anyway: the snooze is over.
      if (issue && isOpen(issue, doneStateName) && !muted.has(issueId) && !taken.has(issueId)) tasks.push({ issue, kind: 'SNOOZE' });
      else await store.deleteSnooze(person.id, issueId);
    }
    if (tasks.length === 0) return;
    if (tasks.some(({ issue }) => lacksDepartment(departments, issue))) summary.unplaced += 1;
    const ordered = inMessageOrder(tasks);
    const posted = await this.postTasks({ person, entry }, ordered, today, summary);
    // An asked reminder that went today already told the person: its task leaves the private message, not the group, and
    // a snooze of it is over. One that still waits changes nothing.
    const asked = await store.nudges.sentIssues(entry.telegramId, today);
    const own = ordered.filter(({ issue }) => !asked.has(issue.id));
    // A post that is still owed needs the snooze for the next try.
    if (!posted.open) for (const { kind, issue } of ordered) if (kind === 'SNOOZE' && asked.has(issue.id)) await store.deleteSnooze(person.id, issue.id);
    if (morning === 'briefed' || morning === 'waiting') {
      // The brief showed the tasks put off until today, so they are over.
      if (morning === 'briefed') for (const { issueId } of snoozed) await store.deleteSnooze(person.id, issueId);
      return;
    }
    if (own.length === 0) return;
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
      if (morning === 'instead' && !(await takeOver(store, entry.telegramId, now))) {
        summary.waiting += 1;
        summary.failures += 1;
        await store.failJobRun(key);
        return;
      }
      claimed = await this.claimTasks({ person, entry }, await this.withOthers(entry.telegramId, own), today, summary);
      delivery = await this.deliver({ person, entry }, await this.stillOpen(claimed, assigneeEmail), posted, day, fresh, summary);
    } catch (error) {
      await store.failJobRun(key);
      throw error;
    }
    if (delivery === 'retry') {
      await store.failJobRun(key);
      return;
    }
    // A snoozed task that could not be claimed was not in the message, so its snooze stays for the next day.
    for (const { kind, issue } of own) if (kind === 'SNOOZE' && !claimed.failed.has(issue.id)) await store.deleteSnooze(person.id, issue.id);
    await store.finishJobRun(key, this.options.clock());
  }

  /** Whether the person's reminder state is no longer kept under the e-mail this run knows. */
  private async emailChanged(entry: Recipient['entry']): Promise<boolean> {
    const { store, people } = this.options;
    return (await personByTelegramId({ store, people }, entry.telegramId))?.linearEmail !== entry.linearEmail;
  }

  /** Whether yesterday's message certainly never went out: its day was not claimed, or the claim was given back. */
  private async missedYesterday(personId: string | undefined, today: string): Promise<boolean> {
    if (personId === undefined) return true;
    const status = await this.options.store.jobRunStatus(personKey(addDays(today, -1), personId));
    return status === null || status === 'failed';
  }

  private claimTask(member: Member, task: DueTask, today: string, id: string) {
    // An overdue task is asked about more than once, so its slot is the day of asking, not the due date.
    const slot = task.kind === 'BEFORE' || task.kind === 'DUE' ? task.issue.dueDate! : today;
    return this.options.store.claimReminder({ id, ...snapshotOf(task.issue), kind: task.kind, dueDate: slot, personId: member.person.id, chatId: member.entry.telegramId });
  }

  /** A task whose claim cannot be written is left out and counted; the person's other tasks still go out. */
  private async claimTasks(member: Member, all: DueTask[], today: string, summary: RunSummary): Promise<Claimed> {
    const claimed: Claimed = { claims: [], tasks: [], taken: 0, takenToday: 0, failed: new Set() };
    // The ids count up within the message, so its tasks can be read back in their order.
    const base = randomUUID().slice(0, -4);
    for (const [place, task] of all.entries()) {
      try {
        const claim = await this.claimTask(member, task, today, `${base}${place.toString(16).padStart(4, '0')}`);
        if (claim === null) {
          claimed.taken += 1;
          // The slot of an early reminder told a day late may be yesterday's; every other slot is dated today.
          if (task.kind !== 'BEFORE' || reminderKindFor(today, task.issue.dueDate!) === 'BEFORE') claimed.takenToday += 1;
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

  /** The claimed tasks without the parts that are over since the run read them: those are not reminded of. */
  private async stillOpen({ claims, tasks, ...claimed }: Claimed, assigneeEmail: string): Promise<Claimed & { over: number }> {
    const { store, linear, shared, logger, doneStateName } = this.options;
    const kept: Claimed & { over: number } = { ...claimed, claims: [], tasks: [], over: 0 };
    for (const [index, task] of tasks.entries()) {
      let over = false;
      try {
        if ((await shared.mainOf(task.issue)) !== null) {
          const now = await linear.getIssue(task.issue.id);
          over = now === null || !isOpen(now, doneStateName) || !isAssignedTo(now, assigneeEmail);
        }
      } catch (error) {
        // Without an answer the task is told as the run read it.
        logError(logger, error, 'reminder_part_read_failed');
      }
      if (over) {
        await store.releaseReminder(claims[index]!);
        kept.over += 1;
        continue;
      }
      kept.claims.push(claims[index]!);
      kept.tasks.push(task);
    }
    return kept;
  }

  private async deliver(member: Member, { claims, tasks, taken, takenToday, over }: Claimed & { over: number }, { told, withheld, open }: Posted, { today, unread }: PersonDay, fresh: boolean, summary: RunSummary): Promise<Delivery> {
    const { store, logger, clock, posts } = this.options;
    const { person, entry } = member;
    if (tasks.length === 0 && over > 0) return 'done';
    const release = async (): Promise<void> => {
      for (const id of claims) await store.releaseReminder(id);
    };
    if (tasks.length === 0 && taken === 0) return 'retry';
    // Slots of today taken under a fresh day claim are what a crash left behind: a message may be out, so no second one goes.
    if (tasks.length === 0 || (fresh && takenToday > 0)) {
      await release();
      summary.duplicates += 1;
      return 'done';
    }

    // The day may have ended while this run was under way: the claims lapse, and the next morning tells the tasks.
    if (this.isOver(today)) {
      await release();
      summary.failures += 1;
      return 'retry';
    }

    const note = (): Promise<void> => noteUnreached(store, today, person.id, clock()).catch((error: unknown) => logError(logger, error, 'reminder_unreached_failed'));
    // An earlier try of the day may have noted the person; this one decides anew.
    if (!fresh) await forgetUnreached(store, today, person.id, clock()).catch((error: unknown) => logError(logger, error, 'reminder_unreached_failed'));
    const only = tasks.length === 1 ? tasks[0]!.issue : undefined;
    const issues = tasks.map(({ issue }) => issue);
    const links = await posts.links(member, issues);
    const result = await sendPrivately(
      this.options,
      { telegramId: entry.telegramId, personId: person.id },
      privateReminderText(tasks, today, unread, links),
      only === undefined ? withApp(listKeyboard(), await posts.appLinks(issues, links)) : withApp(reminderKeyboard(only.id, only.url), posts.appLink(only)),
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
    if (result.outcome === 'refused') {
      await release();
      summary.failures += 1;
      await note();
      return 'retry';
    }
    // Unreachable in private: the post was the reminder, so the claim of a task that has one stays.
    for (const [index, { issue }] of tasks.entries()) if (!told.has(issue.id)) await store.releaseReminder(claims[index]!);
    // A task that is in no group either: the owner's next brief names the person.
    if (withheld) summary.withheld += 1;
    if (tasks.some(({ issue }) => !told.has(issue.id))) {
      summary.unreached += 1;
      await note();
    }
    return open ? 'retry' : 'done';
  }

  /** The parts of tasks for several people say who else has one, as far as this reader may know. */
  private withOthers(reader: number, tasks: readonly DueTask[]): Promise<DueTask[]> {
    return Promise.all(
      tasks.map(async (task) => {
        const others = await this.options.shared.others(task.issue, reader);
        return others === undefined ? task : { ...task, others };
      }),
    );
  }

  /**
   * A part of a task for several people: no post of its own, the one post of all of them for this kind and day. False
   * for any other task.
   */
  private async postShared(task: DueTask, today: string, posted: Posted, summary: RunSummary): Promise<boolean> {
    const { shared, logger } = this.options;
    try {
      const mainId = await shared.mainOf(task.issue);
      if (mainId === null) return false;
      if (this.isOver(today)) {
        summary.failures += 1;
        posted.open = true;
        return true;
      }
      const { outcome, mentioned, withheld } = await shared.remind(mainId, task, today);
      if (mentioned && (outcome === 'sent' || outcome === 'uncertain' || outcome === 'out')) posted.told.add(task.issue.id);
      if (withheld) posted.withheld = true;
      if (outcome === 'sent') summary.posted += 1;
      if (outcome === 'uncertain') summary.uncertain += 1;
      if (outcome === 'refused' || outcome === 'unknown') {
        summary.failures += 1;
        posted.open = true;
      }
      return true;
    } catch (error) {
      logError(logger, error, 'reminder_failed');
      summary.failures += 1;
      posted.open = true;
      return true;
    }
  }

  /**
   * One silent post per task in the place of the task, whatever becomes of the
   * private message. The post of a task is claimed once per person and day,
   * under the Telegram id, which stays when an e-mail changes; only a post that
   * certainly did not go out frees its claim. A claim left running by a stop
   * counts as told. The run reads its tasks once and may take minutes, so each
   * task is read again right before its post, and that answer decides whether,
   * where and what is posted.
   */
  private async postTasks(member: Member, tasks: readonly DueTask[], today: string, summary: RunSummary): Promise<Posted> {
    const { store, posts, logger, clock } = this.options;
    const { entry } = member;
    const posted: Posted = { told: new Set(), withheld: false, open: false };
    const admitted = new Map<number, AccessStatus>();
    const admit = async (place: Place): Promise<boolean> => {
      const known = admitted.get(place.chatId);
      const status = known ?? (await posts.admits(member, place));
      if (status === 'unknown' && known === undefined) summary.failures += 1;
      admitted.set(place.chatId, status);
      if (status === 'denied') posted.withheld = true;
      if (status === 'unknown') posted.open = true;
      return status === 'allowed';
    };
    for (const task of tasks) {
      const { issue } = task;
      if (await this.postShared(task, today, posted, summary)) continue;
      const place = posts.placeOf(issue);
      if (place === null) continue;
      const key = postKey(today, entry.telegramId, issue.id);
      if (this.givenUp.has(key)) continue;
      try {
        if (!(await admit(place))) continue;
        if (this.isOver(today)) {
          summary.failures += 1;
          return { ...posted, open: true };
        }
        const now = clock();
        if (!(await store.claimJobRun(key, now)) && !(await store.retryJobRun(key, now))) {
          posted.told.add(issue.id);
          continue;
        }
        let current: DueTask | null;
        let target: Place | null;
        let admits: boolean;
        try {
          current = await this.readAgain(task, today);
          target = current === null ? null : posts.placeOf(current.issue);
          admits = target !== null && (target.chatId === place.chatId || (await admit(target)));
        } catch (error) {
          await store.failJobRun(key);
          throw error;
        }
        if (current === null || target === null) {
          await store.finishJobRun(key, clock());
          continue;
        }
        if (!admits) {
          await store.failJobRun(key);
          continue;
        }
        const { outcome } = await posts.send(member, current.issue, target, current.kind, reminderText(current.kind, snapshotOf(current.issue), current.issue.dueDate, mentionOf(entry), today));
        if (outcome === 'sent' || outcome === 'uncertain') {
          await store.finishJobRun(key, clock());
          posted.told.add(issue.id);
          if (outcome === 'sent') summary.posted += 1;
          else summary.uncertain += 1;
          continue;
        }
        await store.failJobRun(key);
        if (outcome === 'unreachable') this.givenUp.add(key);
        else {
          summary.failures += 1;
          posted.open = true;
        }
      } catch (error) {
        // One post must stop neither the others nor the private message.
        logError(logger, error, 'reminder_failed');
        summary.failures += 1;
        posted.open = true;
      }
    }
    return posted;
  }

  /** The task as Linear has it now, with the reminder it calls for; null when it is closed, somebody else's or not due any more. */
  private async readAgain({ issue: listed, kind }: DueTask, today: string): Promise<DueTask | null> {
    const issue = await this.options.linear.getIssue(listed.id);
    if (issue === null || !isOpen(issue, this.options.doneStateName) || !hasSameAssignee(issue, listed)) return null;
    // A snoozed task needs no due date, and an unchanged one keeps its kind, which may be yesterday's.
    if (kind === 'SNOOZE' || issue.dueDate === listed.dueDate) return { issue, kind };
    const due = issue.dueDate === null ? null : reminderKindFor(today, issue.dueDate);
    return due === null ? null : { issue, kind: due };
  }
}
