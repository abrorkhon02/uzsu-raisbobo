import type { AnswerTurnDeps } from '../bot/answerTurn';
import { nextReminderDue } from '../chatReminders';
import { briefOf } from '../mentions/skills';
import { clockTime, nextRun } from '../skills/due';
import type { AnswerRank } from '../store/types';
import { MAX_MEMBER_REMINDERS, MAX_PERSONAL_REMINDERS } from '../tools/definitions';
import type { ChatOutcome } from './chat';
import { fieldList } from './mentionCalls';
import { admitted, isId } from './noteCalls';

export interface RoutineCallDeps {
  /** Counts one change by this person; false over the limit. */
  mayChange: (userId: number) => boolean;
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'logger' | 'clock' | 'brief' | 'briefRecipients' | 'briefHour'>;
}

export type RoutineAction = 'routines' | 'routine_switch';

/** `passed`: a one-time reminder whose time has gone by. It is still there, and cannot be switched on. */
type Switched = 'ok' | 'gone' | 'full' | 'passed';

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

/** What comes to a person by itself, and its switches: the morning brief, their skills on a schedule and their private reminders. Everything of somebody else is `gone`. */
export function routineCalls({ answer, mayChange }: RoutineCallDeps): Record<RoutineAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { store, clock } = answer;
  const briefHourOf = (userId: number, rank: AnswerRank): number | undefined => (briefOf(answer, { userId, rank }) === undefined ? undefined : answer.briefHour);

  async function switchSkill(userId: number, id: string, on: boolean): Promise<Switched> {
    const schedule = (await store.schedules.list(userId)).find(({ skillId }) => skillId === id);
    if (schedule === undefined) return 'gone';
    // Setting it anew would end a run under way.
    if (schedule.enabled === on) return 'ok';
    const now = clock();
    return store.schedules.switch(userId, id, on ? nextRun(schedule.days, schedule.minuteOfDay, now) : null, now);
  }

  async function switchReminder(userId: number, rank: AnswerRank, id: string, on: boolean): Promise<Switched> {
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
        const now = clock();
        const hour = briefHourOf(userId, rank);
        const [schedules, reminders, briefOn] = await Promise.all([rank === 'exec' ? store.schedules.list(userId) : [], store.privateReminders(userId), store.schedules.briefOn(userId)]);
        const coming = reminders.filter(({ status, repeat, dueAt }) => status === 'active' || repeat !== 'none' || dueAt > now);
        return {
          kind: 'ok',
          count: schedules.length + coming.length,
          body: {
            brief: hour === undefined ? null : { on: briefOn, hour, next: nextRun(EVERY_DAY, hour * 60, now).toISOString() },
            skills: schedules.map(({ skillId, name, days, minuteOfDay, dueAt, enabled, paused }) => ({ id: skillId, name, days, time: clockTime(minuteOfDay), next: enabled ? dueAt.toISOString() : null, on: enabled, paused })),
            reminders: coming.map(({ id, text, repeat, dueAt, status }) => ({ id, text, repeat, at: dueAt.toISOString(), next: status === 'active' ? dueAt.toISOString() : null, on: status === 'active' })),
          },
        };
      }),

    async routine_switch(userId, { kind, id, on }) {
      if (typeof on !== 'boolean' || (kind !== 'brief' && kind !== 'skill' && kind !== 'reminder') || (kind !== 'brief' && !isId(id))) return { kind: 'bad_request' };
      return admitted(answer.access, userId, async (rank) => {
        if (!mayChange(userId)) return { kind: 'limited' };
        let state: Switched = 'gone';
        if (kind === 'reminder') state = await switchReminder(userId, rank, id as string, on);
        else if (kind === 'skill' && rank === 'exec') state = await switchSkill(userId, id as string, on);
        else if (kind === 'brief' && briefHourOf(userId, rank) !== undefined) {
          await store.schedules.setBrief(userId, on);
          state = 'ok';
        }
        return { kind: 'ok', body: { state } };
      });
    },
  };
}
