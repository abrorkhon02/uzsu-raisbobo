import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import type { ModelClient } from '../src/model/client';
import { maxRequestCostMicroUsd } from '../src/model/spend';
import { priceFor, usageCost } from '../src/model/cost';
import { SttError, type Transcriber } from '../src/model/transcribe';
import type Anthropic from '@anthropic-ai/sdk';
import { LabRefused } from './settings';

export class LabLimitReached extends Error {
  override readonly name = 'LabLimitReached';
  constructor() {
    super('the spending limit of this lab run is reached');
  }
}

const storedSchema = z.strictObject({ day: z.string(), microUsd: z.number().int().nonnegative() });

/** The spend of one day across runs. `run` is everything the running process has spent. */
export interface DayBook {
  /** What the day has cost: earlier runs and this one. */
  total: (run: number) => number;
  keep: (dayTotal: number) => void;
}

const utcDay = (): string => new Date().toISOString().slice(0, 10);

/** Keeps the day's spend (UTC) in a file, so that a restart goes on counting. `fresh` starts the day at zero. */
export function dayBook(file: string, options: { fresh?: boolean; today?: () => string } = {}): DayBook {
  const today = options.today ?? utcDay;
  const keep = (day: string, microUsd: number): void => {
    writeFileSync(`${file}.partial`, JSON.stringify({ day, microUsd }));
    renameSync(`${file}.partial`, file);
  };
  let day = today();
  let earlier = 0;
  if (options.fresh === true) keep(day, 0);
  else {
    try {
      const stored = storedSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
      if (stored.day === day) earlier = stored.microUsd;
    } catch (error) {
      // No file is a first run; a file that cannot be read must not count as nothing spent.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new LabRefused('the spend file next to the settings cannot be read; start with --fresh-budget');
    }
  }
  return {
    total: (run) => {
      if (today() !== day) {
        day = today();
        earlier = -run;
      }
      return earlier + run;
    },
    keep: (dayTotal) => keep(day, dayTotal),
  };
}

export interface LimitedModel extends ModelClient {
  /** What has been spent: the day's total with a day book, else the run's. */
  spentMicroUsd: () => Promise<number>;
}

/**
 * Stops model calls at the limit. A call is made only when what usage_records holds since the start (and, with a day
 * book, what earlier runs of the day spent), plus the most every call in flight and this one can cost, stays within
 * it. Responses are also counted here, so a call whose usage never reached the table still counts.
 */
export function limitedModel(inner: ModelClient, options: { limitUsd: number; recordedMicroUsd: () => Promise<number>; book?: DayBook }): LimitedModel {
  const limit = Math.round(options.limitUsd * 1_000_000);
  let held = 0;
  let answered = 0;
  const book: DayBook = options.book ?? { total: (run) => run, keep: () => undefined };
  return {
    spentMicroUsd: async () => {
      const recorded = await options.recordedMicroUsd();
      return book.total(Math.max(recorded, answered));
    },
    async createMessage(params) {
      const most = maxRequestCostMicroUsd(params) + fileAllowance(params);
      const recorded = await options.recordedMicroUsd();
      // Checked and held in one step, so of two calls at the same moment the first one gets what is left.
      const spent = book.total(Math.max(recorded, answered));
      if (spent + held + most > limit) throw new LabLimitReached();
      held += most;
      try {
        // Written before the call with what is held, so a run that is killed here has counted it.
        book.keep(spent + held);
        const response = await inner.createMessage(params);
        answered += usageCost(params.model, response.usage, response.usage.server_tool_use?.web_search_requests ?? 0).costMicroUsd;
        return response;
      } catch (error) {
        // A call cut off without an HTTP answer may still be billed, so its whole hold counts as spent.
        if (typeof (error as { status?: unknown }).status !== 'number') answered += most;
        throw error;
      } finally {
        held -= most;
        book.keep(book.total(Math.max(recorded, answered)) + held);
      }
    },
  };
}

/** maxRequestCostMicroUsd leaves file contents out; each file counts here as a full 100,000 tokens at the long-prompt price. */
function fileAllowance(params: Anthropic.MessageCreateParamsNonStreaming): number {
  const files = JSON.stringify(params.messages).match(/"type":"(image|document)"/g)?.length ?? 0;
  return Math.ceil((files * 100_000 * priceFor(params.model, Number.POSITIVE_INFINITY).cacheWrite1h) / 1000);
}

/** Lets at most `limit` recordings of the run through to the speech service; the ones after that are refused unheard. */
export function limitedTranscriber(inner: Transcriber, limit: number): Transcriber {
  let sent = 0;
  const transcribe = (...[audio]: Parameters<Transcriber>): ReturnType<Transcriber> => {
    if (sent >= limit) return Promise.reject(new SttError(429));
    sent += 1;
    return inner(audio);
  };
  return Object.defineProperty(transcribe, 'keytermCount', { get: () => inner.keytermCount });
}
