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
  /** Deletes the skill and its schedule, and says when it ran; null when the person has no such skill. */
  delete(userId: number, id: string): Promise<{ schedule: SchedulePlan | null } | null>;
}

/** The skills of one person that may run by themselves at once. */
export const SCHEDULES_MAX = 3;

/** When a skill runs by itself. A skill has one schedule at most, and it goes with its skill. */
export interface SkillSchedule {
  skillId: string;
  userId: number;
  name: string;
  /** ISO weekdays, 1 Monday to 7 Sunday, in order; at least one. */
  days: readonly number[];
  /** Minutes after midnight on the Berlin wall clock. */
  minuteOfDay: number;
  dueAt: Date;
  enabled: boolean;
  /** Switched off after `SCHEDULE_MAX_FAILURES` dates in a row without an answer, and not by the person. */
  paused: boolean;
  /** Dates in a row that brought no answer. */
  failures: number;
  claimedAt: Date | null;
  /** Claims taken for the current date. */
  attempts: number;
}

/** When a skill runs, apart from any date: what a deletion gives back, and what brings the schedule back. */
export interface SchedulePlan {
  days: readonly number[];
  minuteOfDay: number;
  on: boolean;
}

export interface ScheduleWords {
  name: string;
  days: readonly number[];
  minuteOfDay: number;
  dueAt: Date;
  /** Saves the skill first, for a name nobody has yet. */
  text?: string;
}

/** `unknown`: no such skill, and no text. `exists`: the name has a skill already, so the text would change it. */
export type ScheduleSet = { state: 'set'; schedule: SkillSchedule; saved: boolean } | { state: 'unknown' | 'exists' | 'skills_full' | 'full' };

/** What a finished claim leaves behind. */
export interface ScheduleOutcome {
  dueAt: Date;
  failures: number;
  /** Absent leaves the schedule on. */
  off?: 'failed' | 'silent';
}

/** The schedules of the skills, and each person's switch of the morning brief. */
export interface ScheduleStore {
  /** The person's schedules, on and off, by name. */
  list(userId: number): Promise<SkillSchedule[]>;
  /** Sets or changes the schedule of the person's own skill and switches it on: all of it or nothing. */
  set(userId: number, words: ScheduleWords, now: Date): Promise<ScheduleSet>;
  /** Saves a new skill together with its schedule, all of it or nothing. The schedule is off when `SCHEDULES_MAX` others are on. */
  create(userId: number, words: SkillWords, plan: SchedulePlan & { dueAt: Date }, now: Date): Promise<{ skill: OwnSkill; schedule: SchedulePlan } | 'taken' | 'full'>;
  /** Switches the person's own schedule on, with its next date, or off with null. */
  switch(userId: number, skillId: string, dueAt: Date | null, now: Date): Promise<'ok' | 'gone' | 'full'>;
  /** Atomically claims up to `limit` schedules due at `now`, soonest first; a claim younger than `SCHEDULE_CLAIM_LEASE_MS` keeps every other tick away. */
  claimDue(now: Date, limit: number): Promise<SkillSchedule[]>;
  /**
   * The three below act only while the schedule is on and holds the claim taken at `claimedAt`: a change by the person, a
   * switch-off, a deleted skill and a newer claim end it.
   */
  release(skillId: string, claimedAt: Date): Promise<void>;
  /** Moves the date on right before the answer goes out, so that nothing after it can bring the date back; false when the claim ended. */
  advance(skillId: string, claimedAt: Date, dueAt: Date): Promise<boolean>;
  settle(skillId: string, claimedAt: Date, outcome: ScheduleOutcome): Promise<boolean>;
  /** Whether the morning brief comes to this person by itself; true until they switch it off. */
  briefOn(userId: number): Promise<boolean>;
  setBrief(userId: number, on: boolean): Promise<void>;
}

/** How long a claim holds before another tick may take the schedule again (a crashed tick). */
export const SCHEDULE_CLAIM_LEASE_MS = 10 * 60 * 1000;
