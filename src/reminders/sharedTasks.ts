import { GrammyError, type Api } from 'grammy';
import type { AccessStatus } from '../access';
import type { Clock } from '../clock';
import { KeyedLock } from '../keyedLock';
import type { TeamAccess } from '../linear/teamAccess';
import { CLOSED_STATE_TYPES, type IssueUpdate, type LinearClient, type LinearIssue, type LinearLabel } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import { REMINDER_POST_PREFIX, type Store } from '../store/types';
import { resolveState } from '../tools/newTask';
import { closedHonkText, movedHonkText, sharedDoneText, sharedReminderText, sharedTaskText, type DueTask, type SharedName } from './copy';
import { isQuietHour, reminderKindFor } from './dates';
import { groupOf, isForLeadership, leadershipPlaceOf, placeOf, workspaceOf, type DepartmentsConfig, type Place } from './departments';
import { personByTelegramId, reminderDirectory, type Recipient } from './directory';
import type { LinearUsers } from './dueReads';
import type { HonkService } from './honks';
import { escapeHtml, HTML_OPTIONS } from './html';
import { assigneeLabel, isDoneState, isOpen, isRemoved, orderTasks, snapshotOf } from './issues';
import { memberOf, type Member } from './members';
import { isPaused, mentionOf } from './pauses';
import type { TaskPosts } from './posts';
import { groupKeyboard, sendFailure, sendInGroup, sendPrivately } from './privateSend';
import type { IsoDate, ReminderKind, SharedTaskRecord } from './types';

export interface SharedTasksOptions {
  store: Store;
  linear: LinearClient;
  api: Pick<Api, 'sendMessage' | 'editMessageText'>;
  logger: Logger;
  clock: Clock;
  doneStateName: string;
  config: DepartmentsConfig;
  people: People;
  /** The Linear users, which tie a person to the assignee of a part. */
  users: Pick<LinearUsers, 'read'>;
  /** The teams of whoever reads a private message, which decide whether it names the others. */
  teamAccess: Pick<TeamAccess, 'teamsOf'>;
  posts: Pick<TaskPosts, 'inGroup'>;
  /** Removes the post a reminder replaced. */
  honks: Pick<HonkService, 'remove'>;
  raisUrl: () => string | undefined;
  /** The only person written to, in owner mode. */
  only?: number;
  /** With the access register: whether a person may use the bot right now. */
  mayUse?: (telegramId: number) => Promise<AccessStatus>;
}

/** How long a deletion in the app can be taken back. */
export const UNDO_MS = 60_000;
/** How long a part deleted or canceled is waited for: longer than Undo can be pressed, so that a slow read never closes what Undo still brings back. */
const CLOSE_AFTER_MS = 2 * UNDO_MS;
/** Linear empties its trash after 30 days: what was deleted is watched for a return until shortly before. */
const TRASH_WATCHED_MS = 29 * 24 * 60 * 60 * 1000;

/** Done, as Linear or the done state says it. */
const isFinished = (issue: LinearIssue, doneStateName: string): boolean => issue.state.type === 'completed' || isDoneState(issue, doneStateName);

/** Canceled, deleted or put away unfinished: nothing is waited for, nor said again. */
const isCalledOff = (issue: LinearIssue, doneStateName: string): boolean =>
  issue.trashed === true || (!isFinished(issue, doneStateName) && (isRemoved(issue) || CLOSED_STATE_TYPES.includes(issue.state.type)));

/** A part deleted or canceled so short a time ago that Undo in the app may still bring it back. */
function isUndoable(part: LinearIssue, doneStateName: string, now: number): boolean {
  const since = part.trashed === true ? part.archivedAt : isCalledOff(part, doneStateName) ? part.canceledAt : null;
  return since != null && now - Date.parse(since) <= CLOSE_AFTER_MS;
}

/** A part nothing will be waited for again: canceled, or gone for good. A deleted one may come back while Linear keeps it. */
const isGone = (part: LinearIssue, doneStateName: string, now: number): boolean =>
  isCalledOff(part, doneStateName) &&
  !isUndoable(part, doneStateName, now) &&
  (part.trashed !== true || (part.archivedAt != null && now - Date.parse(part.archivedAt) > TRASH_WATCHED_MS));

const LEADERSHIP = 'leadership';
const carriesLeadership = (issues: readonly LinearIssue[]): boolean => issues.some(({ labels }) => isForLeadership(labels ?? []));

/** Of the reminders owed on one day, the one the post of a task shows. */
const PRESSING: Readonly<Record<ReminderKind, number>> = { OVERDUE: 0, DUE: 1, BEFORE: 2, SNOOZE: 3 };

/** Whether the parts were given all the main task holds now. Labels Linear did not give in full say nothing. */
const allPassed = ({ passed }: SharedTaskRecord, { title, dueDate, labelIds }: LinearIssue): boolean =>
  title === passed.title && dueDate === passed.dueDate && (labelIds === undefined || (labelIds.length === passed.labelIds.length && labelIds.every((id) => passed.labelIds.includes(id))));

/** One person of a task for several people, with the parts that count for them. */
export interface PartHolder {
  /** Their Linear address, lower-cased. */
  email: string;
  firstName: string;
  /** Open ones first. */
  parts: LinearIssue[];
  done: boolean;
}

/** One person of a task for several people as the app shows them: by first name, never by address. */
export interface ShownPerson {
  name: string;
  done: boolean;
  /** The reader, on a part of theirs: `rest` says whether everything else they hold of the task is done. */
  mine?: true;
  rest?: boolean;
}

/** The people of a task for the reader of one of its parts. Without `reader`, as on the main task, nobody is marked. */
export function shownPeople(holders: readonly PartHolder[], doneStateName: string, reader?: { email: string; partId: string }): ShownPerson[] {
  return holders.map(({ email, firstName, parts, done }) => ({
    name: firstName,
    done,
    ...(email === reader?.email ? { mine: true as const, rest: parts.every((part) => part.id === reader.partId || isFinished(part, doneStateName)) } : {}),
  }));
}

/** Where the post of a task stands. `maybe-out`: sent with no known end. `try-again`: not there, for now. `none`: there is none. */
export type SharedPost = { place: Place; messageId: number } | 'maybe-out' | 'try-again' | 'none';

export interface SharedState {
  main: LinearIssue;
  holders: PartHolder[];
  post: SharedPost;
  /** Every part is done and the main task is closed. */
  over: boolean;
  /** The post that was there reads as the task stands now. */
  written: boolean;
}

/** What the one reminder post of a day is about. */
interface Reminding {
  kind: ReminderKind;
  /** The Berlin day of the reminder. */
  day: IsoDate;
  dueDate: IsoDate;
}

/** What a reminder run is told of the one post about a part of somebody it reminds. */
export interface Reminded {
  /** `out`: made earlier that day, or may have been. `unknown`: nobody could be checked. `none`: nothing is posted. */
  outcome: 'sent' | 'uncertain' | 'out' | 'refused' | 'unreachable' | 'unknown' | 'none';
  /** Whether the post mentions that person. */
  mentioned: boolean;
  /** That person may not be posted about where the post goes. */
  withheld: boolean;
}

const NOT_POSTED: Reminded = { outcome: 'none', mentioned: false, withheld: false };

/** A main task and all its parts, as one read found them. */
interface TaskRead {
  main: LinearIssue | null;
  parts: LinearIssue[];
}

/** What one read of every watched task found, shared by everything a poll does. */
export interface Watched {
  /** The reads made of single tasks when this one started; a later one of a task is newer than what is here. */
  after: number;
  /** By the id of the main task; null for a task of a workspace that did not answer. */
  tasks: ReadonlyMap<string, TaskRead | null>;
}

/** The job-run key of the one reminder post of a task and day. */
const sharedPostKey = (day: IsoDate, mainId: string): string => `${REMINDER_POST_PREFIX}${day}:shared:${mainId}`;

/** Noted by a reminder run for a part put off until that day: its owner is not reminded of it in the group then. */
export const quietKey = (day: IsoDate, partId: string): string => `${REMINDER_POST_PREFIX}${day}:quiet:${partId}`;

/**
 * A list without the main task of a task for several people wherever its parts stand for it: beside one of them, or
 * while one is open somewhere else, and one Rais closed while it stays in the done state. A list `searched` by words
 * keeps it where its parts are elsewhere, since its text is what the words may have found, and a closed one only when
 * the search asks for `all` tasks, the finished ones too. Parents made by hand in Linear stay.
 */
export async function withoutMainTasks(
  { store, linear, doneStateName, searched }: { store: Pick<Store, 'findSharedTasks'>; linear: Pick<LinearClient, 'listParts'>; doneStateName: string; searched?: 'open' | 'all' | undefined },
  issues: readonly LinearIssue[],
): Promise<LinearIssue[]> {
  const rows = await store.findSharedTasks(issues.map((issue) => issue.id));
  const hidden = new Set<string>();
  for (const { issueId, closedAt } of rows) {
    const beside = issues.some((issue) => issue.parentId === issueId && !isRemoved(issue) && (issue.state.type === 'completed' || !CLOSED_STATE_TYPES.includes(issue.state.type)));
    // In the done state Rais gave it, it is not an open task, however its date stands.
    const closed = searched !== 'all' && closedAt !== null && issues.some((issue) => issue.id === issueId && issue.state.type !== 'completed' && isDoneState(issue, doneStateName));
    if (beside || closed) hidden.add(issueId);
    if (beside || closed || searched !== undefined) continue;
    if ((await linear.listParts(issueId)).some((part) => isOpen(part, doneStateName))) hidden.add(issueId);
  }
  return issues.filter((issue) => !hidden.has(issue.id));
}

/** What a post says and whether it has its buttons. */
const shownKey = (buttons: boolean, text: string): string => `${buttons}:${text}`;

const firstWord = (name: string): string => name.trim().split(/\s+/)[0] ?? '';

/**
 * The people of a main task by its parts. A part that is deleted or canceled is not waited for, and one that nobody has
 * counts for nobody; one that was handed on counts for whoever has it now.
 */
export function partHolders(parts: readonly LinearIssue[], doneStateName: string, people: People): PartHolder[] {
  const finished = (part: LinearIssue): boolean => isFinished(part, doneStateName);
  const holders = new Map<string, PartHolder>();
  for (const part of orderTasks(parts)) {
    // Linear archives finished work by itself: a done part in the archive still counts.
    if (isCalledOff(part, doneStateName)) continue;
    const email = part.assigneeEmail?.toLowerCase();
    if (email === undefined) continue;
    const holder = holders.get(email) ?? { email, firstName: assigneeLabel(part, people), parts: [], done: true };
    if (finished(part)) holder.parts.push(part);
    else holder.parts.unshift(part);
    holder.done &&= finished(part);
    holders.set(email, holder);
  }
  return [...holders.values()];
}

/**
 * Where the one post of a task goes. The main task belongs to nobody, so in a group with departments it has no place of
 * its own: it then goes by its people, with the labels of the main task, to the leadership group when one of them
 * belongs there, since that audience is the narrower one, and otherwise to the topic of the first. The label
 * "leadership" on the main task or on a part fails closed and counts before any topic: the task goes to the leadership
 * group of its country, on a board with one topic too, or nowhere. Null: in no group.
 */
function sharedPlace(config: DepartmentsConfig, main: LinearIssue, parts: readonly LinearIssue[], holders: readonly PartHolder[]): Place | null {
  // One whose labels are not known in full may be for leadership.
  if ([main, ...parts].some(({ labels }) => labels === undefined)) return null;
  if (carriesLeadership([main, ...parts])) return groupOf(config, main) === undefined ? null : leadershipPlaceOf(config, main);
  const own = placeOf(config, main);
  const homes = holders.flatMap(({ email }) => placeOf(config, { ...main, assigneeEmail: email }) ?? []);
  const ofParts = holders.flatMap(({ parts: held }) => held.flatMap((part) => placeOf(config, part) ?? []));
  const leadership = Object.values(config.leadership).map(({ chatId }) => chatId);
  return [...(own === null ? [] : [own]), ...ofParts, ...homes].find(({ chatId }) => leadership.includes(chatId)) ?? own ?? homes[0] ?? null;
}

/** Whether a post in this chat has to be emptied: the task goes elsewhere now, or the chat may not show it. */
function hasMoved(config: DepartmentsConfig, chatId: number, main: LinearIssue, parts: readonly LinearIssue[], holders: readonly PartHolder[]): boolean {
  const place = sharedPlace(config, main, parts, holders);
  if (place !== null) return place.chatId !== chatId;
  // With nobody left to go by, the board of the task still says whether this is its group.
  return holders.length > 0 || carriesLeadership([main, ...parts]) || groupOf(config, main)?.chatId !== chatId;
}

/**
 * The tasks for several people: one post in the group of the main task, edited
 * as the parts are done and replaced by the one reminder of a day; the main
 * task is closed with the last part and whoever asked gets one line. A title,
 * due date or label changed on the main task is passed on to the open parts,
 * the labels of one for leadership also to a part in review, and canceling it
 * cancels the open ones. Only main issues with a row in the store are
 * treated so. Who has a part and whether it is done is read from Linear every
 * time.
 *
 * Everything about one task runs one after another. A run reads Linear after it
 * got its turn, or takes the read a poll shares for all tasks only while the
 * task was not read by itself since, and never writes to Linear on a shared
 * read. So a late run never writes an older count over a newer one. The post
 * and the line to the asker are taken in the row before they are sent, so
 * neither is sent twice after a restart.
 */
export class SharedTasks {
  private readonly lock = new KeyedLock();
  /** The reminder posts a group without the bot did not take: trying again within the day cannot help. */
  private readonly givenUp = new Set<string>();
  /** What each post says, so an unchanged one is not edited again. */
  private readonly shown = new Map<string, string>();
  /** Tasks whose post Telegram would not take as it reads now: `shown` holds it all the same, so that it is not asked again. */
  private readonly refused = new Set<string>();
  /** Counts the starts and ends of reads of single tasks; `readAt` holds the last one of each task. */
  private reads = 0;
  private readonly readAt = new Map<string, number>();

  constructor(private readonly options: SharedTasksOptions) {}

  /**
   * Reads every task whose asker has not been told of its end: the main tasks at once and all their parts at once, in
   * each workspace. A workspace that does not answer holds up its own tasks only.
   */
  async watch(): Promise<Watched> {
    const { store, linear, logger } = this.options;
    const rows = await store.listOpenSharedTasks();
    const after = this.reads;
    const workspaces = new Map<string, string[]>();
    for (const { issueId } of rows) workspaces.set(workspaceOf(issueId), [...(workspaces.get(workspaceOf(issueId)) ?? []), issueId]);
    const tasks = new Map<string, TaskRead | null>(rows.map((row) => [row.issueId, null]));
    for (const ids of workspaces.values()) {
      try {
        const [mains, parts] = await Promise.all([linear.listIssuesOrRemoved(ids), linear.listPartsOf(ids)]);
        for (const id of ids) tasks.set(id, { main: mains.find((main) => main.id === id) ?? null, parts: parts.filter((part) => part.parentId === id) });
      } catch (error) {
        logError(logger, error, 'shared_task_read_failed');
      }
    }
    return { after, tasks };
  }

  /** Brings every watched task up to date. Run with every poll. */
  async sync(watched?: Watched): Promise<void> {
    const shared = watched ?? (await this.watch());
    for (const issueId of shared.tasks.keys()) await this.update(issueId, shared);
  }

  /**
   * Passes what changed on every main task on to its parts, before anybody else shows them. Returns the parts that are
   * not to be shown: a label says who may see a task, so those whose labels are behind. Never throws.
   */
  async passOnAll(watched?: Watched): Promise<ReadonlySet<string>> {
    const { logger } = this.options;
    const unlabelled = new Set<string>();
    try {
      const shared = watched ?? (await this.watch());
      for (const issueId of shared.tasks.keys()) {
        await this.lock.run(issueId, () => this.passOnOne(issueId, shared, unlabelled)).catch((error: unknown) => logError(logger, error, 'shared_task_pass_failed'));
      }
    } catch (error) {
      logError(logger, error, 'shared_task_pass_failed');
    }
    return unlabelled;
  }

  /** `refresh` for a caller that only wants the group and Linear brought up to date; never throws. */
  async update(issueId: string, watched?: Watched): Promise<SharedState | null> {
    return this.lock.run(issueId, () => this.bringUpToDate(issueId, watched)).catch((error: unknown) => {
      logError(this.options.logger, error, 'shared_task_failed');
      return null;
    });
  }

  /** What the shared read says of a task; undefined when it was read by itself since, or came after. Null: no answer. */
  private current(issueId: string, { after, tasks }: Watched): TaskRead | null | undefined {
    return (this.readAt.get(issueId) ?? 0) > after ? undefined : tasks.get(issueId);
  }

  /**
   * A read of one task made alone. It counts as newer than a shared read from its start until after it ended: its answer
   * may be newer than one of a shared read that started before it, or while it was on its way.
   */
  private async asNewest<T>(issueId: string, read: () => Promise<T>): Promise<T> {
    this.readAt.set(issueId, (this.reads += 1));
    try {
      return await read();
    } finally {
      this.readAt.set(issueId, (this.reads += 1));
    }
  }

  private readAlone(issueId: string): Promise<TaskRead> {
    const { linear } = this.options;
    return this.asNewest(issueId, async () => {
      const main = await linear.getIssueOrRemoved(issueId);
      return { main, parts: await linear.listParts(issueId) };
    });
  }

  private async passOnOne(issueId: string, watched: Watched, unlabelled: Set<string>): Promise<void> {
    const row = await this.options.store.getSharedTask(issueId);
    let read = this.current(issueId, watched);
    if (row === null || read === null) return;
    // Nothing is written on a read that was shared.
    if (read === undefined || (read.main !== null && read.main.trashed !== true && !allPassed(row, read.main))) read = await this.readAlone(issueId);
    const { main } = read;
    if (main === null || main.trashed === true) return;
    let { parts } = read;
    try {
      if (!allPassed(row, main)) parts = await this.passOn(row, main, parts, unlabelled);
    } finally {
      this.hideUnlabelled(main, parts, unlabelled);
    }
  }

  /** A part of a task for leadership that lacks the label, for whatever reason, is not shown where the label would keep it out. */
  private hideUnlabelled(main: LinearIssue, parts: readonly LinearIssue[], unlabelled: Set<string>): void {
    if (!carriesLeadership([main])) return;
    const { config } = this.options;
    for (const part of parts) {
      if (placeOf(config, part)?.key !== placeOf(config, { ...part, labels: [...(part.labels ?? []), LEADERSHIP] })?.key) unlabelled.add(part.id);
    }
  }

  /**
   * Brings one task up to date: posts it, or edits its post, closes the main task with its last part and tells the
   * asker. Null for an issue that is not a task for several people, or whose main task Linear does not show.
   */
  refresh(issueId: string): Promise<SharedState | null> {
    return this.lock.run(issueId, () => this.bringUpToDate(issueId));
  }

  /** The main task of the task for several people this part belongs to; null for any other task. */
  async mainOf({ parentId }: Pick<LinearIssue, 'parentId'>): Promise<string | null> {
    return parentId == null || (await this.options.store.getSharedTask(parentId)) === null ? null : parentId;
  }

  /** What `reader` is told of the others on a part of a task for several people: `namesFor`; undefined for any other task. Never throws. */
  async others(issue: LinearIssue, reader: number): Promise<string[] | undefined> {
    const { linear, logger, doneStateName, people } = this.options;
    try {
      const mainId = await this.mainOf(issue);
      if (mainId === null) return undefined;
      return await this.namesFor(reader, issue, async () => partHolders(await linear.listParts(mainId), doneStateName, people));
    } catch (error) {
      logError(logger, error, 'shared_others_failed');
      return undefined;
    }
  }

  /**
   * The first names of the others who hold a part, for a private message to `reader` about `issue`: only while the team
   * of that task is one of theirs, else undefined, as without an answer. The one place that decides it; a post in a group
   * has `mayName`. Never throws.
   */
  async namesFor(reader: number, issue: LinearIssue, holders: () => Promise<readonly PartHolder[]>): Promise<string[] | undefined> {
    const { teamAccess, logger } = this.options;
    try {
      const teamIds = await teamAccess.teamsOf(reader);
      if (teamIds !== null && !teamIds.has(issue.team.id)) return undefined;
      const own = issue.assigneeEmail?.toLowerCase();
      return (await holders()).flatMap((holder) => (holder.email === own ? [] : [holder.firstName]));
    } catch (error) {
      logError(logger, error, 'shared_others_failed');
      return undefined;
    }
  }

  /**
   * Whether a post in this chat may still name the people of the task: not when the task is for leadership and the chat
   * is not where that goes. Without an answer it may not. Never throws.
   */
  async mayName(mainId: string, parts: readonly LinearIssue[], chatId: number): Promise<boolean> {
    const { linear, logger, config, doneStateName } = this.options;
    try {
      const main = await linear.getIssueOrRemoved(mainId);
      if (main === null) return false;
      const counted = parts.filter((part) => !isCalledOff(part, doneStateName));
      return !carriesLeadership([main, ...counted]) || sharedPlace(config, main, counted, [])?.chatId === chatId;
    } catch (error) {
      logError(logger, error, 'shared_names_failed');
      return false;
    }
  }

  /**
   * Whether the post of a task still stands in a chat that may show it, so that it can be linked. Without an answer it
   * does not. Never throws.
   */
  async postStands(mainId: string): Promise<boolean> {
    const { store, linear, logger, config, doneStateName, people } = this.options;
    try {
      const row = await store.getSharedTask(mainId);
      if (row === null || row.chatId === null) return false;
      const main = await linear.getIssueOrRemoved(mainId);
      if (main === null) return false;
      const parts = await linear.listParts(mainId);
      const counted = parts.filter((part) => !isCalledOff(part, doneStateName));
      return !hasMoved(config, row.chatId, main, counted, partHolders(parts, doneStateName, people));
    } catch (error) {
      logError(logger, error, 'shared_link_failed');
      return false;
    }
  }

  /**
   * The one silent reminder post of a task for a day, asked for by the run for each person whose part is due.
   * It is claimed before it is sent, so two people and a restart make one; a refused send frees it for the next.
   */
  remind(mainId: string, task: DueTask, today: IsoDate): Promise<Reminded> {
    return this.lock.run(mainId, () => this.postReminder(mainId, task, today));
  }

  private async postReminder(mainId: string, { issue: listed, kind: asked }: DueTask, today: IsoDate): Promise<Reminded> {
    const { store, clock, doneStateName, people } = this.options;
    // What was put off until today is said in private only.
    if (asked === 'SNOOZE') return NOT_POSTED;
    const row = await store.getSharedTask(mainId);
    if (row === null) return NOT_POSTED;
    const { main, parts: found } = await this.readAlone(mainId);
    // A main task set to done by hand still has its open parts reminded of.
    if (main === null || isCalledOff(main, doneStateName)) return NOT_POSTED;
    const parts = await this.passOn(row, main, found);
    const holders = partHolders(parts, doneStateName, people);
    const email = listed.assigneeEmail?.toLowerCase();
    // The list the run read may be minutes old.
    const part = holders.find((holder) => holder.email === email)?.parts.find((each) => each.id === listed.id);
    if (email === undefined || part === undefined || !isOpen(part, doneStateName) || part.dueDate === null) return NOT_POSTED;
    const kind = part.dueDate === listed.dueDate ? asked : reminderKindFor(today, part.dueDate);
    const place = sharedPlace(this.options.config, main, parts.filter((each) => !isCalledOff(each, doneStateName)), holders);
    if (kind === null || place === null) return NOT_POSTED;

    // One post a day for all: it shows the most pressing of what an open part is owed today.
    const owed = [{ kind, dueDate: part.dueDate }];
    for (const each of holders.flatMap((holder) => holder.parts)) {
      const theirs = isOpen(each, doneStateName) && each.dueDate !== null ? reminderKindFor(today, each.dueDate) : null;
      if (theirs !== null) owed.push({ kind: theirs, dueDate: each.dueDate! });
    }
    const [pressing] = owed.sort((a, b) => PRESSING[a.kind] - PRESSING[b.kind] || a.dueDate.localeCompare(b.dueDate));
    const reminding: Reminding = { ...pressing!, day: today };
    const { names, mentioned, denied, unknown } = await this.names(holders, place, reminding, part.id);
    const said = { mentioned: mentioned.has(email), withheld: denied.has(email) };
    if (mentioned.size === 0) return { ...said, outcome: unknown > 0 ? 'unknown' : 'none' };
    const key = sharedPostKey(today, mainId);
    if (this.givenUp.has(key)) return { ...said, outcome: 'unreachable' };
    if (!(await store.claimJobRun(key, clock())) && !(await store.retryJobRun(key, clock()))) return { ...said, outcome: 'out' };

    let first: boolean;
    try {
      await this.removeReplaced(row);
      // A task without a post yet: the reminder is its post, so no new-task post follows it.
      first = row.chatId === null && (await store.claimSharedPost(mainId, place.chatId));
    } catch (error) {
      await store.failJobRun(key);
      throw error;
    }
    const snapshot = snapshotOf(main);
    const text = sharedReminderText(reminding.kind, snapshot, reminding.dueDate, names, today);
    const result = await sendInGroup(this.options, place, text, snapshot);
    if (result.outcome === 'sent') {
      const replaced = row.chatId === null || row.messageId === null ? null : { chatId: row.chatId, messageId: row.messageId };
      await store.setSharedReminder(mainId, { ...reminding, chatId: place.chatId, messageId: result.messageId }, replaced);
      this.shown.set(mainId, shownKey(true, text));
      await store.finishJobRun(key, clock());
      const now = await store.getSharedTask(mainId);
      if (now !== null) await this.removeReplaced(now);
    } else if (result.outcome === 'uncertain') {
      // The older post, if there is one, stays the one that is edited.
      if (first) await store.setSharedReminder(mainId, { ...reminding, chatId: place.chatId, messageId: null }, null);
      await store.finishJobRun(key, clock());
    } else {
      if (first) await store.releaseSharedPost(mainId);
      await store.failJobRun(key);
      if (result.outcome === 'unreachable') this.givenUp.add(key);
    }
    return { ...said, outcome: result.outcome };
  }

  /** Takes the post a reminder replaced off the chat, as any older post about a task goes. Kept for the next poll when Telegram did not answer. */
  private async removeReplaced({ issueId, chatId, oldChatId, oldMessageId, identifier, title, url }: SharedTaskRecord): Promise<void> {
    const { store, honks } = this.options;
    if (oldChatId === null || oldMessageId === null) return;
    const removal = await honks.remove({ chatId: oldChatId, messageId: oldMessageId, identifier, title, url }, oldChatId === chatId ? 'replaced' : 'moved');
    if (removal !== 'retry') await store.clearSharedReplaced(issueId);
  }

  /**
   * Whether the reminder of a day is for this person: an open part of theirs calls for one, or is the one the run
   * `asked` about, and they neither stopped it nor put it off.
   */
  private async isDue({ day, dueDate }: Reminding, holder: PartHolder, { person }: Member, asked?: string): Promise<boolean> {
    const { store, doneStateName } = this.options;
    const due = holder.parts.filter(
      (part) => isOpen(part, doneStateName) && part.dueDate !== null && (part.id === asked || part.dueDate === dueDate || reminderKindFor(day, part.dueDate) !== null),
    );
    if (due.length === 0) return false;
    const mutes = await store.listMutes(person.id);
    const snoozed = new Set((await store.listSnoozes(person.id, day)).map((snooze) => snooze.issueId));
    for (const part of due) {
      // A Done mute of an older due date is over.
      const muted = mutes.some((mute) => mute.issueId === part.id && (mute.reason === 'STOPPED' || mute.dueDate === part.dueDate));
      if (!muted && !snoozed.has(part.id) && (await store.jobRunStatus(quietKey(day, part.id))) === null) return true;
    }
    return false;
  }

  private async bringUpToDate(issueId: string, watched?: Watched): Promise<SharedState | null> {
    const { store, clock, doneStateName, people, logger } = this.options;
    const row = await store.getSharedTask(issueId);
    if (row === null) return null;
    await this.removeReplaced(row).catch((error: unknown) => logError(logger, error, 'shared_task_replaced_failed'));
    const shared = watched === undefined ? undefined : this.current(issueId, watched);
    if (shared === null) return null;
    const { main, parts: found } = shared ?? (await this.readAlone(issueId));
    // Nothing is written to Linear, and nothing ended, on a shared read: the task is read by itself first.
    const alone = (): Promise<SharedState | null> => this.bringUpToDate(issueId);
    const cardOpen = (): Promise<boolean> => store.partsCardOpen(row.askerId, issueId, clock());
    if (main === null) {
      // Gone with everything below it: nothing is left to watch.
      if (found.length > 0 || (await cardOpen())) return null;
      if (shared !== undefined) return alone();
      await this.end(issueId);
      return null;
    }
    if (main.trashed === true) {
      // Deleted, and may still come back: the post says it is closed until it does.
      await this.sayClosed(row, main, found);
      if (main.archivedAt != null && clock().getTime() - Date.parse(main.archivedAt) > TRASH_WATCHED_MS) await this.end(issueId);
      return null;
    }
    if (shared !== undefined && !allPassed(row, main)) return alone();
    // Before anything is said or posted about a part, it carries what the main task does.
    const parts = await this.passOn(row, main, found);
    const completed = isFinished(main, doneStateName);
    if (isCalledOff(main, doneStateName)) {
      if (shared !== undefined) return alone();
      const canceled = !completed && CLOSED_STATE_TYPES.includes(main.state.type);
      if (canceled) await this.cancelParts(parts);
      if (!canceled || (await this.sayClosed(row, main, parts))) await this.end(issueId);
      return null;
    }
    const now = clock().getTime();
    // With every part canceled or gone there is nobody to wait for, ever.
    if (parts.every((part) => isGone(part, doneStateName, now)) && !(await cardOpen())) {
      if (shared !== undefined) return alone();
      if (await this.sayClosed(row, main, parts)) await this.end(issueId);
      return null;
    }
    const counted = parts.filter((part) => !isCalledOff(part, doneStateName));
    const holders = partHolders(parts, doneStateName, people);
    const everyoneDone = holders.length > 0 && holders.every((holder) => holder.done);
    // An open part that nobody has at the moment is still to be done.
    const unheld = counted.some((part) => part.assigneeEmail == null && isOpen(part, doneStateName));
    // A part deleted or canceled a moment ago may be back with Undo.
    const undoable = parts.some((part) => isUndoable(part, doneStateName, now));
    // A card that waits, or runs, may still give one more person a part.
    const complete = everyoneDone && !unheld && !undoable && !(await cardOpen());
    let closed = completed;
    if (complete && row.closedAt === null && !closed) {
      if (shared !== undefined) return alone();
      closed = await this.closeMain(main);
    }
    if (closed) await store.closeSharedTask(issueId, clock());
    // Over: every part is done and the main task was closed, now or before. A main task opened again is left open.
    const over = complete && (closed || row.closedAt !== null);

    const place = sharedPlace(this.options.config, main, counted, holders);
    let post: SharedPost = 'none';
    let current = true;
    let edited = false;
    if (row.chatId === null) {
      if (place !== null && holders.length > 0 && !everyoneDone) post = await this.post(main, place, holders);
    } else if (row.messageId === null) {
      post = 'maybe-out';
    } else {
      // A post left in a chat that may no longer show the task is not one to link to.
      if (place !== null && place.chatId === row.chatId) post = { place, messageId: row.messageId };
      current = await this.edit(row, main, place, counted, holders, over);
      edited = current && !this.refused.has(issueId);
    }
    if (over && current) await this.tellAsker(row, main, holders.length).catch((error: unknown) => logError(logger, error, 'shared_task_tell_failed'));
    return { main, holders, post, over, written: edited };
  }

  /** Nothing more is waited for, and the asker gets no line. */
  private async end(issueId: string): Promise<void> {
    const { store, clock } = this.options;
    await store.closeSharedTask(issueId, clock());
    await store.claimSharedTold(issueId, clock());
  }

  /**
   * Gives every open part what changed on the main task since the last time, and only then notes it, so a run cut off in
   * between finishes the rest. A part that no longer has the old value was changed alone and keeps its own. Returns the
   * parts as they are now. Throws when one could not be changed, after trying the others; `unlabelled` gets the parts
   * whose labels are behind.
   */
  private async passOn(row: SharedTaskRecord, main: LinearIssue, parts: LinearIssue[], unlabelled = new Set<string>()): Promise<LinearIssue[]> {
    const { store, linear, clock, doneStateName, logger } = this.options;
    // The post leaves a chat that may not show the task before anything else, whatever becomes of the passing on.
    await this.retirePost(row, main, parts);
    if (allPassed(row, main)) return parts;
    const before = row.passed;
    const labelIds = main.labelIds ?? before.labelIds;
    const added = labelIds.filter((id) => !before.labelIds.includes(id));
    const removed = before.labelIds.filter((id) => !labelIds.includes(id));

    // A part in review still stands on a board, so the labels of a task for leadership reach it too.
    const forLeadership = isForLeadership(main.labels ?? []);
    let changed = false;
    let failure: { error: unknown } | null = null;
    for (const part of parts) {
      const open = isOpen(part, doneStateName);
      if (!open && !(forLeadership && !isRemoved(part) && !CLOSED_STATE_TYPES.includes(part.state.type))) continue;
      const carried = part.labelIds;
      const removing = removed.filter((id) => carried === undefined || carried.includes(id));
      let adding = added.filter((id) => carried === undefined || !carried.includes(id));
      try {
        if (adding.length > 0) adding = this.fitting(await linear.listTeamLabels(part.team.id), carried ?? [], adding, removing);
        const update: IssueUpdate = {
          ...(open && main.title !== before.title && part.title === before.title ? { title: main.title } : {}),
          ...(open && main.dueDate !== before.dueDate && part.dueDate === before.dueDate ? { dueDate: main.dueDate } : {}),
          ...(adding.length > 0 ? { addedLabelIds: adding } : {}),
          ...(removing.length > 0 ? { removedLabelIds: removing } : {}),
        };
        if (Object.keys(update).length === 0) continue;
        await linear.updateIssue(part.id, update);
        changed = true;
      } catch (error) {
        logError(logger, error, 'shared_task_pass_failed');
        if (added.length > 0 || removed.length > 0) unlabelled.add(part.id);
        failure = { error };
      }
    }
    if (failure !== null) throw failure.error;
    // While a card may still make a part with the old values, the difference is kept, so that part gets the new ones.
    if (!(await store.partsCardOpen(row.askerId, row.issueId, clock()))) await store.setSharedPassed(row.issueId, { title: main.title, dueDate: main.dueDate, labelIds });
    return changed ? this.asNewest(row.issueId, () => linear.listParts(row.issueId)) : parts;
  }

  /** Empties the post of a task for leadership that stands in another chat. A failed edit is tried at the next run. */
  private async retirePost(row: SharedTaskRecord, main: LinearIssue, parts: readonly LinearIssue[]): Promise<void> {
    const { config, doneStateName } = this.options;
    if (row.chatId === null || row.messageId === null) return;
    const counted = parts.filter((part) => !isCalledOff(part, doneStateName));
    if (!carriesLeadership([main, ...counted]) || sharedPlace(config, main, counted, [])?.chatId === row.chatId) return;
    await this.write(row, movedHonkText, false, main.url);
  }

  /**
   * The labels of `adding` a part takes: one its team does not know is left out. Of a group that takes one label, one the part was given alone stays, except
   * against the leadership label, which says who may see the task: that one takes its place.
   */
  private fitting(available: readonly LinearLabel[], carried: readonly string[], adding: readonly string[], removing: string[]): string[] {
    const known = new Map(available.map((label) => [label.id, label]));
    return adding.filter((id) => {
      const label = known.get(id);
      if (label === undefined) return false;
      if (label.group?.single !== true) return true;
      const others = carried.filter((other) => !removing.includes(other) && known.get(other)?.group?.id === label.group!.id);
      if (others.length === 0) return true;
      if (!isForLeadership([label.name])) return false;
      removing.push(...others);
      return true;
    });
  }

  /** Cancels the open parts of a canceled main task; the done ones stay. Throws when one is still open, to be tried again. */
  private async cancelParts(parts: readonly LinearIssue[]): Promise<void> {
    const { linear, logger, doneStateName } = this.options;
    let failure: { error: unknown } | null = null;
    for (const part of parts) {
      if (!isOpen(part, doneStateName)) continue;
      try {
        const canceled = resolveState(await linear.listTeamStates(part.team.id), 'canceled');
        if (canceled === null) logger.warn({ event: 'shared_task_no_canceled_state' }, 'the team of a part has no canceled state');
        else await linear.updateIssue(part.id, { stateId: canceled.id });
      } catch (error) {
        logError(logger, error, 'shared_task_cancel_failed');
        failure = { error };
      }
    }
    if (failure !== null) throw failure.error;
  }

  /** Sets the main task to the done state of its team. False when that did not happen, so it is tried at the next poll. */
  private async closeMain(main: LinearIssue): Promise<boolean> {
    const { logger } = this.options;
    try {
      return await this.moveToDone(main);
    } catch (error) {
      logError(logger, error, 'shared_task_close_failed');
      return false;
    }
  }

  private async moveToDone(main: LinearIssue): Promise<boolean> {
    const { linear, logger, doneStateName } = this.options;
    const states = await linear.listTeamStates(main.team.id);
    const done = states.find((state) => state.name.trim().toLowerCase() === doneStateName.trim().toLowerCase()) ?? states.find((state) => state.type === 'completed');
    if (done === undefined) {
      logger.warn({ event: 'shared_task_no_done_state' }, 'the team of a main task has no done state');
      return false;
    }
    await linear.updateIssue(main.id, { stateId: done.id });
    return true;
  }

  /** The people by the address of their part, for those the register ties to a Telegram account. */
  private async recipients(): Promise<Map<string, Recipient>> {
    const { store, people, users } = this.options;
    const { recipients } = await reminderDirectory({ store, people, users: await users.read() });
    return new Map(recipients.map((recipient) => [recipient.assigneeEmail, recipient]));
  }

  /**
   * Each person as the post names them: mentioned when they may be posted about in the place, else by first name. On a
   * reminder post only those it reminds are mentioned.
   */
  private async names(
    holders: readonly PartHolder[],
    place: Place,
    reminding?: Reminding,
    asked?: string,
  ): Promise<{ names: SharedName[]; mentioned: Set<string>; denied: Set<string>; unknown: number }> {
    const { store, posts, clock, only } = this.options;
    const recipients = await this.recipients();
    const names: SharedName[] = [];
    const mentioned = new Set<string>();
    const denied = new Set<string>();
    let unknown = 0;
    for (const holder of holders) {
      const entry = recipients.get(holder.email)?.entry;
      let status: AccessStatus = 'denied';
      if (entry !== undefined && (only === undefined || entry.telegramId === only)) {
        const member = await memberOf(store, entry);
        // Somebody who paused is not mentioned.
        if (!isPaused(member.person, clock()) && (reminding === undefined || (!holder.done && (await this.isDue(reminding, holder, member, asked))))) {
          status = await posts.inGroup(member, place);
          if (status === 'denied') denied.add(holder.email);
        }
      }
      if (status === 'allowed') mentioned.add(holder.email);
      if (status === 'unknown') unknown += 1;
      names.push({ html: status === 'allowed' ? mentionOf(entry!) : escapeHtml(entry === undefined ? holder.firstName : firstWord(entry.name)), done: holder.done });
    }
    return { names, mentioned, denied, unknown };
  }

  /** The one post: made when at least one person may be posted about, and never between 22:00 and 08:00. */
  private async post(main: LinearIssue, place: Place, holders: readonly PartHolder[]): Promise<SharedPost> {
    const { store, clock } = this.options;
    if (isQuietHour(clock())) return 'none';
    const { names, mentioned, unknown } = await this.names(holders, place);
    if (mentioned.size === 0) return unknown > 0 ? 'try-again' : 'none';
    if (!(await store.claimSharedPost(main.id, place.chatId))) return 'maybe-out';
    const snapshot = snapshotOf(main);
    const text = sharedTaskText(snapshot, main.dueDate, names);
    const result = await sendInGroup(this.options, place, text, snapshot);
    if (result.outcome === 'sent') {
      this.shown.set(main.id, shownKey(true, text));
      await store.setSharedPostMessage(main.id, result.messageId);
      return { place, messageId: result.messageId };
    }
    if (result.outcome === 'uncertain') return 'maybe-out';
    // A bot that was removed from the group keeps the claim, so it is not asked again every five minutes.
    if (result.outcome === 'unreachable') return 'none';
    await store.releaseSharedPost(main.id);
    return 'try-again';
  }

  /** Edits the post to what Linear says now; nobody is pinged. False when it is to be tried again. */
  private async edit(row: SharedTaskRecord, main: LinearIssue, place: Place | null, parts: readonly LinearIssue[], holders: readonly PartHolder[], over: boolean): Promise<boolean> {
    const chatId = row.chatId!;
    const snapshot = snapshotOf(main);
    // Nothing of a task stays in a chat that may not show it any more.
    const moved = hasMoved(this.options.config, chatId, main, parts, holders);
    const reminding = row.postKind === null || row.postDay === null || row.postDue === null ? undefined : { kind: row.postKind, day: row.postDay, dueDate: row.postDue };
    const names = moved || place === null ? [] : (await this.names(holders, place, reminding)).names;
    let text = movedHonkText;
    if (!moved) text = reminding === undefined ? sharedTaskText(snapshot, main.dueDate, names) : sharedReminderText(reminding.kind, snapshot, reminding.dueDate, names, reminding.day);
    return this.write(row, text, !moved && !over, snapshot.url);
  }

  /** The post of a task that was canceled or deleted: the words for a closed task, without buttons. */
  private async sayClosed(row: SharedTaskRecord, main: LinearIssue, parts: readonly LinearIssue[]): Promise<boolean> {
    if (row.chatId === null || row.messageId === null) return true;
    const { config } = this.options;
    // A label may have moved the task out of this chat meanwhile; then nothing of it is named here.
    const own = placeOf(config, main);
    const elsewhere = carriesLeadership([main, ...parts]) ? sharedPlace(config, main, parts, [])?.chatId !== row.chatId : own !== null && own.chatId !== row.chatId;
    const text = elsewhere ? movedHonkText : closedHonkText(snapshotOf(main));
    return this.write(row, text, false, main.url);
  }

  /** Writes the post anew where it changed; nobody is pinged. False when it is to be tried again. */
  private async write(row: SharedTaskRecord, text: string, buttons: boolean, url: string): Promise<boolean> {
    const { api, logger, raisUrl } = this.options;
    const key = shownKey(buttons, text);
    if (this.shown.get(row.issueId) === key) return true;
    this.refused.delete(row.issueId);
    try {
      await api.editMessageText(row.chatId!, row.messageId!, text, { ...HTML_OPTIONS, ...(buttons ? { reply_markup: groupKeyboard(row.issueId, url, raisUrl()) } : {}) });
    } catch (error) {
      const said = error instanceof GrammyError && error.error_code < 500 && error.error_code !== 429;
      if (!(said && /message is not modified/i.test(error.description))) {
        logError(logger, error, 'shared_task_edit_failed');
        // Telegram will not take this edit however often it is asked: the task goes on without it.
        if (!said) return false;
        this.refused.add(row.issueId);
      }
    }
    this.shown.set(row.issueId, key);
    return true;
  }

  /** The one private line to whoever asked, while the team of the task is theirs, never between 22:00 and 08:00. */
  private async tellAsker(row: SharedTaskRecord, main: LinearIssue, count: number): Promise<void> {
    const { store, api, clock, logger, only, mayUse, people, teamAccess } = this.options;
    if (row.askerToldAt !== null || isQuietHour(clock())) return;
    const access = only !== undefined && row.askerId !== only ? 'denied' : ((await mayUse?.(row.askerId)) ?? 'allowed');
    if (access === 'unknown') return;
    if (access === 'denied') {
      await store.claimSharedTold(row.issueId, clock());
      return;
    }
    const teamIds = await teamAccess.teamsOf(row.askerId, { fresh: true });
    if (teamIds !== null && !teamIds.has(main.team.id)) {
      await store.claimSharedTold(row.issueId, clock());
      return;
    }
    const entry = await personByTelegramId({ store, people }, row.askerId);
    const person = entry === null ? null : (await memberOf(store, entry)).person;
    if (!(await store.claimSharedTold(row.issueId, clock()))) return;
    const text = sharedDoneText(snapshotOf(main), count);
    let outcome: string;
    try {
      if (person === null) {
        await api.sendMessage(row.askerId, text, HTML_OPTIONS);
        outcome = 'sent';
      } else outcome = (await sendPrivately(this.options, { telegramId: row.askerId, personId: person.id }, text)).outcome;
    } catch (error) {
      logError(logger, error, 'shared_task_tell_failed');
      // `sendPrivately` answers for its own send, so what it throws came before one.
      outcome = person === null ? sendFailure(error) : 'refused';
    }
    // Certainly not delivered: tried again at the next poll.
    if (outcome === 'refused') await store.releaseSharedTold(row.issueId);
  }
}
