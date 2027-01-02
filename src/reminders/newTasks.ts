import type { Api, InlineKeyboard } from 'grammy';
import type { AccessStatus } from '../access';
import type { Clock } from '../clock';
import { groupMessageUrl } from '../format/links';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import { People } from '../people';
import type { Store } from '../store/types';
import { button, newTaskText, privateNewTaskPostsText, privateNewTaskText } from './copy';
import { isQuietHour } from './dates';
import { workspaceOf, type DepartmentsConfig, type Place } from './departments';
import { reminderDirectory, type Recipient } from './directory';
import type { LinearUsers } from './dueReads';
import { newPostKey } from './honks';
import { hasSameAssignee, isOpen, listAssigned, snapshotOf } from './issues';
import { partKeyboard, postKeyboard, reminderKeyboard, withApp } from './keyboards';
import { endExpiredPause, isPaused, mentionOf } from './pauses';
import type { TaskPosts } from './posts';
import type { SharedTasks } from './sharedTasks';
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
  /** Hears every list of a person's open tasks the poll reads. */
  listed?: (email: string, issues: readonly LinearIssue[]) => void;
  /** The groups, for the line that ends a pause. */
  departments: DepartmentsConfig;
  posts: TaskPosts;
  /** The tasks for several people, whose one post stands for all their parts. */
  shared: Pick<SharedTasks, 'refresh' | 'namesFor'>;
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

/** A new task on its way to its person. */
interface News {
  issue: LinearIssue;
  /**
   * Its post in the group: standing, with its link; out or maybe out, with
   * nothing to link; not there and to be tried again, when the group could not
   * be asked or refused it; or not there.
   */
  post: { url: string } | 'maybe-out' | 'try-again' | 'none';
  /** The first names of the others, on a part of a task for several people. */
  others?: string[];
  /** A part of a task for several people: Done stands on its private message. */
  part?: true;
}

type Linked = News & { post: { url: string } };

const isLinked = (one: News): one is Linked => typeof one.post === 'object';

/** The private message about the tasks whose slots were taken. */
type Compose<T extends News> = (claimed: readonly [T, ...T[]]) => { text: string; keyboard: InlineKeyboard | undefined };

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
    const { store, people, users, linear } = this.options;
    const { recipients } = await reminderDirectory({ store, people, users: await users.read(), linear });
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
    this.options.listed?.(assigneeEmail, mine);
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
    const { logger, posts } = this.options;
    const news: News[] = [];
    const asked = new Map<number, Promise<AccessStatus>>();
    const inGroup = (place: Place): Promise<AccessStatus> => {
      const status = asked.get(place.chatId) ?? posts.inGroup(member, place);
      asked.set(place.chatId, status);
      return status;
    };
    for (const listed of issues) {
      try {
        const one = await this.postFirst(member, listed, inGroup, summary);
        if (one !== null) news.push(one);
      } catch (error) {
        logError(logger, error, 'new_task_post_failed');
        summary.failures += 1;
      }
    }
    const tell = async <T extends News>(about: readonly T[], compose: Compose<T>): Promise<void> => {
      try {
        await this.tell(member, about, compose, summary);
      } catch (error) {
        logError(logger, error, 'new_task_tell_failed');
        summary.failures += 1;
      }
    };
    const linked = news.filter(isLinked);
    if (linked.length > 0) {
      await tell(linked, (claimed) => ({
        text: privateNewTaskPostsText(claimed.map(({ issue, post, others }) => ({ issue: snapshotOf(issue), dueDate: issue.dueDate, postUrl: post.url, others }))),
        keyboard: claimed.length === 1 ? postKeyboard(claimed[0].post.url, claimed[0].part ? claimed[0].issue.id : undefined) : undefined,
      }));
    }
    for (const one of news.filter((each) => !isLinked(each))) {
      // A part whose post the person is not linked to is reached through the app.
      const [app] = await posts.appLinks([one.issue]);
      await tell([one], ([{ issue, others }]) => {
        const snapshot = snapshotOf(issue);
        const keyboard = app === undefined ? withApp(reminderKeyboard(issue.id, snapshot.url), posts.appLink(issue)) : partKeyboard(issue.id).webApp(button.openInRais, app.url);
        return { text: privateNewTaskText(snapshot, issue.dueDate, others), keyboard };
      });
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
  private async postFirst(member: Member, listed: LinearIssue, inGroup: (place: Place) => Promise<AccessStatus>, summary: NewTaskSummary): Promise<News | null> {
    const { store, posts, clock } = this.options;
    const { person, entry } = member;
    const unposted = (issue: LinearIssue): News => ({ issue, post: 'none' });
    const mainId = await this.sharedMain(listed);
    if (mainId !== null) return this.partNews(member, listed, mainId, inGroup, summary);
    if (posts.placeOf(listed) === null) return unposted(listed);
    const issue = await this.readAgain(listed, summary);
    if (issue === null) return null;
    const place = posts.placeOf(issue);
    if (place === null) return unposted(issue);
    const status = await inGroup(place);
    if (status === 'denied') return unposted(issue);
    if (status === 'unknown') {
      summary.failures += 1;
      return { issue, post: 'try-again' };
    }
    const key = newPostKey(person.id, issue.id);
    // A claim that cannot be taken belongs to a post that is out, or may be. Only then is a post that stands the one to link.
    if (!(await store.claimJobRun(key, clock())) && !(await store.retryJobRun(key, clock()))) {
      const url = await posts.urlOf(member, issue.id, place);
      return { issue, post: url === null ? 'maybe-out' : { url } };
    }
    const result = await posts.send(member, issue, place, 'NEW_TASK', newTaskText(snapshotOf(issue), issue.dueDate, mentionOf(entry)));
    if (result.outcome === 'sent') {
      await store.finishJobRun(key, clock());
      summary.posted += 1;
      const url = groupMessageUrl(place.chatId, place.topicId ?? null, result.messageId);
      return { issue, post: url === null ? 'maybe-out' : { url } };
    }
    if (result.outcome === 'uncertain') {
      await store.finishJobRun(key, clock());
      return { issue, post: 'maybe-out' };
    }
    await store.failJobRun(key);
    // A bot that was removed from the group is not asked again every five minutes.
    if (result.outcome === 'unreachable') return unposted(issue);
    summary.failures += 1;
    return { issue, post: 'try-again' };
  }

  /** The list a task came from may be minutes old. Null when it cannot be read, is over or is somebody else's now. */
  private async readAgain(listed: LinearIssue, summary: NewTaskSummary): Promise<LinearIssue | null> {
    const { linear, logger, doneStateName } = this.options;
    let issue: LinearIssue | null;
    try {
      issue = await linear.getIssue(listed.id);
    } catch (error) {
      logError(logger, error, 'new_task_read_failed');
      summary.failures += 1;
      return null;
    }
    return issue === null || !isOpen(issue, doneStateName) || !hasSameAssignee(issue, listed) ? null : issue;
  }

  /** The main issue of the task for several people this one belongs to; null for any other task. */
  private async sharedMain({ id, parentId }: LinearIssue): Promise<string | null> {
    const { store } = this.options;
    if (parentId != null && (await store.getSharedTask(parentId)) !== null) return parentId;
    return (await store.getSharedTask(id)) === null ? null : id;
  }

  /** A part of a task for several people: no post of its own, the private message links the one post of all of them. */
  private async partNews(member: Member, listed: LinearIssue, mainId: string, inGroup: (place: Place) => Promise<AccessStatus>, summary: NewTaskSummary): Promise<News | null> {
    // First, so that the part is read with what its main task passed on to it.
    const state = await this.options.shared.refresh(mainId);
    const issue = await this.readAgain(listed, summary);
    if (issue === null) return null;
    // The main task somebody took by hand is nobody's part.
    const part = issue.id === mainId ? {} : { part: true as const };
    if (state === null) return { issue, post: 'none', ...part };
    const { holders } = state;
    const named = await this.options.shared.namesFor(member.entry.telegramId, issue, () => Promise.resolve(holders));
    const others = named === undefined ? {} : { others: named };
    const { post } = state;
    if (typeof post !== 'object') {
      if (post === 'try-again') summary.failures += 1;
      return { issue, post, ...others, ...part };
    }
    const status = await inGroup(post.place);
    if (status === 'unknown') {
      summary.failures += 1;
      return { issue, post: 'try-again', ...others, ...part };
    }
    const url = status === 'denied' ? null : groupMessageUrl(post.place.chatId, post.place.topicId ?? null, post.messageId);
    return { issue, post: url === null ? 'none' : { url }, ...others, ...part };
  }

  /** One private message, claim-then-send: about several posted tasks, or the card of one task. */
  private async tell<T extends News>(member: Member, news: readonly T[], compose: Compose<T>, summary: NewTaskSummary): Promise<void> {
    const { store, clock, logger } = this.options;
    const { person, entry } = member;
    const claimed: T[] = [];
    const forEach = async (of: readonly News[], act: (issueId: string) => Promise<unknown>): Promise<void> => {
      for (const { issue } of of) {
        await act(issue.id).catch((error: unknown) => {
          logError(logger, error, 'new_task_settle_failed');
          summary.failures += 1;
        });
      }
    };
    const release = (of: readonly News[]): Promise<void> => forEach(of, (issueId) => store.releaseSeen(person.id, issueId));
    // Once the private message is settled, a task that leaves the person and comes back is new, and posted again.
    const settle = (of: readonly News[]): Promise<void> => forEach(of, (issueId) => store.pruneJobRuns(newPostKey(person.id, issueId), new Date(clock().getTime() + 1)));
    for (const one of news) {
      // A slot that cannot be taken holds back its own task only; the ones already taken are still told.
      try {
        if (await store.claimSeen(person.id, snapshotOf(one.issue))) claimed.push(one);
      } catch (error) {
        logError(logger, error, 'new_task_claim_failed');
        summary.failures += 1;
      }
    }
    const [first, ...rest] = claimed;
    if (first === undefined) return;
    const { text, keyboard } = compose([first, ...rest]);
    const result = await sendPrivately(this.options, { telegramId: entry.telegramId, personId: person.id }, text, keyboard).catch(async (error: unknown) => {
      await release(claimed);
      throw error;
    });
    if (result.outcome === 'refused') {
      await release(claimed);
      summary.failures += 1;
      return;
    }
    if (result.outcome === 'sent') summary.announced += 1;
    if (result.outcome !== 'unreachable') {
      await settle(claimed);
      return;
    }
    // Cannot be written to in private: the post is the notice. A task without one is tried again, or counted.
    const again = claimed.filter(({ post }) => post === 'try-again');
    await release(again);
    summary.unreached += claimed.filter(({ post }) => post === 'none').length;
    await settle(claimed.filter((one) => !again.includes(one)));
  }
}
