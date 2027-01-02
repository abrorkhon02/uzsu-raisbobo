import { Composer, GrammyError } from 'grammy';
import type { Clock } from '../clock';
import type { BotContext } from '../bot/context';
import { KeyedLock } from '../keyedLock';
import type { AccessStatus } from '../access';
import { LinearError, type LinearClient, type LinearIssue, type LinearUser } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People, Person } from '../people';
import type { Store } from '../store/types';
import * as copy from './copy';
import { addDays, berlinDate } from './dates';
import { placeOf, taskChats, type DepartmentsConfig } from './departments';
import { personByStateEmail, personByTelegramId, findRecipient, reminderDirectory } from './directory';
import type { LinearUsers } from './dueReads';
import { HANDLED_LIFETIME_MS } from './honks';
import { HTML_OPTIONS } from './html';
import { firstName, isAssignedTo, isOpen, isRemoved, snapshotOf } from './issues';
import { DONE_PREFIX, GOT_IT_PREFIX, LIST_DATA, SNOOZE_PREFIX, STOP_PREFIX, WALK_PREFIX } from './keyboards';
import { memberOf, type Member } from './members';
import type { IssueSnapshot, ReminderRecord, SharedTaskRecord } from './types';
import type { TaskPosts } from './posts';
import { partHolders, type SharedState, type SharedTasks } from './sharedTasks';
import type { Stickers } from '../stickers/service';
import type { StickerMoment } from '../stickers/config';
import { Walk, type Screen, type Walker } from './walk';

export interface ActionOptions {
  store: Store;
  linear: LinearClient;
  people: People;
  logger: Logger;
  doneStateName: string;
  clock: Clock;
  /** The groups where reminders are posted. */
  departments: DepartmentsConfig;
  /** The links to the posts about the tasks of a private message. */
  posts: Pick<TaskPosts, 'links' | 'appLink' | 'appLinks'>;
  /** The Linear users, which tie an assignee to a person of the register. */
  users: Pick<LinearUsers, 'read'>;
  /** The tasks for several people, whose post is edited when a part is done. */
  shared: Pick<SharedTasks, 'update' | 'others' | 'mayName'>;
  /** With the access register: whether a person may use the bot right now, asked past the cache; anyone else gets an empty answer. */
  mayUse?: (telegramId: number) => Promise<AccessStatus>;
  /** Sends a sticker after the result of a Done press, where one is earned. */
  stickers?: Stickers;
}

interface Target {
  chatId: number;
  /** The forum topic of the message. */
  threadId?: number | undefined;
  messageId: number;
  isPrivate: boolean;
}

/** The buttons of reminders and notices; a press of any other button is not this composer's to answer. */
const REMINDER_BUTTON = new RegExp(`^(?:${[DONE_PREFIX, GOT_IT_PREFIX, SNOOZE_PREFIX, STOP_PREFIX, WALK_PREFIX, LIST_DATA].join('|')})`);

/**
 * The buttons under a reminder or a new-task message: Done, Got it,
 * Tomorrow and Stop for this task, and the way through a list of several
 * tasks. They sit in private chats and in the groups that show tasks. Only the person the task is assigned to may use them,
 * matched by Telegram id through the people register, and only while they may
 * use the bot.
 */
export function actionsComposer(options: ActionOptions): Composer<BotContext> {
  const { store, linear, people, logger, doneStateName, departments, clock, users, posts, shared, mayUse, stickers } = options;
  const composer = new Composer<BotContext>();
  // Two presses of Done on one issue must not both write to Linear.
  const lock = new KeyedLock();
  const walk = new Walk({ store, linear, logger, doneStateName, posts, shared });
  /** Done presses this process carried out; a second press on one must not turn the page of a list or take the name off the line. */
  const doneHere = new Set<string>();

  // Every press of a reminder button is answered, so the button never spins: when a handler throws (a store failure, for example) and has not answered, a generic toast does.
  composer.callbackQuery(REMINDER_BUTTON, async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      logError(logger, error, 'reminder_press_failed');
      await ctx.answerCallbackQuery({ text: copy.toast.failed }).catch(() => undefined);
    }
  });

  // A presser who may not use the bot right now (a failed lookup included) gets an empty answer before any Linear read.
  if (mayUse) {
    composer.callbackQuery(REMINDER_BUTTON, async (ctx, next) => {
      if ((await mayUse(ctx.from.id)) === 'allowed') return next();
      await ctx.answerCallbackQuery();
    });
  }

  // One press at a time per message, so two presses never write over each other's result.
  composer.callbackQuery(REMINDER_BUTTON, (ctx, next) => {
    const message = ctx.callbackQuery.message;
    return lock.run(`message:${message?.chat.id}:${message?.message_id}`, next);
  });

  const chats = taskChats(departments);

  /** Reminders live in the groups that show tasks and in private chats; a press anywhere else is stale. */
  async function target(ctx: BotContext): Promise<Target | null> {
    const message = ctx.callbackQuery?.message;
    const isPrivate = message?.chat.type === 'private';
    if (!message || !(isPrivate || chats.includes(message.chat.id))) {
      await ctx.answerCallbackQuery({ text: copy.toast.stale });
      return null;
    }
    const threadId = 'is_topic_message' in message && message.is_topic_message ? message.message_thread_id : undefined;
    return { chatId: message.chat.id, threadId, messageId: message.message_id, isPrivate };
  }

  /**
   * Whether the presser is `owner`, matched by Telegram id only. Anyone else
   * is refused with a short toast and nothing changes.
   */
  async function allowOwner(ctx: BotContext, owner: Member | null, fallbackName?: string | null): Promise<boolean> {
    if (owner && ctx.from && owner.entry.telegramId === ctx.from.id) return true;
    await ctx.answerCallbackQuery({ text: copy.toast.only(firstName(owner?.entry.name ?? fallbackName)) });
    return false;
  }

  /** A handled group message is on its way out. */
  async function dismiss(where: Target): Promise<void> {
    if (where.isPrivate) return;
    // The message itself is removed 24 hours from now (see HonkService).
    await store
      .markHonkHandled(where.chatId, where.messageId, new Date(clock().getTime() + HANDLED_LIFETIME_MS))
      .catch((error: unknown) => logError(logger, error, 'honk_handled_failed'));
  }

  /** True when the message now reads so. */
  async function edit(ctx: BotContext, where: Target, { text, keyboard }: Screen): Promise<boolean> {
    try {
      // Without reply_markup Telegram removes the inline keyboard.
      await ctx.api.editMessageText(where.chatId, where.messageId, text, { ...HTML_OPTIONS, ...(keyboard === undefined ? {} : { reply_markup: keyboard }) });
    } catch (error) {
      // A repeated press shows what is already there.
      if (error instanceof GrammyError && error.description.includes('message is not modified')) return true;
      logError(logger, error, 'reminder_edit_failed');
      return false;
    }
    return true;
  }

  /** The person a task is assigned to, or null when the register cannot tell for certain. */
  async function assigneeOf(issue: LinearIssue, linearUsers: LinearUser[]): Promise<Member | null> {
    const email = issue.assigneeEmail?.toLowerCase();
    if (email === undefined) return null;
    const { recipients } = await reminderDirectory({ store, people, users: linearUsers, linear });
    const found = recipients.find((recipient) => recipient.assigneeEmail === email);
    return found ? memberOf(store, found.entry) : null;
  }

  /** The tasks of the message when it is a private list of several; empty for a message about one task. */
  async function listedTasks(where: Target, owner: Member): Promise<ReminderRecord[]> {
    if (!where.isPrivate) return [];
    const tasks = await walk.tasks(owner.person.id, where.chatId, where.messageId);
    return tasks.length > 1 ? tasks : [];
  }

  async function walkerOf(owner: Member): Promise<Walker | null> {
    const found = await findRecipient({ store, people, users: await users.read(), linear }, owner.entry.telegramId);
    return found ? { ...found, person: owner.person } : null;
  }

  /** Whether a group may still show the task. Without an answer from Linear the line stays as it was: the chat has read the title already. */
  async function mayShow(where: Target, issueId: string): Promise<boolean> {
    if (where.isPrivate) return true;
    try {
      const issue = await linear.getIssue(issueId);
      return issue === null || placeOf(departments, issue)?.chatId === where.chatId;
    } catch (error) {
      logError(logger, error, 'reminder_place_failed');
      return true;
    }
  }

  /** What a press leaves behind: in a list the next task under the line, otherwise the line alone. */
  async function settle(ctx: BotContext, where: Target, owner: Member, issueId: string, line: string): Promise<boolean> {
    const shown = await mayShow(where, issueId);
    const arrived = await edit(ctx, where, shown ? await afterPress(where, owner, issueId, line) : { text: copy.movedHonkText });
    await dismiss(where);
    return shown && arrived;
  }

  /**
   * The sticker of a Done that moved a task, after its result arrived. The last part of a task for several people is
   * reported by its one post, so the sticker goes there.
   */
  async function reward(where: Target, owner: Member, issue: LinearIssue, moment: StickerMoment | null, arrived: boolean, whole: SharedState | null): Promise<void> {
    if (stickers === undefined) return;
    const userId = owner.entry.telegramId;
    // A task for several people that was overdue earns none with its last part, whatever that part's own date says.
    if (whole?.over === true && stickers.overdue(whole.main)) return;
    if (whole !== null && whole.over && whole.written && typeof whole.post === 'object' && !stickers.overdue(issue)) {
      const { chatId, topicId: threadId } = whole.post.place;
      await stickers.send('done', { userId, chatId, threadId });
    } else if (arrived && moment !== null) await stickers.send(moment, { userId, chatId: where.chatId, threadId: where.threadId });
  }

  async function afterPress(where: Target, owner: Member, issueId: string, line: string): Promise<Screen> {
    // The press has taken effect, so nothing below may turn it into a failure.
    try {
      const tasks = await listedTasks(where, owner);
      const place = tasks.findIndex((task) => task.issueId === issueId);
      if (place === -1) return { text: line };
      const walker = await walkerOf(owner);
      return walker === null ? { text: line } : await walk.after(walker, tasks, place, berlinDate(clock()), line);
    } catch (error) {
      logError(logger, error, 'reminder_walk_failed');
      return { text: line };
    }
  }

  composer.callbackQuery(new RegExp(`^${DONE_PREFIX}`), async (ctx) => {
    const where = await target(ctx);
    if (!where) return;
    const issueId = ctx.callbackQuery.data.slice(DONE_PREFIX.length);
    const task = await sharedPost(where, issueId);
    await lock.run(issueId, () => (task === null ? markDone(ctx, where, issueId) : markPartDone(ctx, where, issueId)));
  });

  async function markDone(ctx: BotContext, where: Target, issueId: string): Promise<void> {
    let issue: LinearIssue | null;
    try {
      issue = await linear.getIssue(issueId);
    } catch (error) {
      logError(logger, error, 'done_fetch_failed');
      await ctx.answerCallbackQuery({ text: copy.toast.linearFailed });
      return;
    }
    if (!issue || isRemoved(issue)) {
      await ctx.answerCallbackQuery({ text: copy.toast.issueGone });
      return;
    }
    let linearUsers: LinearUser[];
    try {
      linearUsers = await users.read();
    } catch (error) {
      logError(logger, error, 'done_fetch_failed');
      await ctx.answerCallbackQuery({ text: copy.toast.linearFailed });
      return;
    }
    const owner = await assigneeOf(issue, linearUsers);
    if (!(await allowOwner(ctx, owner, issue.assigneeName))) return;
    if (!owner) return;

    const alreadyDone = !isOpen(issue, doneStateName);
    const press = `${where.chatId}:${where.messageId}:${issue.id}`;
    const repeated = alreadyDone && doneHere.has(press);
    if (repeated && (await listedTasks(where, owner)).length > 0) {
      await ctx.answerCallbackQuery({ text: copy.toast.alreadyDone });
      return;
    }
    if (!alreadyDone && !(await moveToDone(ctx, issue, owner))) return;

    await store.muteIssue(owner.person.id, issue.id, 'DONE', issue.dueDate).catch((error: unknown) => {
      logError(logger, error, 'done_mute_failed');
    });
    if (!alreadyDone) doneHere.add(press);
    const moment = alreadyDone ? null : ((await stickers?.finished(owner.entry.telegramId, issue)) ?? null);
    const arrived = await settle(ctx, where, owner, issue.id, alreadyDone && !repeated ? copy.alreadyClosedText(snapshotOf(issue)) : copy.doneText(snapshotOf(issue), owner.entry.name));
    await ctx.answerCallbackQuery({ text: alreadyDone ? copy.toast.alreadyDone : copy.toast.done });
    // A part of a task for several people: its one post says so at once.
    const whole = issue.parentId == null ? null : await shared.update(issue.parentId);
    if (!alreadyDone) await reward(where, owner, issue, moment, arrived, whole);
  }

  /** Moves a task to the done state of its team for its owner, with the comment. False when it did not move; the press is answered then. */
  async function moveToDone(ctx: BotContext, issue: LinearIssue, owner: Member): Promise<boolean> {
    let target;
    try {
      // The done state is the one of the issue's own team, in its own workspace.
      const states = await linear.listTeamStates(issue.team.id);
      target = states.find((s) => s.name.trim().toLowerCase() === doneStateName.trim().toLowerCase());
    } catch (error) {
      logError(logger, error, 'done_states_failed');
      await ctx.answerCallbackQuery({ text: copy.toast.linearFailed });
      return false;
    }
    if (!target) {
      await ctx.answerCallbackQuery({ text: copy.toast.noDoneState(issue.team.name, doneStateName), show_alert: true });
      return false;
    }
    // The client asks again right before each send and retry: whether the person may use the bot, and has the task still.
    let access: AccessStatus | undefined;
    let theirs = true;
    const { telegramId } = owner.entry;
    const authorize = async (): Promise<boolean> => {
      access = await mayUse?.(telegramId);
      if (access !== undefined && access !== 'allowed') return false;
      const now = await linear.getIssue(issue.id);
      theirs = now !== null && !isRemoved(now) && issue.assigneeEmail !== null && isAssignedTo(now, issue.assigneeEmail);
      return theirs;
    };
    try {
      await linear.updateIssue(issue.id, { stateId: target.id }, authorize);
    } catch (error) {
      if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') {
        // Someone who lost access is told nothing; a check that could not be made is a failure the presser hears of.
        await ctx.answerCallbackQuery(access === 'unknown' ? { text: copy.toast.failed } : theirs ? undefined : { text: copy.toast.issueGone });
        return false;
      }
      logError(logger, error, 'done_update_failed');
      await ctx.answerCallbackQuery({ text: error instanceof LinearError && error.mayHaveWritten ? copy.toast.linearUnknown : copy.toast.linearFailed });
      return false;
    }
    try {
      await linear.addComment(issue.id, copy.doneComment(owner.entry.name), authorize);
    } catch (error) {
      // The task has moved; the missing comment is logged, not undone.
      logError(logger, error, 'done_comment_failed');
    }
    return true;
  }

  /** The task for several people a post of which was pressed; null for any other message. */
  async function sharedPost(where: Target, issueId: string): Promise<SharedTaskRecord | null> {
    if (where.isPrivate) return null;
    const task = await store.getSharedTask(issueId);
    if (task === null) return null;
    if (task.chatId === where.chatId && task.messageId === where.messageId) return task;
    // A message about one person, say a reminder about the main task taken by hand, is not a post of all of them.
    if ((await store.findMessageOwner(where.chatId, where.messageId)) !== null) return null;
    // The post may or may not have arrived: the press shows where it is, so it can be edited from now on. Any other one
    // is a reminder whose send had no answer, or a post not yet removed.
    if (task.chatId === where.chatId && task.messageId === null) await store.setSharedPostMessage(issueId, where.messageId);
    return task;
  }

  /** The presser's own part of a task for several people. Anyone without one is refused, and nothing changes. */
  async function ownPart(ctx: BotContext, where: Target, mainId: string): Promise<{ owner: Member; part: LinearIssue; email: string } | null> {
    let linearUsers: LinearUser[];
    let parts: LinearIssue[];
    try {
      linearUsers = await users.read();
      parts = await linear.listParts(mainId);
    } catch (error) {
      logError(logger, error, 'shared_part_fetch_failed');
      await ctx.answerCallbackQuery({ text: copy.toast.linearFailed });
      return null;
    }
    const holders = partHolders(parts, doneStateName, people);
    const { recipients } = await reminderDirectory({ store, people, users: linearUsers, linear });
    const mine = recipients.find((recipient) => recipient.entry.telegramId === ctx.from?.id);
    const holder = holders.find((each) => each.email === mine?.assigneeEmail);
    if (!mine || !holder) {
      const named = (await shared.mayName(mainId, parts, where.chatId)) ? copy.joinNames(holders.map((each) => each.firstName)) : '';
      await ctx.answerCallbackQuery({ text: copy.toast.only(named || firstName(null)) });
      return null;
    }
    return { owner: await memberOf(store, mine.entry), part: holder.parts[0]!, email: holder.email };
  }

  /** Done under the one post: the presser's own part moves, and the post stays for the others. */
  async function markPartDone(ctx: BotContext, where: Target, mainId: string): Promise<void> {
    const found = await ownPart(ctx, where, mainId);
    if (!found) return;
    const { owner, part, email } = found;
    await lock.run(part.id, async () => {
      let issue: LinearIssue | null;
      try {
        issue = await linear.getIssue(part.id);
      } catch (error) {
        logError(logger, error, 'done_fetch_failed');
        await ctx.answerCallbackQuery({ text: copy.toast.linearFailed });
        return;
      }
      if (!issue || isRemoved(issue) || !isAssignedTo(issue, email)) {
        await ctx.answerCallbackQuery({ text: copy.toast.issueGone });
        return;
      }
      const alreadyDone = !isOpen(issue, doneStateName);
      if (!alreadyDone && !(await moveToDone(ctx, issue, owner))) return;
      await store.muteIssue(owner.person.id, issue.id, 'DONE', issue.dueDate).catch((error: unknown) => {
        logError(logger, error, 'done_mute_failed');
      });
      // The press is answered at once; the post follows.
      await ctx.answerCallbackQuery({ text: alreadyDone ? copy.toast.alreadyDone : copy.toast.done });
      const state = await shared.update(mainId);
      if (alreadyDone) return;
      const moment = (await stickers?.finished(owner.entry.telegramId, issue)) ?? null;
      await reward(where, owner, issue, moment, state?.written === true, state);
    });
  }

  /**
   * Got it, Tomorrow and Stop under the one post of a task for several people: they act on the presser's own part, and
   * the post stays as it is for the others. False for any other message.
   */
  async function pressedOnShared(ctx: BotContext, where: Target, mainId: string, act: (personId: string, partId: string) => Promise<string>): Promise<boolean> {
    if ((await sharedPost(where, mainId)) === null) return false;
    const found = await ownPart(ctx, where, mainId);
    if (found) await ctx.answerCallbackQuery({ text: await act(found.owner.person.id, found.part.id) });
    return true;
  }

  /** The person a message belongs to: in a private chat its owner, in the group the person it mentions. */
  async function messageOwner(where: Target): Promise<Member | null> {
    let entry: Person | null = null;
    if (where.isPrivate) entry = await personByTelegramId({ store, people }, where.chatId);
    else {
      const record = await store.findMessageOwner(where.chatId, where.messageId);
      if (record) entry = await personByStateEmail({ store, people }, record.email);
    }
    return entry ? memberOf(store, entry) : null;
  }

  /**
   * What the Got it, Tomorrow and Stop buttons need: the person the message
   * belongs to, refused to anyone else, and the snapshot the message was
   * built from. Answers the press itself when it cannot go on.
   */
  async function ownedMessage(
    ctx: BotContext,
    where: Target,
    issueId: string,
  ): Promise<{ owner: Member; snapshot: IssueSnapshot; name: string } | null> {
    const owner = await messageOwner(where);
    if (!owner) {
      await ctx.answerCallbackQuery({ text: copy.toast.stale });
      return null;
    }
    if (!(await allowOwner(ctx, owner))) return null;
    const snapshot = await store.findSnapshot(owner.person.id, issueId);
    if (!snapshot) {
      await ctx.answerCallbackQuery({ text: copy.toast.stale });
      return null;
    }
    return { owner, snapshot, name: firstName(owner.entry.name) };
  }

  composer.callbackQuery(new RegExp(`^${STOP_PREFIX}`), async (ctx) => {
    const where = await target(ctx);
    if (!where) return;
    const issueId = ctx.callbackQuery.data.slice(STOP_PREFIX.length);
    const stop = async (personId: string, partId: string): Promise<string> => {
      await store.muteIssue(personId, partId, 'STOPPED');
      return copy.toast.stopped;
    };
    if (await pressedOnShared(ctx, where, issueId, stop)) return;
    const found = await ownedMessage(ctx, where, issueId);
    if (!found) return;
    await store.muteIssue(found.owner.person.id, issueId, 'STOPPED');
    await settle(ctx, where, found.owner, issueId, copy.stoppedText(found.snapshot));
    await ctx.answerCallbackQuery({ text: copy.toast.stopped });
  });

  // Got it: the group is told, nothing else changes; the next reminders still come.
  composer.callbackQuery(new RegExp(`^${GOT_IT_PREFIX}`), async (ctx) => {
    const where = await target(ctx);
    if (!where) return;
    const issueId = ctx.callbackQuery.data.slice(GOT_IT_PREFIX.length);
    if (await pressedOnShared(ctx, where, issueId, () => Promise.resolve(copy.toast.acknowledged))) return;
    const found = await ownedMessage(ctx, where, issueId);
    if (!found) return;
    // The due date comes from Linear when it answers; without it the line is shorter.
    let dueDate: string | null | undefined;
    try {
      const issue = await linear.getIssue(issueId);
      dueDate = issue ? issue.dueDate : undefined;
    } catch (error) {
      logError(logger, error, 'got_it_fetch_failed');
    }
    await settle(ctx, where, found.owner, issueId, copy.ackText(found.name, found.snapshot, dueDate));
    await ctx.answerCallbackQuery({ text: copy.toast.acknowledged });
  });

  // Tomorrow: a one-off reminder at the next reminder hour (see ReminderService).
  composer.callbackQuery(new RegExp(`^${SNOOZE_PREFIX}`), async (ctx) => {
    const where = await target(ctx);
    if (!where) return;
    const issueId = ctx.callbackQuery.data.slice(SNOOZE_PREFIX.length);
    const snooze = async (personId: string, partId: string): Promise<string> => {
      await store.scheduleSnooze(personId, partId, addDays(berlinDate(clock()), 1));
      return copy.toast.snoozed;
    };
    if (await pressedOnShared(ctx, where, issueId, snooze)) return;
    const found = await ownedMessage(ctx, where, issueId);
    if (!found) return;
    await store.scheduleSnooze(found.owner.person.id, issueId, addDays(berlinDate(clock()), 1));
    await settle(ctx, where, found.owner, issueId, copy.snoozedText(found.name, found.snapshot));
    await ctx.answerCallbackQuery({ text: copy.toast.snoozed });
  });

  // Go through them, Next and Back to the list: nothing changes but what the message shows.
  async function turnPage(ctx: BotContext, page: (walker: Walker, tasks: ReminderRecord[], today: string) => Promise<Screen>): Promise<void> {
    const where = await target(ctx);
    if (!where) return;
    const owner = where.isPrivate ? await messageOwner(where) : null;
    const tasks = owner ? await listedTasks(where, owner) : [];
    if (!owner || tasks.length === 0) {
      await ctx.answerCallbackQuery({ text: copy.toast.stale });
      return;
    }
    if (!(await allowOwner(ctx, owner))) return;
    let screen: Screen;
    try {
      const walker = await walkerOf(owner);
      if (!walker) {
        await ctx.answerCallbackQuery({ text: copy.toast.stale });
        return;
      }
      screen = await page(walker, tasks, berlinDate(clock()));
    } catch (error) {
      logError(logger, error, 'reminder_walk_failed');
      await ctx.answerCallbackQuery({ text: copy.toast.linearFailed });
      return;
    }
    await edit(ctx, where, screen);
    await ctx.answerCallbackQuery();
  }

  composer.callbackQuery(new RegExp(`^${WALK_PREFIX}(\\d{1,4})$`), async (ctx) => {
    const from = Number(ctx.match[1]);
    await turnPage(ctx, (walker, tasks, today) => walk.show(walker, tasks, from, today));
  });
  composer.callbackQuery(LIST_DATA, (ctx) => turnPage(ctx, (walker, tasks, today) => walk.list(walker, tasks, today)));

  return composer;
}
