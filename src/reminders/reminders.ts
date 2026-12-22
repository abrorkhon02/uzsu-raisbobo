import { randomUUID } from 'node:crypto';
import type { Api } from 'grammy';
import { GrammyError } from 'grammy';
import type { Clock } from '../clock';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import { reminderText } from './copy';
import { berlinDate, berlinMinutesOfDay, reminderKindFor } from './dates';
import { departmentOf, type DepartmentEntry, type DepartmentsConfig } from './departments';
import type { HonkService } from './honks';
import { HTML_OPTIONS } from './html';
import { isOpen, listAssigned, snapshotOf } from './issues';
import { reminderKeyboard } from './keyboards';
import { endExpiredPause, isPaused, mentionOf } from './pauses';
import { pingPrivately } from './pings';
import type { ExecGate, Member } from './members';
import { loadRoster } from './roster';
import type { ReminderKind } from './types';

/** After a run with failures, the next attempt waits at least this long. */
export const RETRY_DELAY_MS = 10 * 60 * 1000;

/** The job-run key of one Berlin day's reminder run. */
export const runKey = (date: string): string => `reminders:${date}`;

/**
 * Ends the Done mutes whose task is open again under another due date than
 * the one it had at the press (a task that gained or lost a date counts as
 * changed). A task still in the done state, closed, or back with the same
 * date stays muted; Stop mutes are never touched.
 */
async function liftDoneMutes(store: Store, personId: string, issues: LinearIssue[], doneStateName: string): Promise<void> {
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
  /** People whose tasks were looked at. */
  people: number;
  /** People left out because their department is not in config/departments.json. */
  noDepartment: number;
  /** People left out because they paused their reminders. */
  paused: number;
  /** People left out because the access register denies them as an exec in the reminders group; a failed lookup counts under failures. */
  withheld: number;
  /** Private pings sent after a group post. */
  pinged: number;
  /** Group posts whose private ping was refused, failed or withheld by the access register, for example because the person never pressed Start. */
  noPing: number;
  sent: number;
  /** Eligible reminders that were already sent or claimed. */
  duplicates: number;
  /** People whose exec lookup failed or whose issues could not be read, and reminders that could not be delivered but may be tried again. */
  failures: number;
}

export interface ReminderServiceOptions {
  store: Store;
  linear: LinearClient;
  api: Pick<Api, 'sendMessage' | 'deleteMessage'>;
  people: People;
  logger: Logger;
  clock: Clock;
  doneStateName: string;
  reminderHour: number;
  /** Where reminders go. */
  departments: DepartmentsConfig;
  /** Keeps track of the messages posted, so that old ones are removed. */
  honks: HonkService;
  /** With the access register: only execs in the reminders group are read from Linear and posted, and the private ping goes only to an exec right now. */
  execGate?: ExecGate;
}

/**
 * The daily reminder run. A run looks at the Berlin date of its start and
 * posts, for each person of config/people.json, one message per open Linear
 * issue whose due date is three days away, today, or was yesterday (and then
 * every third day while it stays open), in the topic of the person's department, mentioning them. Sending is
 * claim-then-send: the (person, issue, kind, due date) slot is written first,
 * so a restart or a second run can never send the same reminder again, and is
 * released when the message was not delivered. A crash between the claim and
 * the send loses that single reminder rather than sending it twice. The group
 * message is silent, so a private ping with sound follows it (see pings.ts).
 */
export class ReminderService {
  private chain: Promise<unknown> = Promise.resolve();
  private lastFailedAttempt: number | null = null;

  constructor(private readonly options: ReminderServiceOptions) {}

  /**
   * Runs when the day's run is owed (the reminder hour has begun and no run
   * has completed today, by the day's job-run row), and does nothing otherwise. Called once at
   * startup, which is the catch-up, and by a timer every minute, which
   * starts the regular run and repeats one that had failures. Calls never
   * overlap. Returns the summary, or null when no run was owed.
   */
  runIfDue(): Promise<RunSummary | null> {
    return this.serial(async () => {
      const { store, clock, reminderHour } = this.options;
      const now = clock();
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

  private async execute(now: Date): Promise<RunSummary> {
    const { store, people, logger, departments } = this.options;
    const today = berlinDate(now);
    const summary: RunSummary = { date: today, people: 0, noDepartment: 0, paused: 0, withheld: 0, pinged: 0, noPing: 0, sent: 0, duplicates: 0, failures: 0 };
    const execGate = this.options.execGate;
    const roster = await loadRoster({ store, people, logger, ...(execGate ? { gate: { execGate, chatId: departments.chatId } } : {}) });
    summary.failures += roster.failures;
    summary.withheld += roster.withheld;
    for (const member of roster.members) {
      const department = departmentOf(departments, member.entry.linearEmail);
      if (!department) {
        summary.noDepartment += 1;
        continue;
      }
      try {
        await endExpiredPause({ store, api: this.options.api, departments, logger }, member.person, member.entry, now);
        if (isPaused(member.person, now)) {
          // A snooze that falls into a pause is dropped, not postponed.
          for (const snooze of await store.listSnoozes(member.person.id, today)) await store.deleteSnooze(member.person.id, snooze.issueId);
          summary.paused += 1;
          continue;
        }
        summary.people += 1;
        await this.remindPerson(member, department, departments.chatId, today, summary);
      } catch (error) {
        logError(logger, error, 'reminder_person_failed');
        summary.failures += 1;
      }
    }
    logger.info({ event: 'reminder_run', ...summary }, 'reminder run finished');
    return summary;
  }

  private async remindPerson(
    member: Member,
    department: DepartmentEntry,
    chatId: number,
    today: string,
    summary: RunSummary,
  ): Promise<void> {
    const { store, linear, logger, doneStateName } = this.options;
    const { person } = member;
    let issues;
    try {
      issues = await listAssigned(linear, person.email);
    } catch (error) {
      logError(logger, error, 'reminder_issue_fetch_failed');
      summary.failures += 1;
      return;
    }
    const mine = issues;
    await liftDoneMutes(store, person.id, mine, doneStateName);
    const muted = await store.mutedIssueIds(person.id);
    // Tasks that have their regular reminder today; a snooze for the same task would only repeat it.
    const regular = new Set<string>();
    for (const issue of mine) {
      if (!issue.dueDate || !isOpen(issue, doneStateName) || muted.has(issue.id)) continue;
      const kind = reminderKindFor(today, issue.dueDate);
      if (!kind) continue;
      regular.add(issue.id);
      try {
        // An overdue task is asked about more than once, so its slot is the day of asking, not the due date.
        await this.remind(member, department, chatId, issue, kind, kind === 'OVERDUE' ? today : issue.dueDate, issue.dueDate, summary);
      } catch (error) {
        // One task that cannot be recorded must not stop the person's other reminders.
        logError(logger, error, 'reminder_failed');
        summary.failures += 1;
      }
    }

    // One-off reminders from the Tomorrow button, due today or (after a missed day) earlier.
    const byId = new Map(mine.map((issue) => [issue.id, issue]));
    for (const snooze of await store.listSnoozes(person.id, today)) {
      const issue = byId.get(snooze.issueId);
      // Done, closed, muted or reassigned since: nothing is sent.
      if (!issue || !isOpen(issue, doneStateName) || muted.has(issue.id) || regular.has(issue.id)) {
        await store.deleteSnooze(person.id, snooze.issueId);
        continue;
      }
      try {
        const outcome = await this.remind(member, department, chatId, issue, 'SNOOZE', today, issue.dueDate, summary);
        if (outcome !== 'failed') await store.deleteSnooze(person.id, snooze.issueId);
      } catch (error) {
        logError(logger, error, 'snooze_failed');
        summary.failures += 1;
      }
    }
  }

  private async remind(
    member: Member,
    department: DepartmentEntry,
    chatId: number,
    issue: LinearIssue,
    kind: ReminderKind,
    /** The date of the dedup slot: the due date, or for an overdue or snoozed task the day it is sent. */
    slotDate: string,
    /** The due date the message shows; null when the task has none. */
    shownDue: string | null,
    summary: RunSummary,
  ): Promise<'sent' | 'duplicate' | 'forbidden' | 'failed'> {
    const { store, api, logger } = this.options;
    const { person, entry } = member;
    const snapshot = snapshotOf(issue);
    const claim = await store.claimReminder({
      id: randomUUID(),
      ...snapshot,
      kind,
      dueDate: slotDate,
      personId: person.id,
      chatId,
    });
    if (!claim) {
      summary.duplicates += 1;
      return 'duplicate';
    }
    let messageId: number;
    try {
      const text = reminderText(kind, snapshot, shownDue, mentionOf(entry));
      // Silent for the group; the mention still lands in the assignee's mentions.
      const sent = await api.sendMessage(chatId, text, {
        ...HTML_OPTIONS,
        message_thread_id: department.topicId,
        disable_notification: true,
        reply_markup: reminderKeyboard(issue.id, snapshot.url),
      });
      messageId = sent.message_id;
    } catch (error) {
      await store.releaseReminder(claim.id);
      logError(logger, error, 'reminder_send_failed');
      // A bot that was removed from the group (403) cannot be helped by trying again within the day.
      if (error instanceof GrammyError && error.error_code === 403) return 'forbidden';
      summary.failures += 1;
      return 'failed';
    }
    summary.sent += 1;
    // The message is out: the claim stays even when recording the delivery fails.
    await store.markReminderSent(claim.id, messageId, this.options.clock()).catch((error: unknown) => {
      logError(logger, error, 'reminder_mark_sent_failed');
    });
    await this.options.honks.record({
      chatId,
      messageId,
      personId: person.id,
      issueId: issue.id,
      kind,
      identifier: snapshot.identifier,
      title: snapshot.title,
      url: snapshot.url,
      postedAt: this.options.clock(),
    });
    // Group messages are silent; the person is pinged privately. Whatever happens to the ping, the reminder stands.
    const ping = await pingPrivately(
      { api, logger, store, now: this.options.clock(), ...(this.options.execGate ? { execGate: this.options.execGate } : {}) },
      entry,
      { kind: 'reminder', departmentName: department.name, issue: snapshot },
      { chatId, topicId: department.topicId, messageId },
    );
    if (ping === 'sent') summary.pinged += 1;
    if (ping !== 'sent') summary.noPing += 1;
    return 'sent';
  }
}
