import { MembershipUnknown } from '../access';
import type { AnswerTurnDeps } from '../bot/answerTurn';
import { logError } from '../logger';
import type { ShownPick } from '../mentions/mentions';
import { isMentionKind } from '../mentions/picks';
import { skillsOf } from '../mentions/skills';
import type { AnswerRank, ChatContextRow, MentionPick } from '../store/types';
import type { ChatOutcome } from './chat';

export interface MentionCallDeps {
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'assistant' | 'mentions' | 'logger'>;
}

export type MentionAction = 'mentions' | 'skills';

export interface MentionCalls {
  /** The calls of the message field, by action. */
  calls: Record<MentionAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>>;
  picksNow: (userId: number, rank: AnswerRank, stored: readonly (readonly MentionPick[])[]) => Promise<ShownPick[][]>;
  rowPicks: (userId: number, rows: readonly ChatContextRow[], rank: AnswerRank) => Promise<Map<number, ShownPick[]>>;
}

/** The lists of the message field, "@" and "/", and the stored picks of the questions a reader is shown. */
export function mentionCalls({ answer }: MentionCallDeps): MentionCalls {
  /**
   * One read of a list for the message field. The tier may come from the minute's answer, since a send judges every pick
   * and every tool again; a lookup that fails, of the tier or of the list, is `busy`, never an empty list.
   */
  const fieldList = async (userId: number, read: (rank: AnswerRank) => Promise<ChatOutcome>): Promise<ChatOutcome> => {
    try {
      const tier = await answer.access.provenTier(userId, { retry: false });
      if (tier === null) return { kind: 'busy' };
      return tier.kind === 'none' ? { kind: 'refused' } : await read(tier.kind);
    } catch (error) {
      // A lookup that failed is in the log already.
      if (!(error instanceof MembershipUnknown)) logError(answer.logger, error, 'chat_list_failed');
      return { kind: 'busy' };
    }
  };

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
        return fieldList(userId, async (rank) => {
          const list = await answer.mentions.list({ userId, rank }, query, kind);
          return list === null ? { kind: 'bad_request' } : { kind: 'ok', body: list };
        });
      },

      /** The rows of the "/" list: what this person may ask for now. */
      skills: (userId) =>
        fieldList(userId, async (rank) => {
          const reader = { userId, rank };
          const list = await skillsOf(answer, reader, await answer.assistant.toolNames(reader));
          return { kind: 'ok', count: list.length, body: { skills: list } };
        }),
    },

    picksNow,

    /** The picks of the questions of one read, by message id. */
    async rowPicks(userId, rows, rank) {
      const naming = rows.filter((row) => row.mentions !== undefined && row.mentions.length > 0);
      const shown = await picksNow(userId, rank, naming.map((row) => row.mentions!));
      return new Map(shown.map((picks, index) => [naming[index]!.messageId, picks]));
    },
  };
}
