import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import type { User } from 'grammy/types';
import type { Clock } from '../clock';
import { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import type { MemberRecord, Store } from '../store/types';
import { escapeHtml, type Pick } from '../text';
import * as copy from './copy';
import { editHtml, sendHtml } from './html';

/** The thanks line is deleted this long after the Done press. */
export const THANKS_LIFETIME_MS = 48 * 60 * 60 * 1000;
/** The welcome-back line is deleted this long after it was posted. */
export const WELCOME_BACK_LIFETIME_MS = 10 * 60 * 1000;
/** The goodbye line is deleted this long after it was posted. */
export const GOODBYE_LIFETIME_MS = 10 * 60 * 1000;
/** A second departure signal for Wachter within this time counts as the same event. */
export const FAREWELL_DEDUPE_MS = 60 * 1000;
/** Rows of members who left are kept this long, then purged by the sweep. */
export const MEMBER_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** Telegram lets a bot delete a group message for 48 hours after it was sent; cleanup stays one hour inside that. */
const DELETION_WINDOW_MS = 47 * HOUR_MS;

export const DONE_PREFIX = 'done:';

export interface DoorOptions {
  store: Store;
  api: Api;
  logger: Logger;
  clock: Clock;
  /** The member chat. */
  groupChatId: number;
  /** 0 means no reminder. */
  reminderHours: number;
  /** Chooses among text variants. */
  pick: Pick;
  /** Links the welcome text points to. */
  links: copy.WelcomeLinks;
  /** Telegram user id of the old Wachter bot; its departure gets a farewell line. Unset: none. */
  wachterUserId?: number;
  /** Telegram user ids the bot ignores completely: no welcome, row, reminder, goodbye or /pending entry. */
  observerUserIds?: readonly number[];
}

export type PressResult = 'done' | 'already_done' | 'not_new_member' | 'stale';

export interface SweepCounts {
  reminders: number;
  deleted: number;
  failures: number;
}

const doneKeyboard = (userId: number) => new InlineKeyboard().text(copy.DONE_BUTTON, `${DONE_PREFIX}${userId}`);
const noButtons = { inline_keyboard: [] };

/** A failure that a later attempt may fix: flood control, a server error or no answer at all. */
function isTransient(error: unknown): boolean {
  if (!(error instanceof GrammyError)) return true;
  return error.error_code === 429 || error.error_code >= 500;
}

/** The door of the member chat: joins, leaves, the Done button and the sweep. Work for one person never overlaps. */
export class DoorService {
  private readonly lock = new KeyedLock();
  private lastFarewellAt: number | null = null;

  private readonly observers: ReadonlySet<number>;

  constructor(private readonly options: DoorOptions) {
    this.observers = new Set(options.observerUserIds ?? []);
  }

  /** Observers are people added to the group who are not members doing onboarding. */
  isObserver(userId: number): boolean {
    return this.observers.has(userId);
  }

  private get store(): Store {
    return this.options.store;
  }

  private get api(): Api {
    return this.options.api;
  }

  /** A person entered the group. Called by every join signal; repeats for the same join do nothing. */
  join(user: User): Promise<void> {
    if (user.is_bot || this.isObserver(user.id)) return Promise.resolve();
    return this.lock.run(String(user.id), async () => {
      const { groupChatId, clock, logger } = this.options;
      const existing = await this.store.findMember(user.id);
      if (existing && existing.leftAt === null) return; // The same join, signalled twice.
      const username = user.username ?? null;
      const person = { userId: user.id, firstName: user.first_name, username };
      const now = clock();

      if (existing?.doneAt) {
        const sent = await sendHtml(this.api, groupChatId, this.options.pick(copy.welcomeBack)(copy.mention(person)));
        try {
          await this.store.saveMemberRejoin(user.id, user.first_name, username);
        } catch (error) {
          // Unsaved, the next join signal would send a second welcome back: take this line back.
          await this.deleteMessage(sent.message_id);
          throw error;
        }
        await this.store.scheduleDeletion(sent.message_id, new Date(now.getTime() + WELCOME_BACK_LIFETIME_MS));
        logger.info({ event: 'member_rejoined' }, 'member rejoined');
        return;
      }

      if (existing) {
        await this.retire(existing.welcomeMessageId);
        await this.retire(existing.reminderMessageId);
      }
      const sent = await sendHtml(this.api, groupChatId, copy.welcome(copy.mention(person), this.options.pick, this.options.links), {
        reply_markup: doneKeyboard(user.id),
      });
      const { reminderHours } = this.options;
      try {
        await this.store.saveMemberJoin({
          ...person,
          joinedAt: now,
          welcomeMessageId: sent.message_id,
          reminderDueAt: new Date(now.getTime() + reminderHours * HOUR_MS),
        });
      } catch (error) {
        // No row means no button handling and a duplicate on the next join signal: take the orphan back.
        await this.deleteMessage(sent.message_id);
        throw error;
      }
      logger.info({ event: existing ? 'member_rejoined_full' : 'member_joined' }, 'member joined');
    });
  }

  /**
   * A person left the group or was removed. Before Done, their welcome and reminder are deleted.
   * After Done, a member who left on their own (`voluntary`) gets one goodbye line.
   */
  leave(user: User, voluntary: boolean): Promise<void> {
    if (user.is_bot) return this.farewellToWachter(user);
    if (this.isObserver(user.id)) return Promise.resolve();
    return this.lock.run(String(user.id), async () => {
      const member = await this.store.findMember(user.id);
      if (!member || member.leftAt !== null) return;
      if (!(await this.store.markMemberLeft(user.id, this.options.clock()))) return;
      if (member.doneAt === null) {
        await this.retire(member.welcomeMessageId);
        await this.retire(member.reminderMessageId);
      }
      this.options.logger.info({ event: 'member_left' }, 'member left');
      if (member.doneAt !== null && voluntary) await this.sayGoodbye(user.first_name);
    });
  }

  /**
   * The old Wachter bot left or was removed, by anyone: one farewell line, never deleted. Both departure
   * signals (chat_member and the service message) arrive for one event, so a second signal within
   * FAREWELL_DEDUPE_MS is ignored. The timestamp is kept in memory: a restart between two signals of the
   * same event is practically impossible, and the line is harmless if it ever repeats.
   */
  private farewellToWachter(user: User): Promise<void> {
    const { wachterUserId, clock, groupChatId } = this.options;
    if (wachterUserId === undefined || user.id !== wachterUserId) return Promise.resolve();
    return this.lock.run(`bot:${user.id}`, async () => {
      const now = clock().getTime();
      if (this.lastFarewellAt !== null && now - this.lastFarewellAt < FAREWELL_DEDUPE_MS) return;
      this.lastFarewellAt = now;
      try {
        await sendHtml(this.api, groupChatId, copy.wachterFarewell);
      } catch (error) {
        logError(this.options.logger, error, 'wachter_farewell_failed');
      }
    });
  }

  /** One goodbye with the first name as plain text, deleted after ten minutes. A failure is logged and ignored. */
  private async sayGoodbye(firstName: string): Promise<void> {
    try {
      const text = this.options.pick(copy.goodbye)(escapeHtml(firstName));
      const sent = await sendHtml(this.api, this.options.groupChatId, text);
      await this.store.scheduleDeletion(sent.message_id, new Date(this.options.clock().getTime() + GOODBYE_LIFETIME_MS));
    } catch (error) {
      logError(this.options.logger, error, 'goodbye_failed');
    }
  }

  /** A press of the Done button of `userId`'s welcome or reminder, by `pressedBy`, on message `messageId`. */
  press(pressedBy: number, userId: number, messageId: number | undefined): Promise<PressResult> {
    if (pressedBy !== userId) return Promise.resolve('not_new_member');
    return this.lock.run(String(userId), async () => {
      const member = await this.store.findMember(userId);
      if (!member || member.leftAt !== null || messageId === undefined) return 'stale';
      if (messageId !== member.welcomeMessageId && messageId !== member.reminderMessageId) return 'stale';
      if (member.doneAt !== null) return this.repeatPress(member, messageId);
      const now = this.options.clock();
      if (!(await this.store.markMemberDone(userId, now))) return 'already_done';

      // The one thanks line goes on the pressed message, and only while that message can still be deleted
      // later: a message sent at sentAt is deletable until sentAt + 48h, and the cleanup stays inside 47h.
      // Past that point the message is never edited into a thanks line; it is retired instead.
      const deadline = this.deletionDeadline(member, messageId, now);
      if (deadline <= now.getTime()) {
        await this.retire(messageId);
      } else {
        try {
          await editHtml(this.api, this.options.groupChatId, messageId, this.options.pick(copy.thanks)(copy.mention(member)), {
            reply_markup: noButtons,
          });
        } catch (error) {
          logError(this.options.logger, error, 'thanks_edit_failed');
        }
        await this.store.scheduleDeletion(messageId, new Date(Math.min(now.getTime() + THANKS_LIFETIME_MS, deadline)));
      }
      // The other message (welcome or reminder) goes at once, so the chat never shows two thanks lines.
      await this.retire(messageId === member.welcomeMessageId ? member.reminderMessageId : member.welcomeMessageId);
      this.options.logger.info({ event: 'member_done' }, 'member done');
      return 'done';
    });
  }

  /** The last moment a message of `member` can be deleted, counted from when it was sent. */
  private deletionDeadline(member: MemberRecord, messageId: number, now: Date): number {
    const sentAt = (messageId === member.welcomeMessageId ? member.joinedAt : member.reminderClaimedAt) ?? now;
    return sentAt.getTime() + DELETION_WINDOW_MS;
  }

  /**
   * A press after Done. The message the first press turned into the thanks line is the one with a stored
   * deletion; pressing it again retries the thanks edit. Any other message never gets a thanks line: it is
   * retired (deleted, or at least stripped of its button).
   */
  private async repeatPress(member: MemberRecord, messageId: number): Promise<PressResult> {
    const scheduled = (await this.store.dueDeletions(new Date('9999-12-31T00:00:00.000Z'))).some((d) => d.messageId === messageId);
    if (!scheduled) {
      await this.retire(messageId);
      return 'already_done';
    }
    await editHtml(this.api, this.options.groupChatId, messageId, this.options.pick(copy.thanks)(copy.mention(member)), {
      reply_markup: noButtons,
    }).catch((error: unknown) => {
      if (!(error instanceof GrammyError && /message is not modified/i.test(error.description))) {
        logError(this.options.logger, error, 'thanks_edit_failed');
      }
    });
    return 'already_done';
  }

  /** Sends the due reminders and deletes the messages whose time has come. */
  async sweep(): Promise<SweepCounts> {
    const counts: SweepCounts = { reminders: 0, deleted: 0, failures: 0 };
    const { clock, logger } = this.options;

    for (const due of await this.store.dueMemberReminders(clock())) {
      if (this.isObserver(due.userId)) continue;
      await this.lock.run(String(due.userId), async () => {
        if (!(await this.store.claimMemberReminder(due.userId, due.joinedAt, clock()))) return;
        try {
          const sent = await sendHtml(this.api, this.options.groupChatId, this.options.pick(copy.reminder)(copy.mention(due)), {
            reply_parameters: { message_id: due.welcomeMessageId, allow_sending_without_reply: true },
            reply_markup: doneKeyboard(due.userId),
          });
          await this.store.setMemberReminderMessage(due.userId, sent.message_id);
          // A welcome too old to be deleted gives its button to the reminder, so no stale button outlives the window.
          if (clock().getTime() >= due.joinedAt.getTime() + DELETION_WINDOW_MS) await this.clearKeyboard(due.welcomeMessageId);
          counts.reminders += 1;
        } catch (error) {
          counts.failures += 1;
          logError(logger, error, 'reminder_failed');
          if (isTransient(error)) await this.store.releaseMemberReminder(due.userId);
        }
      });
    }

    for (const due of await this.store.dueDeletions(clock())) {
      const outcome = await this.tryDelete(due.messageId);
      if (outcome === 'ok') counts.deleted += 1;
      else counts.failures += 1;
      // A transient failure keeps the row, so the next sweep tries again.
      if (outcome !== 'transient') await this.store.removeDeletion(due.messageId);
    }

    await this.store.purgeLeftMembers(new Date(clock().getTime() - MEMBER_RETENTION_MS));

    if (counts.reminders > 0 || counts.deleted > 0 || counts.failures > 0) logger.info({ event: 'sweep', ...counts }, 'sweep');
    return counts;
  }

  /** Deletes a message of the group. A failure is logged and ignored; returns whether it worked. */
  private async deleteMessage(messageId: number | null): Promise<boolean> {
    return (await this.tryDelete(messageId)) === 'ok';
  }

  /** Deletes a message; when that fails, its inline keyboard is cleared, which Telegram allows at any age. */
  private async retire(messageId: number | null): Promise<void> {
    if ((await this.tryDelete(messageId)) !== 'ok') await this.clearKeyboard(messageId);
  }

  private async clearKeyboard(messageId: number | null): Promise<void> {
    if (messageId === null) return;
    try {
      await this.api.editMessageReplyMarkup(this.options.groupChatId, messageId, { reply_markup: noButtons });
    } catch (error) {
      if (!(error instanceof GrammyError && /message is not modified|message to edit not found/i.test(error.description))) {
        logError(this.options.logger, error, 'keyboard_clear_failed');
      }
    }
  }

  /** Deletes a message and says whether it worked, failed for good or may work later. */
  private async tryDelete(messageId: number | null): Promise<'ok' | 'permanent' | 'transient'> {
    if (messageId === null) return 'ok';
    try {
      await this.api.deleteMessage(this.options.groupChatId, messageId);
      return 'ok';
    } catch (error) {
      logError(this.options.logger, error, 'delete_failed');
      return isTransient(error) ? 'transient' : 'permanent';
    }
  }
}
