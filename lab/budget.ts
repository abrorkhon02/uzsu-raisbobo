import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import type { ModelClient } from '../src/model/client';
import { maxRequestCostMicroUsd } from '../src/model/spend';
import { usageCost } from '../src/model/cost';
import { MAX_PDF_PAGES, type AttachedFile } from '../src/model/files';
import { SttError, type Transcriber } from '../src/model/transcribe';
import type Anthropic from '@anthropic-ai/sdk';
import { LabRefused } from './settings';

export class LabLimitReached extends Error {
  override readonly name = 'LabLimitReached';
  constructor() {
    super('the spending limit of this lab run is reached');
  }
}

const storedSchema = z.strictObject({
  day: z.string(),
  microUsd: z.number().int().nonnegative(),
  recordings: z.number().int().nonnegative().default(0),
});

/** The spend and the recordings of one day across runs. `run` is everything the running process has spent. */
export interface DayBook {
  /** What the day has cost: earlier runs and this one. */
  total: (run: number) => number;
  keep: (dayTotal: number) => void;
  /** Counts one more recording of the day, before it is sent; false when the day already has `limit` of them. */
  takeRecording: (limit: number) => boolean;
}

const utcDay = (): string => new Date().toISOString().slice(0, 10);

/** Keeps the day's spend and recordings (UTC) in a file, so that a restart goes on counting. `fresh` starts the day at zero. */
export function dayBook(file: string, options: { fresh?: boolean; today?: () => string } = {}): DayBook {
  const today = options.today ?? utcDay;
  let day = today();
  let earlier = 0;
  let spent = { day, microUsd: 0 };
  let heard = { day, recordings: 0 };
  const write = (): void => {
    const now = today();
    const stored = { day: now, microUsd: spent.day === now ? spent.microUsd : 0, recordings: heard.day === now ? heard.recordings : 0 };
    writeFileSync(`${file}.partial`, JSON.stringify(stored));
    renameSync(`${file}.partial`, file);
  };
  if (options.fresh === true) write();
  else {
    try {
      const stored = storedSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
      if (stored.day === day) {
        earlier = stored.microUsd;
        spent = { day, microUsd: stored.microUsd };
        heard = { day, recordings: stored.recordings };
      }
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
    keep: (dayTotal) => {
      spent = { day, microUsd: dayTotal };
      write();
    },
    takeRecording: (limit) => {
      const now = today();
      if (heard.day !== now) heard = { day: now, recordings: 0 };
      if (heard.recordings >= limit) return false;
      heard.recordings += 1;
      write();
      return true;
    },
  };
}

export interface LimitedModel extends ModelClient {
  /** The day's total of what has been spent. */
  spentMicroUsd: () => number;
}

/**
 * Stops model calls at the limit. A call is made only when what this run has been answered, what earlier runs of the day
 * spent, and the most every call in flight and this one can cost stay within it.
 */
export function limitedModel(inner: ModelClient, options: { limitUsd: number; book: DayBook }): LimitedModel {
  const limit = Math.round(options.limitUsd * 1_000_000);
  const { book } = options;
  let held = 0;
  let answered = 0;
  return {
    spentMicroUsd: () => book.total(answered),
    async createMessage(params) {
      const most = maxRequestCostMicroUsd(params, heldFiles(params));
      // Checked and held in one step, so of two calls at the same moment the first one gets what is left.
      const spent = book.total(answered);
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
        book.keep(book.total(answered) + held);
      }
    },
  };
}

/** The longest file the app takes: a PDF of the most pages any tier may send. */
const LONGEST_FILE: AttachedFile = { kind: 'pdf', data: '', pages: Math.max(...Object.values(MAX_PDF_PAGES)) };

/**
 * Each file of a request, whatever it is, is held as the longest one. That is above the long-prompt threshold, so a
 * request with a file is priced at the long-prompt rate as a whole.
 */
function heldFiles(params: Anthropic.MessageCreateParamsNonStreaming): AttachedFile[] {
  const files = JSON.stringify(params.messages).match(/"type":"(image|document)"/g)?.length ?? 0;
  return Array<AttachedFile>(files).fill(LONGEST_FILE);
}

/** Lets at most `limit` recordings of the day through to the transcriber; the ones after that are refused unheard. */
export function limitedTranscriber(inner: Transcriber, limit: number, book: DayBook): Transcriber {
  const transcribe = (...[audio]: Parameters<Transcriber>): ReturnType<Transcriber> => (book.takeRecording(limit) ? inner(audio) : Promise.reject(new SttError(429)));
  return Object.defineProperty(transcribe, 'keytermCount', { get: () => inner.keytermCount });
}
