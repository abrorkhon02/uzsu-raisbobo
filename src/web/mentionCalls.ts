import { MembershipUnknown } from '../access';
import type { AnswerTurnDeps } from '../bot/answerTurn';
import { logError } from '../logger';
import type { ShownPick } from '../mentions/mentions';
import { isMentionKind } from '../mentions/picks';
import { skillsOf } from '../mentions/skills';
import type { AnswerRank, ChatContextRow, MentionPick } from '../store/types';
import { clockTime, minuteOf, nextRun } from '../skills/due';
import { skillName } from '../skills/names';
import { skillsOfRows, type SkillRef } from '../skills/resolve';
import { SKILL_TEXT_MAX, type SchedulePlan } from '../skills/types';
import type { ChatOutcome } from './chat';
import { admitted, isId } from './noteCalls';

export interface MentionCallDeps {
  /** Counts one change by this person; false over the limit. */
  mayChange: (userId: number) => boolean;
  /** Whether one of these texts holds the access key of a case. */
  holdsKey: (texts: readonly string[]) => Promise<boolean>;
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'assistant' | 'mentions' | 'logger' | 'clock' | 'brief' | 'briefRecipients'>;
}

export type MentionAction = 'mentions' | 'skills' | 'skill_save' | 'skill_delete';

export interface MentionCalls {
  /** The calls of the message field, by action. */
  calls: Record<MentionAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>>;
  picksNow: (userId: number, rank: AnswerRank, stored: readonly (readonly MentionPick[])[]) => Promise<ShownPick[][]>;
  /** The skill each question of one read names, by message id. */
  rowSkills: (userId: number, rows: readonly ChatContextRow[], rank: AnswerRank) => Promise<Map<number, SkillRef>>;
  rowPicks: (userId: number, rows: readonly ChatContextRow[], rank: AnswerRank) => Promise<Map<number, ShownPick[]>>;
}

/**
 * One read of a list. The tier may come from the minute's answer, since a send judges every pick and every tool again; a
 * lookup that fails, of the tier or of the list, is `busy`, never an empty list.
 */
export async function fieldList({ access, logger }: Pick<AnswerTurnDeps, 'access' | 'logger'>, userId: number, read: (rank: AnswerRank) => Promise<ChatOutcome>): Promise<ChatOutcome> {
  try {
    const tier = await access.provenTier(userId, { retry: false });
    if (tier === null) return { kind: 'busy' };
    return tier.kind === 'none' ? { kind: 'refused' } : await read(tier.kind);
  } catch (error) {
    // A lookup that failed is in the log already.
    if (!(error instanceof MembershipUnknown)) logError(logger, error, 'chat_list_failed');
    return { kind: 'busy' };
  }
}

/** A schedule as the page holds it between a deletion and its undo. */
const shownPlan = ({ days, minuteOfDay, on, quiet }: SchedulePlan): object => ({ days, time: clockTime(minuteOfDay), on, quiet });

/** The schedule the page sent back; null for anything else. */
function readPlan(value: unknown): SchedulePlan | null {
  const { days, time, on, quiet = false } = (value ?? {}) as Record<string, unknown>;
  const minuteOfDay = typeof time === 'string' ? minuteOf(time) : null;
  if (!Array.isArray(days) || minuteOfDay === null || typeof on !== 'boolean' || typeof quiet !== 'boolean') return null;
  const valid = days.length > 0 && new Set(days).size === days.length && days.every((day) => Number.isInteger(day) && day >= 1 && day <= 7);
  return valid ? { days: (days as number[]).toSorted((a, b) => a - b), minuteOfDay, on, quiet } : null;
}

/** The lists of the message field, "@" and "/", the skills a person writes, and the stored picks and skills of the questions a reader is shown. */
export function mentionCalls({ answer, mayChange, holdsKey }: MentionCallDeps): MentionCalls {
  const changing = (userId: number, work: (rank: AnswerRank) => Promise<ChatOutcome>): Promise<ChatOutcome> =>
    admitted(answer.access, userId, (rank) => (mayChange(userId) ? work(rank) : Promise.resolve({ kind: 'limited' })));

  /** Stored picks as this reader sees them now, a list for each question; a failed read costs the picks, never the messages. */
  const picksNow: MentionCalls['picksNow'] = async (userId, rank, stored) => {
    if (stored.every((picks) => picks.length === 0)) return [];
    try {
      return await answer.mentions.shown({ userId, rank }, stored);
    } catch (error) {
      logError(answer.logger, error, 'mentions_not_shown');
      return [];
    }
  };

  return {
    calls: {
      /** The rows of the "@" list for what is typed, among one kind when the request names one. */
      async mentions(userId, { query, kind }) {
        if (typeof query !== 'string' || (kind !== undefined && !isMentionKind(kind))) return { kind: 'bad_request' };
        return fieldList(answer, userId, async (rank) => {
          const list = await answer.mentions.list({ userId, rank }, query, kind);
          return list === null ? { kind: 'bad_request' } : { kind: 'ok', body: list };
        });
      },

      /** The rows of the "/" list: the person's own skills, then the built-in ones they may ask for now. */
      skills: (userId) =>
        fieldList(answer, userId, async (rank) => {
          const reader = { userId, rank };
          const [own, builtIn] = await Promise.all([answer.store.skills.list(userId), answer.assistant.toolNames(reader).then((offered) => skillsOf(answer, reader, offered))]);
          const list = [...own, ...builtIn];
          return { kind: 'ok', count: list.length, body: { skills: list } };
        }),

      /** Saves a skill of the person, a new one or, by its id, one they have. The undo of a deletion brings its schedule along. */
      async skill_save(userId, { id, name, text, schedule }) {
        if ((id !== undefined && !isId(id)) || typeof name !== 'string' || typeof text !== 'string') return { kind: 'bad_request' };
        const plan = schedule === undefined ? undefined : readPlan(schedule);
        if (plan === null || (plan !== undefined && id !== undefined)) return { kind: 'bad_request' };
        const named = skillName(name);
        const sentence = text.trim();
        if (named === null || sentence === '' || sentence.includes('\0') || [...sentence].length > SKILL_TEXT_MAX) return { kind: 'bad_request' };
        return changing(userId, async (rank) => {
          if (named === 'taken') return { kind: 'ok', body: { state: 'taken' } };
          // It would join its anonymous case to the person who keeps it.
          if (await holdsKey([named.name, sentence])) return { kind: 'bad_request' };
          const words = { name: named.name, text: sentence };
          const now = answer.clock();
          // Only leadership has skills that run by themselves: for anyone else the skill comes back alone.
          if (plan !== undefined && rank === 'exec') {
            const back = await answer.store.routines.createWithSkill(userId, words, { ...plan, dueAt: nextRun(plan.days, plan.minuteOfDay, now) }, now);
            return { kind: 'ok', body: typeof back === 'string' ? { state: back } : { state: 'ok', skill: back.skill, schedule: back.schedule === null ? null : shownPlan(back.schedule) } };
          }
          const saved = id === undefined ? await answer.store.skills.create(userId, words, now) : await answer.store.skills.update(userId, id, words, now);
          return { kind: 'ok', body: typeof saved === 'string' ? { state: saved } : { state: 'ok', skill: saved, ...(plan === undefined ? {} : { schedule: null }) } };
        });
      },

      async skill_delete(userId, { id }) {
        if (!isId(id)) return { kind: 'bad_request' };
        return changing(userId, async () => {
          const deleted = await answer.store.skills.delete(userId, id);
          return { kind: 'ok', body: deleted === null ? { state: 'gone' } : { state: 'ok', schedule: deleted.schedule === null ? null : shownPlan(deleted.schedule) } };
        });
      },
    },

    picksNow,

    /** A read that fails shows the questions as plain text. */
    async rowSkills(userId, rows, rank) {
      try {
        return await skillsOfRows(answer, { userId, rank }, rows);
      } catch (error) {
        logError(answer.logger, error, 'skills_not_shown');
        return new Map();
      }
    },

    /** The picks of the questions of one read, by message id. */
    async rowPicks(userId, rows, rank) {
      const naming = rows.filter((row) => row.mentions !== undefined && row.mentions.length > 0);
      const shown = await picksNow(userId, rank, naming.map((row) => row.mentions!));
      return new Map(shown.map((picks, index) => [naming[index]!.messageId, picks]));
    },
  };
}
