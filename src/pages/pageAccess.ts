import type { Access, Tier } from '../access';
import type { PageTier } from '../store/types';

/** What a stored answer page needs to decide who may open it. */
export interface PageGate {
  chatId: number;
  askerId: number;
  requiredTier: PageTier;
}

const RANK: Record<Tier['kind'], number> = { none: 0, member: 1, officer: 2, exec: 3 };

/**
 * Whether this Telegram user may open this page right now. A page from a
 * private chat opens only for the person who asked there, with no Telegram
 * call. A page from a group opens only for a current member of that group who
 * also holds, under the one access rule, at least the tier the answer was
 * produced under. Both lookups skip the cache. Any failure denies.
 */
export async function mayOpenPage(access: Access, userId: number, page: PageGate): Promise<boolean> {
  try {
    if (page.chatId > 0) return userId === page.askerId && page.chatId === page.askerId;
    if (!(await access.inGroup(userId, page.chatId, { fresh: true }))) return false;
    const tier = await access.tier(userId, { chatId: page.chatId, fresh: true });
    return RANK[tier.kind] >= RANK[page.requiredTier];
  } catch {
    return false;
  }
}
