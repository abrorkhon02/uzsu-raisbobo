import type { AnswerTurnDeps } from '../bot/answerTurn';
import { nextReminderDue } from '../chatReminders';
import { logError } from '../logger';
import type { Reader } from '../mentions/mentions';
import { briefOf } from '../mentions/skills';
import type { SavedRoutine } from '../services/actions';
import { briefState, setBrief, type BriefState } from '../skills/briefRoutine';
import { clockTime, nextRun, readTimes } from '../skills/due';
import { overtaken } from '../skills/saveRoutine';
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
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'assistant' | 'logger' | 'clock' | 'brief' | 'briefRecipients' | 'briefHour' | 'routineCard' | 'endSavedCard'>;
}

export const ROUTINE_ACTIONS = ['routines', 'routine_create', 'routine_change', 'routine_delete', 'routine_restore', 'routine_switch', 'reminders', 'reminder_switch', 'reminder_delete'] as const;
export type RoutineAction = (typeof ROUTINE_ACTIONS)[number];
export const isRoutineAction = (action: string): action is RoutineAction => (ROUTINE_ACTIONS as readonly string[]).includes(action);

/** `passed`: a one-time reminder whose time has gone by. It is still there, and cannot be switched on. */
type ReminderSwitched = 'ok' | 'gone' | 'full' | 'passed';

/** The id of the morning brief among the routines. */
const BRIEF = 'brief';

const BAD: ChatOutcome = { kind: 'bad_request' };
const stated = (state: string, more: object = {}): ChatOutcome => ({ kind: 'ok', body: { state, ...more } });

/** The hour the morning brief of this person comes at unless they set their own; undefined for who gets none. */
export const briefHourOf = (answer: Pick<AnswerTurnDeps, 'brief' | 'briefRecipients' | 'briefHour'>, reader: Reader): number | undefined => (briefOf(answer, reader) === undefined ? undefined : answer.briefHour);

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

/** The morning brief as one of the routines. */
const shownBrief = ({ on, days, minuteOfDay, next }: BriefState): object => ({ id: BRIEF, kind: BRIEF, title: null, text: null, skill: null, days, time: clockTime(minuteOfDay), next: next?.toISOString() ?? null, on, paused: false, quiet: false });

const absentOrId = (value: unknown): value is string | undefined => value === undefined || isId(value);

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

  /** The form of a card stored `saved`: its card ends as saved. What is stored stays so, whatever becomes of the card. */
  async function endCard(userId: number, card: string | undefined, saved: SavedRoutine): Promise<void> {
    if (card === undefined) return;
    try {
      await answer.endSavedCard(userId, card, saved);
    } catch (error) {
      logError(answer.logger, error, 'card_end_failed');
    }
  }

  async function changeBrief(userId: number, hour: number | undefined, times: { days: readonly number[]; minuteOfDay: number; on?: true }, card: string | undefined): Promise<ChatOutcome> {
    if (hour === undefined) return stated('gone');
    const asked = card === undefined ? null : await answer.routineCard(userId, card);
    if (asked?.before !== undefined) {
      const current = await briefState(store, userId, hour, clock());
      if (overtaken({ days: [...current.days], minuteOfDay: current.minuteOfDay, quiet: false }, { days: [...times.days], minuteOfDay: times.minuteOfDay, quiet: false }, asked.before)) return stated('changed');
    }
    const brief = await setBrief(store, userId, hour, times, clock());
    if (brief.next !== null) await endCard(userId, card, { id: BRIEF, title: null, text: null, days: brief.days, minuteOfDay: brief.minuteOfDay, quiet: false, dueAt: brief.next });
    return stated('ok', { routine: shownBrief(brief) });
  }

  /** Brings a routine the person has to what a form says, `text` for one with their own words; one that is like that already stays untouched. */
  async function bring(userId: number, routine: Routine, { text, card, ...plan }: { days: readonly number[]; minuteOfDay: number; quiet?: boolean; on?: true; text?: string | undefined; card: string | undefined }): Promise<ChatOutcome> {
    const waiting = card === undefined ? null : await answer.routineCard(userId, card);
    const asked = waiting !== null && (routine.skill === null ? waiting.routineId === routine.id : waiting.skill?.id === routine.skill.id) ? waiting : null;
    if (asked?.before !== undefined) {
      const said = ({ days, minuteOfDay, quiet }: Pick<Routine, 'days' | 'minuteOfDay' | 'quiet'>, own: string | null) => ({ days, minuteOfDay, quiet, ...(routine.skill === null ? { title: routine.title, text: own } : {}) });
      if (overtaken(said(routine, routine.text), said({ ...plan, days: [...plan.days], quiet: plan.quiet ?? routine.quiet }, text ?? routine.text), asked.before)) return stated('changed');
    }
    const title = text === undefined ? routine.title : asked?.text === text && asked.of === 'own' ? asked.title : text === routine.text ? routine.title : await answer.assistant.routineTitle(text, userId);
    const words = text === undefined || title === null || (text === routine.text && title === routine.title) ? {} : { words: { title, text } };
    const now = clock();
    const changed = await store.routines.change(userId, routine.id, { ...plan, ...words, dueAt: nextRun(plan.days, plan.minuteOfDay, now) }, now);
    if (typeof changed === 'string') return stated(changed);
    await endCard(userId, card, changed);
    return stated('ok', { routine: shown(changed) });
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
        if (rank !== 'exec') return { kind: 'ok', count: 0, body: { routines: [], mayPlan: false } };
        const hour = briefHourOf(answer, { userId, rank });
        const [brief, own] = await Promise.all([hour === undefined ? [] : briefState(store, userId, hour, clock()).then((brief) => [shownBrief(brief)]), store.routines.list(userId)]);
        const routines = [...brief, ...own.map(shown)];
        return { kind: 'ok', count: routines.length, body: { routines, mayPlan: true } };
      }),

    /**
     * A routine with the person's own text, or one for a skill of theirs. One that is there already, of this skill or saved
     * under this `id` by an earlier call, is brought to what this one says, so that a form makes one however often it is sent.
     */
    async routine_create(userId, { id, card, text, skill, days, time, quiet = false }) {
      const times = readTimes(days, time);
      const asked = skill === undefined ? wordsOf(text, ROUTINE_TEXT_MAX) : isId(skill) && text === undefined ? { skillId: skill } : null;
      if (times === null || asked === null || typeof quiet !== 'boolean' || !absentOrId(id) || !absentOrId(card)) return BAD;
      return changing(userId, async (rank) => {
        if (rank !== 'exec') return { kind: 'refused' };
        // It would join its anonymous case to the person who keeps it.
        if (typeof asked === 'string' && (await holdsKey([asked]))) return BAD;
        const kept = await store.routines.list(userId);
        const plan = { ...times, on: true as const, quiet };
        const wanted = { ...plan, text: typeof asked === 'string' ? asked : undefined, card };
        const standing = kept.find((each) => (typeof asked === 'string' ? each.id === id && each.skill === null : each.skill?.id === asked.skillId));
        if (standing !== undefined) return bring(userId, standing, wanted);
        // Asked before the title is written, which costs a model call; the store decides.
        if (kept.length >= ROUTINES_KEPT_MAX) return stated('kept_full');
        if (kept.filter(({ enabled }) => enabled).length >= ROUTINES_MAX) return stated('full');
        const from = card === undefined || typeof asked !== 'string' ? null : await answer.routineCard(userId, card);
        const asks = typeof asked === 'string' ? { title: from?.of === 'own' && from.text === asked ? from.title : await answer.assistant.routineTitle(asked, userId), text: asked, ...(id === undefined ? {} : { id }) } : asked;
        const now = clock();
        const made = await store.routines.create(userId, { ...asks, ...plan, dueAt: nextRun(times.days, times.minuteOfDay, now) }, 'refuse', now);
        // An id of the person's own that is taken by somebody else is not told apart from a malformed one.
        if (made === 'gone' && typeof asked === 'string') return BAD;
        // A call beside this one may have made it, with other words.
        return typeof made === 'string' ? stated(made) : bring(userId, made, wanted);
      });
    },

    /** Days and time of any routine, the brief included; the text only of one with its own, `quiet` of all but the brief. `on` switches it on as well. */
    async routine_change(userId, { id, card, text, days, time, quiet, on }) {
      const times = readTimes(days, time);
      if (times === null || (quiet !== undefined && typeof quiet !== 'boolean') || (on !== undefined && on !== true) || !absentOrId(card)) return BAD;
      const plan = { ...times, ...(on === true ? { on: true as const } : {}) };
      if (id === BRIEF) return text !== undefined || quiet !== undefined ? BAD : changing(userId, (rank) => changeBrief(userId, briefHourOf(answer, { userId, rank }), plan, card));
      const asked = text === undefined ? undefined : wordsOf(text, ROUTINE_TEXT_MAX);
      if (!isId(id) || asked === null) return BAD;
      return changingOwn(userId, async () => {
        if (asked !== undefined && (await holdsKey([asked]))) return BAD;
        const routine = (await store.routines.list(userId)).find((each) => each.id === id);
        if (routine === undefined) return stated('gone');
        if (asked !== undefined && routine.skill !== null) return BAD;
        return bring(userId, routine, { ...plan, ...(quiet === undefined ? {} : { quiet }), text: asked, card });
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

    async routine_switch(userId, { id: named, on, kind }) {
      // A page loaded before the release of the routines (2026-12-24) switches a reminder by this call, `gone` would tell the person
      // that it is deleted, and names the brief by its kind alone.
      if (kind === 'reminder') return BAD;
      const id = kind === BRIEF ? BRIEF : named;
      if (typeof on !== 'boolean' || (id !== BRIEF && !isId(id))) return BAD;
      return changingOwn(userId, async (rank) => {
        if (id === BRIEF) {
          if (briefHourOf(answer, { userId, rank }) === undefined) return stated('gone');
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
