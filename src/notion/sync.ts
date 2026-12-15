import { berlinDate, berlinHour, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { KnowledgePage, Store } from '../store/types';
import { NotionError, type NotionClient, type NotionPageSummary } from './types';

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
  /** Unchanged pages whose published-to-the-web flag changed. */
  published: number;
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
 * deletes rows of pages the integration no longer lists, and keeps the old
 * row of a page whose read failed for another reason. A 403 or 404 on the
 * page's own first level means withdrawn access and deletes the page; the
 * same answer on a nested block only skips that block and keeps the page.
 * Throws when listing fails, when every page read was refused (so one
 * mistaken answer never deletes the whole table), or when the listing is
 * empty while the table has rows and the probe does not prove access is gone.
 */
export async function syncKnowledge(options: KnowledgeSyncOptions): Promise<KnowledgeSyncCounts> {
  const listed = await options.notion.listPages();
  const existing = new Map((await options.store.listKnowledgePages()).map((page) => [page.id, page]));
  if (listed.length === 0 && existing.size > 0) return emptyListing(options, existing);
  const counts: KnowledgeSyncCounts = { listed: listed.length, read: 0, unchanged: 0, published: 0, deleted: 0, failed: 0 };
  const syncedAt = options.clock();
  const seen = new Set<string>();
  const refused: string[] = [];
  let attempted = 0;
  for (const page of listed) {
    seen.add(page.id);
    const stored = existing.get(page.id);
    if (stored !== undefined && stored.editedAt.getTime() === page.lastEditedTime.getTime()) {
      counts.unchanged += 1;
      await keepPublishedFlag(options, stored, page, counts);
      continue;
    }
    attempted += 1;
    try {
      const text = await options.notion.pageText(page.id);
      await options.store.upsertKnowledgePage({
        id: page.id,
        title: page.title,
        url: page.url,
        text,
        editedAt: page.lastEditedTime,
        syncedAt,
        public: page.public,
      });
      counts.read += 1;
    } catch (error) {
      if (isAccessWithdrawn(error)) refused.push(page.id);
      else {
        // The old row stays, and the next day's sync tries the page again.
        counts.failed += 1;
        if (stored !== undefined) await keepPublishedFlag(options, stored, page, counts);
      }
    }
  }
  // One refused read could be a revoked page, but every read refused in one
  // run is far more likely a broken integration: delete nothing and fail.
  if (attempted > 0 && refused.length === attempted) {
    options.logger.info({ event: 'knowledge_sync_all_refused', pages: refused.length }, 'every page read was refused');
    throw new Error('knowledge_sync_all_refused');
  }
  if (refused.length > 0) {
    // Notion refuses these pages: the integration no longer sees them.
    await options.store.deleteKnowledgePages(refused);
    counts.deleted += refused.length;
  }
  const removed = [...existing.keys()].filter((id) => !seen.has(id));
  if (removed.length > 0) await options.store.deleteKnowledgePages(removed);
  counts.deleted += removed.length;
  options.logger.info({ event: 'knowledge_sync', ...counts }, 'knowledge synced');
  return counts;
}

/**
 * Publishing a page to the web need not change its edit time, so the flag of a
 * row that is not re-read comes from this listing, never from the old row.
 */
async function keepPublishedFlag(
  options: KnowledgeSyncOptions,
  stored: KnowledgePage,
  listed: NotionPageSummary,
  counts: KnowledgeSyncCounts,
): Promise<void> {
  if (stored.public === listed.public) return;
  await options.store.upsertKnowledgePage({ ...stored, public: listed.public });
  counts.published += 1;
}

/**
 * An empty listing while the table has rows is normally a broken listing: the
 * rows stay and the run fails. A probe of one stored page's own first level
 * decides between that and a real loss of access: a 403 or 404 there deletes
 * every row, and the run finishes.
 */
async function emptyListing(
  options: KnowledgeSyncOptions,
  existing: ReadonlyMap<string, KnowledgePage>,
): Promise<KnowledgeSyncCounts> {
  const probeId = existing.keys().next().value;
  if (probeId !== undefined) {
    try {
      await options.notion.probePage(probeId);
    } catch (error) {
      if (isAccessWithdrawn(error)) {
        const ids = [...existing.keys()];
        await options.store.deleteKnowledgePages(ids);
        const counts: KnowledgeSyncCounts = { listed: 0, read: 0, unchanged: 0, published: 0, deleted: ids.length, failed: 0 };
        options.logger.info({ event: 'knowledge_sync', ...counts }, 'knowledge synced');
        return counts;
      }
    }
  }
  // Access is not proven gone: keep every row and fail, so a later tick retries.
  options.logger.info({ event: 'knowledge_sync_empty', pages: existing.size }, 'knowledge listing was empty');
  throw new Error('knowledge_sync_empty');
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
  try {
    // An absent key is claimed; a failed run of the same day is retried; a
    // running or finished one is left alone.
    if (!(await options.store.claimJobRun(key, now)) && !(await options.store.retryJobRun(key, now))) return false;
  } catch (error) {
    logError(options.logger, error, 'knowledge_sync_failed');
    return false;
  }
  try {
    await syncKnowledge(options);
    // Reload before the run counts as finished, so a finished run always
    // reflects the rows it deleted.
    if (options.index) options.index.load(await options.store.listKnowledgePages());
    await options.store.finishJobRun(key, now);
    return true;
  } catch (error) {
    await options.store
      .failJobRun(key)
      .catch((failError: unknown) => logError(options.logger, failError, 'knowledge_sync_failed'));
    logError(options.logger, error, 'knowledge_sync_failed');
    return false;
  }
}
