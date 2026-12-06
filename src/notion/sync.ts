import { berlinDate, berlinHour, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { KnowledgePage, Store } from '../store/types';
import { NotionError, type NotionClient } from './types';

// Nightly read-only sync of the UzSU Notion pages into the bot's database.
// The pages table is the source of the search index; the sync log line
// carries counts only, never a title or a piece of page text.

/** How often the job checks whether today's sync is due. */
export const KNOWLEDGE_SYNC_INTERVAL_MS = 10 * 60 * 1000;

/** The claim key of one Berlin day's knowledge sync. */
export function knowledgeJobKey(date: string): string {
  return `knowledge:${date}`;
}

/** Numbers only: these go into the log line, never titles or text. */
export interface KnowledgeSyncCounts {
  listed: number;
  read: number;
  unchanged: number;
  deleted: number;
  failed: number;
}

export interface KnowledgeSyncOptions {
  store: Store;
  notion: NotionClient;
  clock: Clock;
  logger: Logger;
  /** The in-memory search index, rebuilt from the table after a successful sync. */
  index?: { load(pages: readonly KnowledgePage[]): void };
}

export interface KnowledgeTickOptions extends KnowledgeSyncOptions {
  /** NOTION_SYNC_HOUR: the sync runs at or after this Berlin hour. */
  hour: number;
}

/**
 * One sync: lists the pages, re-reads only those whose edit time changed,
 * deletes rows of pages the integration no longer sees (including a page
 * whose read returns 403 or 404), and keeps the old row of a page whose read
 * failed for another reason. Throws when listing fails, or when the listing
 * is empty while the table has rows.
 */
export async function syncKnowledge(options: KnowledgeSyncOptions): Promise<KnowledgeSyncCounts> {
  const listed = await options.notion.listPages();
  const existing = new Map((await options.store.listKnowledgePages()).map((page) => [page.id, page]));
  // Zero pages while the table has rows means the listing is broken or the
  // integration lost its access: keep the rows and count the run as failed,
  // so the claim is released and a later tick retries.
  if (listed.length === 0 && existing.size > 0) {
    options.logger.info({ event: 'knowledge_sync_empty', pages: existing.size }, 'knowledge listing was empty');
    throw new Error('knowledge_sync_empty');
  }
  const counts: KnowledgeSyncCounts = { listed: listed.length, read: 0, unchanged: 0, deleted: 0, failed: 0 };
  const syncedAt = options.clock();
  const seen = new Set<string>();
  for (const page of listed) {
    seen.add(page.id);
    const stored = existing.get(page.id);
    if (stored !== undefined && stored.editedAt.getTime() === page.lastEditedTime.getTime()) {
      counts.unchanged += 1;
      continue;
    }
    try {
      const text = await options.notion.pageText(page.id);
      await options.store.upsertKnowledgePage({
        id: page.id,
        title: page.title,
        url: page.url,
        text,
        editedAt: page.lastEditedTime,
        syncedAt,
      });
      counts.read += 1;
    } catch (error) {
      if (isAccessWithdrawn(error)) {
        // Notion refuses the page: the integration no longer sees it.
        await options.store.deleteKnowledgePages([page.id]);
        existing.delete(page.id);
        counts.deleted += 1;
      } else {
        // The old row stays, and the next day's sync tries the page again.
        counts.failed += 1;
      }
    }
  }
  const removed = [...existing.keys()].filter((id) => !seen.has(id));
  if (removed.length > 0) await options.store.deleteKnowledgePages(removed);
  counts.deleted += removed.length;
  options.logger.info({ event: 'knowledge_sync', ...counts }, 'knowledge synced');
  return counts;
}

/** A 403 or 404 from Notion: the page is no longer shared with the integration. */
function isAccessWithdrawn(error: unknown): boolean {
  return error instanceof NotionError && (error.status === 403 || error.status === 404);
}

/**
 * One tick of the daily job. Runs at most once per Berlin date: the claim is
 * the guarantee, and it is released when the sync fails so a later tick can
 * try again. Returns true when a sync ran.
 */
export async function runKnowledgeTick(options: KnowledgeTickOptions): Promise<boolean> {
  const now = options.clock();
  if (berlinHour(now) < options.hour) return false;
  return runClaimed(options, now);
}

/** The startup sync, only while the pages table is empty. Returns true when it ran. */
export async function runKnowledgeStartup(options: KnowledgeSyncOptions): Promise<boolean> {
  const existing = await options.store.listKnowledgePages();
  if (existing.length > 0) return false;
  return runClaimed(options, options.clock());
}

async function runClaimed(options: KnowledgeSyncOptions, now: Date): Promise<boolean> {
  const date = berlinDate(now);
  const key = knowledgeJobKey(date);
  let claimed = false;
  try {
    claimed = await options.store.claimJobRun(key, now);
    if (!claimed) return false;
    await syncKnowledge(options);
    await options.store.finishJobRun(key, now);
    if (options.index) options.index.load(await options.store.listKnowledgePages());
    return true;
  } catch (error) {
    if (claimed) {
      await options.store
        .releaseJobRun(key)
        .catch((releaseError: unknown) => logError(options.logger, releaseError, 'knowledge_sync_failed'));
    }
    logError(options.logger, error, 'knowledge_sync_failed');
    return false;
  }
}
