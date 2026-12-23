import type Anthropic from '@anthropic-ai/sdk';
import { berlinMonthStart, type Clock } from '../clock';
import { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import type { SpendPool, Store, UsageEntry } from '../store/types';
import { maxInputRate, priceFor, WEB_SEARCH_MICRO_USD } from './cost';
import { readTools } from '../tools/groups';
import { fileTokenBound, type AttachedFile } from './files';

/**
 * Input tokens the API may add around a request (tool framing, role
 * markers), on top of the bound taken from the request's own size.
 */
export const REQUEST_OVERHEAD_TOKENS = 1000;

/** Input tokens one web search may add: its results are re-read on every server-side iteration of the call. */
export const WEB_SEARCH_RESULT_TOKENS = 25_000;

/**
 * The most one request is expected to cost, in micro-USD, before it is sent.
 * Input without files is bounded by the UTF-8 size of the serialised request
 * at one token per byte (no token is shorter than a byte), plus a fixed
 * overhead, every token priced at the dearest input or cache write rate;
 * output is `max_tokens` at the output rate. Files are priced on their own: a
 * text file at one token a character, which is above what ordinary text
 * takes but no bound for every script, since a character can be several bytes.
 * A deferred tool is counted once a message loads it; until then the model does not read it.
 * Each allowed search adds WEB_SEARCH_RESULT_TOKENS of input and its fee.
 */
export function maxRequestCostMicroUsd(params: Anthropic.MessageCreateParamsNonStreaming, files: readonly AttachedFile[] = []): number {
  const read = params.tools === undefined ? params : { ...params, tools: readTools(params.tools, params.messages) };
  // The content of a file is priced by its pixels, pages or characters (fileTokenBound), so it is left out of the byte count.
  const text = JSON.stringify(read, (_key, value: unknown) => (isFileSource(value) ? { ...value, data: '' } : value));
  const searches = maxSearches(params);
  const inputTokens =
    Buffer.byteLength(text, 'utf8') + REQUEST_OVERHEAD_TOKENS + files.reduce((sum, file) => sum + fileTokenBound(file), 0) + searches * WEB_SEARCH_RESULT_TOKENS;
  const price = priceFor(params.model, inputTokens);
  const inputRate = maxInputRate(price);
  return Math.ceil((inputTokens * inputRate + params.max_tokens * price.output) / 1000) + searches * WEB_SEARCH_MICRO_USD;
}

/** The searches a request may make: the `max_uses` of its web search tool. */
function maxSearches(params: Anthropic.MessageCreateParamsNonStreaming): number {
  return (params.tools ?? []).reduce((sum, tool) => (tool.type === 'web_search_20250305' ? sum + (tool.max_uses ?? 0) : sum), 0);
}

/** The source of an image or document block: base64, or the text of a file. */
function isFileSource(value: unknown): value is { type: 'base64' | 'text'; data: string } {
  if (typeof value !== 'object' || value === null) return false;
  const { type, data } = value as { type?: unknown; data?: unknown };
  return (type === 'base64' || type === 'text') && typeof data === 'string';
}

/** A hold on part of a pool for one model call; release it once the call's usage is recorded or the call failed. */
export interface Reservation {
  /**
   * The clock reading the pool was checked at. The call's usage is booked at
   * this instant, so it lands in the month the call was admitted against.
   */
  readonly at: Date;
  release(): void;
}

/**
 * Why a reservation was refused. `spent`: stored and unrecorded spend plus
 * this call exceed the pool by themselves. `held`: they fit, and only the
 * holds of other calls in flight push it over, so the call may fit once those
 * finish.
 */
export type ReservationRefusal = 'spent' | 'held';

export interface SpendLedgerOptions {
  store: Pick<Store, 'costSince' | 'recordUsage'>;
  clock: Clock;
  logger: Logger;
  /** The monthly pools in USD. */
  budgetsUsd: Readonly<Record<SpendPool, number>>;
}

/**
 * The one spend guard of the process. A pool's spend this Berlin month is
 * what the store holds, plus usage the store did not take yet, plus the
 * maximum cost of every model call in flight. A call is made only after its
 * own maximum cost fits under the pool.
 */
export class SpendLedger {
  private readonly budgetMicroUsd: Record<SpendPool, number>;
  /** Usage the store did not take yet, oldest first. */
  private readonly unrecorded: UsageEntry[] = [];
  private readonly reserved: Record<SpendPool, number> = { exec: 0, member: 0 };
  /** Per pool: a reservation check never interleaves with a flush, so no spend is missed between the two. */
  private readonly lock = new KeyedLock();

  constructor(private readonly options: SpendLedgerOptions) {
    this.budgetMicroUsd = {
      exec: Math.round(options.budgetsUsd.exec * 1_000_000),
      member: Math.round(options.budgetsUsd.member * 1_000_000),
    };
  }

  /**
   * Holds `maxCostMicroUsd` of the pool for one call, or returns the reason
   * of the refusal when recorded, unrecorded and reserved spend plus this
   * call would exceed it. The month checked is the one of the clock reading
   * the reservation carries as `at`.
   */
  reserve(pool: SpendPool, maxCostMicroUsd: number): Promise<Reservation | ReservationRefusal> {
    // The bot runs as one PM2 process, so an in-process reservation covers every caller.
    return this.lock.run(pool, async () => {
      const at = this.options.clock();
      const stored = await this.options.store.costSince(berlinMonthStart(at), pool);
      const spent = stored + this.pendingMicroUsd(pool) + maxCostMicroUsd;
      if (spent > this.budgetMicroUsd[pool]) {
        const event = pool === 'member' ? 'member_budget_reached' : 'budget_reached';
        this.options.logger.warn({ event }, `monthly ${pool} budget reached`);
        return 'spent';
      }
      if (spent + this.reserved[pool] > this.budgetMicroUsd[pool]) {
        this.options.logger.info({ event: 'budget_held', pool }, `monthly ${pool} budget held by calls in flight`);
        return 'held';
      }
      this.reserved[pool] += maxCostMicroUsd;
      let held = true;
      return {
        at,
        release: () => {
          if (!held) return;
          held = false;
          this.reserved[pool] -= maxCostMicroUsd;
        },
      };
    });
  }

  /**
   * Keeps the usage of one response and writes what its pool holds; false
   * when the store refused it (it stays in memory and counts against the pool).
   */
  record(entry: UsageEntry): Promise<boolean> {
    this.unrecorded.push(entry);
    return this.flush(entry.pool);
  }

  /**
   * Writes the unrecorded usage of one pool, oldest first; true when none of
   * that pool is left. An entry leaves memory only after its own insert
   * succeeded. Another pool's stuck entry is not tried, so it never blocks.
   */
  flush(pool: SpendPool): Promise<boolean> {
    return this.lock.run(pool, async () => {
      for (let entry = this.nextOf(pool); entry; entry = this.nextOf(pool)) {
        try {
          await this.options.store.recordUsage(entry);
        } catch (error) {
          logError(this.options.logger, error, 'usage_record_failed');
          return false;
        }
        this.unrecorded.splice(this.unrecorded.indexOf(entry), 1);
      }
      return true;
    });
  }

  private nextOf(pool: SpendPool): UsageEntry | undefined {
    return this.unrecorded.find((entry) => entry.pool === pool);
  }

  private pendingMicroUsd(pool: SpendPool): number {
    return this.unrecorded.reduce((sum, entry) => (entry.pool === pool ? sum + entry.costMicroUsd : sum), 0);
  }
}
