import { Prisma } from '@prisma/client';
import { GrammyError, HttpError } from 'grammy';
import { MeetingError } from '../calendar/meetings';
import { LinearError } from '../linear/types';
import { NotionError } from '../notion/types';
import type { PendingAction } from '../store/types';
import type { CardNote, InviteTargetResult, IssuesItemResult } from '../tools/actions';

// The one owner of what a pressed card answers in the Mini App: the press, a second call and a card found already ended
// all read it here.

const CARD_ENDS = ['done', 'partly', 'unconfirmed', 'failed', 'changed', 'refused', 'skipped', 'expired'] as const;

/**
 * How a card ended. `partly`: some of its changes were made. `unconfirmed`: the change was possibly made, so asking again
 * could make it twice. `failed`: nothing was made. `changed`: what the card showed is no longer so. `refused`: the asker
 * may not run it any more. `skipped`: the asker cancelled it. `expired`: nobody pressed it in time.
 */
export type CardEnd = (typeof CARD_ENDS)[number];

/** What is known of a card that ended. */
export interface EndedCard {
  state: 'done' | 'failed' | 'unconfirmed' | 'interrupted' | 'cancelled' | 'expired';
  note?: CardNote | undefined;
  /** What became of each change of a card that makes several: the steps of a list, or the targets of an invite. A step the asker left out does not count. */
  parts?: readonly (IssuesItemResult['state'] | InviteTargetResult['outcome'])[] | undefined;
  /** Of a card cancelled because its asker may not run it: whether Telegram said so, or could not be asked. */
  access?: 'refused' | 'unknown';
}

/** The notes of a card whose target is no longer what the card showed. */
const CHANGED_NOTES: readonly CardNote[] = ['field', 'page', 'stale', 'missing', 'changed', 'gone', 'closed'];

/** The notes of an invite that sent nothing: the address has an account or an open invite by now. */
const NOT_INVITED_NOTES: readonly CardNote[] = ['pending', 'existing'];

export function cardEnd({ state, note, parts: all = [], access }: EndedCard): CardEnd {
  const parts = all.filter((part) => part !== 'left_out');
  if (access !== undefined) return access === 'refused' ? 'refused' : 'failed';
  if (state === 'expired') return 'expired';
  if (state === 'cancelled') return 'changed';
  const made = parts.filter((part) => part === 'done' || part === 'added' || part === 'already').length;
  if (made > 0) return made === parts.length ? 'done' : 'partly';
  if (state === 'done') return note === 'partial' ? 'partly' : note !== undefined && NOT_INVITED_NOTES.includes(note) ? 'changed' : 'done';
  if (parts.some((part) => part === 'unknown' || part === 'unconfirmed')) return 'unconfirmed';
  // A run that stopped with every part accounted for made nothing; without parts, what it did is not known.
  if (state === 'unconfirmed' || (state === 'interrupted' && parts.length === 0)) return 'unconfirmed';
  return note !== undefined && CHANGED_NOTES.includes(note) ? 'changed' : 'failed';
}

/** Kept as the end of a card that a corrected one took the place of; as an end it is `changed`. */
export const REPLACED = 'replaced';

const keptEnd = (payload: unknown): unknown => (payload as { end?: unknown } | null)?.end;

/** Whether a corrected card took the place of this one. */
export const wasReplaced = ({ state, payload }: Pick<PendingAction, 'state' | 'payload'>): boolean => state === 'cancelled' && keptEnd(payload) === REPLACED;

/**
 * The end of a card whose row has left `pending`; null while it runs. The run leaves its end in place of the payload it
 * clears. A failed row without one lost its reason, so it does not claim that nothing was made.
 */
export function storedEnd({ state, payload }: PendingAction): CardEnd | null {
  const kept = keptEnd(payload);
  const end = CARD_ENDS.find((known) => known === kept);
  if (end !== undefined) return end;
  if (state === 'pending' || state === 'running') return null;
  // The press of Cancel clears the payload in the same write; every other cancel leaves its end, or for a moment the payload.
  if (state === 'cancelled' && Object.keys(payload ?? {}).length === 0) return 'skipped';
  return cardEnd({ state: state === 'failed' ? 'unconfirmed' : state });
}

/** A write that was made, although a later step of it failed and what was made could not be taken back. */
export class WriteStands extends Error {
  constructor(cause: unknown) {
    super('the write was made and could not be taken back', { cause });
    this.name = 'WriteStands';
  }
}

/** Whether the database broke off without saying what became of the query: Prisma's connection errors (P1xxx) and those it does not know. */
function databaseLost(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code.startsWith('P1');
  return error instanceof Prisma.PrismaClientUnknownRequestError || error instanceof Prisma.PrismaClientInitializationError || error instanceof Prisma.PrismaClientRustPanicError;
}

/** Whether a write that ended in this error may have been made all the same: its answer was lost, or the service broke off. */
export function mayHaveLanded(error: unknown): boolean {
  const unclear = (status: number | undefined): boolean => status === undefined || status < 400 || status >= 500;
  if (error instanceof WriteStands || databaseLost(error)) return true;
  if (error instanceof LinearError) return error.mayHaveWritten;
  if (error instanceof GrammyError) return unclear(error.error_code);
  if (error instanceof NotionError) return unclear(error.status);
  if (error instanceof MeetingError) return error.code === 'google' && unclear(error.status);
  // Google's client passes a failed or timed-out request on as `fetch` threw it.
  return error instanceof HttpError || (error instanceof Error && ['TypeError', 'TimeoutError', 'AbortError'].includes(error.name));
}
