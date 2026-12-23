import type { InlineKeyboard } from 'grammy';
import type { BotContext } from '../bot/context';
import type { Clock } from '../clock';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import * as copy from './copy';
import { addDays, berlinDate, berlinInstant } from './dates';
import { isGroupTask, type DepartmentsConfig } from './departments';
import { isOpen, listAssigned, orderTasks } from './issues';
import { personByTelegramId } from './directory';
import { tasksKeyboard } from './keyboards';
import { memberOf, type Member } from './members';
import { mentionOf, postInTopic } from './pauses';

export const MIN_PAUSE_DAYS = 1;
export const MAX_PAUSE_DAYS = 14;

export interface MemberCommandOptions {
  store: Store;
  linear: LinearClient;
  people: People;
  logger: Logger;
  clock: Clock;
  doneStateName: string;
  reminderHour: number;
  /** Where the pause and resume posts go. */
  departments: DepartmentsConfig;
}

/** The answer to /pause or /resume, and the topic the lasting ⏸ or ▶️ line went to (null when none was posted). */
export interface Outcome {
  answer: string;
  lineTopic: number | null;
}

/** The sender as a member, or the line a private chat answers a stranger. */
export type Connected = { ok: true; member: Member } | { ok: false; reason: 'stranger'; text: string };

/**
 * What /pause, /resume and /tasks do for the sender. The private chat and the
 * department group share these: each returns the text of its answer and the
 * caller decides how it is sent. The pause and resume lines in the sender's
 * department topic are posted here, wherever the command came from.
 */
export function createMemberCommands(options: MemberCommandOptions) {
  const { store, linear, people, logger, clock, doneStateName, reminderHour, departments } = options;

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
      return { answer: copy.pauseUsage, lineTopic: null };
    }
    // The pause ends at the reminder hour on the end date, Berlin time.
    const endDate = addDays(berlinDate(clock()), days);
    await store.setPause(person.id, berlinInstant(endDate, reminderHour));
    const lineTopic = await postInTopic(pauseDeps(ctx), entry, copy.pausedPost(mentionOf(entry), endDate));
    return { answer: copy.pauseConfirmed(endDate, reminderHour), lineTopic };
  }

  async function resume(ctx: BotContext, member: Member): Promise<Outcome> {
    const { person, entry } = member;
    if (!(await store.clearPause(person.id))) return { answer: copy.notPaused, lineTopic: null };
    const lineTopic = await postInTopic(pauseDeps(ctx), entry, copy.resumedPost(mentionOf(entry)));
    return { answer: copy.resumeConfirmed, lineTopic };
  }

  /** The member's open tasks, soonest deadline first, with the URL buttons of the listed ones; shown in the group, only those of its workspace. */
  async function tasks(member: Member, shown: 'private' | 'group' = 'private'): Promise<{ text: string; keyboard?: InlineKeyboard }> {
    let issues: LinearIssue[];
    try {
      issues = await listAssigned(linear, member.person.email);
    } catch (error) {
      logError(logger, error, 'tasks_fetch_failed');
      return { text: copy.tasksLinearDown };
    }
    const open = orderTasks(issues.filter((issue) => isOpen(issue, doneStateName) && (shown === 'private' || isGroupTask(departments, issue.id))));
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
