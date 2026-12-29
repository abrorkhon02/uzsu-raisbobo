import { Prisma } from '@prisma/client';
import { GrammyError, HttpError } from 'grammy';
import { z } from 'zod';
import { MeetingError } from '../calendar/meetings';
import { LinearError } from '../linear/types';
import { NotionError } from '../notion/types';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { PendingAction, Store } from '../store/types';
import { MAX_BATCH_CARD_STEPS } from '../tools/definitions';
import type { CardNote, TargetResult, IssuesItemResult } from '../tools/actions';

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
  parts?: readonly (IssuesItemResult['state'] | TargetResult['outcome'])[] | undefined;
  /** Of a card cancelled because its asker may not run it: whether Telegram said so, or could not be asked. */
  access?: 'refused' | 'unknown';
}

/** The notes of a card whose target is no longer what the card showed. */
const CHANGED_NOTES: readonly CardNote[] = ['field', 'page', 'stale', 'missing', 'changed', 'gone', 'closed', 'link_gone'];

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

const cardResultSchema = z.object({
  /** What was to happen and where, as `CardItem.what`. */
  what: z.string(),
  /** What it is about, as `CardItem.title`, cut as the result in the chat cuts it. */
  title: z.string(),
  /** The key of the Linear issue it changed or made. */
  identifier: z.string().optional(),
  /** The page the Open button of the result in the chat leads to. */
  url: z.string().optional(),
  /** When a saved routine runs next, an ISO UTC string. */
  next: z.string().optional(),
  /** `not_run`: the run stopped before it. */
  state: z.enum(['done', 'failed', 'unconfirmed', 'not_run']),
  /** Why it is not done, in the words of the result in the chat. */
  sentence: z.string().optional(),
  /** Of an invite: what it did, so that the app words its closing line. `nothing`: all was so already, whatever `state` says. */
  did: z.enum(['invited', 'added', 'nothing']).optional(),
  /** Of one person's part of a task for several people: who that is, so that the app words its closing line. */
  person: z.string().optional(),
});

/** What became of one action of a card that ended. Plain text without an e-mail address. */
export type CardResult = z.infer<typeof cardResultSchema>;

/** What the row of a finished card keeps in place of its payload. */
export const endedFields = {
  /** How the card ended, as `Store.clearPayload` keeps it on other cards. */
  end: z.string().optional(),
  /** The id of the card that took its place, with the end REPLACED. */
  by: z.string().optional(),
  /** How many steps a linear_batch card had, those left out included: only an exec is told the results of one above a member's limit. */
  steps: z.number().int().positive().optional(),
  /** Of a card of somebody who left: the departure it stands for from the press on. */
  departure: z.string().optional(),
  /** Of such a card that ended nothing: why, for the app to say. */
  note: z.string().optional(),
  /** One per action that was not left out; absent for a card whose results are not told. */
  results: z.array(cardResultSchema).max(MAX_BATCH_CARD_STEPS).optional(),
  /** On a card that deleted tasks, once Undo brought back all of them or only a part. */
  restored: z.enum(['all', 'part']).optional(),
};
const endedSchema = z.object(endedFields);
export type EndedRow = z.infer<typeof endedSchema>;

/** The results a finished card's row keeps; null for a row that keeps none. */
export function keptResults({ state, payload }: Pick<PendingAction, 'state' | 'payload'>): (EndedRow & { results: CardResult[] }) | null {
  if (state === 'pending' || state === 'running') return null;
  const kept = endedSchema.safeParse(payload);
  return kept.success && kept.data.results !== undefined ? { ...kept.data, results: kept.data.results } : null;
}

/** What Undo brought back of a card that deleted tasks. */
export const restoredBy = (row: Pick<PendingAction, 'payload'> | null): Pick<EndedRow, 'restored'> => {
  const kept = endedSchema.safeParse(row?.payload);
  return kept.success && kept.data.restored !== undefined ? { restored: kept.data.restored } : {};
};

/** What a run tells of its results. An error in building it is logged by class and costs the results, never the end of the card. */
export function builtResults<T>(logger: Logger, build: () => T | null): T | null {
  try {
    return build();
  } catch (error) {
    logError(logger, error, 'card_results_failed');
    return null;
  }
}

/**
 * Ends a running row as `outcome`, with `kept` in place of its payload in the same write. True when the row holds it.
 * When that write fails the row is ended without it, and the payload of a done or failed one is still to be cleared.
 * Never rejects.
 */
export async function finishKeeping(
  { store, clock, logger }: { store: Store; clock: Clock; logger: Logger },
  id: string,
  outcome: 'done' | 'failed' | 'interrupted',
  kept: EndedRow,
): Promise<boolean> {
  try {
    if (await store.finishWithResult(id, outcome, clock(), kept)) return true;
  } catch (error) {
    logError(logger, error, 'result_keep_failed');
  }
  try {
    if (outcome === 'interrupted') await store.interruptPending(id, clock());
    else await store.finishPending(id, outcome, clock());
  } catch (error) {
    logError(logger, error, 'pending_finish_failed');
  }
  return false;
}

/** Kept as the end of a card that a corrected one took the place of; as an end it is `changed`. */
export const REPLACED = 'replaced';

const keptEnd = (payload: unknown): unknown => (payload as { end?: unknown } | null)?.end;

/** Whether a corrected card took the place of this one. */
export const wasReplaced = ({ state, payload }: Pick<PendingAction, 'state' | 'payload'>): boolean => state === 'cancelled' && keptEnd(payload) === REPLACED;

/** The card that took the place of a replaced one; undefined for any other card, and for a row that does not name it. */
export function replacedBy(row: Pick<PendingAction, 'state' | 'payload'>): string | undefined {
  const by = wasReplaced(row) ? (row.payload as { by?: unknown }).by : undefined;
  return typeof by === 'string' ? by : undefined;
}

/** How a card that was pressed to run stands: that it runs, or how its run ended. Null for one that waits, or ended without a run. */
export function pressedEnd(row: PendingAction): CardEnd | 'running' | null {
  if (row.state === 'pending' || row.state === 'cancelled' || row.state === 'expired') return null;
  return storedEnd(row) ?? 'running';
}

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
