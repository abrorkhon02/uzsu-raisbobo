import { TIER_RANK, type Access } from '../access';
import type { AnswerPage, PageTier } from '../store/types';
import type { SourceReads } from '../memory/memoryAccess';
import { pageExpired } from './answerPages';

/** What a stored answer page needs to decide who may open it. */
export interface PageGate {
  chatId: number;
  askerId: number;
  requiredTier: PageTier;
  /** Created by Post to chat: the page opens for its group, not only its asker. */
  posted: boolean;
  /** The chats whose files the answer was drawn from. */
  sourceChatIds?: readonly number[];
}

/**
 * Whether this Telegram user may open this page right now, read past the
 * cache. A page from a private chat opens only for the person who asked
 * there, while that person still holds at least the tier the answer was
 * produced under. A page from a group opens only for its asker, unless
 * it was posted there with Post to chat, then for any current member of that
 * group holding, under the one access rule, at least its tier. A page drawn from
 * files of chats opens, besides, only while this reader may read all of those
 * chats (`reads`; without it such a page never opens). Any failure denies.
 */
export async function mayOpenPage(access: Access, userId: number, page: PageGate, reads?: SourceReads): Promise<boolean> {
  try {
    const sources = page.sourceChatIds ?? [];
    if (sources.length > 0 && !(reads !== undefined && (await reads.readsAll(userId, page.requiredTier, sources)))) return false;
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

/** What opening one stored answer page found: missing, past 30 days, not open to this reader, or open. */
export type PageOpening =
  | { kind: 'missing' }
  | { kind: 'expired'; page: AnswerPage; gate: 'unchecked' | 'passed' }
  | { kind: 'refused' }
  | { kind: 'open'; page: AnswerPage };

/**
 * Loads one stored answer page and applies the page-opening rule in the one order both web handlers use: read the
 * page, close it when past 30 days, run the page's access gate, then close it again when the page passed its age
 * while the gate's lookups ran. `now` is read at the two expiry checks only.
 */
export async function openAnswerPage(
  store: { getAnswerPage(id: string): Promise<AnswerPage | null> },
  access: Access,
  userId: number,
  id: string,
  now: () => Date,
  reads?: SourceReads,
): Promise<PageOpening> {
  const page = await store.getAnswerPage(id);
  if (page === null) return { kind: 'missing' };
  if (pageExpired(page.createdAt, now())) return { kind: 'expired', page, gate: 'unchecked' };
  if (!(await mayOpenPage(access, userId, page, reads))) return { kind: 'refused' };
  // The gate's lookups can take long enough for the page to pass its age: it is read as removed then.
  if (pageExpired(page.createdAt, now())) return { kind: 'expired', page, gate: 'passed' };
  return { kind: 'open', page };
}
