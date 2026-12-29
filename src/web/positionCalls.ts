import type { AnswerTurnDeps } from '../bot/answerTurn';
import type { AppCard, NamedDecider, OwnPosition, PositionPresser } from '../positions/service';
import { TOASTS } from '../positions/telegram';
import { POSITION_COUNTRIES, POSITION_TEAMS, type Place, type TitledPlace } from '../positions/types';
import { FOUND, groupWords, linkedWords, otherName, placeWords, waitingText } from '../positions/words';
import type { ChatOutcome } from './chat';
import { accepted, LEADERSHIP, oneOf } from './details';
import { admitted, isId } from './noteCalls';
import { REFUSED } from './taskCalls';

export const POSITION_ACTIONS = ['positions', 'position_decide', 'leaving_act'] as const;
export type PositionAction = (typeof POSITION_ACTIONS)[number];
export const isPositionAction = (action: string): action is PositionAction => (POSITION_ACTIONS as readonly string[]).includes(action);

const RANKS = ['leadership', 'executive', 'officer', 'member'] as const;
const BAD_REQUEST: ChatOutcome = { kind: 'bad_request' };

export interface PositionCallDeps {
  answer: Pick<AnswerTurnDeps, 'access' | 'details' | 'positionService' | 'leavingDesk'>;
  /** Counts one call by this person; false over the limit. */
  mayCall: (action: PositionAction, userId: number) => boolean;
}

/** A place in the parts a page chooses from. */
const partsOf = ({ country, team, rank }: Place): Record<string, string> => ({ country, team: team ?? LEADERSHIP, rank });

/** The place a page sent for a claim it adjusts; null for one that is on no list. */
function readPlace({ country: at, team: chosen, rank: sent, title: words }: Record<string, unknown>): TitledPlace | null {
  const [country, team, rank] = [oneOf(POSITION_COUNTRIES, at), oneOf([...POSITION_TEAMS, LEADERSHIP], chosen), oneOf(RANKS, sent)];
  if (country === undefined || team === undefined || rank === undefined || (team === LEADERSHIP) !== (rank === 'leadership')) return null;
  const titled = words !== undefined && words !== null && words !== '';
  const title = titled ? accepted('title', words) : null;
  if (titled && title === null) return null;
  return { country, team: team === LEADERSHIP ? null : team, rank, title };
}

const shownDecider = ({ name, role }: NamedDecider): object => ({ name, role });

function shownOwn(own: OwnPosition): object {
  const place = placeWords(own.place);
  if (own.state === 'claimed') return { state: own.state, place, by: own.by.map(shownDecider), text: waitingText(own.by.map(({ name }) => name)) };
  const about = { place, by: own.by === null ? null : shownDecider(own.by), at: own.at?.toISOString() ?? null };
  return own.state === 'confirmed' ? { state: own.state, ...about, adjusted: own.adjusted } : { state: own.state, ...about, username: own.username };
}

/** A card as the page draws it. Only an open one says the address and what Linear knows of it. */
function shownCard(shown: AppCard): object {
  const { name, username, place } = shown.card;
  const head = { id: shown.claimId, state: shown.state, name, username, place: placeWords(place), title: place.title, ...partsOf(place) };
  if (shown.state === 'closed') {
    const { status, by, at, link } = shown.card;
    return { ...head, status, by, at: at?.toISOString() ?? null, ...(link === undefined ? {} : { linear: linkedWords(link) }) };
  }
  const { email, found } = shown.card;
  return { ...head, version: shown.version, groups: groupWords(shown.card), email, linear: FOUND[found.state], linearName: otherName(shown.card), places: shown.places.map(partsOf) };
}

/**
 * The calls about positions. Who asks comes from the signed sign-in alone. A person reads where their own claim stands,
 * and the cards of others only while they were told of them and may decide them.
 */
export function positionCalls({ answer, mayCall }: PositionCallDeps): Record<PositionAction, (caller: Pick<PositionPresser, 'userId' | 'username'>, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { access, details, positionService: service, leavingDesk } = answer;

  return {
    positions: ({ userId }) =>
      admitted(access, userId, async (rank) => {
        if (!mayCall('positions', userId)) return { kind: 'limited' };
        const own = await service.own(userId);
        const cards = rank === 'exec' ? await service.cards(userId) : [];
        // Last, so that a read that failed never uses up the one request.
        const ask = await details.asksPosition(userId);
        return { kind: 'ok', body: { own: own === null ? null : shownOwn(own), cards: cards.map(shownCard), ask } };
      }),

    /** "Take back" or "Try again" on the card of a leaving, by whoever it was posted to alone. */
    leaving_act: ({ userId }, { id, choice }) =>
      admitted(access, userId, async (rank) => {
        if (rank !== 'exec') return REFUSED;
        if (!mayCall('leaving_act', userId)) return { kind: 'limited' };
        const press = oneOf(['back', 'again', 'again_back'], choice);
        if (!isId(id) || press === undefined) return BAD_REQUEST;
        return { kind: 'ok', body: await leavingDesk.actInApp(userId, id, press) };
      }),

    /** Every refusal is the same one, so that nobody learns of a claim they were not told of. */
    position_decide: (caller, { id, version, choice, ...sent }) =>
      admitted(access, caller.userId, async (rank) => {
        if (rank !== 'exec') return REFUSED;
        if (!mayCall('position_decide', caller.userId)) return { kind: 'limited' };
        const chosen = choice === 'adjust' ? readPlace(sent) : (oneOf(['confirm', 'decline'], choice) ?? null);
        if (!isId(id) || typeof version !== 'number' || !Number.isSafeInteger(version) || chosen === null) return BAD_REQUEST;
        const decision = await service.decide(caller, id, version, chosen);
        if (decision === 'refused') return REFUSED;
        if (decision === 'place' || decision === 'title') return BAD_REQUEST;
        const card = await service.card(caller.userId, id);
        if (card === null) return REFUSED;
        return { kind: 'ok', body: { state: decision, card: shownCard(card), ...(TOASTS[decision] === undefined ? {} : { text: TOASTS[decision] }) } };
      }),
  };
}
