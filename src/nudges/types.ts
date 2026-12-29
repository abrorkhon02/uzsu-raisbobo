import type { IsoDate } from '../clock';

// Reminders of a task that somebody asks Rais to send. "Nudge" in the code, "reminder" on screen.

export type NudgeState = 'waiting' | 'claimed' | 'sent' | 'canceled' | 'dropped';

/** Why a waiting reminder was not sent. */
export type NudgeDropReason = 'closed' | 'moved' | 'right' | 'paused' | 'already' | 'unreachable' | 'late' | 'left';

export interface Nudge {
  id: string;
  /** The card or the press in the app that made it; one take-back covers all of it. */
  batch: string;
  askerId: number;
  userId: number;
  issueId: string;
  identifier: string;
  title: string;
  url: string;
  /** The first name of whoever is reminded. */
  name: string;
  /** The line of the card. */
  line: string;
  /** The Berlin date of `dueAt`. */
  day: IsoDate;
  dueAt: Date;
  createdAt: Date;
  state: NudgeState;
  reason: NudgeDropReason | null;
  cardMessageId: number | null;
}

export type NewNudge = Omit<Nudge, 'state' | 'reason'>;

/** `exists`: this batch holds it already. `same_day`: another reminder of this task for this person that day. `full`: the person's day. */
export type NudgeAdded = 'added' | 'exists' | 'same_day' | 'full';

/** The persistence of asked reminders. Each method is atomic. */
export interface NudgeStore {
  /** Stores a waiting reminder unless its day holds one of this task for the person, or `most` of all tasks. */
  add(nudge: NewNudge, most: number): Promise<NudgeAdded>;
  /** How many reminders the person has on that day, taken-back and unsent ones left out. */
  countDay(userId: number, day: IsoDate): Promise<number>;
  /** The issues of which the person has a reminder that day, taken-back and unsent ones left out. */
  heldIssues(userId: number, day: IsoDate): Promise<Set<string>>;
  /** The waiting reminders whose time has come, oldest first. */
  due(now: Date): Promise<Nudge[]>;
  /** The issues of which a reminder of that day has gone to the person, or is being sent. */
  sentIssues(userId: number, day: IsoDate): Promise<Set<string>>;
  /** Waiting to claimed; false when it is no longer waiting. Only one caller sends. */
  claim(id: string): Promise<boolean>;
  /** Ends a claim, or drops a waiting one; false when it is neither, as after it was taken back. */
  settle(id: string, state: 'waiting' | 'sent' | 'dropped', reason?: NudgeDropReason): Promise<boolean>;
  /** Gives a waiting reminder another day and time; false when that day holds one of this task for the person. */
  move(id: string, day: IsoDate, dueAt: Date): Promise<boolean>;
  /** The asker's waiting reminders, soonest first. */
  listWaiting(askerId: number): Promise<Nudge[]>;
  /** The waiting reminders to this person or asked by them. */
  waitingOf(userId: number): Promise<Nudge[]>;
  /** Waiting to dropped, never a claimed one; false when it is not waiting. */
  end(id: string, reason: NudgeDropReason): Promise<boolean>;
  /** All reminders of one batch of the asker. */
  batch(askerId: number, batch: string): Promise<Nudge[]>;
  /** Takes back the asker's waiting reminders of a batch, or one by its id; returns those taken back. */
  cancel(askerId: number, which: { batch: string } | { id: string }): Promise<Nudge[]>;
  /** For the start of the process: a claimed send has no known end, counts as sent and is never repeated. */
  closeInterrupted(): Promise<number>;
  /** Forgets reminders of days before this one. */
  purge(before: IsoDate): Promise<number>;
}
