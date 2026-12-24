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

/** Stores what a pressed card says and switches it on: when it runs next, or why nothing was saved. `id` is the one a new routine gets, so that the same press makes it once. */
export async function saveRoutine({ store, clock, brief }: RoutineDeps, userId: number, payload: RoutinePayload, id: string): Promise<Date | RoutineNote> {
  const { of, routineId, skill, title, text, days, minuteOfDay, quiet } = payload;
  const now = clock();
  if (of === 'brief') {
    if (brief?.gets(userId) !== true) return 'no_brief';
    await setBriefTimes(store, userId, brief.hour, payload, now);
    await store.routines.setBriefOn(userId, true);
    return (await briefState(store, userId, brief.hour, now)).next!;
  }
  const dueAt = nextRun(days, minuteOfDay, now);
  const routine = (await store.routines.list(userId)).find((each) => (skill === null ? each.id === routineId : each.skill?.id === skill.id));
  if (routine === undefined) {
    if (routineId !== null) return 'routine_gone';
    const plan = { days, minuteOfDay, quiet, on: true, dueAt };
    const made = await store.routines.create(userId, skill === null ? { ...plan, id, title, text: text! } : { ...plan, skillId: skill.id }, 'refuse', now);
    return typeof made === 'string' ? REFUSED[made] : made.dueAt;
  }
  // First, so that one refused as the sixth on is not changed either.
  if (!routine.enabled) {
    const switched = await store.routines.switch(userId, routine.id, dueAt, now);
    if (switched !== 'ok') return REFUSED[switched];
  }
  const words = skill === null && (title !== routine.title || text !== routine.text) ? { title, text: text! } : undefined;
  const changed = await store.routines.change(userId, routine.id, { days, minuteOfDay, dueAt, quiet, ...(words === undefined ? {} : { words }) }, now);
  return changed === 'gone' ? 'routine_gone' : changed.dueAt;
}
