import type { InlineKeyboard } from 'grammy';
import type { BotContext } from '../bot/context';
import type { Clock } from '../clock';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import * as copy from './copy';
import { addDays, berlinDate, berlinInstant } from './dates';
import { placeOf, type DepartmentsConfig } from './departments';
import { isOpen, listAssigned, orderTasks } from './issues';
import { findRecipient, personByTelegramId } from './directory';
import type { LinearUsers } from './dueReads';
import { tasksKeyboard } from './keyboards';
import { memberOf, type Member } from './members';
import { mentionOf, postInHomes, type PostedLine } from './pauses';
import { withoutMainTasks } from './sharedTasks';

export const MIN_PAUSE_DAYS = 1;
export const MAX_PAUSE_DAYS = 14;

export interface MemberCommandOptions {
  store: Store;
  linear: LinearClient;
  users: Pick<LinearUsers, 'read'>;
  people: People;
  logger: Logger;
  clock: Clock;
  doneStateName: string;
  reminderHour: number;
  /** Where the pause and resume posts go. */
  departments: DepartmentsConfig;
}

/** The answer to /pause or /resume, and where the ⏸ or ▶️ line went. */
export interface Outcome {
  answer: string;
  lines: PostedLine[];
}

/** The sender as a member, or the line a private chat answers a stranger. */
export type Connected = { ok: true; member: Member } | { ok: false; reason: 'stranger'; text: string };

/**
 * What /pause, /resume and /tasks do for the sender. The private chat and the
 * groups share these: each returns the text of its answer and the
 * caller decides how it is sent. The pause and resume lines in the sender's
 * own topics are posted here, wherever the command came from.
 */
export function createMemberCommands(options: MemberCommandOptions) {
  const { store, linear, users, people, logger, clock, doneStateName, reminderHour, departments } = options;

  /** The sender as a member, by Telegram id through the people register. Says nothing itself. */
  async function connect(ctx: BotContext): Promise<Connected> {
    const entry = ctx.from ? await personByTelegramId({ store, people }, ctx.from.id) : null;
    return entry ? { ok: true, member: await memberOf(store, entry) } : { ok: false, reason: 'stranger', text: copy.notForYou };
  }

  const pauseDeps = (ctx: BotContext) => ({ store, api: ctx.api, departments, logger });

  /** Pauses the member's reminders; `arg` is the text after the command. Returns the answer. */
  async function pause(ctx: BotContext, member: Member, arg: string): Promise<Outcome> {
    const { person, entry } = member;
    const text = arg.trim();
    const parsed = text === '' ? 7 : /^(\d{1,2})d?$/i.exec(text)?.[1];
    const days = Number(parsed);
    if (parsed === undefined || !Number.isInteger(days) || days < MIN_PAUSE_DAYS || days > MAX_PAUSE_DAYS) {
      return { answer: copy.pauseUsage, lines: [] };
    }
    // The pause ends at the reminder hour on the end date, Berlin time.
    const endDate = addDays(berlinDate(clock()), days);
    await store.setPause(person.id, berlinInstant(endDate, reminderHour));
    const lines = await postInHomes(pauseDeps(ctx), entry, copy.pausedPost(mentionOf(entry), endDate));
    return { answer: copy.pauseConfirmed(endDate, reminderHour), lines };
  }

  async function resume(ctx: BotContext, member: Member): Promise<Outcome> {
    const { person, entry } = member;
    if (!(await store.clearPause(person.id))) return { answer: copy.notPaused, lines: [] };
    const lines = await postInHomes(pauseDeps(ctx), entry, copy.resumedPost(mentionOf(entry)));
    return { answer: copy.resumeConfirmed, lines };
  }

  /** The open tasks of the Linear account the member is proven to have now, whatever address their state is kept under, soonest deadline first, with the URL buttons of the listed ones; shown in a group, only those that have their place there. */
  async function tasks(member: Member, shownIn?: number): Promise<{ text: string; keyboard?: InlineKeyboard }> {
    let issues: LinearIssue[];
    try {
      const recipient = await findRecipient({ store, people, users: await users.read(), linear }, member.entry.telegramId);
      issues = recipient === null ? [] : await withoutMainTasks(options, await listAssigned(linear, recipient.assigneeEmail));
    } catch (error) {
      logError(logger, error, 'tasks_fetch_failed');
      return { text: copy.tasksLinearDown };
    }
    const open = orderTasks(issues.filter((issue) => isOpen(issue, doneStateName) && (shownIn === undefined || placeOf(departments, issue)?.chatId === shownIn)));
    if (open.length === 0) return { text: copy.tasksNone };
    const listed = open.slice(0, copy.MAX_TASKS_LISTED);
    const keyboard = tasksKeyboard(listed);
    return {
      text: copy.tasksList(listed, open.length, berlinDate(clock())),
      ...(keyboard === undefined ? {} : { keyboard }),
    };
  }

  return { connect, pause, resume, tasks };
}

export type MemberCommands = ReturnType<typeof createMemberCommands>;
