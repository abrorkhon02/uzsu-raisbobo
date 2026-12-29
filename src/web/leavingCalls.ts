import type { AnswerTurnDeps } from '../bot/answerTurn';
import { KeyedLock } from '../keyedLock';
import type { LeavingDrafted } from '../positions/leavingDesk';
import type { HandOverList } from '../positions/leavingTasks';
import { leavingCopy, pressOf, viewBefore, type LeavingPress } from '../positions/leavingWords';
import { POSITION_COUNTRIES, type PositionCountry } from '../positions/types';
import { positionCopy } from '../positions/words';
import type { PersonLeftPayload } from '../tools/positionSchemas';
import type { ChatOutcome } from './chat';
import { oneOf } from './details';
import { admitted, isId } from './noteCalls';
import { failure, isTaskId, REFUSED } from './taskCalls';

export const LEAVING_ACTIONS = ['leaving_card', 'leaving_press', 'leaving_view', 'leaving_tasks', 'leaving_hand'] as const;
export type LeavingAction = (typeof LEAVING_ACTIONS)[number];
export const isLeavingAction = (action: string): action is LeavingAction => (LEAVING_ACTIONS as readonly string[]).includes(action);

const BAD: ChatOutcome = { kind: 'bad_request' };
const LEAVING_PRESSES = ['remove', 'again', 'back'] as const satisfies readonly LeavingPress[];
/** Most tasks one hand-over names. */
const HAND_MAX = 100;
const WHY = { gone: positionCopy.toastGone, refused: leavingCopy.toastRefused, unknown: leavingCopy.toastUnknown, last_leadership: leavingCopy.toastLast, going: leavingCopy.toastGoing } as const;

export interface LeavingCallDeps {
  answer: Pick<AnswerTurnDeps, 'access' | 'structure' | 'logger' | 'leavingDesk' | 'leavingTasks' | 'leavingCards' | 'confirmCards'>;
  /** Counts one call by this person; false over the limit. */
  mayCall: (action: LeavingAction, userId: number) => boolean;
}

/**
 * The card of a leaving opened from the People page, and the hand-over of the tasks of somebody who left. Who asks comes
 * from the signed sign-in alone, and every right is asked again by what is called.
 */
export function leavingCalls({ answer, mayCall }: LeavingCallDeps): Record<LeavingAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { access, structure, logger, leavingDesk: desk, leavingTasks: tasks, leavingCards: cards } = answer;
  /** One press for a person at a time, so that two presses make one card. */
  const presses = new KeyedLock();

  const asExec = (action: LeavingAction, userId: number, work: () => Promise<ChatOutcome>): Promise<ChatOutcome> =>
    admitted(access, userId, async (rank) => {
      if (rank !== 'exec') return REFUSED;
      return mayCall(action, userId) ? work() : { kind: 'limited' };
    });

  /** The person behind a key of the People page and the branch named; null for what the page never sent. */
  const named = async ({ person, country }: Record<string, unknown>): Promise<{ userId: number; country: PositionCountry } | 'gone' | null> => {
    const chosen = oneOf(POSITION_COUNTRIES, country);
    if (typeof person !== 'string' || chosen === undefined) return null;
    const userId = (await structure.listed()).get(person);
    return userId === undefined ? 'gone' : { userId, country: chosen };
  };

  const draft = async (actor: number, userId: number, country: PositionCountry): Promise<LeavingDrafted> => {
    const asker = await access.execIn(actor, actor, { fresh: true });
    return asker === null ? { outcome: 'refused' } : desk.draft(actor, asker.name, userId, country);
  };

  const no = (outcome: keyof typeof WHY): ChatOutcome => ({ kind: 'ok', body: { state: 'refused', text: WHY[outcome] } });
  const shown = ({ name, place, title, facts, again, back }: PersonLeftPayload): ReturnType<typeof viewBefore> => viewBefore({ name, place, title, facts, again, back });

  return {
    /** What would end. Nothing is stored or posted by it. */
    leaving_card: (userId, body) =>
      asExec('leaving_card', userId, async () => {
        const target = await named(body);
        if (target === null) return BAD;
        if (target === 'gone' || target.userId === userId) return no('gone');
        const drafted = await draft(userId, target.userId, target.country);
        return 'card' in drafted ? { kind: 'ok', body: { state: 'ok', leaving: shown(drafted.card) } } : no(drafted.outcome);
      }),

    /** The red button: the card is posted into the own chat, where it stays with its Take back, and pressed. */
    leaving_press: (userId, body) =>
      asExec('leaving_press', userId, async () => {
        const target = await named(body);
        const does = oneOf(LEAVING_PRESSES, body.does);
        if (target === null || does === undefined) return BAD;
        if (target === 'gone' || target.userId === userId) return no('gone');
        return presses.run(`${userId}:${target.userId}`, async () => {
          const drafted = await draft(userId, target.userId, target.country);
          if (!('card' in drafted)) return no(drafted.outcome);
          // Meanwhile the press would do something else, as remove somebody whom the page showed as gone.
          if (pressOf(drafted.card) !== does) return { kind: 'ok', body: { state: 'refused', text: leavingCopy.toastGone } };
          const id = await cards.post(drafted.card, userId);
          if (id === null) return { kind: 'ok', body: { state: 'failed' } };
          await answer.confirmCards(userId, { own: id });
          const card = await cards.read(userId, id);
          return card === null ? { kind: 'ok', body: { state: 'failed' } } : { kind: 'ok', body: { state: 'ok', card } };
        });
      }),

    /** How an own card stands now. */
    leaving_view: (userId, { id }) =>
      asExec('leaving_view', userId, async () => {
        if (!isId(id)) return BAD;
        const card = await cards.read(userId, id);
        return card === null ? REFUSED : { kind: 'ok', body: { state: 'ok', card } };
      }),

    leaving_tasks: (userId, { id }) =>
      asExec('leaving_tasks', userId, async () => {
        if (!isId(id)) return BAD;
        const departure = await desk.departureOf(userId, id);
        if (departure === null) return REFUSED;
        let list: HandOverList | null;
        try {
          list = await tasks.list(userId, departure);
        } catch (error) {
          return failure(logger, error);
        }
        return list === null ? REFUSED : { kind: 'ok', body: { state: 'ok', ...list } };
      }),

    leaving_hand: (userId, { id, picks }) =>
      asExec('leaving_hand', userId, async () => {
        const isPick = (pick: unknown): pick is { task: string; to: string } => typeof pick === 'object' && pick !== null && isTaskId((pick as { task?: unknown }).task) && isTaskId((pick as { to?: unknown }).to);
        if (!isId(id) || !Array.isArray(picks) || picks.length === 0 || picks.length > HAND_MAX || !picks.every(isPick)) return BAD;
        if (new Set(picks.map(({ task }) => task)).size !== picks.length) return BAD;
        const departure = await desk.departureOf(userId, id);
        if (departure === null) return REFUSED;
        try {
          const results = await tasks.hand(userId, departure, picks);
          if (results === null) return REFUSED;
          await desk.tasksChanged(departure.id);
          return { kind: 'ok', body: { state: 'ok', results } };
        } catch (error) {
          return failure(logger, error);
        }
      }),
  };
}
