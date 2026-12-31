import { randomUUID } from 'node:crypto';
import { Composer, type Api } from 'grammy';
import type { Access, AccessStatus } from '../access';
import type { BotContext } from '../bot/context';
import { addDays, berlinDate, type Clock, type IsoDate } from '../clock';
import { workspaceCountry } from '../linear/country';
import type { TeamAccess } from '../linear/teamAccess';
import { workspaceRight } from '../linear/peopleFacts';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import { questionRole } from '../questions/roles';
import type { QuestionRole } from '../questions/rules';
import { reachable } from '../questions/telegram';
import { registeredCountry } from '../register/country';
import { workspaceOf } from '../reminders/departments';
import { findRecipient, reminderDirectory, type Recipient } from '../reminders/directory';
import type { LinearUsers } from '../reminders/dueReads';
import { HTML_OPTIONS } from '../reminders/html';
import { addressName, assigneeLabel, firstName, isAssignedTo, isOpen, isRemoved, snapshotOf } from '../reminders/issues';
import { reminderKeyboard, withApp } from '../reminders/keyboards';
import { isPaused } from '../reminders/pauses';
import type { TaskPosts } from '../reminders/posts';
import { sendPrivately } from '../reminders/privateSend';
import type { Store } from '../store/types';
import { telegramUser } from '../telegramUser';
import {
  AFTER_HOURS_MS,
  dayOfSend,
  inHours,
  localTime,
  MAX_AHEAD_DAYS,
  mayRemind,
  MOST_A_DAY,
  NUDGE_KEEP_DAYS,
  PAST_GRACE_MS,
  sendTime,
  zoneOf,
  type Zone,
} from './rules';
import type { Nudge, NudgeDropReason } from './types';
import { nudgeCard, nudgeCopy, nudgeText, TAKE_BACK_PREFIX, takeBackKeyboard, unnamedCard, when } from './words';

export interface NudgeDeps {
  store: Store;
  linear: LinearClient;
  users: Pick<LinearUsers, 'read'>;
  people: People;
  access: Access;
  /** Whose tasks somebody reaches: nobody is reminded of any other by them. */
  teamAccess: TeamAccess;
  api: Pick<Api, 'sendMessage' | 'editMessageText' | 'sendChatAction' | 'getChat' | 'getChatMember'>;
  posts: Pick<TaskPosts, 'links' | 'appLinks'>;
  clock: Clock;
  logger: Logger;
  doneStateName: string;
  mayUse: (telegramId: number) => Promise<AccessStatus>;
  /** Runs work on the queue of the daily run, so that the two never send at the same time. */
  exclusive: <T>(work: () => Promise<T>) => Promise<T>;
}

/** Which task, whom of its people (null for all of them) and when (null for now). */
export interface NudgeRequest {
  issueId: string;
  userIds: readonly number[] | null;
  at: Date | null;
}

export interface NudgeTarget {
  userId: number;
  name: string;
  issueId: string;
  identifier: string;
  title: string;
  url: string;
  dueAt: Date;
}

export interface NudgeDraft {
  identifier: string;
  title: string;
  url: string;
  targets: NudgeTarget[];
  /** Who of the task is left out and why, and who gets it later than asked. */
  notes: string[];
  line: string;
  /** When the first of them goes, in words: "now", "tomorrow 10:00". */
  at: string;
}

export type NudgeDrafted = { refused: string } | NudgeDraft;

export type NudgeMade = { refused: string } | { rows: Nudge[]; notes: string[] };

/** Why somebody cannot be reminded of this task at this time, or their target. */
type Checked = { note: string } | { target: NudgeTarget; moved: boolean };

export class Nudges {
  constructor(private readonly deps: NudgeDeps) {}

  /** The asker's zone, on whose clock a time they say is read. */
  async zone(userId: number): Promise<Zone> {
    const { store } = this.deps;
    return zoneOf(await registeredCountry(await store.findRegisterPersonByContact({ telegramId: userId }), store));
  }

  private role(userId: number, fresh = true): Promise<QuestionRole | null> {
    return questionRole(this.deps.access, userId, { fresh });
  }

  /** Whether the asker has a say on this task: everybody but the owner in their own Linear teams alone, and there in the own country. */
  private async reaches(askerId: number, asker: QuestionRole, issue: LinearIssue): Promise<boolean> {
    const { access, people, store } = this.deps;
    if (askerId === access.register.owner) return true;
    if (asker.rank === 'member' || !(await this.deps.teamAccess.inTeam(askerId, issue.team.id, { fresh: true }))) return false;
    if (asker.rank === 'officer') {
      const country = workspaceCountry(workspaceOf(issue.id));
      return country !== null && asker.countries.includes(country);
    }
    return (await workspaceRight({ access: access.register, people, store }, askerId, workspaceOf(issue.id))).allowed;
  }

  /** The task and its parts when it is the main task of a task for several people, else the task alone. */
  private async tasksOf(issue: LinearIssue): Promise<LinearIssue[]> {
    const { store, linear } = this.deps;
    if (issue.assigneeId !== null || (await store.getSharedTask(issue.id)) === null) return [issue];
    return (await linear.listParts(issue.id)).filter((part) => !isRemoved(part));
  }

  private async recipients(): Promise<Map<string, Recipient>> {
    const { store, people, users, linear } = this.deps;
    const { recipients } = await reminderDirectory({ store, people, users: await users.read(), linear });
    return new Map(recipients.map((recipient) => [recipient.assigneeEmail, recipient]));
  }

  /** What a request comes to right now: whom it reaches, and in plain words whom not. Nothing is stored. */
  async draft(askerId: number, { issueId, userIds, at }: NudgeRequest): Promise<NudgeDrafted> {
    const { linear, clock, doneStateName } = this.deps;
    const now = clock();
    const zone = await this.zone(askerId);
    if (at !== null) {
      if (at.getTime() < now.getTime() - PAST_GRACE_MS) return { refused: nudgeCopy.passed };
      if (localTime(at, zone).date > addDays(localTime(now, zone).date, MAX_AHEAD_DAYS)) return { refused: nudgeCopy.tooFar };
    }
    const asker = await this.role(askerId);
    if (asker === null) return { refused: nudgeCopy.unchecked };
    // The same words for a task that is not there and for one they have no say on.
    const { teamAccess, access } = this.deps;
    const noTask = async (): Promise<string> => (askerId === access.register.owner || (await teamAccess.hasAccount(askerId)) ? nudgeCopy.noTask : nudgeCopy.unlinked);
    const issue = await linear.getIssue(issueId);
    if (issue === null || isRemoved(issue)) return { refused: await noTask() };
    const recipients = await this.recipients();
    const all = (await this.tasksOf(issue)).map((task) => ({ task, recipient: task.assigneeEmail === null ? undefined : recipients.get(task.assigneeEmail.toLowerCase()) }));
    const reaches = await this.reaches(askerId, asker, issue);
    // Whoever has one part reaches that part, and the main task only when they asked for it: all its people while its team is open to them, else their own part.
    const asked = (await this.deps.store.getSharedTask(issue.id))?.askerId === askerId;
    const whole = reaches || (asked && (await teamAccess.inTeam(askerId, issue.team.id, { fresh: true })));
    const isOwn = ({ recipient }: { recipient: Recipient | undefined }): boolean => recipient?.entry.telegramId === askerId;
    const found = asked && !whole ? all.filter(isOwn) : all;
    const own = found.some((each) => isOwn(each) && (asked || whole || each.task.id === issue.id));
    // Somebody who has no say on the task learns nothing of it.
    if (!reaches && !own) return { refused: asker.rank === 'officer' || !(await this.deps.teamAccess.inTeam(askerId, issue.team.id, { fresh: true })) ? await noTask() : nudgeCopy.otherCountry };
    const { identifier, title, url } = snapshotOf(issue);
    if (!isOpen(issue, doneStateName)) return { refused: nudgeCopy.closed(identifier) };
    const assigned = found.filter(({ task }) => task.assigneeEmail !== null && isOpen(task, doneStateName));
    if (assigned.length === 0) return { refused: found.some(({ task }) => task.assigneeEmail !== null) ? nudgeCopy.closed(identifier) : nudgeCopy.nobody(identifier) };
    const wanted = userIds === null ? assigned : assigned.filter(({ recipient }) => recipient !== undefined && userIds.includes(recipient.entry.telegramId));
    if (wanted.length === 0) return { refused: nudgeCopy.notTheirs(identifier) };

    const targets: NudgeTarget[] = [];
    const notes: string[] = userIds !== null && wanted.length < new Set(userIds).size ? [nudgeCopy.notAll(identifier)] : [];
    const moved: NudgeTarget[] = [];
    // A time already past, while its card waited for the press, is now.
    const from = at === null || at < now ? now : at;
    for (const { task, recipient } of wanted) {
      const checked = await this.check(askerId, asker, reaches, task, recipient, from);
      if (checked === null) return { refused: nudgeCopy.unchecked };
      if ('note' in checked) notes.push(checked.note);
      else {
        targets.push(checked.target);
        if (checked.moved) moved.push(checked.target);
      }
    }
    if (targets.length === 0) return { refused: notes.join(' ') };
    if (moved.length > 0) notes.push(nudgeCopy.moved(moved.map((target) => ({ name: target.name, at: when(target.dueAt, now, zone) }))));
    const said = at === null ? 'now' : when(at, now, zone);
    // What the card says once set: the time the first of them really goes.
    const first = targets.reduce((a, b) => (b.dueAt < a.dueAt ? b : a));
    const set = moved.includes(first) ? when(first.dueAt, now, zone) : said;
    return { identifier, title, url, targets, notes, at: set, line: nudgeCopy.line(targets.map(({ name }) => name), title, said) };
  }

  private async check(askerId: number, asker: QuestionRole, reaches: boolean, task: LinearIssue, recipient: Recipient | undefined, at: Date): Promise<Checked | null> {
    const { store, api, clock } = this.deps;
    if (recipient === undefined) return { note: nudgeCopy.notStarted(assigneeLabel(task, this.deps.people)) };
    const userId = recipient.entry.telegramId;
    const name = firstName(recipient.entry.name);
    if (userId !== askerId) {
      const theirs = await this.role(userId);
      if (theirs === null) return null;
      if (!reaches || !mayRemind(asker, theirs)) return { note: nudgeCopy.notAllowed(name) };
    }
    if (!(await reachable(api, userId))) return { note: nudgeCopy.notStarted(name) };
    const zone = await this.zone(userId);
    const dueAt = sendTime(at, zone);
    const day = dayOfSend(dueAt);
    const snapshot = snapshotOf(task);
    const person = await store.findPersonByEmail(recipient.entry.linearEmail);
    if (person !== null && (await this.isQuiet(person, task.id, dueAt, day))) return { note: nudgeCopy.paused(name) };
    if ((await store.nudges.heldIssues(userId, day)).has(task.id)) {
      return { note: nudgeCopy.already(name, snapshot.identifier, day === berlinDate(clock())) };
    }
    if ((await store.nudges.countDay(userId, day)) >= MOST_A_DAY) return { note: nudgeCopy.full(name, await this.nextFreeDay(userId, day)) };
    return { target: { userId, name, issueId: task.id, identifier: snapshot.identifier, title: snapshot.title, url: snapshot.url, dueAt }, moved: dueAt.getTime() !== at.getTime() };
  }

  /** Paused, stopped for this task, or put off to that day or later by the person. */
  private async isQuiet(person: { id: string; pausedUntil: Date | null }, issueId: string, at: Date, day: IsoDate): Promise<boolean> {
    const { store } = this.deps;
    if (isPaused(person, at)) return true;
    if ((await store.listMutes(person.id)).some((mute) => mute.issueId === issueId && mute.reason === 'STOPPED')) return true;
    return (await store.listSnoozes(person.id, '9999-12-31')).some((snooze) => snooze.issueId === issueId && snooze.sendOn >= day);
  }

  private async nextFreeDay(userId: number, after: IsoDate): Promise<IsoDate | null> {
    for (let ahead = 1; ahead <= MAX_AHEAD_DAYS; ahead += 1) {
      const day = addDays(after, ahead);
      if ((await this.deps.store.nudges.countDay(userId, day)) < MOST_A_DAY) return day;
    }
    return null;
  }

  /**
   * Stores what a request comes to now, under `batch`, and sends what is due at once. The same batch a second time
   * stores nothing more.
   */
  create(askerId: number, request: NudgeRequest, batch: string, cardMessageId: number | null): Promise<NudgeMade> {
    const { store, clock, logger } = this.deps;
    return this.deps.exclusive(async () => {
      const earlier = await store.nudges.batch(askerId, batch);
      if (earlier.length > 0) return { rows: earlier, notes: [] };
      const draft = await this.draft(askerId, request);
      if ('refused' in draft) return draft;
      const notes = [...draft.notes];
      let added = 0;
      for (const target of draft.targets) {
        const { userId, name, issueId, identifier, title, url, dueAt } = target;
        const day = dayOfSend(dueAt);
        const outcome = await store.nudges.add(
          { id: randomUUID(), batch, askerId, userId, issueId, identifier, title, url, name, line: draft.line.slice(0, 600), day, dueAt, createdAt: clock(), cardMessageId },
          MOST_A_DAY,
        );
        if (outcome === 'added') added += 1;
        else if (outcome === 'same_day') notes.push(nudgeCopy.already(name, identifier, day === berlinDate(clock())));
        else if (outcome === 'full') notes.push(nudgeCopy.full(name, await this.nextFreeDay(userId, day)));
      }
      if (added === 0) return { refused: notes.join(' ') };
      logger.info({ event: 'nudges_set', count: added }, 'reminders set');
      for (const row of await store.nudges.due(clock())) if (row.batch === batch) await this.deliverSafely(row);
      return { rows: await store.nudges.batch(askerId, batch), notes };
    });
  }

  /** Sends every waiting reminder whose time has come. */
  tick(): Promise<void> {
    const { store, clock } = this.deps;
    return this.deps.exclusive(async () => {
      for (const row of await store.nudges.due(clock())) {
        if (await this.deliverSafely(row)) await this.redraw(row.askerId, row.batch);
      }
    });
  }

  /** For the start of the process: a send under way at a stop is never repeated. */
  async recover(): Promise<void> {
    const count = await this.deps.store.nudges.closeInterrupted();
    if (count > 0) this.deps.logger.info({ event: 'nudge_sends_interrupted', count }, 'interrupted reminder sends count as sent');
  }

  async purge(): Promise<void> {
    await this.deps.store.nudges.purge(addDays(berlinDate(this.deps.clock()), -NUDGE_KEEP_DAYS));
  }

  /** Whether the row moved on. A failure leaves it waiting for the next tick. */
  private async deliverSafely(row: Nudge): Promise<boolean> {
    try {
      return await this.deliver(row);
    } catch (error) {
      logError(this.deps.logger, error, 'nudge_failed');
      return false;
    }
  }

  /** Whether the tasks of these reminders are open to the asker now; what cannot be read is not. */
  private async areOpen(askerId: number, rows: readonly Nudge[]): Promise<boolean> {
    try {
      for (const issueId of new Set(rows.map((row) => row.issueId))) if (!(await this.deps.teamAccess.mayChange(askerId, askerId, { issueId }))) return false;
      return true;
    } catch (error) {
      logError(this.deps.logger, error, 'nudge_task_unread');
      return false;
    }
  }

  /**
   * Whether the title on the card of these reminders is open to the asker now. It may be that of the main task, which is
   * open to whoever reaches it or has the part; what cannot be read is not.
   */
  private async isTitleOpen(askerId: number, rows: readonly Nudge[]): Promise<boolean> {
    const { store, linear, teamAccess, logger } = this.deps;
    try {
      for (const issueId of new Set(rows.map((row) => row.issueId))) {
        const part = await linear.getIssueOrRemoved(issueId);
        const mainId = part?.parentId;
        if (part !== null && (mainId == null || (await store.getSharedTask(mainId)) === null)) continue;
        if (await teamAccess.mayChange(askerId, askerId, { issueId: mainId ?? issueId })) continue;
        if (part === null || (await teamAccess.mainOf(askerId, askerId, part)) === null) return false;
      }
      return true;
    } catch (error) {
      logError(logger, error, 'nudge_task_unread');
      return false;
    }
  }

  private async drop(row: Nudge, reason: NudgeDropReason): Promise<true> {
    const { store, api, logger } = this.deps;
    // Taken back meanwhile: nothing was lost, so nothing is said.
    if (!(await store.nudges.settle(row.id, 'dropped', reason))) return true;
    logger.info({ event: 'nudge_dropped', reason }, 'reminder not sent');
    const notice = (await this.areOpen(row.askerId, [row])) ? nudgeCopy.notSent(row.name, row.identifier, reason) : nudgeCopy.notSentUnnamed;
    await api
      .sendMessage(row.askerId, notice)
      .catch((error: unknown) => logError(logger, error, 'nudge_notice_failed'));
    return true;
  }

  /** Everything is read fresh right before the send; what cannot be read is tried again. */
  private async deliver(row: Nudge): Promise<boolean> {
    const { store, linear, people, users, clock, doneStateName, mayUse } = this.deps;
    const now = clock();
    const zone = await this.zone(row.userId);
    const today = berlinDate(now);
    // One due at the very end of the hours may wait for the next first hour: it is not late for that.
    const lastDay = dayOfSend(sendTime(new Date(row.dueAt.getTime() + AFTER_HOURS_MS), zone));
    if (today > lastDay) return this.drop(row, 'late');
    if (!inHours(now, zone) && !inHours(new Date(now.getTime() - AFTER_HOURS_MS), zone)) {
      // Moved there now, so that the daily run and the limits of that day count it.
      const next = sendTime(now, zone);
      if (dayOfSend(next) > row.day && dayOfSend(next) <= lastDay && !(await store.nudges.move(row.id, dayOfSend(next), next))) return this.drop(row, 'already');
      return false;
    }
    if (today > row.day) {
      if (!(await store.nudges.move(row.id, today, now))) return this.drop(row, 'already');
      row = { ...row, day: today, dueAt: now };
    }
    const issue = await linear.getIssue(row.issueId);
    if (issue === null || isRemoved(issue) || !isOpen(issue, doneStateName)) return this.drop(row, 'closed');
    const recipient = await findRecipient({ store, people, users: await users.read(), linear }, row.userId);
    if (recipient === null || !isAssignedTo(issue, recipient.assigneeEmail)) return this.drop(row, 'moved');
    if (row.askerId !== row.userId) {
      const [asker, theirs] = [await this.role(row.askerId), await this.role(row.userId)];
      if (asker === null || theirs === null) return false;
      if (!mayRemind(asker, theirs) || !(await this.reaches(row.askerId, asker, issue))) return this.drop(row, 'right');
    }
    const access = await mayUse(row.userId);
    if (access === 'unknown') return false;
    if (access === 'denied') return this.drop(row, 'unreachable');
    const person = await store.ensurePerson(recipient.entry.linearEmail);
    if (await this.isQuiet(person, issue.id, now, row.day)) return this.drop(row, 'paused');
    return this.send(row, recipient, person, issue);
  }

  /** Who asks, by the first name the register has, else the one Telegram shows. Never an address. */
  private async askerName(userId: number): Promise<string> {
    const { store, people, api } = this.deps;
    const known = people.byTelegramId(userId)?.name ?? (await store.findRegisterPersonByContact({ telegramId: userId }))?.name;
    const name = known?.trim() || (await telegramUser(api, [], userId).catch(() => null))?.name;
    const first = name ? firstName(name) : 'Somebody';
    return first.includes('@') ? addressName(first) : first;
  }

  /**
   * Claim, then send: the message is made first, then the row and the record of the sent reminder are claimed, and they
   * are freed only when the message certainly did not arrive. The daily run may hold that record already, for a task put
   * off to this day: the message goes all the same, and its buttons work by the record there is.
   */
  private async send(row: Nudge, { entry }: Recipient, person: Awaited<ReturnType<Store['ensurePerson']>>, issue: LinearIssue): Promise<boolean> {
    const { store, posts, clock, logger } = this.deps;
    const links = await posts.links({ person, entry }, [issue]);
    const asker = row.askerId === row.userId ? null : await this.askerName(row.askerId);
    const text = nudgeText(asker, snapshotOf(issue), issue.dueDate);
    const keyboard = withApp(reminderKeyboard(issue.id, issue.url), await posts.appLinks([issue], links));
    if (!(await store.nudges.claim(row.id))) return false;
    const claim = await store
      .claimReminder({ id: randomUUID(), ...snapshotOf(issue), kind: 'SNOOZE', dueDate: row.day, personId: person.id, chatId: entry.telegramId })
      .catch(async (error: unknown) => {
        await store.nudges.settle(row.id, 'waiting');
        throw error;
      });
    const result = await sendPrivately(
      this.deps,
      { telegramId: entry.telegramId, personId: person.id },
      text,
      keyboard,
    );
    if (result.outcome === 'sent') {
      await store.nudges.settle(row.id, 'sent');
      if (claim !== null) await store.markReminderSent(claim.id, result.messageId, clock()).catch((error: unknown) => logError(logger, error, 'reminder_mark_sent_failed'));
      logger.info({ event: 'nudge_sent' }, 'reminder sent');
      return true;
    }
    // It may have arrived: it is never sent again.
    if (result.outcome === 'uncertain') {
      await store.nudges.settle(row.id, 'sent');
      return true;
    }
    if (claim !== null) await store.releaseReminder(claim.id);
    if (result.outcome === 'unreachable') return this.drop(row, 'unreachable');
    await store.nudges.settle(row.id, 'waiting');
    return false;
  }

  /** Draws the card anew, where it has one in the asker's private chat. */
  async redraw(askerId: number, batch: string): Promise<void> {
    const { store, api, logger } = this.deps;
    const rows = await store.nudges.batch(askerId, batch);
    const messageId = rows[0]?.cardMessageId;
    if (messageId == null) return;
    const keyboard = rows.some((row) => row.state === 'waiting') ? { reply_markup: takeBackKeyboard(batch) } : {};
    // One that went was judged right before it was sent, its title was not.
    const judged = rows.every((row) => row.state === 'sent' || row.state === 'claimed') || (await this.areOpen(askerId, rows));
    const named = judged && (await this.isTitleOpen(askerId, rows));
    await api
      .editMessageText(askerId, messageId, named ? nudgeCard(rows) : unnamedCard(rows), { ...HTML_OPTIONS, ...keyboard })
      .catch((error: unknown) => logError(logger, error, 'card_edit_failed'));
  }

  listWaiting(askerId: number): Promise<Nudge[]> {
    return this.deps.store.nudges.listWaiting(askerId);
  }

  /** Takes back the asker's own waiting reminders; returns those taken. */
  async takeBack(askerId: number, which: { batch: string } | { id: string }): Promise<Nudge[]> {
    const taken = await this.deps.store.nudges.cancel(askerId, which);
    for (const batch of new Set(taken.map((row) => row.batch))) await this.redraw(askerId, batch);
    if (taken.length > 0) this.deps.logger.info({ event: 'nudges_taken_back', count: taken.length }, 'reminders taken back');
    return taken;
  }

  /**
   * What the menu of a task of others offers: whether the person may remind anybody of it, and their reminders that
   * wait for its people. Names are asked with the remembered membership answers; the press asks afresh.
   */
  async offer(askerId: number, issue: LinearIssue): Promise<{ may: boolean; waiting: Nudge[] }> {
    const asker = await this.role(askerId, false);
    if (asker === null || !isOpen(issue, this.deps.doneStateName)) return { may: false, waiting: [] };
    const tasks = await this.tasksOf(issue);
    const ids = new Set(tasks.map((task) => task.id));
    const waiting = (await this.listWaiting(askerId)).filter((row) => ids.has(row.issueId));
    if (!(await this.reaches(askerId, asker, issue))) return { may: false, waiting };
    const recipients = await this.recipients();
    for (const task of tasks) {
      const userId = task.assigneeEmail === null || !isOpen(task, this.deps.doneStateName) ? undefined : recipients.get(task.assigneeEmail.toLowerCase())?.entry.telegramId;
      if (userId === undefined || userId === askerId) continue;
      const theirs = await this.role(userId, false);
      if (theirs !== null && mayRemind(asker, theirs)) return { may: true, waiting };
    }
    return { may: false, waiting };
  }

  /** The button that takes a waiting reminder back from its card. */
  composer(): Composer<BotContext> {
    const composer = new Composer<BotContext>();
    composer.callbackQuery(new RegExp(`^${TAKE_BACK_PREFIX}([0-9a-f-]{36})$`), async (ctx) => {
      try {
        const taken = await this.takeBack(ctx.from.id, { batch: ctx.match[1]! });
        if (taken.length === 0) await this.redraw(ctx.from.id, ctx.match[1]!);
        await ctx.answerCallbackQuery({ text: taken.length === 0 ? nudgeCopy.nothingToTakeBack : nudgeCopy.takenBack });
      } catch (error) {
        logError(this.deps.logger, error, 'reminder_press_failed');
        await ctx.answerCallbackQuery({ text: nudgeCopy.unchecked }).catch(() => undefined);
      }
    });
    return composer;
  }
}
