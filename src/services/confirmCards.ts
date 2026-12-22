import type { Access } from '../access';
import type { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import type { PendingAction, Store } from '../store/types';
import { MAX_BATCH_CARD_STEPS, MAX_MEMBER_BATCH_CARD_STEPS } from '../tools/definitions';
import { parsePayload, type ActionPayload } from '../tools/actions';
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

/** What became of one card: done, failed, changed or handled meanwhile, or not run by this call. */
export interface ConfirmedCard {
  id: string;
  state: CardEnd;
}

export type ConfirmOutcome = { kind: 'ok'; cards: ConfirmedCard[] } | { kind: 'refused' } | { kind: 'busy' } | { kind: 'too_many' };

/**
 * Whether a card may run together with others on one press. One that deletes something, writes to people or into a chat,
 * or asks a question its press answers keeps its own press.
 */
export function runsWithOthers(payload: ActionPayload): boolean {
  switch (payload.kind) {
    case 'set_due_date':
    case 'set_state':
    case 'assign':
    case 'update_issue':
    case 'create_issue':
    case 'update_person':
    case 'notion_create_page':
    case 'notion_append':
    case 'notion_update_property':
    case 'chat_reminder':
      return true;
    case 'linear_batch':
      return payload.steps.every((step) => step.action !== 'comment');
    case 'meeting_create':
      return payload.invitees.length === 0;
    case 'add_comment':
    case 'linear_invite':
    case 'save_fact':
    case 'forget_message':
    case 'create_poll':
    case 'close_poll':
    case 'pin_message':
    case 'unpin_message':
    case 'send_idea':
    case 'meeting_update':
    case 'meeting_cancel':
      return false;
  }
}

/** What a card that this call did not run has come to. */
function standing(row: PendingAction | null): CardEnd {
  switch (row?.state) {
    case 'done':
      return 'done';
    case 'failed':
    case 'interrupted':
      return 'failed';
    case 'pending':
    case undefined:
      return 'refused';
    default:
      return 'changed';
  }
}

/**
 * Presses "Do it" on several cards of the person's private chat, in order and one at a time. Every card goes through
 * `ActionService.press`, so each has the fresh access checks and the one claim of a press in Telegram, and one that
 * fails stops no other. Two calls of one person run one after the other; a card that has already ended answers how it
 * ended and never runs again.
 */
export async function confirmCards(deps: ConfirmDeps, userId: number, ids: readonly string[]): Promise<ConfirmOutcome> {
  const tier = await deps.access.provenTier(userId, { fresh: true });
  if (tier === null) return { kind: 'busy' };
  if (tier.kind === 'none') return { kind: 'refused' };
  if (ids.length > (tier.kind === 'exec' ? MAX_BATCH_CARD_STEPS : MAX_MEMBER_BATCH_CARD_STEPS)) return { kind: 'too_many' };
  return deps.lock.run(`confirm:${userId}`, async () => {
    const cards: ConfirmedCard[] = [];
    for (const id of ids) cards.push({ id, state: await confirmCard(deps, userId, id) });
    return { kind: 'ok' as const, cards };
  });
}

async function confirmCard({ actions, store, lock, logger, stopping }: ConfirmDeps, userId: number, id: string): Promise<CardEnd> {
  // Not started, so the card still waits and a later call can run it.
  if (stopping()) return 'failed';
  try {
    const row = await store.getPending(id);
    // Another person's card, or one in a group, answers like one that does not exist.
    if (row === null || row.telegramUserId !== userId || row.chatId !== userId || row.cardMessageId === null) return 'refused';
    if (row.state === 'pending') {
      const payload = parsePayload(row.payload);
      if (payload === null || !runsWithOthers(payload)) return 'refused';
      const { after } = await actions.press({ fromId: userId, chatId: row.chatId, messageId: row.cardMessageId, choice: 'do', id });
      const end = after === undefined ? undefined : await lock.run(`action:${id}`, after);
      if (end !== undefined) return end;
    }
    // A press beside this call may still be at work on it.
    await lock.run(`action:${id}`, () => Promise.resolve());
    return standing(await store.getPending(id));
  } catch (error) {
    logError(logger, error, 'confirm_card_failed');
    return 'failed';
  }
}
