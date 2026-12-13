import type { AccessStatus } from '../access';
import type { Clock } from '../clock';
import type { Logger } from '../logger';
import type { ApplicationCursor, ApplicationDelivery, Store } from '../store/types';
import { singleLine, textBlock } from '../text';
import type { ApplicationReader, ApplicationRow } from './reader';
import { recipientsFor, type ApplicationRoute } from './routes';
import { branchLabel, teamLabel } from './taxonomy';

// Alerts the right team lead in a private chat when a new application
// appears in the Verify database, in two steps that share the bot's own
// database. Reading: each tick reads the applications from a lookback window
// before the cursor (createdAt, id of the newest one seen), so a row that
// commits late is still found, and records one delivery row per application
// and recipient; a pair that has a row is never recorded twice. Delivering:
// due delivery rows are claimed atomically, sent and marked, so a failed or
// interrupted send is retried later and one slow recipient blocks nobody.
// The delivery table holds no applicant data; the text is built from a fresh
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
    | 'setApplicationCursor'
    | 'enqueueApplicationDeliveries'
    | 'claimApplicationDeliveries'
    | 'settleApplicationDelivery'
    | 'retryApplicationDelivery'
  >;
  routes: readonly ApplicationRoute[];
  /** The one access rule: people.json plus current Superheroes membership. */
  access: { status(userId: number): Promise<AccessStatus> };
  /** Sends plain text to a private chat. */
  send: (chatId: number, text: string) => Promise<void>;
  clock: Clock;
  logger: Logger;
  /** Base URL of the Verify web app; the admin link is left out when unset. */
  adminBaseUrl?: string;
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

/** The alert text: only position, team, branch, name, city, hours and reference. */
export function applicationAlertText(row: ApplicationRow, adminBaseUrl?: string): string {
  const team = teamLabel(row.team) ?? singleLine(row.team);
  const branch = branchLabel(row.branch) ?? singleLine(row.branch);
  const hours = singleLine(row.hoursPerWeek).replace(/ hours?$/, '');
  const lines = [
    `New application: ${singleLine(row.position)}, ${team}, ${branch}`,
    `${singleLine(row.fullName)}, ${singleLine(row.city)}, ${hours} h/week`,
    `Ref ${singleLine(row.reference)}`,
  ];
  const link = applicationsLink(adminBaseUrl);
  if (link !== undefined) lines.push(link);
  return textBlock(lines.join('\n'));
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
  if (typeof raw === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(raw)) return raw;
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

/**
 * Reads every application from the lookback window before the cursor, page
 * by page, oldest first. A page ends the read when it is not full.
 */
async function readWindow(reader: ApplicationReader, cursor: ApplicationCursor): Promise<ApplicationRow[]> {
  const rows: ApplicationRow[] = [];
  let position = { createdAt: new Date(cursor.lastCreatedAt.getTime() - APPLICATION_LOOKBACK_MS), id: '' };
  for (let page = 0; page < APPLICATION_MAX_PAGES; page += 1) {
    const batch = await reader.after(position, APPLICATION_BATCH);
    rows.push(...batch);
    const last = batch.at(-1);
    if (last === undefined || batch.length < APPLICATION_BATCH) break;
    position = { createdAt: last.createdAt, id: last.id };
  }
  return rows;
}

function isAfter(row: ApplicationRow, cursor: ApplicationCursor): boolean {
  const t = row.createdAt.getTime();
  const c = cursor.lastCreatedAt.getTime();
  return t > c || (t === c && row.id > cursor.lastId);
}

/**
 * One tick. The first run only records the newest existing application, and
 * marks the existing applications of the lookback window as already handled.
 * After that the tick reads new applications into delivery rows, moves the
 * cursor, and delivers whatever is due.
 */
export async function runApplicationAlertsTick(options: ApplicationAlertOptions): Promise<void> {
  const { reader, store, logger } = options;
  const counts: Counts = { rows: 0, queued: 0, unrouted: 0, sent: 0, denied: 0, forbidden: 0, retried: 0, gaveUp: 0 };
  const cursor = await store.getApplicationCursor();
  if (cursor === null) {
    const newest = await reader.newest();
    const start = newest === null ? { lastCreatedAt: options.clock(), lastId: '' } : { lastCreatedAt: newest.createdAt, lastId: newest.id };
    if (newest !== null) await enqueue(options, await readWindow(reader, start), true, counts, null);
    await store.setApplicationCursor(start);
    logger.info({ event: 'application_alerts_started', existing: newest !== null }, 'application alerts started');
    return;
  }

  const rows = await readWindow(reader, cursor);
  await enqueue(options, rows, false, counts, cursor);
  const newest = rows.filter((row) => isAfter(row, cursor)).at(-1);
  if (newest !== undefined) await store.setApplicationCursor({ lastCreatedAt: newest.createdAt, lastId: newest.id });
  await deliver(options, counts);
  if (counts.queued > 0 || counts.unrouted > 0 || counts.sent + counts.denied + counts.forbidden + counts.retried + counts.gaveUp > 0) {
    logger.info({ event: 'application_alerts', ...counts }, 'application alerts handled');
  }
}

async function enqueue(
  options: ApplicationAlertOptions,
  rows: readonly ApplicationRow[],
  baseline: boolean,
  counts: Counts,
  cursor: ApplicationCursor | null,
): Promise<void> {
  const items = rows.flatMap((row) => {
    const recipients = recipientsFor(options.routes, row.branch, row.team);
    if (recipients.length === 0 && cursor !== null && isAfter(row, cursor)) counts.unrouted += 1;
    return recipients.map((recipient) => ({ applicationId: row.id, recipient }));
  });
  const queued = await options.store.enqueueApplicationDeliveries(items, baseline, options.clock());
  if (!baseline) {
    counts.queued += queued;
    counts.rows += cursor === null ? 0 : rows.filter((row) => isAfter(row, cursor)).length;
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
    const claimed = await store.claimApplicationDeliveries(options.clock(), DELIVERY_BATCH, DELIVERY_LEASE_MS);
    if (claimed.length === 0) return;
    const applications = new Map((await reader.byIds([...new Set(claimed.map((d) => d.applicationId))])).map((row) => [row.id, row]));
    for (const delivery of claimed) {
      const now = options.clock();
      const row = applications.get(delivery.applicationId);
      if (row === undefined) {
        await store.settleApplicationDelivery(delivery.id, 'failed_permanent', 'application_gone', now);
        counts.gaveUp += 1;
        logger.error({ event: 'application_alert_gave_up', applicationId: delivery.applicationId, code: 'application_gone' }, 'application alert given up');
        continue;
      }
      const status = await statusOf(delivery.recipient);
      if (status === 'denied') {
        await store.settleApplicationDelivery(delivery.id, 'denied', null, now);
        counts.denied += 1;
        continue;
      }
      let errorCode: string;
      let waitMs = 0;
      if (status === 'unknown') errorCode = 'access_unknown';
      else {
        try {
          await options.send(delivery.recipient, applicationAlertText(row, options.adminBaseUrl));
        } catch (error) {
          if (isForbidden(error)) {
            await store.settleApplicationDelivery(delivery.id, 'forbidden', 'tg_403', now);
            counts.forbidden += 1;
            continue;
          }
          // Any other failure, a send that may have reached Telegram included, is retried: one duplicate
          // alert is preferred over a lost one. The same holds for a tick that dies before the sent mark:
          // the claim lease expires and the alert goes out once more.
          errorCode = errorCodeOf(error);
          waitMs = retryAfterMs(error);
          await retryOrGiveUp(delivery, row, errorCode, waitMs, now);
          continue;
        }
        await store.settleApplicationDelivery(delivery.id, 'sent', null, now);
        counts.sent += 1;
        continue;
      }
      await retryOrGiveUp(delivery, row, errorCode, waitMs, now);
    }
  }

  async function retryOrGiveUp(delivery: ApplicationDelivery, row: ApplicationRow, errorCode: string, waitMs: number, now: Date): Promise<void> {
    if (delivery.attempts >= DELIVERY_MAX_ATTEMPTS) {
      await store.settleApplicationDelivery(delivery.id, 'failed_permanent', errorCode, now);
      counts.gaveUp += 1;
      logger.error({ event: 'application_alert_gave_up', reference: row.reference, code: errorCode, attempts: delivery.attempts }, 'application alert given up');
      return;
    }
    await store.retryApplicationDelivery(delivery.id, new Date(now.getTime() + Math.max(backoffMs(delivery.attempts), waitMs)), errorCode, now);
    counts.retried += 1;
    logger.warn({ event: 'application_alert_retry', reference: row.reference, code: errorCode, attempts: delivery.attempts }, 'application alert will be retried');
  }
}
