import { randomBytes } from 'node:crypto';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { MEMORY_MS } from '../memory/constants';
import type { AnswerPage, AnswerPagePurge, Store } from '../store/types';

/** An answer whose summary and details together are longer than this goes to a page. */
export const PAGE_MIN_CHARS = 1500;
/** Details with more list items than this go to a page. */
export const PAGE_MIN_LIST_ITEMS = 12;
/** Pages are deleted after this many days. */
export const PAGE_DAYS = 30;
/** A deleted page's id is remembered for this many days. */
export const TOMBSTONE_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The last moment a page opens: PAGE_DAYS after it was made, or while a thread started from it lives, the end of that
 * thread. A page drawn from other chats is never kept longer for a thread.
 */
export function pageEnd({ createdAt, sourceChatIds, threadAt }: Pick<AnswerPage, 'createdAt' | 'sourceChatIds' | 'threadAt'>): Date {
  const own = createdAt.getTime() + PAGE_DAYS * DAY_MS;
  return new Date(threadAt === undefined || (sourceChatIds ?? []).length > 0 ? own : Math.max(own, threadAt.getTime() + MEMORY_MS));
}

/** Whether a page is past its end at `now`: it counts as removed even before the purge runs. */
export function pageExpired(page: Pick<AnswerPage, 'createdAt' | 'sourceChatIds' | 'threadAt'>, now: Date): boolean {
  return now.getTime() > pageEnd(page).getTime();
}
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s+\S/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/** Whether a Markdown text holds a table: a row of cells followed by its separator line. */
export function hasTable(markdown: string): boolean {
  const lines = markdown.split('\n');
  return lines.some((line, index) => {
    const next = lines[index + 1];
    return line.includes('|') && next !== undefined && next.includes('|') && TABLE_RULE.test(next);
  });
}

export const isListItem = (line: string): boolean => LIST_ITEM.test(line);

function listItems(markdown: string): number {
  return markdown.split('\n').filter(isListItem).length;
}

/**
 * Whether an answer is better read on a page: it has details, and either the
 * summary and details together run past PAGE_MIN_CHARS, the details hold a
 * table, or they hold more than PAGE_MIN_LIST_ITEMS list items.
 */
export function needsPage(summary: string, details: string | null): boolean {
  if (details === null || details.trim().length === 0) return false;
  return pastPageLength(summary, details) || hasTable(details) || listItems(details) > PAGE_MIN_LIST_ITEMS;
}

/** Whether an answer has details and is longer than PAGE_MIN_CHARS with them. */
export function pastPageLength(summary: string, details: string | null): boolean {
  return details !== null && details.trim().length > 0 && summary.length + details.length > PAGE_MIN_CHARS;
}

/** A new page id: 128 random bits as 22 base64url characters. */
export function newPageId(): string {
  return randomBytes(16).toString('base64url');
}

export function isPageId(value: string): boolean {
  return /^[A-Za-z0-9_-]{22}$/.test(value);
}

export interface PageLinkInput {
  /** The public host of the pages; absent while the pages are off. */
  origin: string | undefined;
  /** The short name of the Telegram Mini App; needed for a group link. */
  shortName: string | undefined;
  botUsername: string | undefined;
  id: string;
  isPrivate: boolean;
}

/** The link that opens Rais from a group: the Mini App, or the private chat while the app has no short name. */
export function raisUrl(botUsername: string | undefined, shortName: string | undefined): string | undefined {
  if (!botUsername) return undefined;
  return shortName ? `https://t.me/${botUsername}/${shortName}` : `https://t.me/${botUsername}`;
}

/** The button that opens a page: a Mini App button in a private chat, a link that opens the Mini App in a group. Null when a value it needs is not set. */
export function pageLink(input: PageLinkInput): { kind: 'web_app' | 'url'; url: string } | null {
  const { origin, shortName, botUsername, id, isPrivate } = input;
  if (!origin) return null;
  if (isPrivate) return { kind: 'web_app', url: `https://${origin}/a/${id}` };
  if (!shortName || !botUsername) return null;
  return { kind: 'url', url: `https://t.me/${botUsername}/${shortName}?startapp=${id}` };
}

/**
 * The button that opens the app at a task or a page, named by its start value (`startValue`): as `pageLink`, a Mini App
 * button in a private chat and a link in a group. The private button carries the value in the address, since Telegram
 * gives a start parameter to a link only.
 */
export function targetLink({ origin, shortName, botUsername, value, isPrivate }: Omit<PageLinkInput, 'id'> & { value: string }): ReturnType<typeof pageLink> {
  if (!origin) return null;
  if (isPrivate) return { kind: 'web_app', url: `https://${origin}/app?target=${value}` };
  if (!shortName || !botUsername) return null;
  return { kind: 'url', url: `https://t.me/${botUsername}/${shortName}?startapp=${value}` };
}

export interface PagePurgeOptions {
  store: Store;
  logger: Logger;
  clock: Clock;
}

/**
 * The hourly page purge: deletes pages older than PAGE_DAYS that no thread
 * keeps and pages of a conversation that nothing points to (leaving a
 * tombstone each), and tombstones older than TOMBSTONE_DAYS, once per UTC
 * hour under the JobRun key `answer-pages:<UTC ISO hour>` (for example
 * `answer-pages:2026-10-25T01`): a UTC hour never repeats, so the second pass of
 * a repeated local hour still gets its own run. A failed run is
 * retried by a later tick of the same hour. Returns the counts, or null when this tick did
 * not run it. Never throws; logs counts only.
 */
export async function purgeAnswerPages(options: PagePurgeOptions): Promise<AnswerPagePurge | null> {
  const { store, logger } = options;
  const now = options.clock();
  const key = `answer-pages:${now.toISOString().slice(0, 13)}`;
  try {
    if (!(await store.claimJobRun(key, now)) && !(await store.retryJobRun(key, now))) return null;
  } catch (error) {
    logError(logger, error, 'answer_pages_purge_failed');
    return null;
  }
  try {
    const counts = await store.purgeAnswerPages(new Date(now.getTime() - PAGE_DAYS * DAY_MS), new Date(now.getTime() - TOMBSTONE_DAYS * DAY_MS), now);
    await store.finishJobRun(key, now);
    logger.info({ event: 'answer_pages_purged', ...counts }, 'answer pages purged');
    return counts;
  } catch (error) {
    await store.failJobRun(key).catch((failError: unknown) => logError(logger, failError, 'answer_pages_purge_failed'));
    logError(logger, error, 'answer_pages_purge_failed');
    return null;
  }
}
