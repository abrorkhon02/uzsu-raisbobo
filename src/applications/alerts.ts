import type { AccessStatus } from '../access';
import type { Clock } from '../clock';
import type { Logger } from '../logger';
import type { ApplicationCursor, ApplicationCursorPosition, ApplicationDelivery, Store } from '../store/types';
import { safeUrl } from '../reminders/html';
import type { LinkButton } from '../htmlSend';
import { escapeHtml, singleLine } from '../text';
import type { ApplicationPosition, ApplicationReader, ApplicationRow } from './reader';
import { recipientsFor, type ApplicationRoute } from './routes';
import { OPEN_IN_ADMIN } from '../copy';

// Alerts the right team lead in a private chat when a new application
// appears in the Verify database, in two steps that share the bot's own
// database. Reading: each tick reads the applications from a lookback window
// before the cursor (createdAt, id of the newest one seen), so a row that
// commits late is still found, and records one delivery row per application
// and recipient; a pair that has a row is never recorded twice. Delivering:
// due delivery rows are claimed atomically, sent and marked, so a failed or
// interrupted send is retried later and one slow recipient blocks nobody.
// With a copy target from the access register, each new routed application
// is also posted once to an exec group topic, without retries.
// The start is one read and one transaction that sets the cursor and records
// the suppression rows together; nothing else writes either. The delivery table holds no applicant data; the text is built from a fresh
// read of the application. Logs carry counts, the reference and error codes
// only; the model is never called.

/** How often the job polls. */
export const APPLICATION_ALERT_INTERVAL_MS = 5 * 60 * 1000;
/** The applications read per page. */
export const APPLICATION_BATCH = 50;
/** The most pages read per tick. */
export const APPLICATION_MAX_PAGES = 20;
/** A row that commits later than this after its creation time can be missed. */
export const APPLICATION_LOOKBACK_MS = 10 * 60 * 1000;
/** The default for the most applications one baseline read may return (env APPLICATION_BASELINE_LIMIT); a larger one is refused. */
export const APPLICATION_BASELINE_LIMIT = APPLICATION_BATCH * APPLICATION_MAX_PAGES;
/** The deliveries claimed per round. */
export const DELIVERY_BATCH = 100;
/** A claim holds its rows this long; a crashed tick's rows come back after it. */
export const DELIVERY_LEASE_MS = 10 * 60 * 1000;
/** Attempts, the claim that sends included, before a delivery is given up. */
export const DELIVERY_MAX_ATTEMPTS = 12;
const BACKOFF_BASE_MS = 60 * 1000;
const BACKOFF_CAP_MS = 60 * 60 * 1000;

export interface ApplicationAlertOptions {
  reader: ApplicationReader;
  store: Pick<
    Store,
    | 'getApplicationCursor'
    | 'beginApplicationAlerts'
    | 'recordApplicationScan'
    | 'claimApplicationDeliveries'
    | 'settleApplicationDelivery'
    | 'retryApplicationDelivery'
  >;
  routes: readonly ApplicationRoute[];
  /** The one access rule: people.json plus current Superheroes membership. */
  access: { status(userId: number): Promise<AccessStatus> };
  /** Sends the alert (Telegram HTML) to a private chat, with its link button. */
  send: (chatId: number, text: string, button?: LinkButton) => Promise<void>;
  clock: Clock;
  logger: Logger;
  /** Base URL of the Verify web app; the admin link is left out when unset. */
  adminBaseUrl?: string;
  /** The most applications the start may suppress; a larger read is refused. Defaults to APPLICATION_BASELINE_LIMIT. */
  baselineLimit?: number;
  /** A copy of each new routed application for an exec group topic; absent means no copies. */
  copy?: AlertCopy;
}

/**
 * Where the register sends a copy of each new alert besides the team leads.
 * The copy goes out once, right after the scan that found the application is
 * recorded; a failed copy is logged and not retried.
 */
export interface AlertCopy {
  chatId: number;
  topicId?: number;
  /** Sends the alert (Telegram HTML) to a group, in a topic when one is given, with its link button. */
  send: (chatId: number, topicId: number | undefined, text: string, button?: LinkButton) => Promise<void>;
}

interface Counts {
  rows: number;
  queued: number;
  unrouted: number;
  sent: number;
  denied: number;
  forbidden: number;
  retried: number;
  gaveUp: number;
  copied: number;
}

/** The admin applications list under the base URL; undefined when there is no usable base. */
function applicationsLink(base: string | undefined): string | undefined {
  if (base === undefined) return undefined;
  try {
    const url = new URL(base);
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/applications`;
    return url.toString();
  } catch {
    return undefined;
  }
}

/** The alert: the position in bold, then name, city and hours on one line; the link button opens the admin list when its base is a usable https URL. */
export function applicationAlert(row: ApplicationRow, adminBaseUrl?: string): { text: string; button?: LinkButton } {
  const hours = singleLine(row.hoursPerWeek).replace(/ hours?$/, '');
  const text = [
    `<b>New application</b> · ${escapeHtml(singleLine(row.position))}`,
    `${escapeHtml(singleLine(row.fullName))} · ${escapeHtml(singleLine(row.city))} · ${escapeHtml(hours)} h/week`,
  ].join('\n');
  const link = applicationsLink(adminBaseUrl);
  const url = link === undefined ? null : safeUrl(link);
  return url === null ? { text } : { text, button: { label: OPEN_IN_ADMIN, url } };
}

/** A 403 from the Bot API: the person never started the bot. */
function isForbidden(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { error_code?: unknown; status?: unknown; code?: unknown };
  return record.error_code === 403 || record.status === 403 || record.code === 403;
}

/** A short code for a failed send: the Telegram or system code, never the message. */
function errorCodeOf(error: unknown): string {
  if (!error || typeof error !== 'object') return 'send_error';
  const record = error as { error_code?: unknown; status?: unknown; code?: unknown };
  const raw = record.error_code ?? record.status ?? record.code;
  if (typeof raw === 'number') return `tg_${raw}`;
  // 'baseline' marks the suppression rows of the start and is never a send failure code.
  if (typeof raw === 'string' && raw !== 'baseline' && /^[A-Za-z0-9_.-]{1,32}$/.test(raw)) return raw;
  return 'send_error';
}

/** Seconds Telegram asked to wait (429), when the error carries it. */
function retryAfterMs(error: unknown): number {
  const seconds = (error as { parameters?: { retry_after?: unknown } } | null)?.parameters?.retry_after;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, BACKOFF_CAP_MS) : 0;
}

function backoffMs(attempts: number): number {
  return Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

/** Reads pages oldest first from a position; stops at a short page or the page cap. */
async function readPages(reader: ApplicationReader, from: ApplicationPosition, until?: (row: ApplicationRow) => boolean): Promise<ApplicationRow[]> {
  const rows: ApplicationRow[] = [];
  let position = from;
  for (let page = 0; page < APPLICATION_MAX_PAGES; page += 1) {
    const batch = await reader.after(position, APPLICATION_BATCH);
    for (const row of batch) {
      if (until?.(row)) return rows;
      rows.push(row);
    }
    const last = batch.at(-1);
    if (last === undefined || batch.length < APPLICATION_BATCH) break;
    position = { createdAt: last.createdAt, id: last.id };
  }
  return rows;
}

const windowStart = (position: ApplicationCursorPosition): ApplicationPosition => ({
  createdAt: new Date(position.lastCreatedAt.getTime() - APPLICATION_LOOKBACK_MS),
  id: '',
});

/**
 * The applications after the cursor come first, so a long lookback window can never use up the page cap
 * before the new rows are reached; then the lookback window (rows at or before the cursor), oldest first.
 */
async function readRows(reader: ApplicationReader, cursor: ApplicationCursorPosition): Promise<{ fresh: ApplicationRow[]; window: ApplicationRow[] }> {
  const fresh = await readPages(reader, { createdAt: cursor.lastCreatedAt, id: cursor.lastId });
  const window = await readPages(reader, windowStart(cursor), (row) => isAfter(row, cursor));
  return { fresh, window };
}

function isAfter(row: ApplicationRow, cursor: ApplicationCursorPosition): boolean {
  const t = row.createdAt.getTime();
  const c = cursor.lastCreatedAt.getTime();
  return t > c || (t === c && row.id > cursor.lastId);
}

/**
 * One tick. The decision "baseline or scan" comes from the stored cursor row alone. Without a finished
 * baseline the tick starts the alerts (one read, one transaction); a refused or lost start ends the tick and
 * the next one reads the state again. Then the tick scans, records and delivers.
 */
export async function runApplicationAlertsTick(options: ApplicationAlertOptions): Promise<void> {
  const { store, logger } = options;
  const counts: Counts = { rows: 0, queued: 0, unrouted: 0, sent: 0, denied: 0, forbidden: 0, retried: 0, gaveUp: 0, copied: 0 };
  const stored = await store.getApplicationCursor();
  const cursor = stored?.baselineDone === true ? stored : await startAlerts(options, stored);
  if (cursor === null) return;
  await scan(options, cursor, counts);
  await deliver(options, counts);
  if (counts.queued > 0 || counts.unrouted > 0 || counts.copied > 0 || counts.sent + counts.denied + counts.forbidden + counts.retried + counts.gaveUp > 0) {
    logger.info({ event: 'application_alerts', ...counts }, 'application alerts handled');
  }
}

/**
 * The one baseline. Reads once (the newest application with its lookback window on a first run, or the window
 * of the stored cursor on an upgrade), suppresses the routed pairs at or before the epoch and commits them with
 * the cursor. Null when refused (too many rows) or when another tick committed first.
 */
async function startAlerts(options: ApplicationAlertOptions, stored: ApplicationCursor | null): Promise<ApplicationCursorPosition | null> {
  const { reader, store, logger } = options;
  const limit = options.baselineLimit ?? APPLICATION_BASELINE_LIMIT;
  const read =
    stored === null
      ? await reader.newestWindow(APPLICATION_LOOKBACK_MS, limit + 1)
      : await reader.after(windowStart(stored), limit + 1);
  if (read.length > limit) {
    logger.error({ event: 'application_alert_baseline_too_large', limit }, 'application alert baseline refused: too many applications');
    return null;
  }
  const last = read.at(-1);
  const epoch: ApplicationCursorPosition =
    stored !== null
      ? { lastCreatedAt: stored.lastCreatedAt, lastId: stored.lastId }
      : last !== undefined
        ? { lastCreatedAt: last.createdAt, lastId: last.id }
        : { lastCreatedAt: options.clock(), lastId: '' };
  const suppressed = read
    .filter((row) => !isAfter(row, epoch))
    .flatMap((row) => recipientsFor(options.routes, row.branch, row.team).map((recipient) => ({ applicationId: row.id, recipient })));
  if (!(await store.beginApplicationAlerts(epoch, suppressed, options.clock()))) return null;
  logger.info({ event: 'application_alerts_started', existing: stored !== null || last !== undefined, suppressed: suppressed.length }, 'application alerts started');
  return epoch;
}

/** Reads the scan range and records its pairs and the cursor move in one write. */
async function scan(options: ApplicationAlertOptions, cursor: ApplicationCursorPosition, counts: Counts): Promise<void> {
  const { fresh, window } = await readRows(options.reader, cursor);
  const pairsOf = (rows: readonly ApplicationRow[], countUnrouted: boolean) =>
    rows.flatMap((row) => {
      const recipients = recipientsFor(options.routes, row.branch, row.team);
      if (recipients.length === 0 && countUnrouted) counts.unrouted += 1;
      return recipients.map((recipient) => ({ applicationId: row.id, recipient }));
    });
  const items = [...pairsOf(window, false), ...pairsOf(fresh, true)];
  const newest = fresh.at(-1);
  counts.rows += fresh.length;
  const recorded = await options.store.recordApplicationScan(items, newest === undefined ? null : { lastCreatedAt: newest.createdAt, lastId: newest.id }, options.clock());
  counts.queued += recorded.added;
  if (!options.copy) return;
  const scanned = new Map([...window, ...fresh].map((row) => [row.id, row]));
  const firsts = recorded.firstDelivered.flatMap((id) => scanned.get(id) ?? []);
  await sendCopies(options, options.copy, firsts, counts);
}

/**
 * One copy per application whose first delivery row this scan wrote, from the
 * lookback window or after the cursor. A later scan finds that row and copies
 * nothing; a failed copy is only logged.
 */
async function sendCopies(options: ApplicationAlertOptions, copy: AlertCopy, rows: readonly ApplicationRow[], counts: Counts): Promise<void> {
  for (const row of rows) {
    try {
      const alert = applicationAlert(row, options.adminBaseUrl);
      await copy.send(copy.chatId, copy.topicId, alert.text, alert.button);
      counts.copied += 1;
    } catch (error) {
      options.logger.warn({ event: 'application_alert_copy_failed', reference: row.reference, code: errorCodeOf(error) }, 'application alert copy failed');
    }
  }
}

/** Claims due deliveries in rounds until none is due, and sends each one. */
async function deliver(options: ApplicationAlertOptions, counts: Counts): Promise<void> {
  const { reader, store, logger } = options;
  const access = new Map<number, Promise<AccessStatus>>();
  const statusOf = (id: number): Promise<AccessStatus> => {
    let status = access.get(id);
    if (status === undefined) {
      status = options.access.status(id).catch((): AccessStatus => 'unknown');
      access.set(id, status);
    }
    return status;
  };

  for (;;) {
    const claimedAt = options.clock();
    const claimed = await store.claimApplicationDeliveries(claimedAt, DELIVERY_BATCH, DELIVERY_LEASE_MS);
    if (claimed.length === 0) return;
    const applications = new Map((await reader.byIds([...new Set(claimed.map((d) => d.applicationId))])).map((row) => [row.id, row]));
    for (const delivery of claimed) {
      const row = applications.get(delivery.applicationId);
      if (row === undefined) {
        await store.settleApplicationDelivery(delivery.id, delivery.leaseToken, 'failed_permanent', 'application_gone', options.clock());
        counts.gaveUp += 1;
        logger.error({ event: 'application_alert_gave_up', applicationId: delivery.applicationId, code: 'application_gone' }, 'application alert given up');
        continue;
      }
      if (!recipientsFor(options.routes, row.branch, row.team).includes(delivery.recipient)) {
        await store.settleApplicationDelivery(delivery.id, delivery.leaseToken, 'denied', 'unrouted', options.clock());
        counts.denied += 1;
        continue;
      }
      const status = await statusOf(delivery.recipient);
      if (status === 'denied') {
        await store.settleApplicationDelivery(delivery.id, delivery.leaseToken, 'denied', null, options.clock());
        counts.denied += 1;
        continue;
      }
      let errorCode: string;
      let waitMs = 0;
      if (status === 'unknown') errorCode = 'access_unknown';
      else {
        // A claim older than its lease may have been taken over by another tick: leave the row to that claim.
        if (options.clock().getTime() >= claimedAt.getTime() + DELIVERY_LEASE_MS) continue;
        try {
          const alert = applicationAlert(row, options.adminBaseUrl);
          await options.send(delivery.recipient, alert.text, alert.button);
        } catch (error) {
          if (isForbidden(error)) {
            await store.settleApplicationDelivery(delivery.id, delivery.leaseToken, 'forbidden', 'tg_403', options.clock());
            counts.forbidden += 1;
            continue;
          }
          // Any other failure, a send that may have reached Telegram included, is retried: one duplicate
          // alert is preferred over a lost one. The same holds for a tick that dies before the sent mark:
          // the claim lease expires and the alert goes out once more.
          errorCode = errorCodeOf(error);
          waitMs = retryAfterMs(error);
          await retryOrGiveUp(delivery, row, errorCode, waitMs);
          continue;
        }
        await store.settleApplicationDelivery(delivery.id, delivery.leaseToken, 'sent', null, options.clock());
        counts.sent += 1;
        continue;
      }
      await retryOrGiveUp(delivery, row, errorCode, waitMs);
    }
  }

  async function retryOrGiveUp(delivery: ApplicationDelivery, row: ApplicationRow, errorCode: string, waitMs: number): Promise<void> {
    // The clock is read after the send attempt, so the backoff counts from when the attempt ended.
    const now = options.clock();
    if (delivery.attempts >= DELIVERY_MAX_ATTEMPTS) {
      await store.settleApplicationDelivery(delivery.id, delivery.leaseToken, 'failed_permanent', errorCode, now);
      counts.gaveUp += 1;
      logger.error({ event: 'application_alert_gave_up', reference: row.reference, code: errorCode, attempts: delivery.attempts }, 'application alert given up');
      return;
    }
    await store.retryApplicationDelivery(delivery.id, delivery.leaseToken, new Date(now.getTime() + Math.max(backoffMs(delivery.attempts), waitMs)), errorCode, now);
    counts.retried += 1;
    logger.warn({ event: 'application_alert_retry', reference: row.reference, code: errorCode, attempts: delivery.attempts }, 'application alert will be retried');
  }
}
