import type { Access } from '../access';
import type { KeyedLock } from '../keyedLock';
import type { InviteShare } from '../positions/inviteService';
import { logError, type Logger } from '../logger';
import { messageOrigins, type ChatMemory } from '../memory/chatMemory';
import { newDecision, originsJudge, type AnswerOrigins, type OriginsJudge, type PageVerdict } from '../pages/pageAccess';
import type { PendingAction, Store } from '../store/types';
import { MAX_BATCH_CARD_STEPS, MAX_MEMBER_BATCH_CARD_STEPS } from '../tools/definitions';
import { asksWhichYes, missingNames, namesSteps, parsePayload, runsWithOthers } from '../tools/actions';
import type { ActionService, PressResult } from './actions';
import { restoredBy, storedEnd, type CardEnd } from './cardEnd';

export interface ConfirmDeps {
  actions: Pick<ActionService, 'press' | 'undoable'>;
  store: Pick<Store, 'getPending' | 'getChatMessage'>;
  access: Access;
  /** The source checks a card drawn from other chats is judged by. */
  memory: Pick<ChatMemory, 'readsOn'>;
  /** The lock the card buttons in Telegram run under. */
  lock: KeyedLock;
  logger: Logger;
  /** Whether the server is stopping: no further card is started then. */
  stopping: () => boolean;
}

/**
 * The cards of one call, by id: those to run together, in order, and those to cancel; or one card pressed on its own.
 * `without` gives the step numbers to leave out, by the id of the linear_batch card they are on. `undo` takes back what
 * one card deleted.
 */
export type PressedCards = (({ cards: readonly string[]; skip: readonly string[] } | { own: string }) & { without?: ReadonlyMap<string, readonly number[]> }) | { undo: string };

/** Do it as one of several, Do it on one card alone, or Cancel. */
type Press = 'do' | 'own' | 'no';

/** What became of one card: how it ended, `running` while another press is at work on it, `refused` when this call may not press it. */
export interface ConfirmedCard {
  id: string;
  state: CardEnd | 'running';
  /** On a failed card that was never started, because the server is stopping or a check or a source lookup failed: it still waits and can be pressed again. */
  again?: true;
  /** On a card that made an invite: what the app sends on. It holds the code, so it is told by this answer alone. */
  invite?: InviteShare;
  /** On a card that waits with a task for several people half made: its main task, and whose part is missing. */
  half?: { identifier: string; missing: string[] };
  /** On a card that deleted tasks: they may be taken back for a minute. */
  undo?: true;
  /** On such a card after Undo brought back only a part. */
  restored?: 'part';
}

/** What a waiting card has made of a task for several people, once a run could not make all of it. */
function halfOf(row: PendingAction | null): Pick<ConfirmedCard, 'half'> {
  const payload = row?.state === 'pending' ? parsePayload(row.payload) : null;
  if (payload?.kind !== 'linear_batch' || payload.main?.tried !== true || payload.main.made === undefined) return {};
  return { half: { identifier: payload.main.made.identifier, missing: missingNames(payload) } };
}

export type ConfirmOutcome = { kind: 'ok'; cards: ConfirmedCard[] } | { kind: 'refused' } | { kind: 'busy' } | { kind: 'too_many' } | { kind: 'no_such_step' };

/** What a card that this call did not press itself has come to. `refused`: whether its press was, by the rule and not for a failed check or another press at work. */
function standing(row: PendingAction | null, refused: boolean): Omit<ConfirmedCard, 'id'> {
  if (row?.state === 'pending') return refused ? { state: 'refused' } : { state: 'failed', again: true, ...halfOf(row) };
  if (row === null) return { state: 'refused' };
  return { state: storedEnd(row) ?? 'running' };
}

/**
 * Presses "Do it" on several cards of the person's private chat, in order and one at a time, after "Cancel" on those to
 * skip; or "Do it" on one card alone, which may be of a kind that keeps its own press. Every card goes through
 * `ActionService.press`, so each has the fresh access checks and the one claim of a press in Telegram, and one that
 * fails stops no other. Two calls of one person run one after the other; a card that has already ended answers how it
 * ended and never runs again. A step number to leave out that a waiting card does not have refuses the whole call before
 * any card is pressed. A waiting card is pressed only while the chats it was drawn from are open to the person
 * (`shutAnswer`); a press in Telegram, where its message shows the text, does not ask that.
 */
export async function confirmCards(deps: ConfirmDeps, userId: number, asked: PressedCards): Promise<ConfirmOutcome> {
  const tier = await deps.access.provenTier(userId, { fresh: true });
  if (tier === null) return { kind: 'busy' };
  if (tier.kind === 'none') return { kind: 'refused' };
  if ('undo' in asked) return deps.lock.run(`confirm:${userId}`, async () => ({ kind: 'ok' as const, cards: [{ id: asked.undo, ...(await undoCard(deps, userId, asked.undo)) }] }));
  const pressed = 'own' in asked ? { cards: [asked.own], skip: [], yes: 'own' as const } : { ...asked, yes: 'do' as const };
  const most = tier.kind === 'exec' ? MAX_BATCH_CARD_STEPS : MAX_MEMBER_BATCH_CARD_STEPS;
  if (pressed.cards.length > most || pressed.skip.length > most) return { kind: 'too_many' };
  const without = asked.without ?? new Map<string, readonly number[]>();
  return deps.lock.run(`confirm:${userId}`, async () => {
    const judge = originsJudge(() => newDecision(deps), userId);
    for (const [id, steps] of without) {
      const row = await deps.store.getPending(id);
      // A card that is not this person's to press, or has ended, answers for itself below.
      if (row === null || !ownCard(row, userId) || row.state !== 'pending') continue;
      const payload = parsePayload(row.payload);
      if (payload !== null && !namesSteps(payload, steps) && (await shutAnswer(deps, row, judge)) === null) return { kind: 'no_such_step' as const };
    }
    const pressAll = async (ids: readonly string[], press: Press): Promise<ConfirmedCard[]> => {
      const cards: ConfirmedCard[] = [];
      for (const id of ids) cards.push({ id, ...(await pressCard(deps, userId, id, press, judge, without.get(id))) });
      return cards;
    };
    const skipped = await pressAll(pressed.skip, 'no');
    return { kind: 'ok' as const, cards: [...(await pressAll(pressed.cards, pressed.yes)), ...skipped] };
  });
}

/** Whether this is a posted card of the person's private chat. */
function ownCard(row: PendingAction, userId: number): row is PendingAction & { cardMessageId: number } {
  return row.telegramUserId === userId && row.chatId === userId && row.cardMessageId !== null;
}

/**
 * Whether the chats a posted card was drawn from are open to the person `judge` judges for now, by the rule of its row in
 * the history. A card without a row counts as closed, unless the caller knows what it was drawn from (`posted`).
 */
export async function judgeCard(store: Pick<Store, 'getChatMessage'>, row: PendingAction & { cardMessageId: number }, judge: OriginsJudge, posted?: AnswerOrigins): Promise<PageVerdict> {
  const stored = await store.getChatMessage(row.chatId, null, row.cardMessageId);
  const origins = stored === null ? posted : messageOrigins(stored);
  return origins === undefined ? 'closed' : judge(origins);
}

/**
 * What a waiting card answers that was drawn from chats not proven open to the person now: as another person's card once
 * they are closed, as after any check that failed while that is not known. Null when it may be pressed.
 */
async function shutAnswer({ store }: Pick<ConfirmDeps, 'store'>, row: PendingAction & { cardMessageId: number }, judge: OriginsJudge): Promise<Omit<ConfirmedCard, 'id'> | null> {
  const verdict = await judgeCard(store, row, judge);
  return verdict === 'open' ? null : verdict === 'closed' ? { state: 'refused' } : { state: 'failed', again: true };
}

/** Undo on a card that deleted tasks, by the same press as its button in Telegram. */
async function undoCard({ actions, store, lock, logger }: ConfirmDeps, userId: number, id: string): Promise<Omit<ConfirmedCard, 'id'>> {
  try {
    const row = await store.getPending(id);
    if (row === null || !ownCard(row, userId)) return { state: 'refused' };
    const { after } = await actions.press({ fromId: userId, chatId: row.chatId, messageId: row.cardMessageId, choice: 'un', id });
    if (after === undefined) return { state: 'refused' };
    const end = await lock.run(`action:${id}`, after);
    const { restored } = restoredBy(await store.getPending(id));
    // All of it is back, whichever surface brought it: this press says so too.
    if (restored === 'all') return { state: 'done' };
    return { state: end === 'again' || end === 'told' || !end ? 'expired' : end, ...(restored === 'part' ? { restored } : {}), ...(actions.undoable(id) ? { undo: true as const } : {}) };
  } catch (error) {
    logError(logger, error, 'undo_card_failed');
    return { state: 'unconfirmed' };
  }
}

async function pressCard({ actions, store, lock, logger, stopping }: ConfirmDeps, userId: number, id: string, press: Press, judge: OriginsJudge, leaveOut: readonly number[] = []): Promise<Omit<ConfirmedCard, 'id'>> {
  if (stopping()) return { state: 'failed', again: true };
  let invite: InviteShare | undefined;
  const pressOnce = (row: PendingAction, messageId: number): Promise<PressResult> =>
    actions.press({ fromId: userId, chatId: row.chatId, messageId, choice: press === 'no' ? 'no' : 'do', id, shared: (made) => (invite = made), ...(leaveOut.length === 0 ? {} : { leaveOut }) });
  try {
    const row = await store.getPending(id);
    // Another person's card, or one in a group, answers like one that does not exist.
    if (row === null || !ownCard(row, userId)) return { state: 'refused' };
    let beside = row.state === 'running';
    let refused = false;
    if (row.state === 'pending') {
      const payload = parsePayload(row.payload);
      if (payload === null || (press === 'do' && !runsWithOthers(payload)) || (press === 'own' && asksWhichYes(payload))) return { state: 'refused' };
      const shut = await shutAnswer({ store }, row, judge);
      if (shut !== null) return shut;
      const { after, unproven, taken } = await pressOnce(row, row.cardMessageId);
      const end = after === undefined ? undefined : await lock.run(`action:${id}`, after);
      if (end) return end === 'again' || end === 'told' ? { state: 'failed', again: true, ...halfOf(await store.getPending(id)) } : { state: end, ...(invite === undefined ? {} : { invite }), ...(actions.undoable(id) ? { undo: true as const } : {}) };
      beside = taken === true;
      refused = !beside && unproven !== true;
    }
    // A press beside this call may still be at work on it.
    await lock.run(`action:${id}`, () => Promise.resolve());
    let left = await store.getPending(id);
    // That press gave the card back, so it waits: a cancel can still be made.
    if (beside && left?.state === 'pending') {
      const shut = await shutAnswer({ store }, row, judge);
      if (shut !== null) return shut;
    }
    if (beside && press === 'no' && left?.state === 'pending') {
      const { after, unproven, taken } = await pressOnce(row, row.cardMessageId);
      if (after !== undefined) await lock.run(`action:${id}`, after);
      refused = taken !== true && unproven !== true;
      left = await store.getPending(id);
    }
    return standing(left, refused);
  } catch (error) {
    logError(logger, error, 'confirm_card_failed');
    const row = await store.getPending(id).catch(() => undefined);
    // Unread, the card may have run: the answer must not invite to ask for the change again.
    return row === undefined ? { state: 'unconfirmed' } : standing(row, false);
  }
}
