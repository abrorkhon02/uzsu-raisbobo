import type { AnswerTurnDeps } from '../bot/answerTurn';
import { logError } from '../logger';
import { briefState } from '../skills/briefRoutine';
import { clockTime } from '../skills/due';
import type { AnswerRank } from '../store/types';
import type { ChatOutcome } from './chat';
import { admitted } from './noteCalls';
import { briefHourOf } from './routineCalls';

export interface SettingsCallDeps {
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'clock' | 'logger' | 'brief' | 'briefRecipients' | 'briefHour' | 'structure'>;
  /** Counts one call by this person; false over the limit. */
  mayCall: (userId: number) => boolean;
}

export const SETTINGS_ACTIONS = ['settings'] as const;
export type SettingsAction = (typeof SETTINGS_ACTIONS)[number];
export const isSettingsAction = (action: string): action is SettingsAction => (SETTINGS_ACTIONS as readonly string[]).includes(action);

/** The calls of the Settings page. Each answers about the signed-in person only and reads nothing from the body. */
export function settingsCalls({ answer, mayCall }: SettingsCallDeps): Record<SettingsAction, (userId: number) => Promise<ChatOutcome>> {
  const { access, store, clock, logger, structure } = answer;

  /** Whether the row People stands. While that cannot be told, the row is missing and the page stands without it. */
  const readsPeople = (userId: number, rank: AnswerRank): Promise<boolean> =>
    structure.standing(userId, rank).then(
      ({ reads }) => reads,
      (error: unknown) => {
        logError(logger, error, 'people_row_failed');
        return false;
      },
    );

  return {
    /** The state of every row. What a person does not have is left out. */
    settings: (userId) =>
      admitted(access, userId, async (rank) => {
        if (!mayCall(userId)) return { kind: 'limited' };
        const hour = briefHourOf(answer, { userId, rank });
        const [brief, routines, reminders, { enabled, notes }, skills, people] = await Promise.all([
          hour === undefined ? undefined : briefState(store, userId, hour, clock()),
          rank === 'exec' ? store.routines.list(userId) : undefined,
          store.privateReminders(userId),
          store.notes.list(userId),
          store.skills.list(userId),
          readsPeople(userId, rank),
        ]);
        return {
          kind: 'ok',
          body: {
            ...(brief === undefined ? {} : { brief: { on: brief.on, days: brief.days, time: clockTime(brief.minuteOfDay) } }),
            ...(routines === undefined ? {} : { routines: routines.filter((routine) => routine.enabled).length }),
            reminders: reminders.filter(({ status }) => status === 'active').length,
            notes: { enabled, count: notes.length },
            skills: skills.length,
            ...(people ? { people: true } : {}),
          },
        };
      }),
  };
}
