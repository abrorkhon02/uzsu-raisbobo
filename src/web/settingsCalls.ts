import type { AnswerTurnDeps } from '../bot/answerTurn';
import { logError } from '../logger';
import { latestNotes, formatNoteDate, PATCH_NOTES } from '../patchNotes';
import { briefState } from '../skills/briefRoutine';
import { clockTime } from '../skills/due';
import type { AnswerRank } from '../store/types';
import type { ChatOutcome } from './chat';
import { admitted } from './noteCalls';
import { briefHourOf } from './routineCalls';

export interface SettingsCallDeps {
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'clock' | 'logger' | 'brief' | 'briefRecipients' | 'briefHour' | 'structure' | 'stickers'>;
  /** Counts one call by this person; false over the limit. */
  mayCall: (userId: number) => boolean;
}

export const SETTINGS_ACTIONS = ['settings', 'stickerswitch', 'news'] as const;
export type SettingsAction = (typeof SETTINGS_ACTIONS)[number];
export const isSettingsAction = (action: string): action is SettingsAction => (SETTINGS_ACTIONS as readonly string[]).includes(action);

/** The calls of My profile, the Settings page, and of What's new under it. Each acts for the signed-in person only. */
export function settingsCalls({ answer, mayCall }: SettingsCallDeps): Record<SettingsAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { access, store, clock, logger, structure, stickers } = answer;

  /**
   * Whether the row People stands, and for somebody who may have a picture what My profile says of them. While either
   * cannot be told, it is missing and everything else stands without it.
   */
  const ownPlace = async (userId: number, rank: AnswerRank): Promise<{ people?: true; me?: Awaited<ReturnType<typeof structure.own>> }> => {
    const standing = await structure.standing(userId, rank).catch((error: unknown) => {
      logError(logger, error, 'people_row_failed');
      return null;
    });
    const me = standing?.holds
      ? await structure.own(userId).catch((error: unknown) => {
          logError(logger, error, 'own_profile_failed');
          return null;
        })
      : null;
    return { ...(standing?.reads ? { people: true } : {}), ...(me ? { me } : {}) };
  };

  return {
    /** The state of every tile and row. What a person does not have is left out. */
    settings: (userId) =>
      admitted(access, userId, async (rank) => {
        if (!mayCall(userId)) return { kind: 'limited' };
        const hour = briefHourOf(answer, { userId, rank });
        const [brief, routines, reminders, { enabled, notes }, skills, own, off] = await Promise.all([
          hour === undefined ? undefined : briefState(store, userId, hour, clock()),
          rank === 'exec' ? store.routines.list(userId) : undefined,
          store.privateReminders(userId),
          store.notes.list(userId),
          store.skills.list(userId),
          ownPlace(userId, rank),
          stickers === true ? store.stickers.isOff(userId) : undefined,
        ]);
        // Soonest first, as the store lists them. One past due that still waits for its delivery is counted, but is not next.
        const active = reminders.filter(({ status }) => status === 'active');
        const next = active.find(({ dueAt }) => dueAt > clock());
        return {
          kind: 'ok',
          body: {
            ...(brief === undefined ? {} : { brief: { on: brief.on, days: brief.days, time: clockTime(brief.minuteOfDay) } }),
            // The morning brief is the first row of the Routines page, so the tile counts it.
            ...(routines === undefined ? {} : { routines: routines.filter((routine) => routine.enabled).length + (brief?.on === true ? 1 : 0) }),
            reminders: active.length,
            ...(next === undefined ? {} : { nextReminder: next.dueAt.toISOString() }),
            notes: { enabled, count: notes.length },
            skills: skills.length,
            ...own,
            ...(off === undefined ? {} : { stickers: !off }),
          },
        };
      }),
    /** The release notes, newest first: all of them, as `/whatsnew` gives them to anyone who asks. */
    news: (userId) =>
      admitted(access, userId, () => {
        if (!mayCall(userId)) return Promise.resolve({ kind: 'limited' });
        const notes = latestNotes(PATCH_NOTES.length).map(({ version, date, title, items, place }) => ({ version, date: formatNoteDate(date), day: date, title, items, ...(place === undefined ? {} : { place }) }));
        return Promise.resolve({ kind: 'ok', count: notes.length, body: { notes } });
      }),
    /** The switch "Stickers from Rais". */
    async stickerswitch(userId, { on }) {
      if (typeof on !== 'boolean') return { kind: 'bad_request' };
      return admitted(access, userId, async () => {
        if (!mayCall(userId)) return { kind: 'limited' };
        // Without a pack there is no switch to set.
        if (stickers !== true) return { kind: 'refused' };
        await store.stickers.setOff(userId, !on);
        return { kind: 'ok', body: { on } };
      });
    },
  };
}
