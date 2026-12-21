import { TIER_RANK, type Access } from '../access';
import type { AnswerRank } from '../store/types';

/**
 * Who an answer is for. `origin`: the chat a Telegram turn came from, answered at the rank the turn was admitted under; the
 * asker must still be admitted there at that rank or higher.
 */
export type Audience = { kind: 'origin'; askerId: number; chatId: number; rank: AnswerRank };

export interface AnswerDeliveryDeps {
  access: Access;
}

/** The authority over who may receive answer content. */
export class AnswerDelivery {
  constructor(private readonly deps: AnswerDeliveryDeps) {}

  /**
   * Whether the audience may receive an answer of its rank right now, decided by fresh lookups only. A temporary guard for
   * the existing senders until delivery owns the send itself.
   */
  async permits(audience: Audience): Promise<boolean> {
    const tier = await this.deps.access.admitTurn(audience.askerId, audience.chatId);
    return TIER_RANK[tier.kind] >= TIER_RANK[audience.rank];
  }
}
