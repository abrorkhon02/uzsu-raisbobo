import { TIER_RANK, type Access } from '../access';
import type { PageTier } from '../store/types';

/** What a stored answer page needs to decide who may open it. */
export interface PageGate {
  chatId: number;
  askerId: number;
  requiredTier: PageTier;
  /** Created by Post to chat: the page opens for its group, not only its asker. */
  posted: boolean;
}

/**
 * Whether this Telegram user may open this page right now, read past the
 * cache. A page from a private chat opens only for the person who asked
 * there, while that person still holds at least the tier the answer was
 * produced under. A page from a group opens only for its asker, unless
 * it was posted there with Post to chat, then for any current member of that
 * group holding, under the one access rule, at least its tier. Any failure
 * denies.
 */
export async function mayOpenPage(access: Access, userId: number, page: PageGate): Promise<boolean> {
  try {
    if (page.chatId > 0) {
      if (userId !== page.askerId || page.chatId !== page.askerId) return false;
      return TIER_RANK[(await access.tier(userId, { fresh: true })).kind] >= TIER_RANK[page.requiredTier];
    }
    if (!page.posted && userId !== page.askerId) return false;
    if (!(await access.inGroup(userId, page.chatId, { fresh: true }))) return false;
    const tier = await access.tier(userId, { chatId: page.chatId, fresh: true });
    return TIER_RANK[tier.kind] >= TIER_RANK[page.requiredTier];
  } catch {
    return false;
  }
}
