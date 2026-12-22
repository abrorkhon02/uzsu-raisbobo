import type { ModelClient } from '../src/model/client';
import { maxRequestCostMicroUsd } from '../src/model/spend';
import { priceFor, usageCost } from '../src/model/cost';
import { SttError, type Transcriber } from '../src/model/transcribe';
import type Anthropic from '@anthropic-ai/sdk';

export class LabLimitReached extends Error {
  override readonly name = 'LabLimitReached';
  constructor() {
    super('the spending limit of this lab run is reached');
  }
}

export interface LimitedModel extends ModelClient {
  /** What the run has cost so far. */
  spentMicroUsd: () => Promise<number>;
}

/**
 * Stops model calls at the limit of the run. A call is made only when what usage_records holds since the start, plus
 * the most every call in flight and this one can cost, stays within it. Responses are also counted here, so a call
 * whose usage never reached the table still counts.
 */
export function limitedModel(inner: ModelClient, options: { limitUsd: number; recordedMicroUsd: () => Promise<number> }): LimitedModel {
  const limit = Math.round(options.limitUsd * 1_000_000);
  let held = 0;
  let answered = 0;
  return {
    spentMicroUsd: async () => Math.max(await options.recordedMicroUsd(), answered),
    async createMessage(params) {
      const most = maxRequestCostMicroUsd(params) + fileAllowance(params);
      const recorded = await options.recordedMicroUsd();
      // Checked and held in one step, so of two calls at the same moment the first one gets what is left.
      if (Math.max(recorded, answered) + held + most > limit) throw new LabLimitReached();
      held += most;
      try {
        const response = await inner.createMessage(params);
        answered += usageCost(params.model, response.usage, response.usage.server_tool_use?.web_search_requests ?? 0).costMicroUsd;
        return response;
      } catch (error) {
        // A call cut off without an HTTP answer may still be billed, so its whole hold counts as spent.
        if (typeof (error as { status?: unknown }).status !== 'number') answered += most;
        throw error;
      } finally {
        held -= most;
      }
    },
  };
}

/** maxRequestCostMicroUsd leaves file contents out; each file counts here as a full 100,000 tokens. */
function fileAllowance(params: Anthropic.MessageCreateParamsNonStreaming): number {
  const files = JSON.stringify(params.messages).match(/"type":"(image|document)"/g)?.length ?? 0;
  return Math.ceil((files * 100_000 * priceFor(params.model).cacheWrite1h) / 1000);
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
