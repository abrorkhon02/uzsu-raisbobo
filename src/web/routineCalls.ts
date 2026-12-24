import type { AnswerTurnDeps } from '../bot/answerTurn';
import { briefJobKey, briefTimes } from '../brief/schedule';
import { nextReminderDue } from '../chatReminders';
import { addDays, berlinDate, berlinDayStart } from '../clock';
import { briefOf } from '../mentions/skills';
import { clockTime, nextRun, readTimes } from '../skills/due';
import { ROUTINE_TEXT_MAX, ROUTINE_TITLE_MAX, ROUTINES_KEPT_MAX, ROUTINES_MAX, type NewRoutine, type Routine } from '../skills/types';
import type { AnswerRank } from '../store/types';
import { MAX_MEMBER_REMINDERS, MAX_PERSONAL_REMINDERS } from '../tools/definitions';
import type { ChatOutcome } from './chat';
import { fieldList } from './mentionCalls';
import { admitted, isId } from './noteCalls';

export interface RoutineCallDeps {
  /** Counts one change by this person; false over the limit. */
  mayChange: (userId: number) => boolean;
  /** Whether one of these texts holds the access key of a case. */
  holdsKey: (texts: readonly string[]) => Promise<boolean>;
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'assistant' | 'logger' | 'clock' | 'brief' | 'briefRecipients' | 'briefHour'>;
}

const ROUTINE_ACTIONS = ['routines', 'routine_create', 'routine_change', 'routine_delete', 'routine_restore', 'routine_switch', 'reminders', 'reminder_switch', 'reminder_delete'] as const;
export type RoutineAction = (typeof ROUTINE_ACTIONS)[number];
export const isRoutineAction = (action: string): action is RoutineAction => (ROUTINE_ACTIONS as readonly string[]).includes(action);

/** `passed`: a one-time reminder whose time has gone by. It is still there, and cannot be switched on. */
type ReminderSwitched = 'ok' | 'gone' | 'full' | 'passed';

/** The id of the morning brief among the routines. */
const BRIEF = 'brief';

const BAD: ChatOutcome = { kind: 'bad_request' };
const stated = (state: string, more: object = {}): ChatOutcome => ({ kind: 'ok', body: { state, ...more } });

/** A routine as the pages show it. */
const shown = ({ id, title, text, skill, days, minuteOfDay, dueAt, enabled, paused, quiet }: Routine): object => ({
  id,
  kind: skill === null ? 'own' : 'skill',
  title,
  text,
  skill,
  days,
  time: clockTime(minuteOfDay),
  next: enabled ? dueAt.toISOString() : null,
  on: enabled,
  paused,
  quiet,
});

/** Words of the person without the space around them; null when they are empty, longer than `max` or not text. */
function wordsOf(value: unknown, max: number): string | null {
  const words = typeof value === 'string' ? value.trim() : '';
  return words === '' || words.includes('\0') || [...words].length > max ? null : words;
}

/** What a page sends back of a routine it deleted; null for anything else. */
function readDeleted(value: unknown, now: () => Date): NewRoutine | null {
  const { title, text, skill, days, time, on, quiet } = (value ?? {}) as Record<string, unknown>;
  const times = readTimes(days, time);
  if (times === null || typeof on !== 'boolean' || typeof quiet !== 'boolean') return null;
  const plan = { ...times, on, quiet, dueAt: nextRun(times.days, times.minuteOfDay, now()) };
  if (skill !== null && skill !== undefined) {
    const { id } = skill as Record<string, unknown>;
    return isId(id) ? { ...plan, skillId: id } : null;
  }
  const named = wordsOf(title, ROUTINE_TITLE_MAX);
  const asked = wordsOf(text, ROUTINE_TEXT_MAX);
  return named === null || asked === null ? null : { ...plan, title: named, text: asked };
}

/**
 * What comes to a person by itself: the work Rais does at a set time, the morning brief among it, which only leadership
 * has, and the person's private reminders. Everything of somebody else is `gone`.
 */
export function routineCalls({ answer, mayChange, holdsKey }: RoutineCallDeps): Record<RoutineAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { store, clock } = answer;
  const changing = (userId: number, work: (rank: AnswerRank) => Promise<ChatOutcome>): Promise<ChatOutcome> =>
    admitted(answer.access, userId, (rank) => (mayChange(userId) ? work(rank) : Promise.resolve({ kind: 'limited' })));
  /** A change of a routine: nobody below leadership has one. */
  const changingOwn = (userId: number, work: (rank: AnswerRank) => Promise<ChatOutcome>): Promise<ChatOutcome> => changing(userId, (rank) => (rank === 'exec' ? work(rank) : Promise.resolve(stated('gone'))));

  const briefHourOf = (userId: number, rank: AnswerRank): number | undefined => (briefOf(answer, { userId, rank }) === undefined ? undefined : answer.briefHour);

  /** The morning brief as one of the routines. */
  async function shownBrief(userId: number, hour: number): Promise<object> {
    const now = clock();
    const today = berlinDate(now);
    const [{ on, plan }, status] = await Promise.all([store.routines.brief(userId), store.jobRunStatus(briefJobKey(today, userId))]);
    const { days, minuteOfDay } = briefTimes(plan, hour);
    // Today's is out or on its way, so a later time today is one for the days after it.
    const from = status === 'finished' || status === 'running' ? new Date(berlinDayStart(addDays(today, 1)).getTime() - 1) : now;
    return { id: BRIEF, kind: BRIEF, title: null, text: null, skill: null, days, time: clockTime(minuteOfDay), next: on ? nextRun(days, minuteOfDay, from).toISOString() : null, on, paused: false, quiet: false };
  }

  async function changeBrief(userId: number, hour: number | undefined, times: { days: readonly number[]; minuteOfDay: number }): Promise<ChatOutcome> {
    if (hour === undefined) return stated('gone');
    const { days, minuteOfDay } = briefTimes((await store.routines.brief(userId)).plan, hour);
    // Set anew, a time that has just passed would lose today's brief.
    if (minuteOfDay !== times.minuteOfDay || days.join() !== times.days.join()) await store.routines.setBriefPlan(userId, times, clock());
    return stated('ok', { routine: await shownBrief(userId, hour) });
  }

  async function switchReminder(userId: number, rank: AnswerRank, id: string, on: boolean): Promise<ReminderSwitched> {
    const now = clock();
    const reminder = (await store.privateReminders(userId)).find((each) => each.id === id);
    if (reminder === undefined) return 'gone';
    if ((reminder.status === 'active') === on) return 'ok';
    const due = !on ? null : reminder.dueAt > now ? reminder.dueAt : nextReminderDue(reminder.dueAt, reminder.repeat, now);
    if (on && due === null) return 'passed';
    return store.switchPrivateReminder(userId, id, due, rank === 'exec' ? MAX_PERSONAL_REMINDERS : MAX_MEMBER_REMINDERS);
  }

  return {
    routines: (userId) =>
      fieldList(answer, userId, async (rank) => {
        if (rank !== 'exec') return { kind: 'ok', count: 0, body: { routines: [] } };
        const hour = briefHourOf(userId, rank);
        const [brief, own] = await Promise.all([hour === undefined ? [] : shownBrief(userId, hour).then((one) => [one]), store.routines.list(userId)]);
        const routines = [...brief, ...own.map(shown)];
        return { kind: 'ok', count: routines.length, body: { routines } };
      }),

    async routine_create(userId, { text, days, time, quiet = false }) {
      const times = readTimes(days, time);
      const asked = wordsOf(text, ROUTINE_TEXT_MAX);
      if (times === null || asked === null || typeof quiet !== 'boolean') return BAD;
      return changing(userId, async (rank) => {
        if (rank !== 'exec') return { kind: 'refused' };
        // It would join its anonymous case to the person who keeps it.
        if (await holdsKey([asked])) return BAD;
        // Asked before the title is written, which costs a model call; the store decides.
        const kept = await store.routines.list(userId);
        if (kept.length >= ROUTINES_KEPT_MAX) return stated('kept_full');
        if (kept.filter(({ enabled }) => enabled).length >= ROUTINES_MAX) return stated('full');
        const title = await answer.assistant.routineTitle(asked, userId);
        const now = clock();
        const made = await store.routines.create(userId, { title, text: asked, ...times, on: true, quiet, dueAt: nextRun(times.days, times.minuteOfDay, now) }, 'refuse', now);
        return typeof made === 'string' ? stated(made) : stated('ok', { routine: shown(made) });
      });
    },

    /** Days and time of any routine, the brief included; the text only of one with its own, `quiet` of all but the brief. */
    async routine_change(userId, { id, text, days, time, quiet }) {
      const times = readTimes(days, time);
      if (times === null || (quiet !== undefined && typeof quiet !== 'boolean')) return BAD;
      if (id === BRIEF) return text !== undefined || quiet !== undefined ? BAD : changing(userId, (rank) => changeBrief(userId, briefHourOf(userId, rank), times));
      const asked = text === undefined ? undefined : wordsOf(text, ROUTINE_TEXT_MAX);
      if (!isId(id) || asked === null) return BAD;
      return changingOwn(userId, async () => {
        if (asked !== undefined && (await holdsKey([asked]))) return BAD;
        const routine = (await store.routines.list(userId)).find((each) => each.id === id);
        if (routine === undefined) return stated('gone');
        if (asked !== undefined && routine.skill !== null) return BAD;
        const words = asked === undefined || asked === routine.text ? undefined : { title: await answer.assistant.routineTitle(asked, userId), text: asked };
        const now = clock();
        const changed = await store.routines.change(userId, id, { ...times, dueAt: nextRun(times.days, times.minuteOfDay, now), ...(quiet === undefined ? {} : { quiet }), ...(words === undefined ? {} : { words }) }, now);
        return changed === 'gone' ? stated('gone') : stated('ok', { routine: shown(changed) });
      });
    },

    async routine_delete(userId, { id }) {
      if (!isId(id)) return BAD;
      return changingOwn(userId, async () => {
        const deleted = await store.routines.delete(userId, id);
        return deleted === null ? stated('gone') : stated('ok', { routine: shown(deleted) });
      });
    },

    /** The undo of a deletion: the routine comes back as it was, switched off when others took its place among those on. */
    async routine_restore(userId, { routine }) {
      const back = readDeleted(routine, clock);
      const id = (routine as Record<string, unknown> | null | undefined)?.id;
      if (back === null || !isId(id)) return BAD;
      return changingOwn(userId, async () => {
        if ('text' in back && (await holdsKey([back.title, back.text]))) return BAD;
        const made = await store.routines.create(userId, 'text' in back ? { ...back, id } : back, 'off', clock());
        return typeof made === 'string' ? stated(made) : stated('ok', { routine: shown(made) });
      });
    },

    async routine_switch(userId, { id, on }) {
      if (typeof on !== 'boolean' || (id !== BRIEF && !isId(id))) return BAD;
      return changingOwn(userId, async (rank) => {
        if (id === BRIEF) {
          if (briefHourOf(userId, rank) === undefined) return stated('gone');
          await store.routines.setBriefOn(userId, on);
          return stated('ok');
        }
        const routine = (await store.routines.list(userId)).find((each) => each.id === id);
        if (routine === undefined) return stated('gone');
        // Setting it anew would end a run under way.
        if (routine.enabled === on) return stated('ok');
        const now = clock();
        return stated(await store.routines.switch(userId, routine.id, on ? nextRun(routine.days, routine.minuteOfDay, now) : null, now));
      });
    },

    reminders: (userId) =>
      fieldList(answer, userId, async () => {
        const now = clock();
        const coming = (await store.privateReminders(userId)).filter(({ status, repeat, dueAt }) => status === 'active' || repeat !== 'none' || dueAt > now);
        return {
          kind: 'ok',
          count: coming.length,
          body: { reminders: coming.map(({ id, text, repeat, dueAt, status }) => ({ id, text, repeat, at: dueAt.toISOString(), next: status === 'active' ? dueAt.toISOString() : null, on: status === 'active' })) },
        };
      }),

    async reminder_switch(userId, { id, on }) {
      if (typeof on !== 'boolean' || !isId(id)) return BAD;
      return changing(userId, async (rank) => stated(await switchReminder(userId, rank, id, on)));
    },

    async reminder_delete(userId, { id }) {
      if (!isId(id)) return BAD;
      return changing(userId, async () => stated((await store.cancelPrivateReminder(userId, id)) ? 'ok' : 'gone'));
    },
  };
}
