import type { GroupCountry } from '../accessRegister';
import type { Question, QuestionSendState } from './types';

/** Who somebody is for a question. Leadership is a named leader of the register or its owner. */
export type QuestionRank = 'leadership' | 'exec' | 'officer' | 'member';

export interface QuestionRole {
  userId: number;
  rank: QuestionRank;
  /** The countries of the person's exec groups; it matters between officers only. */
  countries: readonly GroupCountry[];
}

export const MAX_QUESTION_CHARS = 1000;
export const MAX_ANSWER_CHARS = 4000;
/** On a question, and on each answer. */
export const MAX_QUESTION_FILES = 5;
/** What Telegram lets a bot fetch again. */
export const MAX_QUESTION_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_QUESTION_PEOPLE = 10;
/** Open questions that may wait for one person's answer. */
export const MAX_OPEN_PER_PERSON = 10;
export const QUESTION_CLOSE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
export const QUESTION_KEEP_MS = 180 * 24 * 60 * 60 * 1000;

const DAILY: Readonly<Record<QuestionRank, number>> = { leadership: 10, exec: 10, officer: 3, member: 0 };
/** Whom each rank asks: the same level and one below, never upwards. */
const ASKS: Readonly<Record<QuestionRank, readonly QuestionRank[]>> = {
  leadership: ['leadership', 'exec'],
  exec: ['exec', 'officer'],
  officer: ['officer'],
  member: [],
};

/** How many questions somebody of this rank may send on one day. */
export const dailyQuestions = (rank: QuestionRank): number => DAILY[rank];

/** Whether the one may send the other a question. Officers ask officers of an own country only. */
export function mayAsk(asker: QuestionRole, asked: QuestionRole): boolean {
  if (asker.userId === asked.userId || !ASKS[asker.rank].includes(asked.rank)) return false;
  return asker.rank !== 'officer' || asker.countries.some((country) => asked.countries.includes(country));
}

/**
 * Whether a question has all the answers it will get: at least one, and nobody owing one. Somebody not reached owes
 * none; somebody still waiting to be sent does.
 */
export function complete(people: readonly { state: QuestionSendState; answeredAt: Date | null }[]): boolean {
  return people.some((person) => person.answeredAt !== null) && people.every((person) => person.answeredAt !== null || person.state === 'not_reached');
}

/**
 * Whether somebody not reached can still be sent the question: while it is open, and, when it closed with its last
 * answer, for the 14 days from its making. Sending it then opens it again.
 */
export function takesAnother({ closedWhy, createdAt }: Pick<Question, 'closedWhy' | 'createdAt'>, at: Date): boolean {
  return closedWhy === null || (closedWhy === 'answered' && createdAt.getTime() > at.getTime() - QUESTION_CLOSE_AFTER_MS);
}
