import type {
  BoardRecord,
  HonkRecord,
  IsoDate,
  IssueSnapshot,
  MuteReason,
  MuteRecord,
  NewReminder,
  NewSharedTask,
  PersonRecord,
  ReminderRecord,
  SharedReminderPost,
  SharedTaskRecord,
  SharedValues,
  SnoozeRecord,
} from './types';

/**
 * The persistence of the Goose takeover. It is part of the bot's Store:
 * PrismaStore in production and the in-memory store in tests implement it.
 * Each method is atomic.
 */
export interface ReminderStore {
  /** The stored state of the person with this Linear email, created empty when there is none. */
  ensurePerson(email: string): Promise<PersonRecord>;
  findPersonByEmail(email: string): Promise<PersonRecord | null>;
  listPeople(): Promise<PersonRecord[]>;
  /** Pauses a person's reminders and new-task messages until an instant. */
  setPause(personId: string, until: Date): Promise<void>;
  /**
   * Ends a pause. With `expected`, only when the stored instant is still that
   * one. Returns whether a pause was ended, so that only one caller announces it.
   */
  clearPause(personId: string, expected?: Date): Promise<boolean>;
  /**
   * The person whose post, reminder or announcement is the message in a group
   * chat, or null when the bot posted no such message.
   */
  findMessageOwner(chatId: number, messageId: number): Promise<PersonRecord | null>;

  /**
   * Takes the (personId, issueId, kind, dueDate) slot for a reminder about to be sent.
   * Returns the claim, or null when the slot is already taken: the reminder
   * was sent, or another run is sending it.
   */
  claimReminder(data: NewReminder): Promise<ReminderRecord | null>;
  markReminderSent(id: string, messageId: number, sentAt: Date): Promise<void>;
  /** Frees the slot of a claim whose message was not delivered, so a later run can try again. */
  releaseReminder(id: string): Promise<void>;
  /** The reminders delivered to a person in one message, by id. */
  listMessageReminders(personId: string, chatId: number, messageId: number): Promise<ReminderRecord[]>;
  /** The newest delivered reminder to a person about an issue, or null. */
  findLatestReminder(personId: string, issueId: string): Promise<ReminderRecord | null>;

  /** Whether a reminder about this issue went to this person on this Berlin day, of any kind; one whose delivery is not known counts. */
  remindedOn(personId: string, issueId: string, day: IsoDate): Promise<boolean>;

  /** Records a message just posted in a topic; it starts live. */
  recordHonk(honk: Omit<HonkRecord, 'state' | 'removeAfter'>): Promise<void>;
  /** The live honks about one task for one person. */
  listLiveHonks(personId: string, issueId: string): Promise<HonkRecord[]>;
  /** Every live honk. */
  listAllLiveHonks(): Promise<HonkRecord[]>;
  /** Handled honks whose removal time has come. */
  listHandledHonksDue(now: Date): Promise<HonkRecord[]>;
  /** Live to handled, removed at `removeAfter`. False when the honk is not live (or unknown). */
  markHonkHandled(chatId: number, messageId: number, removeAfter: Date): Promise<boolean>;
  /** To gone, from any other state. False when it was gone already (or unknown): only one caller removes it. */
  markHonkGone(chatId: number, messageId: number): Promise<boolean>;
  /** Forgets gone honks posted before an instant. */
  purgeGoneHonks(before: Date): Promise<void>;
  /** Stores a task for several people; a row that is there already stays as it is. */
  addSharedTask(task: NewSharedTask): Promise<void>;
  /** Notes what the parts have been given of the main task. */
  setSharedPassed(issueId: string, passed: SharedValues): Promise<void>;
  getSharedTask(issueId: string): Promise<SharedTaskRecord | null>;
  /** The rows of those of these issues that are main tasks of a task for several people. */
  findSharedTasks(issueIds: readonly string[]): Promise<SharedTaskRecord[]>;
  /** Makes a reminder the post of the task; `replaced` is the message to remove. */
  setSharedReminder(issueId: string, post: SharedReminderPost, replaced: { chatId: number; messageId: number } | null): Promise<void>;
  /** Forgets the replaced post once it is off the chat, or cannot be taken off it. */
  clearSharedReplaced(issueId: string): Promise<void>;
  /** The tasks whose asker has not been told of their end yet, oldest first. */
  listOpenSharedTasks(): Promise<SharedTaskRecord[]>;
  /** Takes the one post of a task before it is sent; false when it was taken already. */
  claimSharedPost(issueId: string, chatId: number): Promise<boolean>;
  /** Gives the post back after it was certainly not delivered. */
  releaseSharedPost(issueId: string): Promise<void>;
  setSharedPostMessage(issueId: string, messageId: number): Promise<void>;
  /** Notes when the main task was first seen closed; a later call changes nothing. */
  closeSharedTask(issueId: string, at: Date): Promise<void>;
  /** Takes the one line to the asker before it is sent; false when it was taken already. */
  claimSharedTold(issueId: string, at: Date): Promise<boolean>;
  releaseSharedTold(issueId: string): Promise<void>;
  /** Forgets the tasks whose main task was closed before this and that are over; returns how many. */
  purgeSharedTasks(closedBefore: Date): Promise<number>;

  /** Schedules a one-off reminder for a Berlin date; a second one for the same issue replaces the first. */
  scheduleSnooze(personId: string, issueId: string, sendOn: IsoDate): Promise<void>;
  /** The person's snoozes scheduled for `upTo` or earlier. */
  listSnoozes(personId: string, upTo: IsoDate): Promise<SnoozeRecord[]>;
  deleteSnooze(personId: string, issueId: string): Promise<void>;

  mutedIssueIds(personId: string): Promise<Set<string>>;
  listMutes(personId: string): Promise<MuteRecord[]>;
  /**
   * Idempotent: a second mute of the same issue for the same person changes
   * nothing, except that a repeated DONE mute takes the new due date.
   * `dueDate` is the task's due date at the press (null when it has none).
   */
  muteIssue(personId: string, issueId: string, reason: MuteReason, dueDate?: IsoDate | null): Promise<void>;
  unmuteIssue(personId: string, issueId: string): Promise<void>;

  /**
   * What a message about an issue was built from: the newest delivered
   * reminder, else the announcement of the issue as a new task, else the
   * newest post in a group, which knows no team name. Null when none exists.
   */
  findSnapshot(personId: string, issueId: string): Promise<IssueSnapshot | null>;

  /** Records issues as seen without announcing them, and marks the person as seeded. */
  seedSeen(personId: string, issueIds: readonly string[], at: Date): Promise<void>;
  seenIssueIds(personId: string): Promise<Set<string>>;
  /** Records where an announcement was posted. */
  recordAnnouncement(personId: string, issueId: string, chatId: number, messageId: number): Promise<void>;
  /** Records an issue as seen silently (no snapshot). Idempotent. */
  markSeen(personId: string, issueId: string): Promise<void>;
  /**
   * Takes the (person, issue) slot for an announcement about to be sent.
   * Returns false when the issue was already seen or is being announced.
   */
  claimSeen(personId: string, snapshot: IssueSnapshot): Promise<boolean>;
  /** Frees the slot of an announcement that was not delivered, so a later poll can try again. */
  releaseSeen(personId: string, issueId: string): Promise<void>;
  /** Forgets seen issues that are no longer assigned to the person, so a later reassignment is new again. */
  pruneSeen(personId: string, keepIssueIds: readonly string[]): Promise<void>;

  getBoard(departmentKey: string): Promise<BoardRecord | null>;
  saveBoard(record: BoardRecord, at: Date): Promise<void>;
}
