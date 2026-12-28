import { TIER_RANK, type Access, type DecisionLookups, type LookupLog } from '../access';
import type { AnswerPage, PageOrigin, PageTier } from '../store/types';
import type { SourceReads } from '../memory/memoryAccess';
import { pageExpired } from './answerPages';

/** What a stored answer page needs to decide who may open it. */
export type PageGate = PageOrigin & {
  chatId: number;
  askerId: number;
  requiredTier: PageTier;
  /** Created by Post to chat: the page opens for its group, not only its asker. */
  posted: boolean;
};

/** The checks of the chats a page was drawn from. */
export interface PageReads extends SourceReads {
  /** Whether this person may summarise every one of these chats right now, on fresh lookups. */
  summarisesAll(personId: number, chatIds: readonly number[], log?: LookupLog): Promise<boolean>;
}

/** The access rule and the source checks on the lookups of ONE decision, whatever number of pages, chats and answers it judges. */
export interface Decision {
  access: Access;
  reads: PageReads;
}

/** `retry` false: a lookup that meets a rate limit fails at once instead of waiting it out. */
export function newDecision({ access, memory }: { access: Access; memory: { readsOn(access: Access): PageReads } }, how: { retry?: boolean } = {}): Decision {
  const view = access.forDecision(how);
  return { access: view, reads: memory.readsOn(view) };
}

/** The group everything drawn from this page stays bound to: that of a group's page, else the one the page is bound to itself. */
export const originGroupOf = (page: Pick<PageGate, 'chatId' | 'originChatId'>): number | undefined => (page.chatId < 0 ? page.chatId : page.originChatId);

/** Whether this person is, on a fresh lookup, in the configured group an answer is bound to; true for an answer bound to none. */
export async function inOriginGroup(access: Access, userId: number, originChatId: number | undefined, how: { log?: LookupLog; lookups?: DecisionLookups } = {}): Promise<boolean> {
  if (originChatId === undefined) return true;
  return access.group(originChatId) !== undefined && (await access.inGroup(userId, originChatId, { fresh: true, ...how }));
}

/**
 * Whether this Telegram user may open this page right now, read past the
 * cache. A page from a private chat opens only for the person who asked
 * there, while that person still holds at least the tier the answer was
 * produced under. A page from a group opens only for its asker, unless
 * it was posted there with Post to chat, then for any current member of that
 * group holding, under the one access rule, at least its tier. A page drawn from
 * files of chats opens, besides, only while this reader may read all of those
 * chats (`reads`; without it such a page never opens). A page drawn from the page of a group opens, besides, only for a
 * current member of that group. A summary page opens only for its asker, while they may
 * summarise every chat it names; reading those chats is not enough. Any failure denies.
 */
export async function mayOpenPage(access: Access, userId: number, page: PageGate, reads?: PageReads): Promise<boolean> {
  return (await judgePage(access, userId, page, reads)) === 'open';
}

/** What stands in place of the text of an answer that is not given to its reader now, closed to them or not proven open. */
export const CLOSED_ANSWER_LINE = 'Answer drawn from a group chat';

/** What an answer or a confirmation card was drawn from: its row and its page hold the same, and all of them close with it. */
export interface AnswerOrigins {
  /** Set for the row of a chat summary, which goes by the scope of a summary: its asker may summarise a chat they do not read. */
  kind?: 'summary';
  /** The rank its reader must hold in the source chats; null, a row from before ranks, counts as `member`. */
  rank: PageTier | null;
  sourceChatIds?: readonly number[];
  originChatId?: number;
}

/**
 * The one rule of an answer drawn from other chats, for its rows and its page alike: it is given to its reader only while
 * they are in the group it is bound to and may read every chat its files came from, on fresh lookups. An answer drawn from
 * neither is open without a lookup. A lookup that failed is `unknown`, never `open` and never proof that it closed; one
 * that throws is logged besides, once per decision.
 */
export async function judgeOrigins(access: Access, userId: number, { kind, rank, sourceChatIds = [], originChatId }: AnswerOrigins, reads?: PageReads, lookups?: DecisionLookups): Promise<PageVerdict> {
  const log: LookupLog = { failed: false };
  const readsSources = async (): Promise<boolean> => {
    if (sourceChatIds.length === 0) return true;
    if (reads === undefined) return false;
    return kind === 'summary' ? reads.summarisesAll(userId, sourceChatIds, log) : reads.readsAll(userId, rank ?? 'member', sourceChatIds, log);
  };
  try {
    if ((await inOriginGroup(access, userId, originChatId, { log, ...(lookups === undefined ? {} : { lookups }) })) && (await readsSources())) return 'open';
    return log.failed ? 'unknown' : 'closed';
  } catch (error) {
    access.authorizeFailed(error, sourceChatIds.length);
    return 'unknown';
  }
}

/** Whether an answer was drawn from other chats at all: only then is it judged. */
export const drawnFromChats = ({ sourceChatIds = [], originChatId }: Pick<AnswerOrigins, 'sourceChatIds' | 'originChatId'>): boolean => sourceChatIds.length > 0 || originChatId !== undefined;

/** The chats and the group an answer is bound to, as its row and its page name them. */
export type BoundTo = Pick<AnswerOrigins, 'sourceChatIds' | 'originChatId'>;

/**
 * What an answer drawn from what only its asker reads is bound to: the asker's own private chat with Rais, which no
 * other binding names. Such an answer is theirs alone, as is whatever is made of it: it is never posted.
 */
export const onlyFor = (userId: number): BoundTo => ({ sourceChatIds: [userId] });
export const staysWith = (userId: number, sourceChatIds: readonly number[] | undefined): boolean => sourceChatIds?.includes(userId) === true;

/** What an answer drawn from all of these is bound to. A row and a page name one group: callers join no two different ones. */
export function joinOrigins(...all: readonly (BoundTo | undefined)[]): BoundTo {
  const sourceChatIds = [...new Set(all.flatMap((each) => each?.sourceChatIds ?? []))];
  const originChatId = all.find((each) => each?.originChatId !== undefined)?.originChatId;
  return { ...(sourceChatIds.length === 0 ? {} : { sourceChatIds }), ...(originChatId === undefined ? {} : { originChatId }) };
}

/** Whether what is drawn from both can be bound to both: a row and a page name one group. */
export const oneGroup = (a: BoundTo | undefined, b: BoundTo | undefined): boolean =>
  a?.originChatId === undefined || b?.originChatId === undefined || a.originChatId === b.originChatId;

export type OriginsJudge = (origins: AnswerOrigins) => Promise<PageVerdict>;

/**
 * `judgeOrigins` for one reader over the answers of one read: each distinct set of chats is judged once, all on one
 * decision, which is made only when an answer has something to judge.
 */
export function originsJudge(decide: () => Decision, userId: number): OriginsJudge {
  let decision: Decision | undefined;
  const judged = new Map<string, Promise<PageVerdict>>();
  return (origins) => {
    if (!drawnFromChats(origins)) return Promise.resolve('open');
    const { kind, rank, sourceChatIds = [], originChatId } = origins;
    const key = JSON.stringify([kind, rank ?? 'member', originChatId, [...new Set(sourceChatIds)].sort((a, b) => a - b)]);
    decision ??= decide();
    const verdict = judged.get(key) ?? judgeOrigins(decision.access, userId, origins, decision.reads);
    judged.set(key, verdict);
    return verdict;
  };
}

/** What a page or an answer is to a reader: `unknown` when a lookup failed, so it may still be open to them. */
export type PageVerdict = 'open' | 'closed' | 'unknown';

/** The rule of `mayOpenPage`, a refusal told apart by whether every lookup behind it was answered (`closed`) or one failed (`unknown`). */
export async function judgePage(access: Access, userId: number, page: PageGate, reads?: PageReads): Promise<PageVerdict> {
  // Reading the chats of a summary is not enough to open it: `opensSummary` asks for the scope of each instead.
  const origins = await judgeOrigins(access, userId, { rank: page.requiredTier, originChatId: page.originChatId, sourceChatIds: page.kind === 'summary' ? [] : page.sourceChatIds }, reads);
  if (origins !== 'open') return origins;
  const log: LookupLog = { failed: false };
  try {
    if (await (page.kind === 'summary' ? opensSummary(access, userId, page, reads, log) : opens(access, userId, page, log))) return 'open';
    return log.failed ? 'unknown' : 'closed';
  } catch {
    return 'unknown';
  }
}

async function opens(access: Access, userId: number, page: PageGate, log: LookupLog): Promise<boolean> {
  if (page.chatId > 0) {
    if (userId !== page.askerId || page.chatId !== page.askerId) return false;
    return TIER_RANK[(await access.tier(userId, { fresh: true, log })).kind] >= TIER_RANK[page.requiredTier];
  }
  if (!page.posted && userId !== page.askerId) return false;
  if (!(await access.inGroup(userId, page.chatId, { fresh: true, log }))) return false;
  const tier = await access.tier(userId, { chatId: page.chatId, fresh: true, log });
  return TIER_RANK[tier.kind] >= TIER_RANK[page.requiredTier];
}

/**
 * The rule of a summary page, on fresh lookups that prove what they allow: the asker themselves, the scope of every chat
 * the page names, and the page's rank where the page was made. A page that names no chat never opens. One of the two
 * proven gone closes the page, whatever failed for the other.
 */
async function opensSummary(access: Access, userId: number, page: PageGate & { kind: 'summary' }, reads: PageReads | undefined, log: LookupLog): Promise<boolean> {
  const sources = page.sourceChatIds;
  if (reads === undefined || sources.length === 0 || page.posted || userId !== page.askerId) return false;
  const scope: LookupLog = { failed: false };
  const rank: LookupLog = { failed: false };
  const [scoped, standing] = await Promise.all([reads.summarisesAll(userId, sources, scope), holdsRankIn(access, userId, page, rank)]);
  log.failed = (scoped || scope.failed) && (standing || rank.failed);
  return scoped && standing;
}

/** Whether fresh lookups prove the page's rank in the chat it was made in: the asker's private chat, or a group they are in. */
async function holdsRankIn(access: Access, userId: number, page: PageGate, log: LookupLog): Promise<boolean> {
  if (page.chatId > 0) return page.chatId === userId && (await access.provesRank(userId, page.requiredTier, new Map(), log));
  return TIER_RANK[(await access.admitTurn(userId, page.chatId, undefined, log)).kind] >= TIER_RANK[page.requiredTier];
}

/** What opening one stored answer page found: missing, past its end, not open to this reader, or open. */
export type PageOpening =
  | { kind: 'missing' }
  | { kind: 'expired'; page: AnswerPage; gate: 'unchecked' | 'passed' }
  /** `unproven`: a lookup failed, so the page may still be open to this reader. */
  | { kind: 'refused'; unproven: boolean }
  | { kind: 'open'; page: AnswerPage };

/**
 * Loads one stored answer page and applies the page-opening rule in the one order both web handlers use: read the
 * page, close it when past its end, run the page's access gate, then close it again when the page passed its age
 * while the gate's lookups ran. `now` is read at the two expiry checks only.
 */
export async function openAnswerPage(
  store: { getAnswerPage(id: string, readerId?: number): Promise<AnswerPage | null> },
  access: Access,
  userId: number,
  id: string,
  now: () => Date,
  reads?: PageReads,
): Promise<PageOpening> {
  const page = await store.getAnswerPage(id, userId);
  if (page === null) return { kind: 'missing' };
  if (pageExpired(page, now())) return { kind: 'expired', page, gate: 'unchecked' };
  const verdict = await judgePage(access, userId, page, reads);
  if (verdict !== 'open') return { kind: 'refused', unproven: verdict === 'unknown' };
  // The gate's lookups can take long enough for the page to pass its age: it is read as removed then.
  if (pageExpired(page, now())) return { kind: 'expired', page, gate: 'passed' };
  return { kind: 'open', page };
}
