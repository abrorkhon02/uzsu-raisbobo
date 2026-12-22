import type { Access } from '../access';
import type { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import type { PendingAction, Store } from '../store/types';
import { MAX_BATCH_CARD_STEPS, MAX_MEMBER_BATCH_CARD_STEPS } from '../tools/definitions';
import { asksWhichYes, parsePayload, runsWithOthers } from '../tools/actions';
import type { ActionService } from './actions';
import { storedEnd, type CardEnd } from './cardEnd';

export interface ConfirmDeps {
  actions: Pick<ActionService, 'press'>;
  store: Pick<Store, 'getPending'>;
  access: Pick<Access, 'provenTier'>;
  /** The lock the card buttons in Telegram run under. */
  lock: KeyedLock;
  logger: Logger;
  /** Whether the server is stopping: no further card is started then. */
  stopping: () => boolean;
}

/** The cards of one call, by id: those to run together, in order, and those to cancel; or one card pressed on its own. */
export type PressedCards = { cards: readonly string[]; skip: readonly string[] } | { own: string };

/** Do it as one of several, Do it on one card alone, or Cancel. */
type Press = 'do' | 'own' | 'no';

/** What became of one card: how it ended, `running` while another press is at work on it, `refused` when this call may not press it. */
export interface ConfirmedCard {
  id: string;
  state: CardEnd | 'running' | 'skipped';
  /** On a failed card that was never started, because the server is stopping or a check or a source lookup failed: it still waits and can be pressed again. */
  again?: true;
}

export type ConfirmOutcome = { kind: 'ok'; cards: ConfirmedCard[] } | { kind: 'refused' } | { kind: 'busy' } | { kind: 'too_many' };

/** What a card that this call did not press itself has come to. `unproven`: whether the press failed instead of being refused. */
function standing(row: PendingAction | null, press: Press, unproven: boolean): Omit<ConfirmedCard, 'id'> {
  if (row?.state === 'pending') return unproven ? { state: 'failed', again: true } : { state: 'refused' };
  if (row === null) return { state: 'refused' };
  if (row.state === 'cancelled' && press === 'no') return { state: 'skipped' };
  return { state: storedEnd(row) ?? 'running' };
}

/**
 * Presses "Do it" on several cards of the person's private chat, in order and one at a time, after "Cancel" on those to
 * skip; or "Do it" on one card alone, which may be of a kind that keeps its own press. Every card goes through
 * `ActionService.press`, so each has the fresh access checks and the one claim of a press in Telegram, and one that
 * fails stops no other. Two calls of one person run one after the other; a card that has already ended answers how it
 * ended and never runs again.
 */
export async function confirmCards(deps: ConfirmDeps, userId: number, asked: PressedCards): Promise<ConfirmOutcome> {
  const tier = await deps.access.provenTier(userId, { fresh: true });
  if (tier === null) return { kind: 'busy' };
  if (tier.kind === 'none') return { kind: 'refused' };
  const pressed = 'own' in asked ? { cards: [asked.own], skip: [], yes: 'own' as const } : { ...asked, yes: 'do' as const };
  const most = tier.kind === 'exec' ? MAX_BATCH_CARD_STEPS : MAX_MEMBER_BATCH_CARD_STEPS;
  if (pressed.cards.length > most || pressed.skip.length > most) return { kind: 'too_many' };
  return deps.lock.run(`confirm:${userId}`, async () => {
    const pressAll = async (ids: readonly string[], press: Press): Promise<ConfirmedCard[]> => {
      const cards: ConfirmedCard[] = [];
      for (const id of ids) cards.push({ id, ...(await pressCard(deps, userId, id, press)) });
      return cards;
    };
    const skipped = await pressAll(pressed.skip, 'no');
    return { kind: 'ok' as const, cards: [...(await pressAll(pressed.cards, pressed.yes)), ...skipped] };
  });
}

async function pressCard({ actions, store, lock, logger, stopping }: ConfirmDeps, userId: number, id: string, press: Press): Promise<Omit<ConfirmedCard, 'id'>> {
  if (stopping()) return { state: 'failed', again: true };
  let unproven = false;
  try {
    const row = await store.getPending(id);
    // Another person's card, or one in a group, answers like one that does not exist.
    if (row === null || row.telegramUserId !== userId || row.chatId !== userId || row.cardMessageId === null) return { state: 'refused' };
    if (row.state === 'pending') {
      const payload = parsePayload(row.payload);
      if (payload === null || (press === 'do' && !runsWithOthers(payload)) || (press === 'own' && asksWhichYes(payload))) return { state: 'refused' };
      const { after, unproven: unchecked } = await actions.press({ fromId: userId, chatId: row.chatId, messageId: row.cardMessageId, choice: press === 'no' ? 'no' : 'do', id });
      const end = after === undefined ? undefined : await lock.run(`action:${id}`, after);
      if (end) return end === 'again' ? { state: 'failed', again: true } : { state: end };
      unproven = unchecked === true;
    }
    // A press beside this call may still be at work on it.
    await lock.run(`action:${id}`, () => Promise.resolve());
    return standing(await store.getPending(id), press, unproven);
  } catch (error) {
    logError(logger, error, 'confirm_card_failed');
    const row = await store.getPending(id).catch(() => undefined);
    // Unread, the card may have run: the answer must not invite to ask for the change again.
    return row === undefined ? { state: 'unconfirmed' } : standing(row, press, true);
  }
}
