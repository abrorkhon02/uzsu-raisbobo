import { Composer } from 'grammy';
import type { Clock } from '../clock';
import type { BotContext } from '../bot/context';
import { KeyedLock } from '../keyedLock';
import type { AccessStatus } from '../access';
import { LinearError, type LinearClient, type LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import * as copy from './copy';
import { addDays, berlinDate } from './dates';
import type { DepartmentsConfig } from './departments';
import { HANDLED_LIFETIME_MS } from './honks';
import { HTML_OPTIONS } from './html';
import { firstName, isOpen, isRemoved, snapshotOf } from './issues';
import { DONE_PREFIX, GOT_IT_PREFIX, SNOOZE_PREFIX, STOP_PREFIX } from './keyboards';
import { dismissPing } from './pings';
import { memberByEmail, memberOf, type ExecGate, type Member } from './members';
import type { IssueSnapshot } from './types';

export interface ActionOptions {
  store: Store;
  linear: LinearClient;
  people: People;
  logger: Logger;
  doneStateName: string;
  clock: Clock;
  /** The department group, where reminders are posted. */
  departments: DepartmentsConfig;
  /** With the access register: only an exec right now, in the button's chat, gets past an empty answer. */
  execGate?: ExecGate;
}

interface Target {
  chatId: number;
  messageId: number;
  isPrivate: boolean;
}

/** The buttons of reminders and notices; a press of any other button is not this composer's to answer. */
const REMINDER_BUTTON = new RegExp(`^(?:${[DONE_PREFIX, GOT_IT_PREFIX, SNOOZE_PREFIX, STOP_PREFIX].join('|')})`);

/**
 * The buttons under a reminder or a new-task message: Done, Got it,
 * Tomorrow and Stop for this task. They sit in the department group (the
 * Superheroes group). Only the person the task is assigned to may use them,
 * matched by Telegram id from config/people.json.
 */
export function actionsComposer(options: ActionOptions): Composer<BotContext> {
  const { store, linear, people, logger, doneStateName, departments, clock, execGate } = options;
  const composer = new Composer<BotContext>();
  // Two presses of Done on one issue must not both write to Linear.
  const lock = new KeyedLock();

  // Every press of a reminder button is answered, so the button never spins: when a handler throws (a store failure, for example) and has not answered, a generic toast does.
  composer.callbackQuery(REMINDER_BUTTON, async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      logError(logger, error, 'reminder_press_failed');
      await ctx.answerCallbackQuery({ text: copy.toast.failed }).catch(() => undefined);
    }
  });

  // With the access register, a presser who is not an exec in the button's chat (a failed lookup included) gets an empty answer before any Linear read.
  if (execGate) {
    composer.callbackQuery(REMINDER_BUTTON, async (ctx, next) => {
      const chatId = ctx.callbackQuery.message?.chat.id;
      if (chatId !== undefined && (await execGate(ctx.from.id, chatId)) === 'allowed') return next();
      await ctx.answerCallbackQuery();
    });
  }

  /** Reminders live in the department group and in private chats; a press anywhere else is stale. */
  async function target(ctx: BotContext): Promise<Target | null> {
    const message = ctx.callbackQuery?.message;
    const isPrivate = message?.chat.type === 'private';
    if (!message || !(isPrivate || message.chat.id === departments.chatId)) {
      await ctx.answerCallbackQuery({ text: copy.toast.stale });
      return null;
    }
    return { chatId: message.chat.id, messageId: message.message_id, isPrivate };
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

  /** The private ping that belongs to a group message goes when its person has handled the message. */
  async function dismiss(ctx: BotContext, where: Target): Promise<void> {
    if (where.isPrivate) return;
    // The message itself is removed 24 hours from now (see HonkService).
    await store
      .markHonkHandled(where.chatId, where.messageId, new Date(clock().getTime() + HANDLED_LIFETIME_MS))
      .catch((error: unknown) => logError(logger, error, 'honk_handled_failed'));
    await dismissPing({ api: ctx.api, logger, store }, where.chatId, where.messageId);
  }

  async function edit(ctx: BotContext, where: Target, text: string): Promise<void> {
    try {
      // Without reply_markup Telegram removes the inline keyboard.
      await ctx.api.editMessageText(where.chatId, where.messageId, text, HTML_OPTIONS);
    } catch (error) {
      logError(logger, error, 'reminder_edit_failed');
    }
  }

  composer.callbackQuery(new RegExp(`^${DONE_PREFIX}`), async (ctx) => {
    const where = await target(ctx);
    if (!where) return;
    const issueId = ctx.callbackQuery.data.slice(DONE_PREFIX.length);
    await lock.run(issueId, () => markDone(ctx, where, issueId));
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
    const owner = issue.assigneeEmail ? await memberByEmail(store, people, issue.assigneeEmail) : null;
    if (!(await allowOwner(ctx, owner, issue.assigneeName))) return;
    if (!owner) return;

    const alreadyDone = !isOpen(issue, doneStateName);
    if (!alreadyDone) {
      let target;
      try {
        // The done state is the one of the issue's own team, in its own workspace.
        const states = await linear.listTeamStates(issue.team.id);
        target = states.find((s) => s.name.trim().toLowerCase() === doneStateName.trim().toLowerCase());
      } catch (error) {
        logError(logger, error, 'done_states_failed');
        await ctx.answerCallbackQuery({ text: copy.toast.linearFailed });
        return;
      }
      if (!target) {
        await ctx.answerCallbackQuery({ text: copy.toast.noDoneState(issue.team.name, doneStateName), show_alert: true });
        return;
      }
      // With the access register, the client asks the exec rule again, past the cache, right before each send and retry.
      let access: AccessStatus | undefined;
      const authorize = execGate
        ? async (): Promise<boolean> => {
            access = await execGate(owner.entry.telegramId, where.chatId, { fresh: true });
            return access === 'allowed';
          }
        : undefined;
      try {
        await linear.updateIssue(issue.id, { stateId: target.id }, authorize);
      } catch (error) {
        if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') {
          // Someone who lost access is told nothing; a check that could not be made is a failure the presser hears of.
          await ctx.answerCallbackQuery(access === 'unknown' ? { text: copy.toast.failed } : undefined);
          return;
        }
        logError(logger, error, 'done_update_failed');
        await ctx.answerCallbackQuery({ text: error instanceof LinearError && error.mayHaveWritten ? copy.toast.linearUnknown : copy.toast.linearFailed });
        return;
      }
      try {
        await linear.addComment(issue.id, copy.doneComment(owner.entry.name), authorize);
      } catch (error) {
        // The task has moved; the missing comment is logged, not undone.
        logError(logger, error, 'done_comment_failed');
      }
    }

    await store.muteIssue(owner.person.id, issue.id, 'DONE', issue.dueDate).catch((error: unknown) => {
      logError(logger, error, 'done_mute_failed');
    });
    await edit(ctx, where, alreadyDone ? copy.alreadyClosedText(snapshotOf(issue)) : copy.doneText(snapshotOf(issue), owner.entry.name));
    await dismiss(ctx, where);
    await ctx.answerCallbackQuery({ text: alreadyDone ? copy.toast.alreadyDone : copy.toast.done });
  }

  /**
   * What the Got it, Tomorrow and Stop buttons need: the person the message
   * belongs to (in a private chat its owner, in the group the person it
   * mentions), refused to anyone else, and the snapshot the message was
   * built from. Answers the press itself when it cannot go on.
   */
  async function ownedMessage(
    ctx: BotContext,
    where: Target,
    issueId: string,
  ): Promise<{ owner: Member; snapshot: IssueSnapshot; name: string } | null> {
    let owner: Member | null = null;
    if (where.isPrivate) {
      const entry = people.byTelegramId(where.chatId);
      owner = entry ? await memberOf(store, entry) : null;
    } else {
      const record = await store.findMessageOwner(where.chatId, where.messageId);
      owner = record ? await memberByEmail(store, people, record.email) : null;
    }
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
    const found = await ownedMessage(ctx, where, issueId);
    if (!found) return;
    await store.muteIssue(found.owner.person.id, issueId, 'STOPPED');
    await edit(ctx, where, copy.stoppedText(found.snapshot));
    await dismiss(ctx, where);
    await ctx.answerCallbackQuery({ text: copy.toast.stopped });
  });

  // Got it: the group is told, nothing else changes; the next reminders still come.
  composer.callbackQuery(new RegExp(`^${GOT_IT_PREFIX}`), async (ctx) => {
    const where = await target(ctx);
    if (!where) return;
    const issueId = ctx.callbackQuery.data.slice(GOT_IT_PREFIX.length);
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
    await edit(ctx, where, copy.ackText(found.name, found.snapshot, dueDate));
    await dismiss(ctx, where);
    await ctx.answerCallbackQuery({ text: copy.toast.acknowledged });
  });

  // Tomorrow: a one-off reminder at the next reminder hour (see ReminderService).
  composer.callbackQuery(new RegExp(`^${SNOOZE_PREFIX}`), async (ctx) => {
    const where = await target(ctx);
    if (!where) return;
    const issueId = ctx.callbackQuery.data.slice(SNOOZE_PREFIX.length);
    const found = await ownedMessage(ctx, where, issueId);
    if (!found) return;
    await store.scheduleSnooze(found.owner.person.id, issueId, addDays(berlinDate(clock()), 1));
    await edit(ctx, where, copy.snoozedText(found.name, found.snapshot));
    await dismiss(ctx, where);
    await ctx.answerCallbackQuery({ text: copy.toast.snoozed });
  });

  return composer;
}
