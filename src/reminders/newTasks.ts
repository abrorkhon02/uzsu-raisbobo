import type { Api } from 'grammy';
import type { Clock } from '../clock';
import { groupMessageUrl } from '../format/links';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import { People } from '../people';
import { REMINDER_POST_PREFIX, type Store } from '../store/types';
import { newTaskText, privateNewTaskPostsText, privateNewTaskText } from './copy';
import { isQuietHour } from './dates';
import { workspaceOf, type DepartmentsConfig } from './departments';
import { reminderDirectory, type Recipient } from './directory';
import type { LinearUsers } from './dueReads';
import { hasSameAssignee, isOpen, listAssigned, snapshotOf } from './issues';
import { postKeyboard, reminderKeyboard } from './keyboards';
import { endExpiredPause, isPaused, mentionOf } from './pauses';
import type { TaskPosts } from './posts';
import { sendPrivately } from './privateSend';
import type { ExecGate, Member } from './members';
import { liftDoneMutes } from './reminders';
import { loadRoster } from './roster';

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
  /** The groups, for the line that ends a pause. */
  departments: DepartmentsConfig;
  posts: TaskPosts;
  /** The Superheroes group, whose exec rule decides who is served. */
  groupChatId: number;
  /** With the access register: only execs in the reminders group are read from Linear and written to. */
  execGate?: ExecGate;
}

/** What one poll did, in counts only. */
export interface NewTaskSummary {
  people: number;
  /** People left out because they paused their reminders. */
  paused: number;
  /** People left out because the access register denies them as an exec in the reminders group; a failed lookup counts under failures. */
  withheld: number;
  /** Notices that reached nobody: the person has not started the bot, and the task has no post in a group. */
  unreached: number;
  /** People whose existing issues were recorded silently. */
  seeded: number;
  /** People who cannot be tied to one Linear user (yet), left as they are until they can. */
  unresolved: number;
  /** Private messages sent. */
  announced: number;
  /** Tasks posted in a group. */
  posted: number;
  /** New tasks kept for later because of the quiet hours. */
  held: number;
  failures: number;
}

/**
 * The job-run key of the post about a new task, kept until the private message
 * is settled. It starts like the key of a daily post, so a row left running by
 * a stop counts as sent. It ends in a colon, so it can be pruned by itself.
 */
const newPostKey = (telegramId: number, issueId: string): string => `${REMINDER_POST_PREFIX}new:${telegramId}:${issueId}:`;

/** A new task on its way to its person. */
interface News {
  issue: LinearIssue;
  /** The link to its post in the group; without one the private message is the card. */
  postUrl?: string;
  /** A post about it is out, or may be. */
  posted: boolean;
  /** The group could not be asked or refused the post, so a person who cannot be written to is tried again. */
  retry: boolean;
}

/**
 * Announces issues newly assigned to a person of config/people.json: a silent
 * post in the group of each task that has a place in a group the person is in,
 * then a private message that links the posts, or the card with its buttons
 * where there is no post to link. A person's first poll only records their
 * current issues, so nobody is flooded; from then on an issue the bot has not
 * seen assigned to them is announced once. The private message is
 * claim-then-send, like the reminders: the (person, issue) slot is taken first
 * and freed when the message was not delivered. Nothing is posted or sent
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
    const roster = await loadRoster({ store, people: only === undefined ? people : new People(people.all.filter((person) => person.telegramId === only)), logger, ...(execGate ? { gate: { execGate, chatId: this.options.groupChatId } } : {}) });
    summary.failures += roster.failures;
    summary.withheld += roster.withheld;
    const recipients = await this.recipients().catch((error: unknown) => {
      logError(logger, error, 'new_task_users_failed');
      return null;
    });
    for (const member of roster.members) {
      summary.people += 1;
      try {
        const recipient = recipients?.get(member.entry.telegramId);
        await endExpiredPause({ store, api: this.options.api, departments, logger }, member.person, member.entry, now, recipient?.assigneeEmail);
        if (recipients === null) {
          summary.failures += 1;
          continue;
        }
        // Someone Linear does not know has no tasks to record yet. Seeding them now would announce
        // every task they already have as new on the day their account appears, so wait for it.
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
    const fresh: LinearIssue[] = [];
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
      fresh.push(issue);
    }
    await this.announce(member, fresh, summary);
  }

  /**
   * The post in the group of each task first, then the private messages: one
   * that links all the posts, and the card of each task without a link.
   */
  private async announce(member: Member, issues: readonly LinearIssue[], summary: NewTaskSummary): Promise<void> {
    const { logger } = this.options;
    const news: News[] = [];
    for (const listed of issues) {
      try {
        const one = await this.postFirst(member, listed, summary);
        if (one !== null) news.push(one);
      } catch (error) {
        logError(logger, error, 'new_task_post_failed');
        summary.failures += 1;
      }
    }
    const linked = news.filter(({ postUrl }) => postUrl !== undefined);
    const messages = [...(linked.length > 0 ? [linked] : []), ...news.filter(({ postUrl }) => postUrl === undefined).map((one) => [one])];
    for (const message of messages) {
      try {
        await this.tell(member, message, summary);
      } catch (error) {
        logError(logger, error, 'new_task_tell_failed');
        summary.failures += 1;
      }
    }
  }

  /**
   * Posts the task in its group when it has a place in one the person is in,
   * and says what the private message is to link. The list the task came from
   * may be minutes old, so the task is read again first: only what Linear says
   * now decides the place and the text. Null: nothing is to be said now.
   *
   * The post has a claim of its own, so a later poll (a refused private
   * message, a restart) finds the post and never makes a second one.
   */
  private async postFirst(member: Member, listed: LinearIssue, summary: NewTaskSummary): Promise<News | null> {
    const { store, posts, linear, logger, clock, doneStateName } = this.options;
    const { entry } = member;
    const card = (issue: LinearIssue): News => ({ issue, posted: false, retry: false });
    if (posts.placeOf(listed) === null) return card(listed);
    let issue: LinearIssue | null;
    try {
      issue = await linear.getIssue(listed.id);
    } catch (error) {
      logError(logger, error, 'new_task_read_failed');
      summary.failures += 1;
      return null;
    }
    if (issue === null || !isOpen(issue, doneStateName) || !hasSameAssignee(issue, listed)) return null;
    const place = posts.placeOf(issue);
    if (place === null) return card(issue);
    const status = await posts.inGroup(member, place);
    if (status === 'denied') return card(issue);
    if (status === 'unknown') {
      summary.failures += 1;
      return { ...card(issue), retry: true };
    }
    const there = await posts.urlOf(member, issue.id, place);
    if (there !== null) return { issue, postUrl: there, posted: true, retry: false };
    const key = newPostKey(entry.telegramId, issue.id);
    // A claim that cannot be taken belongs to a post that is out, or may be.
    if (!(await store.claimJobRun(key, clock())) && !(await store.retryJobRun(key, clock()))) return { ...card(issue), posted: true };
    const result = await posts.send(member, issue, place, 'NEW_TASK', newTaskText(snapshotOf(issue), issue.dueDate, mentionOf(entry)));
    if (result.outcome === 'sent') {
      await store.finishJobRun(key, clock());
      summary.posted += 1;
      const postUrl = groupMessageUrl(place.chatId, place.topicId ?? null, result.messageId);
      return { ...card(issue), posted: true, ...(postUrl === null ? {} : { postUrl }) };
    }
    if (result.outcome === 'uncertain') {
      await store.finishJobRun(key, clock());
      return { ...card(issue), posted: true };
    }
    await store.failJobRun(key);
    // A bot that was removed from the group is not asked again every five minutes.
    if (result.outcome === 'unreachable') return card(issue);
    summary.failures += 1;
    return { ...card(issue), retry: true };
  }

  /** One private message, claim-then-send: about several posted tasks, or the card of one task. */
  private async tell(member: Member, news: readonly News[], summary: NewTaskSummary): Promise<void> {
    const { store, clock } = this.options;
    const { person, entry } = member;
    const claimed: News[] = [];
    const release = async (of: readonly News[]): Promise<void> => {
      for (const { issue } of of) await store.releaseSeen(person.id, issue.id);
    };
    // Once the private message is settled, a task that leaves the person and comes back is new, and posted again.
    const settle = async (of: readonly News[]): Promise<void> => {
      for (const { issue } of of) await store.pruneJobRuns(newPostKey(entry.telegramId, issue.id), new Date(clock().getTime() + 1));
    };
    for (const one of news) if (await store.claimSeen(person.id, snapshotOf(one.issue))) claimed.push(one);
    const [first] = claimed;
    if (first === undefined) return;
    const linked = claimed.flatMap(({ issue, postUrl }) => (postUrl === undefined ? [] : [{ issue: snapshotOf(issue), dueDate: issue.dueDate, postUrl }]));
    const snapshot = snapshotOf(first.issue);
    const result = await sendPrivately(
      this.options,
      { telegramId: entry.telegramId, personId: person.id },
      linked.length > 0 ? privateNewTaskPostsText(linked) : privateNewTaskText(snapshot, first.issue.dueDate),
      linked.length === 0 ? reminderKeyboard(first.issue.id, snapshot.url) : linked.length === 1 ? postKeyboard(linked[0]!.postUrl) : undefined,
    ).catch(async (error: unknown) => {
      await release(claimed);
      throw error;
    });
    if (result.outcome === 'refused') {
      await release(claimed);
      summary.failures += 1;
      return;
    }
    if (result.outcome === 'sent') {
      summary.announced += 1;
      // Only the card has buttons that act on the task.
      if (linked.length === 0) await this.recordNotice(person.id, first.issue.id, entry.telegramId, result.messageId);
    }
    if (result.outcome !== 'unreachable') {
      await settle(claimed);
      return;
    }
    // Cannot be written to in private: the post is the notice. A task without one is tried again, or counted.
    const again = claimed.filter(({ posted, retry }) => !posted && retry);
    await release(again);
    summary.unreached += claimed.filter(({ posted, retry }) => !posted && !retry).length;
    await settle(claimed.filter((one) => !again.includes(one)));
  }

  /** The buttons under the message find their person through this record. */
  private async recordNotice(personId: string, issueId: string, chatId: number, messageId: number): Promise<void> {
    await this.options.store.recordAnnouncement(personId, issueId, chatId, messageId).catch((error: unknown) => {
      logError(this.options.logger, error, 'new_task_record_failed');
    });
  }
}
