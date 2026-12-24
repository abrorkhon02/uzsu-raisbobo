import type { Clock } from '../clock';
import type { Store } from '../store/types';
import type { RoutineNote, RoutinePayload } from '../tools/actions';
import { briefState, setBrief, type BriefFacts } from './briefRoutine';
import { nextRun } from './due';
import type { Routine } from './types';

export interface RoutineDeps {
  store: Pick<Store, 'routines' | 'skills' | 'jobRunStatus'>;
  clock: Clock;
  /** Absent where no morning brief is built. */
  brief?: BriefFacts;
}

const REFUSED = { gone: 'routine_gone', full: 'routines_full', kept_full: 'routines_kept' } as const satisfies Record<string, RoutineNote>;

type Times = Pick<Routine, 'days' | 'minuteOfDay' | 'quiet'>;
type Setting = Times & { title?: string | null; text?: string | null };

const same = (a: Setting, b: Setting): boolean => a.days.join() === b.days.join() && a.minuteOfDay === b.minuteOfDay && a.quiet === b.quiet && a.title === b.title && a.text === b.text;
const timesOf = ({ days, minuteOfDay, quiet }: Times): Times => ({ days, minuteOfDay, quiet });

/** Whether the routine was changed in the app after the card was made, to something else than what is wanted now: that change stays. */
export const overtaken = (current: Setting, wanted: Setting, before: Setting | undefined): boolean => !same(current, wanted) && (before === undefined || !same(current, before));

/**
 * Stores what a pressed card says and switches it on: when it runs next, or why nothing was saved. `id` is the one a new
 * routine gets, so that the same press makes it once. What was changed in the app after the card was made stays as it is.
 */
export async function saveRoutine({ store, clock, brief }: RoutineDeps, userId: number, payload: RoutinePayload, id: string): Promise<Date | RoutineNote> {
  const times = timesOf(payload);
  const now = clock();
  if (payload.of === 'brief') {
    if (brief?.gets(userId) !== true) return 'no_brief';
    const state = await briefState(store, userId, brief.hour, now);
    if (overtaken({ days: [...state.days], minuteOfDay: state.minuteOfDay, quiet: false }, times, payload.before)) return 'routine_changed';
    return (await setBrief(store, userId, brief.hour, { ...times, on: true }, now)).next!;
  }
  const { routineId, skill } = payload;
  const words = payload.of === 'own' ? { title: payload.title, text: payload.text } : undefined;
  const plan = { ...times, dueAt: nextRun(times.days, times.minuteOfDay, now) };
  const routine = (await store.routines.list(userId)).find((each) => (skill === null ? each.id === (routineId ?? id) : each.skill?.id === skill.id));
  if (routine === undefined) {
    if (routineId !== null) return 'routine_gone';
    const made = await store.routines.create(userId, payload.of === 'own' ? { ...plan, on: true, id, title: payload.title, text: payload.text } : { ...plan, on: true, skillId: payload.skill.id }, 'refuse', now);
    return typeof made === 'string' ? REFUSED[made] : made.dueAt;
  }
  if (overtaken({ ...timesOf(routine), ...(words && { title: routine.title, text: routine.text }) }, { ...times, ...words }, payload.before)) return 'routine_changed';
  const changed = await store.routines.change(userId, routine.id, { ...plan, on: true, ...(words && { words }) }, now);
  return typeof changed === 'string' ? REFUSED[changed] : changed.dueAt;
}
