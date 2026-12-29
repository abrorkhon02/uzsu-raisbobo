import type { Position, PositionCountry } from './types';

/** For this long a departure can be taken back, and the picture is kept for it. */
export const BACK_FOR_MS = 24 * 60 * 60 * 1000;

/** What ends when somebody leaves, in this order. The first is done where the departure is stored. */
export const LEAVING_STEPS = ['position', 'invites', 'questions', 'reminders', 'picture', 'linear'] as const;
/** What comes back, in this order. Claims, invites and questions stay ended. */
export const BACK_STEPS = ['position', 'reminders', 'picture', 'linear'] as const;
export type LeavingStep = (typeof LEAVING_STEPS)[number];
export type BackStep = (typeof BACK_STEPS)[number];

/** A line owed to the other side of a question the person asked, or was asked. */
export interface QuestionTell {
  questionId: string;
  to: number;
  /** `asker`: `to` asked, and the person owed the answer. `asked`: the person asked, and `to` owed it. */
  as: 'asker' | 'asked';
  /** Set before it is sent, so that it is sent once at most. */
  told: boolean;
  /** Telegram took it. One told and not sent did not arrive, as far as anybody knows, and the card says so. */
  sent?: boolean;
}

/** One of the person's own reminders or routines. */
export interface Switched {
  kind: 'reminder' | 'routine';
  id: string;
}

/** `full`: as many are on as may be. `passed`: its only time is over. `gone`: it is not there any more. */
export interface StayedOff extends Switched {
  why: 'full' | 'passed' | 'gone';
}

/**
 * How a workspace of the country ended up. `sending` is stored before Linear is written, so that a stop in between is
 * told apart from an account somebody else had suspended before (`already`). `by_hand`: nobody may do it through Rais, or
 * it is not proven whose account it is. `none`: no account there. `unsure`: Linear may have done it.
 */
export type LinearOutcome = 'open' | 'sending' | 'suspended' | 'active' | 'already' | 'none' | 'by_hand' | 'failed' | 'unsure';

export interface LinearPlace {
  workspace: string;
  outcome: LinearOutcome;
  accountId?: string;
  /**
   * That the account is suspended by a leaving which has not given it back. `ours`: Linear confirmed it. `maybe`: it was
   * sent, and nobody knows whether that or somebody else suspended it, so the way back leaves it to somebody by hand.
   */
  mark?: 'ours' | 'maybe';
  /** Open tasks the person still has there. */
  tasksLeft?: number;
}

/**
 * What became of the open invites into a workspace of the country. `sending` is stored before the first is cancelled.
 * `closed`: no longer open once Rais had asked to cancel it, so perhaps by that. `none`: there was none. `by_hand`: open
 * still, and nobody may cancel it through Rais, or it is not proven whose it is. `unsure`: Linear may have cancelled it.
 */
export type LinearInviteOutcome = 'open' | 'sending' | 'cancelled' | 'closed' | 'none' | 'by_hand' | 'failed' | 'unsure';

export interface LinearInvitePlace {
  workspace: string;
  outcome: LinearInviteOutcome;
}

/** What is stored of a step. `kept`: the person stays in UzSU elsewhere, so it stays theirs. */
export interface StepRow {
  state: 'open' | 'done' | 'kept';
  /** A link into a group that Telegram did not revoke: the steps after it go on, and "Try again" comes back to it. */
  linkLeft?: boolean;
  /** The ended positions, or on the way back those that stand again. */
  positions?: string[];
  /** The claims and invites that ended. */
  claims?: string[];
  invites?: string[];
  tells?: QuestionTell[];
  switched?: Switched[];
  stayedOff?: StayedOff[];
  places?: LinearPlace[];
  linearInvites?: LinearInvitePlace[];
}

export type DepartureState = 'leaving' | 'left' | 'returning' | 'returned';
/** `refused`: whoever it runs for may not do it any more. `failed`: a step did not come off. */
export type DepartureStop = 'refused' | 'failed';

export interface Departure {
  id: string;
  userId: number;
  country: PositionCountry;
  startedBy: number;
  /** On whose right the steps run now: checked again before each. */
  actor: number;
  state: DepartureState;
  /** Null while it goes on by itself. */
  stopped: DepartureStop | null;
  steps: Partial<Record<LeavingStep, StepRow>>;
  backSteps: Partial<Record<BackStep, StepRow>>;
  createdAt: Date;
  changedAt: Date;
  backBy: number | null;
  backAt: Date | null;
}

/** Which way "Try again" goes on: with the leaving, or with the way back. */
export type Again = 'again' | 'again_back';
export const againOf = ({ state }: Pick<Departure, 'state'>): Again => (state === 'returning' || state === 'returned' ? 'again_back' : 'again');

export type DepartureChange = Partial<Pick<Departure, 'actor' | 'state' | 'stopped' | 'steps' | 'backSteps' | 'backBy' | 'backAt'>>;

export interface DepartureReads {
  find(id: string): Promise<Departure | null>;
  /** The last one of the person in the country, whatever its state. */
  latest(userId: number, country: PositionCountry): Promise<Departure | null>;
}

/** The writes inside the transaction of the positions, which holds the person. */
export interface DepartureWrites extends DepartureReads {
  add(departure: Departure): Promise<void>;
  change(id: string, change: DepartureChange, at: Date): Promise<void>;
  /** Copies the picture of the person into the departure, unless one is there. */
  keepPicture(id: string): Promise<void>;
  /** Moves the kept picture of one departure into another, which keeps its own when it has one. */
  carryPicture(from: string, to: string): Promise<void>;
}

/** The departures. Names and private words are in none of them. */
export interface DepartureStore extends DepartureReads {
  change(id: string, change: DepartureChange, at: Date): Promise<void>;
  /** Those that go on by themselves, the oldest first. */
  underWay(): Promise<Departure[]>;
  /** Those that wait for "Try again", the oldest first. */
  stopped(): Promise<Departure[]>;
  /** The departures of a country since a time, the newest first. */
  since(country: PositionCountry, from: Date): Promise<Departure[]>;
  /**
   * Closes, in one transaction with the step, what the person still asks and still owes: their own open questions, and
   * their part in those of others, which close too when nobody is left to answer. Returns the step with the lines owed.
   */
  closeQuestions(id: string, at: Date): Promise<StepRow>;
  /** Moves the picture out of sight, into the departure. */
  takePicture(id: string, at: Date): Promise<void>;
  /** Puts the kept picture back, unless the person has chosen another since. */
  returnPicture(id: string, at: Date): Promise<void>;
  /** Deletes the kept pictures of departures from before this time, but none that a return under way still needs, nor one that stopped after it; returns how many. */
  dropPictures(before: Date): Promise<number>;
}

/** The positions this departure ended, out of all rows of the person. */
export const endedBy = ({ steps }: Pick<Departure, 'steps'>, rows: readonly Position[]): Position[] => rows.filter(({ id }) => steps.position?.positions?.includes(id) === true);
