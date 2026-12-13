import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import type { User } from 'grammy/types';
import type { Clock } from '../clock';
import { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import type { DueDeletion, MemberRecord, Store } from '../store/types';
import { escapeHtml, type Pick } from '../text';
import * as copy from './copy';
import { editHtml, sendHtml } from './html';

/** The welcome-back line is deleted this long after it was posted. */
export const WELCOME_BACK_LIFETIME_MS = 10 * 60 * 1000;
/** The goodbye line is deleted this long after it was posted. */
export const GOODBYE_LIFETIME_MS = 10 * 60 * 1000;
/** A second departure signal for Wachter within this time counts as the same event. */
export const FAREWELL_DEDUPE_MS = 60 * 1000;
/** Rows of members who left are kept this long, then purged by the sweep. */
export const MEMBER_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** Telegram lets a bot delete a group message for 48 hours after it was sent; the thanks line is removed one hour inside that. */
const DELETION_WINDOW_MS = 47 * HOUR_MS;
/** A refusal that is neither transient nor final is tried again this long later. */
const BLOCKED_RETRY_MS = 24 * HOUR_MS;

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
  tombstoned: number;
  failures: number;
}

/** How one attempt to remove a message ended. */
type Fate = 'gone' | 'tombstone' | 'uneditable' | 'retry' | 'later';

const NOT_FOUND = /message to (delete|edit) not found/i;
const NOT_MODIFIED = /message is not modified/i;
const NOT_EDITABLE = /message can't be edited/i;
const describe = (error: unknown): string => (error instanceof GrammyError ? error.description : '');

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
      let existing = await this.store.findMember(user.id);
      if (existing && existing.leftAt === null) return; // The same join, signalled twice.
      const username = user.username ?? null;
      const person = { userId: user.id, firstName: user.first_name, username };
      const now = clock();

      if (existing?.doneAt) {
        const sent = await sendHtml(this.api, groupChatId, this.options.pick(copy.welcomeBack)(copy.mention(person)));
        try {
          await this.store.saveMemberRejoin(user.id, user.first_name, username, {
            messageId: sent.message_id,
            userId: user.id,
            thanksUntil: null,
            deleteAt: new Date(now.getTime() + WELCOME_BACK_LIFETIME_MS),
          });
          logger.info({ event: 'member_rejoined' }, 'member rejoined');
          return;
        } catch (error) {
          // Unsaved, the next join signal would send a second welcome back: take this line back.
          await this.takeBack(sent.message_id, user.id);
          // A purge that removed the row meanwhile leaves a person who needs the full welcome.
          if ((await this.store.findMember(user.id)) !== null) throw error;
          existing = null;
        }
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
        await this.takeBack(sent.message_id, user.id);
        throw error;
      }
      logger.info({ event: existing ? 'member_rejoined_full' : 'member_joined' }, 'member joined');
    });
  }

  /**
   * A person left the group or was removed. Before Done, their welcome and reminder are handed to the cleanup
   * in the same write that records the leave. After Done, a member who left on their own (`voluntary`) gets
   * one goodbye line.
   */
  leave(user: User, voluntary: boolean): Promise<void> {
    if (user.is_bot) return this.farewellToWachter(user);
    if (this.isObserver(user.id)) return Promise.resolve();
    return this.lock.run(String(user.id), async () => {
      const member = await this.store.findMember(user.id);
      if (!member || member.leftAt !== null) return;
      const now = this.options.clock();
      const removals =
        member.doneAt === null
          ? [member.welcomeMessageId, member.reminderMessageId]
              .filter((id): id is number => id !== null)
              .map((messageId) => ({ messageId, userId: user.id, thanksUntil: null, deleteAt: now }))
          : [];
      if (!(await this.store.markMemberLeft(user.id, now, removals))) return;
      for (const removal of removals) await this.settleLocked(removal);
      this.options.logger.info({ event: 'member_left' }, 'member left');
      if (member.doneAt !== null && voluntary) await this.sayGoodbye(user.id, user.first_name);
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

  /** One goodbye with the first name as plain text, removed after ten minutes. A failure is logged and ignored. */
  private async sayGoodbye(userId: number, firstName: string): Promise<void> {
    let sent;
    try {
      const text = this.options.pick(copy.goodbye)(escapeHtml(firstName));
      sent = await sendHtml(this.api, this.options.groupChatId, text);
    } catch (error) {
      logError(this.options.logger, error, 'goodbye_failed');
      return;
    }
    try {
      await this.store.scheduleDeletion({
        messageId: sent.message_id,
        userId,
        thanksUntil: null,
        deleteAt: new Date(this.options.clock().getTime() + GOODBYE_LIFETIME_MS),
      });
    } catch (error) {
      logError(this.options.logger, error, 'goodbye_failed');
      await this.takeBack(sent.message_id, userId);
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

      // The thanks line goes on the pressed message only while it is young enough to be deleted later;
      // an older message is removed at once. Both messages are handed to the cleanup in the Done write.
      const sentAt = (messageId === member.welcomeMessageId ? member.joinedAt : (member.reminderClaimedAt ?? member.joinedAt)).getTime();
      const cutoff = new Date(sentAt + DELETION_WINDOW_MS);
      const thank = now.getTime() < cutoff.getTime();
      const otherId = messageId === member.welcomeMessageId ? member.reminderMessageId : member.welcomeMessageId;
      const pressed: DueDeletion = { messageId, userId, thanksUntil: thank ? cutoff : null, deleteAt: thank ? cutoff : now };
      const removals: DueDeletion[] = [pressed];
      if (otherId !== null) removals.push({ messageId: otherId, userId, thanksUntil: null, deleteAt: now });
      if (!(await this.store.markMemberDone(userId, now, removals))) return 'already_done';

      if (thank) await this.thank(member, pressed, false);
      for (const removal of removals) {
        if (removal.deleteAt.getTime() <= now.getTime()) await this.settleLocked(removal);
      }
      this.options.logger.info({ event: 'member_done' }, 'member done');
      return 'done';
    });
  }

  /**
   * Edits a message into the thanks line, only before the row's thanks cutoff, which backoff never moves; at or
   * after it the message goes to settlement instead. A failure is logged; the ledger row stays and a repeat press retries.
   */
  private async thank(member: MemberRecord, row: DueDeletion, quietWhenUnchanged: boolean): Promise<void> {
    const { messageId } = row;
    if (row.thanksUntil === null || this.options.clock().getTime() >= row.thanksUntil.getTime()) {
      await this.settleLocked(row);
      return;
    }
    try {
      await editHtml(this.api, this.options.groupChatId, messageId, this.options.pick(copy.thanks)(copy.mention(member)), {
        reply_markup: noButtons,
      });
    } catch (error) {
      if (quietWhenUnchanged && NOT_MODIFIED.test(describe(error))) return;
      logError(this.options.logger, error, 'thanks_edit_failed');
    }
  }

  /**
   * A press after Done. The message with a thanks row not yet due gets its thanks edit retried; any other
   * message is removed now. A message with no row is already settled.
   */
  private async repeatPress(member: MemberRecord, messageId: number): Promise<PressResult> {
    const row = await this.store.findDeletion(messageId);
    if (row === null) return 'already_done';
    if (row.thanksUntil !== null) await this.thank(member, row, true);
    else await this.settleLocked(row);
    return 'already_done';
  }

  /** Works off the cleanup ledger, sends the due reminders and purges old members. */
  async sweep(): Promise<SweepCounts> {
    const counts: SweepCounts = { reminders: 0, deleted: 0, tombstoned: 0, failures: 0 };
    const { clock, logger } = this.options;

    for (const row of await this.store.dueDeletions(clock())) {
      try {
        await this.settle(row, counts);
      } catch (error) {
        counts.failures += 1;
        logError(logger, error, 'cleanup_failed');
      }
    }

    for (const due of await this.store.dueMemberReminders(clock())) {
      if (this.isObserver(due.userId)) continue;
      await this.lock.run(String(due.userId), async () => {
        if (!(await this.store.claimMemberReminder(due.userId, due.joinedAt, clock()))) return;
        let sent;
        try {
          sent = await sendHtml(this.api, this.options.groupChatId, this.options.pick(copy.reminder)(copy.mention(due)), {
            reply_parameters: { message_id: due.welcomeMessageId, allow_sending_without_reply: true },
            reply_markup: doneKeyboard(due.userId),
          });
        } catch (error) {
          counts.failures += 1;
          logError(logger, error, 'reminder_failed');
          if (isTransient(error)) await this.store.releaseMemberReminder(due.userId);
          return;
        }
        try {
          await this.store.setMemberReminderMessage(due.userId, sent.message_id);
          counts.reminders += 1;
        } catch (error) {
          counts.failures += 1;
          logError(logger, error, 'reminder_failed');
          await this.takeBack(sent.message_id, due.userId);
          try {
            await this.store.releaseMemberReminder(due.userId);
          } catch (releaseError) {
            logError(logger, releaseError, 'reminder_release_failed');
          }
        }
      });
    }

    await this.store.purgeLeftMembers(new Date(clock().getTime() - MEMBER_RETENTION_MS));

    if (counts.reminders > 0 || counts.deleted > 0 || counts.tombstoned > 0 || counts.failures > 0) {
      logger.info({ event: 'sweep', ...counts }, 'sweep');
    }
    return counts;
  }

  private lockKey(row: DueDeletion): string {
    return row.userId === null ? `message:${row.messageId}` : String(row.userId);
  }

  /** Sweep entry. Reads the row again inside the lock: a press or a leave may have settled it. */
  private settle(row: DueDeletion, counts?: SweepCounts): Promise<void> {
    return this.lock.run(this.lockKey(row), async () => {
      const current = await this.store.findDeletion(row.messageId);
      if (current === null || current.deleteAt.getTime() > this.options.clock().getTime()) return;
      await this.settleLocked(current, counts);
    });
  }

  /** The only code that removes a ledger row. The caller holds the member's lock. */
  private async settleLocked(row: DueDeletion, counts?: SweepCounts): Promise<void> {
    const fate = await this.attempt(row.messageId, row.userId !== null);
    if (counts) {
      if (fate === 'gone') counts.deleted += 1;
      else if (fate === 'tombstone') counts.tombstoned += 1;
      else counts.failures += 1;
    }
    if (fate === 'retry') return;
    if (fate === 'later') {
      await this.store.scheduleDeletion({ ...row, deleteAt: new Date(this.options.clock().getTime() + BLOCKED_RETRY_MS) });
      return;
    }
    if (fate === 'uneditable') this.options.logger.error({ event: 'door_cleanup_abandoned' }, 'door cleanup abandoned');
    await this.store.removeDeletion(row.messageId);
  }

  /** The only Telegram cleanup code: delete, and when Telegram refuses for good, edit to the tombstone (no age limit). */
  private async attempt(messageId: number, owned: boolean): Promise<Fate> {
    const { groupChatId, logger } = this.options;
    try {
      await this.api.deleteMessage(groupChatId, messageId);
      return 'gone';
    } catch (error) {
      if (NOT_FOUND.test(describe(error))) return 'gone';
      logError(logger, error, 'delete_failed');
      if (isTransient(error)) return 'retry';
    }
    try {
      await editHtml(this.api, groupChatId, messageId, copy.tombstone, { reply_markup: noButtons });
      return 'tombstone';
    } catch (error) {
      const text = describe(error);
      if (NOT_MODIFIED.test(text)) return 'tombstone';
      if (NOT_FOUND.test(text)) return 'gone';
      logError(logger, error, 'tombstone_failed');
      if (isTransient(error)) return 'retry';
      return NOT_EDITABLE.test(text) && !owned ? 'uneditable' : 'later';
    }
  }

  /** A message was sent but its row could not be written: remove it, or hand it to the ledger. */
  private async takeBack(messageId: number, userId: number): Promise<void> {
    const fate = await this.attempt(messageId, true);
    if (fate === 'gone' || fate === 'tombstone') return;
    try {
      await this.store.scheduleDeletion({ messageId, userId, thanksUntil: null, deleteAt: this.options.clock() });
    } catch (error) {
      logError(this.options.logger, error, 'door_cleanup_unscheduled');
      try {
        await editHtml(this.api, this.options.groupChatId, messageId, copy.tombstone, { reply_markup: noButtons });
      } catch (editError) {
        logError(this.options.logger, editError, 'door_message_untracked');
      }
    }
  }
}
