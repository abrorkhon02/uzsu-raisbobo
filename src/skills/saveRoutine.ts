import type { Clock } from '../clock';
import type { Store } from '../store/types';
import type { RoutineNote, RoutinePayload } from '../tools/actions';
import { briefState, setBriefTimes, type BriefFacts } from './briefRoutine';
import { nextRun } from './due';

export interface RoutineDeps {
  store: Pick<Store, 'routines' | 'skills' | 'jobRunStatus'>;
  clock: Clock;
  /** Absent where no morning brief is built. */
  brief?: BriefFacts;
}

const REFUSED = { gone: 'routine_gone', full: 'routines_full', kept_full: 'routines_kept' } as const satisfies Record<string, RoutineNote>;

type Setting = Pick<RoutinePayload, 'days' | 'minuteOfDay' | 'quiet'> & { title?: string | null; text?: string | null };

const same = (a: Setting, b: Setting, words: boolean): boolean =>
  a.days.join() === b.days.join() && a.minuteOfDay === b.minuteOfDay && a.quiet === b.quiet && (!words || (a.title === b.title && a.text === b.text));

/**
 * Stores what a pressed card says and switches it on: when it runs next, or why nothing was saved. `id` is the one a new
 * routine gets, so that the same press makes it once. What was changed in the app after the card was made stays as it is.
 */
export async function saveRoutine({ store, clock, brief }: RoutineDeps, userId: number, payload: RoutinePayload, id: string): Promise<Date | RoutineNote> {
  const { of, routineId, skill, title, text, days, minuteOfDay, quiet, before } = payload;
  const now = clock();
  const overtaken = (current: Setting, words: boolean): boolean => !same(current, payload, words) && (before === undefined || !same(current, before, words));
  if (of === 'brief') {
    if (brief?.gets(userId) !== true) return 'no_brief';
    const state = await briefState(store, userId, brief.hour, now);
    if (overtaken({ days: [...state.days], minuteOfDay: state.minuteOfDay, quiet: false }, false)) return 'routine_changed';
    await setBriefTimes(store, userId, brief.hour, payload, now);
    await store.routines.setBriefOn(userId, true);
    return (await briefState(store, userId, brief.hour, now)).next!;
  }
  const dueAt = nextRun(days, minuteOfDay, now);
  const routine = (await store.routines.list(userId)).find((each) => (skill === null ? each.id === (routineId ?? id) : each.skill?.id === skill.id));
  if (routine === undefined) {
    if (routineId !== null) return 'routine_gone';
    const plan = { days, minuteOfDay, quiet, on: true, dueAt };
    const made = await store.routines.create(userId, skill === null ? { ...plan, id, title, text: text! } : { ...plan, skillId: skill.id }, 'refuse', now);
    return typeof made === 'string' ? REFUSED[made] : made.dueAt;
  }
  const words = skill === null;
  const current = { ...routine, days: [...routine.days] };
  if (overtaken(current, words)) return 'routine_changed';
  // Set anew, a run under way would end without its answer.
  if (routine.enabled && same(current, payload, words)) return routine.dueAt;
  const changed = await store.routines.change(userId, routine.id, { days, minuteOfDay, dueAt, quiet, on: true, ...(words ? { words: { title, text: text! } } : {}) }, now);
  return typeof changed === 'string' ? REFUSED[changed] : changed.dueAt;
}
