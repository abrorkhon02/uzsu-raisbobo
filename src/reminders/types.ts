import type { IsoDate } from '../clock';

export type { IsoDate };

/** BEFORE, DUE and OVERDUE follow the due date; SNOOZE is the one-off reminder the Tomorrow button schedules. */
export const REMINDER_KINDS = ['BEFORE', 'DUE', 'OVERDUE', 'SNOOZE'] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

export type MuteReason = 'STOPPED' | 'DONE';

/** What of a main task its parts carry too. */
export interface SharedValues {
  title: string;
  dueDate: IsoDate | null;
  labelIds: string[];
}

/** A task for several people as a press stores it. */
export type NewSharedTask = Pick<SharedTaskRecord, 'issueId' | 'askerId' | 'identifier' | 'title' | 'url' | 'passed' | 'createdAt'>;

/** One task for several people, by its main issue. */
export interface SharedTaskRecord {
  issueId: string;
  /** The Telegram id of whoever asked for it. */
  askerId: number;
  identifier: string;
  title: string;
  url: string;
  /** What the parts were last given of the main task. */
  passed: SharedValues;
  /** The chat of its post, set before the post is sent; null while there is none. */
  chatId: number | null;
  /** Null when there is no post, or whether it arrived is not known. */
  messageId: number | null;
  /** What the post is when it is a reminder; all three null for the new-task post. */
  postKind: ReminderKind | null;
  postDay: IsoDate | null;
  postDue: IsoDate | null;
  /** The post a reminder replaced, until it is removed. */
  oldChatId: number | null;
  oldMessageId: number | null;
  createdAt: Date;
  closedAt: Date | null;
  askerToldAt: Date | null;
}

/** A reminder post of a task for several people. */
export interface SharedReminderPost {
  chatId: number;
  /** Null when whether it arrived is not known. */
  messageId: number | null;
  kind: ReminderKind;
  day: IsoDate;
  dueDate: IsoDate;
}

export interface MuteRecord {
  issueId: string;
  reason: MuteReason;
  /** For a DONE mute the due date at the press; null when the task had none. */
  dueDate: IsoDate | null;
}

/**
 * The stored state of one person of config/people.json, keyed by the
 * lower-case Linear email. The Telegram id and the name live in the people
 * file, never here.
 */
export interface PersonRecord {
  id: string;
  /** Lower-case Linear email. */
  email: string;
  /** When the person's existing issues were recorded as seen, silently; null before the first poll. */
  seededAt: Date | null;
  /** Reminders and new-task messages are off until this instant; null when not paused. */
  pausedUntil: Date | null;
}

export type HonkKind = ReminderKind | 'NEW_TASK';
export type HonkState = 'live' | 'handled' | 'gone';

/** A message in a department topic about one task for one person. */
export interface HonkRecord {
  chatId: number;
  messageId: number;
  personId: string;
  issueId: string;
  kind: HonkKind;
  identifier: string;
  title: string;
  url: string;
  postedAt: Date;
  state: HonkState;
  /** For a handled honk: when it is removed. */
  removeAfter: Date | null;
}

/** A one-off reminder scheduled by the Tomorrow button. */
export interface SnoozeRecord {
  personId: string;
  issueId: string;
  /** The Berlin date on which it is sent, at the reminder hour. */
  sendOn: IsoDate;
}

/** What the reminder message was built from; kept so a button press can rebuild the text without Linear. */
export interface IssueSnapshot {
  issueId: string;
  identifier: string;
  title: string;
  url: string;
  teamName: string;
}

export interface NewReminder extends IssueSnapshot {
  id: string;
  kind: ReminderKind;
  dueDate: IsoDate;
  personId: string;
  /** The group chat the reminder is posted in. */
  chatId: number;
}

export interface ReminderRecord extends Omit<NewReminder, 'chatId'> {
  chatId: number | null;
  claimedAt: Date;
  /** Null while the message is being sent. */
  sentAt: Date | null;
  messageId: number | null;
}

export interface BoardRecord {
  departmentKey: string;
  chatId: number;
  topicId: number;
  messageId: number;
  /** Hash of the board text without its footer; an edit is sent only when it changes. */
  contentHash: string;
  /** Whether pinning succeeded; polls retry while it is false. */
  pinned: boolean;
}
