import { briefJobKey, briefTimes } from '../brief/schedule';
import { addDays, berlinDate, berlinDayStart } from '../clock';
import type { Store } from '../store/types';
import { nextRun } from './due';

/** Who gets the morning brief by itself, and the hour it comes at unless they set their own time. */
export interface BriefFacts {
  gets: (userId: number) => boolean;
  hour: number;
}

type BriefStore = Pick<Store, 'routines' | 'jobRunStatus'>;

/** When the morning brief of a person comes; `next` is null while it is off. */
export interface BriefState {
  on: boolean;
  days: readonly number[];
  minuteOfDay: number;
  next: Date | null;
}

export async function briefState(store: BriefStore, userId: number, hour: number, now: Date): Promise<BriefState> {
  const today = berlinDate(now);
  const [{ on, plan }, status] = await Promise.all([store.routines.brief(userId), store.jobRunStatus(briefJobKey(today, userId))]);
  const { days, minuteOfDay } = briefTimes(plan, hour);
  // Today's is out or on its way, so a later time today is one for the days after it.
  const from = status === 'finished' || status === 'running' ? new Date(berlinDayStart(addDays(today, 1)).getTime() - 1) : now;
  return { on, days, minuteOfDay, next: on ? nextRun(days, minuteOfDay, from) : null };
}

/** Sets the days and the time of the brief, and switches it on where the change says so. */
export async function setBrief(store: BriefStore, userId: number, hour: number, times: { days: readonly number[]; minuteOfDay: number; on?: true }, now: Date): Promise<BriefState> {
  const { days, minuteOfDay } = briefTimes((await store.routines.brief(userId)).plan, hour);
  // Set anew, a time that has just passed would lose today's brief.
  if (minuteOfDay !== times.minuteOfDay || days.join() !== times.days.join()) await store.routines.setBriefPlan(userId, { days: times.days, minuteOfDay: times.minuteOfDay }, now);
  if (times.on === true) await store.routines.setBriefOn(userId, true);
  return briefState(store, userId, hour, now);
}
