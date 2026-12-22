import type { Access } from '../access';
import type { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import type { PendingAction, Store } from '../store/types';
import { MAX_BATCH_CARD_STEPS, MAX_MEMBER_BATCH_CARD_STEPS } from '../tools/definitions';
import { parsePayload, runsWithOthers } from '../tools/actions';
import type { ActionService, CardEnd } from './actions';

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

/** The cards of one call, by id: those to run, in order, and those to cancel. */
export interface PressedCards {
  cards: readonly string[];
  skip: readonly string[];
}

/** What became of one card: how it ended, `changed` also when it was handled meanwhile, `refused` when this call may not press it. */
export interface ConfirmedCard {
  id: string;
  state: CardEnd | 'skipped';
  /** On a failed card that was never started, because the server is stopping: it still waits and can be pressed again. */
  again?: true;
}

export type ConfirmOutcome = { kind: 'ok'; cards: ConfirmedCard[] } | { kind: 'refused' } | { kind: 'busy' } | { kind: 'too_many' };

/** What a card that this call did not press itself has come to. */
function standing(row: PendingAction | null, choice: 'do' | 'no'): ConfirmedCard['state'] {
  switch (row?.state) {
    case 'done':
      return 'done';
    case 'failed':
    case 'interrupted':
      return 'failed';
    case 'pending':
    case undefined:
      return 'refused';
    case 'cancelled':
      return choice === 'no' ? 'skipped' : 'changed';
    default:
      return 'changed';
  }
}

/**
 * Presses "Do it" on several cards of the person's private chat, in order and one at a time, after "Cancel" on those to
 * skip. Every card goes through `ActionService.press`, so each has the fresh access checks and the one claim of a press
 * in Telegram, and one that fails stops no other. Two calls of one person run one after the other; a card that has
 * already ended answers how it ended and never runs again.
 */
export async function confirmCards(deps: ConfirmDeps, userId: number, pressed: PressedCards): Promise<ConfirmOutcome> {
  const tier = await deps.access.provenTier(userId, { fresh: true });
  if (tier === null) return { kind: 'busy' };
  if (tier.kind === 'none') return { kind: 'refused' };
  const most = tier.kind === 'exec' ? MAX_BATCH_CARD_STEPS : MAX_MEMBER_BATCH_CARD_STEPS;
  if (pressed.cards.length > most || pressed.skip.length > most) return { kind: 'too_many' };
  return deps.lock.run(`confirm:${userId}`, async () => {
    const pressAll = async (ids: readonly string[], choice: 'do' | 'no'): Promise<ConfirmedCard[]> => {
      const cards: ConfirmedCard[] = [];
      for (const id of ids) cards.push({ id, ...(await pressCard(deps, userId, id, choice)) });
      return cards;
    };
    const skipped = await pressAll(pressed.skip, 'no');
    return { kind: 'ok' as const, cards: [...(await pressAll(pressed.cards, 'do')), ...skipped] };
  });
}

async function pressCard({ actions, store, lock, logger, stopping }: ConfirmDeps, userId: number, id: string, choice: 'do' | 'no'): Promise<Omit<ConfirmedCard, 'id'>> {
  if (stopping()) return { state: 'failed', again: true };
  try {
    const row = await store.getPending(id);
    // Another person's card, or one in a group, answers like one that does not exist.
    if (row === null || row.telegramUserId !== userId || row.chatId !== userId || row.cardMessageId === null) return { state: 'refused' };
    if (row.state === 'pending') {
      const payload = parsePayload(row.payload);
      if (payload === null || (choice === 'do' && !runsWithOthers(payload))) return { state: 'refused' };
      const { after } = await actions.press({ fromId: userId, chatId: row.chatId, messageId: row.cardMessageId, choice, id });
      const end = after === undefined ? undefined : await lock.run(`action:${id}`, after);
      if (end) return { state: end };
    }
    // A press beside this call may still be at work on it.
    await lock.run(`action:${id}`, () => Promise.resolve());
    return { state: standing(await store.getPending(id), choice) };
  } catch (error) {
    logError(logger, error, 'confirm_card_failed');
    return { state: 'failed' };
  }
}
