import type { ModelClient } from '../model/client';
import { usageCost } from '../model/cost';
import { maxRequestCostMicroUsd, type SpendLedger } from '../model/spend';
import type { CodeModelCall } from './agent';

/** Raised when the spend guard refuses a call; the sub-agent run ends and the asker gets the plain failure notice. */
export class CodeCallSkipped extends Error {
  override readonly name = 'CodeCallSkipped';
}

/** One model call of the code sub-agent, under the spend pool of the asker. */
export function spentModelCall(model: ModelClient, spend: SpendLedger): CodeModelCall {
  return async (request, payer) => {
    if (!(await spend.flush(payer.pool))) throw new CodeCallSkipped('usage_unrecorded');
    const reservation = await spend.reserve(payer.pool, maxRequestCostMicroUsd(request));
    if (reservation === 'held' || reservation === 'spent') throw new CodeCallSkipped(`budget_${reservation}`);
    try {
      const response = await model.createMessage(request);
      const { counts, costMicroUsd } = usageCost(request.model, response.usage);
      await spend.record({ at: reservation.at, pool: payer.pool, telegramUserId: payer.userId, model: request.model, ...counts, costMicroUsd });
      return response;
    } finally {
      reservation.release();
    }
  };
}
