/** The skills one person may keep. */
export const SKILLS_MAX = 20;
export const SKILL_TEXT_MAX = 1000;

/** A skill a person wrote: sending /name asks Rais `text`. */
export interface OwnSkill {
  id: string;
  name: string;
  text: string;
}

export interface SkillWords {
  name: string;
  text: string;
}

/** The skills people wrote. Every call reaches those of the one person it names, and an id of somebody else's is `gone`. */
export interface SkillStore {
  /** By name. */
  list(userId: number): Promise<OwnSkill[]>;
  byName(userId: number, name: string): Promise<OwnSkill | null>;
  /** `taken`: another skill of the person has the name. `full`: the person keeps `SKILLS_MAX` already. */
  create(userId: number, words: SkillWords, now: Date): Promise<OwnSkill | 'taken' | 'full'>;
  update(userId: number, id: string, words: SkillWords, now: Date): Promise<OwnSkill | 'taken' | 'gone'>;
  /** Deletes the skill and its routine, and says when it ran; null when the person has no such skill. */
  delete(userId: number, id: string): Promise<{ schedule: SchedulePlan | null } | null>;
}

/** The routines of one person that may be on at once. */
export const ROUTINES_MAX = 5;
/** The routines one person may keep, on and off. */
export const ROUTINES_KEPT_MAX = 20;
export const ROUTINE_TITLE_MAX = 60;
export const ROUTINE_TEXT_MAX = 1000;

/** What a routine asks: the person's own text under its title, or one of their skills, which it goes with. A skill has one routine at most. */
export type RoutineAsks = { title: string; text: string; skill: null } | { title: null; text: null; skill: { id: string; name: string } };

/** Work Rais does at a set time and answers in the person's private chat. */
export type Routine = RoutineAsks & {
  id: string;
  userId: number;
  /** ISO weekdays, 1 Monday to 7 Sunday, in order; at least one. */
  days: readonly number[];
  /** Minutes after midnight on the Berlin wall clock. */
  minuteOfDay: number;
  dueAt: Date;
  enabled: boolean;
  /** Only when it matters: a run that finds nothing to know or do says nothing. */
  quiet: boolean;
  /** Switched off after `SCHEDULE_MAX_FAILURES` dates in a row without an answer, and not by the person. */
  paused: boolean;
  /** Dates in a row that brought no answer. */
  failures: number;
  claimedAt: Date | null;
  /** Claims taken for the current date. */
  attempts: number;
};

/** When a routine runs, apart from any date: what a deletion gives back, and what brings it back. */
export interface SchedulePlan {
  days: readonly number[];
  minuteOfDay: number;
  on: boolean;
  quiet: boolean;
}

export interface ScheduleWords {
  name: string;
  days: readonly number[];
  minuteOfDay: number;
  dueAt: Date;
  /** Saves the skill first, for a name nobody has yet. */
  text?: string;
}

/** `unknown`: no such skill, and no text. `exists`: the name has a skill already, so the text would change it. `full`: `ROUTINES_MAX` others are on. `kept_full`: `ROUTINES_KEPT_MAX` are kept. */
export type ScheduleSet = { state: 'set'; routine: Routine; saved: boolean } | { state: 'unknown' | 'exists' | 'skills_full' | 'full' | 'kept_full' };

/** `id` brings a deleted routine back under the id it had. */
export type NewRoutine = SchedulePlan & { dueAt: Date } & ({ id?: string; title: string; text: string } | { skillId: string });

/** A change by the person. Title and text are for a routine with its own text. */
export interface RoutineChange {
  days: readonly number[];
  minuteOfDay: number;
  dueAt: Date;
  quiet?: boolean;
  words?: { title: string; text: string };
}

/** What a finished claim leaves behind. */
export interface ScheduleOutcome {
  dueAt: Date;
  failures: number;
  /** Absent leaves the routine on. */
  off?: 'failed' | 'silent';
}

/** The person's own days and time of the morning brief, and when they set them. */
export interface BriefPlan {
  days: readonly number[];
  minuteOfDay: number;
  setAt: Date;
}

/** The routines, and what each person set of the morning brief. Every call reaches those of the one person it names, and an id of somebody else's is `gone`. */
export interface RoutineStore {
  /** The person's routines, on and off, by the name of the skill or the title. */
  list(userId: number): Promise<Routine[]>;
  /** Sets or changes when the person's own skill runs and switches it on: all of it or nothing. */
  setSkill(userId: number, words: ScheduleWords, now: Date): Promise<ScheduleSet>;
  /** Saves a new skill together with its routine, all of it or nothing. The routine is off when `ROUTINES_MAX` others are on, and null when `ROUTINES_KEPT_MAX` are kept. */
  createWithSkill(userId: number, words: SkillWords, plan: SchedulePlan & { dueAt: Date }, now: Date): Promise<{ skill: OwnSkill; schedule: SchedulePlan | null } | 'taken' | 'full'>;
  /**
   * Saves a new routine. With `ROUTINES_MAX` others on, one to be on is refused as `full` or saved switched off. `gone`: no
   * such skill, or the id is somebody else's. A skill that has a routine already, and an id the person's own one has, keep
   * it as it is, and that one comes back.
   */
  create(userId: number, routine: NewRoutine, whenFull: 'refuse' | 'off', now: Date): Promise<Routine | 'full' | 'kept_full' | 'gone'>;
  /** Changes a routine and leaves it on or off; a run under way ends without an answer. Words for the routine of a skill are `gone`. */
  change(userId: number, id: string, change: RoutineChange, now: Date): Promise<Routine | 'gone'>;
  /** Deletes the routine, never its skill, and gives back what it was. */
  delete(userId: number, id: string): Promise<Routine | null>;
  /** Switches the person's own routine on, with its next date, or off with null. */
  switch(userId: number, id: string, dueAt: Date | null, now: Date): Promise<'ok' | 'gone' | 'full'>;
  /** Atomically claims up to `limit` routines due at `now`, soonest first; a claim younger than `ROUTINE_CLAIM_LEASE_MS` keeps every other tick away. */
  claimDue(now: Date, limit: number): Promise<Routine[]>;
  /**
   * The two below act only while the routine is on and holds the claim taken at `claimedAt`: a change by the person, a
   * switch-off, a deletion and a newer claim end it.
   */
  /** Moves the date on right before the answer goes out, so that nothing after it can bring the date back; false when the claim ended. */
  advance(id: string, claimedAt: Date, dueAt: Date): Promise<boolean>;
  settle(id: string, claimedAt: Date, outcome: ScheduleOutcome): Promise<boolean>;
  /** Whether the morning brief comes to this person by itself, true until they switch it off, and their own days and time; null is every day at BRIEF_HOUR. */
  brief(userId: number): Promise<{ on: boolean; plan: BriefPlan | null }>;
  setBriefOn(userId: number, on: boolean): Promise<void>;
  setBriefPlan(userId: number, plan: { days: readonly number[]; minuteOfDay: number }, now: Date): Promise<void>;
}

/** How long a claim holds before another tick may take the routine again: what spaces the attempts of a failed run, and what a crashed tick leaves. */
export const ROUTINE_CLAIM_LEASE_MS = 10 * 60 * 1000;
