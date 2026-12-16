import { berlinDate, berlinHour, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { KnowledgeIndex } from '../knowledge/index';
import type { KnowledgePage, KnowledgeWorkspace, Store } from '../store/types';
import { NotionError, type NotionClient } from './types';

// Read-only sync, every two Berlin hours, of the UzSU Notion pages into the bot's database.
// The pages table is the source of the search index; the sync log line
// carries counts only, never a title or a piece of page text.

/** How often the job checks whether the current slot's sync is due. */
export const KNOWLEDGE_SYNC_INTERVAL_MS = 10 * 60 * 1000;

/** The Berlin two-hour slot of an instant: the date and the even hour it began, as `2026-12-16T12`. */
export function knowledgeSlot(instant: Date): string {
  const hour = berlinHour(instant) - (berlinHour(instant) % 2);
  return `${berlinDate(instant)}T${String(hour).padStart(2, '0')}`;
}

/**
 * The claim key of one Berlin two-hour slot's knowledge sync of one
 * workspace. Each workspace has its own key, so a failed UK run is retried
 * without running the Germany sync again, and neither claim blocks the other.
 */
export function knowledgeJobKey(slot: string, workspace: KnowledgeWorkspace): string {
  return `knowledge:${workspace}:${slot}`;
}

/** Numbers only: these go into the log line, never titles or text. */
export interface KnowledgeSyncCounts {
  listed: number;
  read: number;
  unchanged: number;
  /** Pages whose web link was written without a re-read: unpublished, or unchanged pages published or relinked. */
  published: number;
  deleted: number;
  failed: number;
}

export interface KnowledgeSyncOptions {
  /**
   * The workspace this run syncs. Its listing, deletions and refused-page
   * cleanup touch only the rows and the index listing of this workspace.
   */
  workspace: KnowledgeWorkspace;
  store: Store;
  notion: NotionClient;
  clock: Clock;
  logger: Logger;
  /**
   * The in-memory search index and the owner of member visibility. It takes
   * every successful listing the moment it returns, before any database read
   * or write (an empty one only once the probe proves access is gone), forgets
   * a page Notion refuses before the sync deletes its row, and is rebuilt from
   * the table after every run, failed runs included.
   */
  index: Pick<KnowledgeIndex, 'load' | 'applyListing' | 'applyFirstListing' | 'forget' | 'hasListing'>;
}

/** One workspace's client, as the tick takes it. */
export interface KnowledgeSource {
  workspace: KnowledgeWorkspace;
  notion: NotionClient;
}

export type KnowledgeTickOptions = KnowledgeSyncOptions;

/**
 * One sync: lists the pages, re-reads only those whose edit time changed,
 * deletes rows of pages the integration no longer lists, and keeps the old
 * row of a page whose read failed for another reason. A 403 or 404 on the
 * page's own first level means withdrawn access and deletes the page; the
 * same answer on a nested block only skips that block and keeps the page.
 * Throws when listing fails, when every page read was refused (so one
 * mistaken answer never deletes the whole table), or when the listing is
 * empty while the table has rows and the probe does not prove access is gone.
 *
 * A non-empty listing goes to the index before the table is read, and from
 * then on decides alone which pages members see. The writes below only bring
 * the stored links in line with it: a link that differs from the listing is
 * written when the stored text is current, and cleared when the listing shows
 * the page unpublished; a row the run deletes is not written first. A failed
 * link write, or a failed write of a page read in this run, is logged and
 * counted, and the run throws once it is otherwise done, so the slot's claim
 * is retried.
 */
export async function syncKnowledge(options: KnowledgeSyncOptions): Promise<KnowledgeSyncCounts> {
  const { workspace } = options;
  const listed = await options.notion.listPages();
  if (listed.length > 0) options.index.applyListing(workspace, listed);
  const existing = await storedPages(options);
  if (listed.length === 0) return emptyListing(options, existing);
  const counts: KnowledgeSyncCounts = { listed: listed.length, read: 0, unchanged: 0, published: 0, deleted: 0, failed: 0 };
  const syncedAt = options.clock();
  const seen = new Set<string>();
  const refused: string[] = [];
  let attempted = 0;
  let linkWriteFailed = false;
  let pageWriteFailed = false;
  let conflicts = 0;
  for (const page of listed) {
    seen.add(page.id);
    const stored = existing.get(page.id);
    if (stored !== undefined && stored.editedAt.getTime() === page.lastEditedTime.getTime()) {
      counts.unchanged += 1;
      // The stored text is the current text, so the listed link applies to it.
      if (stored.publicUrl !== page.publicUrl && !(await writePublicUrl(options, stored, page.publicUrl, counts))) {
        linkWriteFailed = true;
      }
      continue;
    }
    attempted += 1;
    let text: string;
    try {
      text = await options.notion.pageText(page.id);
    } catch (error) {
      // A refused page is deleted below, so its link is not written first.
      if (isAccessWithdrawn(error)) {
        refused.push(page.id);
        continue;
      }
      // The old row stays, and the next sync tries the page again. A
      // new link is not taken from the listing: it belongs to text this run
      // could not read. An unpublished page loses its stored link.
      counts.failed += 1;
      if (stored !== undefined && stored.publicUrl !== null && page.publicUrl === null) {
        if (!(await writePublicUrl(options, stored, null, counts))) linkWriteFailed = true;
      }
      continue;
    }
    try {
      const written = await options.store.upsertKnowledgePage({
        id: page.id,
        workspace,
        title: page.title,
        url: page.url,
        text,
        editedAt: page.lastEditedTime,
        syncedAt,
        publicUrl: page.publicUrl,
      });
      if (written) {
        counts.read += 1;
      } else {
        // The id belongs to a stored row of the other workspace: it stays as it
        // is, and the run fails so the claim is retried once that row is gone.
        counts.failed += 1;
        conflicts += 1;
        pageWriteFailed = true;
      }
    } catch (error) {
      // The old row stays; the listing keeps a relinked page hidden until the
      // stored row carries the listed link, and the run fails so it is retried.
      counts.failed += 1;
      logError(options.logger, error, 'knowledge_page_write_failed');
      pageWriteFailed = true;
    }
  }
  // One refused read could be a revoked page, but every read refused in one
  // run is far more likely a broken integration: delete nothing and fail.
  if (conflicts > 0) {
    options.logger.warn({ event: 'knowledge_sync_workspace_conflict', workspace, pages: conflicts }, 'pages belong to the other workspace');
  }
  if (attempted > 0 && refused.length === attempted) {
    // The refused pages stop being member-visible although no row is deleted.
    options.index.forget(workspace, refused);
    options.logger.info({ event: 'knowledge_sync_all_refused', workspace, pages: refused.length }, 'every page read was refused');
    throw new Error('knowledge_sync_all_refused');
  }
  try {
    if (refused.length > 0) {
      // Notion refuses these pages: the integration no longer sees them. The
      // index forgets them first, so neither a failed delete nor a failed
      // reload after it leaves them member-visible.
      options.index.forget(workspace, refused);
      await options.store.deleteKnowledgePages(workspace, refused);
      counts.deleted += refused.length;
    }
    // The listing applied above already hides these pages from members.
    const removed = [...existing.keys()].filter((id) => !seen.has(id));
    if (removed.length > 0) await options.store.deleteKnowledgePages(workspace, removed);
    counts.deleted += removed.length;
  } catch (error) {
    // A failed delete fails the run; after a failed page write the run still
    // fails with the page write, and the delete error is logged.
    if (!pageWriteFailed) throw error;
    logError(options.logger, error, 'knowledge_sync_delete_failed');
    throw new Error('knowledge_sync_page_write_failed');
  }
  options.logger.info({ event: 'knowledge_sync', workspace, ...counts }, 'knowledge synced');
  // The index already follows the listing; a failed run retries the write.
  if (pageWriteFailed) throw new Error('knowledge_sync_page_write_failed');
  if (linkWriteFailed) throw new Error('knowledge_sync_link_write_failed');
  return counts;
}

/** The stored rows of this run's workspace only, by id. */
async function storedPages(options: KnowledgeSyncOptions): Promise<Map<string, KnowledgePage>> {
  const rows = await options.store.listKnowledgePages();
  return new Map(rows.filter((page) => page.workspace === options.workspace).map((page) => [page.id, page]));
}

/**
 * Writes the page's web link. A failed write is logged and counted, and the
 * rest of the sync goes on. Returns false when the write failed.
 */
async function writePublicUrl(
  options: KnowledgeSyncOptions,
  stored: KnowledgePage,
  publicUrl: string | null,
  counts: KnowledgeSyncCounts,
): Promise<boolean> {
  try {
    if (!(await options.store.upsertKnowledgePage({ ...stored, publicUrl }))) {
      counts.failed += 1;
      return false;
    }
  } catch (error) {
    counts.failed += 1;
    logError(options.logger, error, 'knowledge_publish_write_failed');
    return false;
  }
  counts.published += 1;
  return true;
}

/**
 * An empty listing while the table has rows is normally a broken listing: the
 * rows and the index's previous listing stay, and the run fails. A probe of
 * one stored page's own first level decides between that and a real loss of
 * access: a 403 or 404 there applies the empty listing to the index, then
 * deletes every row, and the run finishes. An empty listing over an empty
 * table is applied as it is.
 */
async function emptyListing(
  options: KnowledgeSyncOptions,
  existing: ReadonlyMap<string, KnowledgePage>,
): Promise<KnowledgeSyncCounts> {
  const counts: KnowledgeSyncCounts = { listed: 0, read: 0, unchanged: 0, published: 0, deleted: 0, failed: 0 };
  const probeId = existing.keys().next().value;
  if (probeId === undefined) {
    options.index.applyListing(options.workspace, []);
    options.logger.info({ event: 'knowledge_sync', workspace: options.workspace, ...counts }, 'knowledge synced');
    return counts;
  }
  try {
    await options.notion.probePage(probeId);
  } catch (error) {
    if (isAccessWithdrawn(error)) {
      options.index.applyListing(options.workspace, []);
      const ids = [...existing.keys()];
      await options.store.deleteKnowledgePages(options.workspace, ids);
      counts.deleted = ids.length;
      options.logger.info({ event: 'knowledge_sync', workspace: options.workspace, ...counts }, 'knowledge synced');
      return counts;
    }
  }
  // Access is not proven gone: keep every row and the previous listing, and
  // fail, so a later tick retries.
  options.logger.info({ event: 'knowledge_sync_empty', workspace: options.workspace, pages: existing.size }, 'knowledge listing was empty');
  throw new Error('knowledge_sync_empty');
}

/** A 403 or 404 from Notion: the page is no longer shared with the integration. */
function isAccessWithdrawn(error: unknown): boolean {
  return error instanceof NotionError && (error.status === 403 || error.status === 404);
}

/**
 * One tick of the two-hourly job, and the only caller of Notion: the scheduler's
 * in-flight flag runs one tick at a time, so no two listings or syncs overlap.
 * While the index has no listing (after a restart, until a listing is
 * applied), the tick first looks at the pages table, at any time: an
 * empty table gets the claimed sync at once, a filled one one listing
 * (applyFirstListing below), so members do not wait for the next slot. A
 * failed table read is logged (`knowledge_startup_failed`) and the tick goes
 * on as over a filled table. Then the sync runs once per Berlin two-hour
 * slot: the claim is the guarantee, and it is released when the sync fails so
 * a later tick of the same slot can try again. Returns true when a sync
 * ran.
 */
export async function runKnowledgeTick(options: KnowledgeTickOptions): Promise<boolean> {
  const now = options.clock();
  if (!options.index.hasListing(options.workspace)) {
    if (await pagesTableEmpty(options)) return runClaimed(options, now);
    await applyFirstListing(options);
  }
  return runClaimed(options, now);
}

/**
 * One tick of every configured workspace, one after the other. A workspace
 * whose tick fails is logged and does not stop the next one, and each tick
 * touches only its own workspace's rows. Returns true when any sync ran.
 */
export async function runKnowledgeTicks(
  options: Omit<KnowledgeTickOptions, 'workspace' | 'notion'>,
  sources: readonly KnowledgeSource[],
): Promise<boolean> {
  let ran = false;
  for (const source of sources) {
    try {
      if (await runKnowledgeTick({ ...options, ...source })) ran = true;
    } catch (error) {
      logError(options.logger, error, 'knowledge_sync_failed');
    }
  }
  return ran;
}

/** Whether this workspace has no stored page. A failed read is logged and counts as a filled table. */
async function pagesTableEmpty(options: KnowledgeSyncOptions): Promise<boolean> {
  try {
    return (await storedPages(options)).size === 0;
  } catch (error) {
    logError(options.logger, error, 'knowledge_startup_failed');
    return false;
  }
}

/**
 * Takes one Notion listing with no database read or write and no claim, and
 * applies it only while no listing was applied yet. An empty listing is
 * ignored, and a failed one is logged (`knowledge_startup_listing_failed`);
 * either way nothing becomes member-visible and the next tick tries again.
 * The log line carries the count and whether the listing was applied.
 */
async function applyFirstListing(options: KnowledgeSyncOptions): Promise<void> {
  try {
    const listed = await options.notion.listPages();
    const applied = listed.length > 0 && options.index.applyFirstListing(options.workspace, listed);
    options.logger.info({ event: 'knowledge_startup_listing', workspace: options.workspace, listed: listed.length, applied }, 'knowledge startup listing');
  } catch (error) {
    logError(options.logger, error, 'knowledge_startup_listing_failed');
  }
}

async function runClaimed(options: KnowledgeSyncOptions, now: Date): Promise<boolean> {
  const key = knowledgeJobKey(knowledgeSlot(now), options.workspace);
  try {
    // An absent key is claimed; a failed run of the same slot is retried; a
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
    options.index.load(await options.store.listKnowledgePages());
    await options.store.finishJobRun(key, now);
    return true;
  } catch (error) {
    // A failed run may still have deleted or re-read pages, so the index
    // follows the table, best effort. The listing the run applied stays, so a
    // failed reload never shows a page the listing hides.
    await options.store
      .listKnowledgePages()
      .then((pages) => options.index.load(pages))
      .catch((reloadError: unknown) => logError(options.logger, reloadError, 'knowledge_sync_failed'));
    await options.store
      .failJobRun(key)
      .catch((failError: unknown) => logError(options.logger, failError, 'knowledge_sync_failed'));
    logError(options.logger, error, 'knowledge_sync_failed');
    return false;
  }
}
