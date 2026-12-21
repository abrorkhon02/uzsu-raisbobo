import { TIER_RANK, type Access } from '../access';
import type { PageTier } from '../store/types';

/** What a stored answer page needs to decide who may open it. */
export interface PageGate {
  chatId: number;
  askerId: number;
  requiredTier: PageTier;
}

/**
 * Whether this Telegram user may open this page right now, read past the
 * cache. A page from a private chat opens only for the person who asked
 * there, while that person still holds at least the tier the answer was
 * produced under. A page from a group opens only for the person who asked
 * there, while they are still a member of that group and hold, under the one
 * access rule, at least that tier. Any failure denies.
 */
export async function mayOpenPage(access: Access, userId: number, page: PageGate): Promise<boolean> {
  try {
    if (page.chatId > 0) {
      if (userId !== page.askerId || page.chatId !== page.askerId) return false;
      return TIER_RANK[(await access.tier(userId, { fresh: true })).kind] >= TIER_RANK[page.requiredTier];
    }
    if (userId !== page.askerId) return false;
    if (!(await access.inGroup(userId, page.chatId, { fresh: true }))) return false;
    const tier = await access.tier(userId, { chatId: page.chatId, fresh: true });
    return TIER_RANK[tier.kind] >= TIER_RANK[page.requiredTier];
  } catch {
    return false;
  }
}
