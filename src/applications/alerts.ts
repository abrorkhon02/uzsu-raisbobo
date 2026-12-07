import type { AccessStatus } from '../access';
import type { Clock } from '../clock';
import { errorSummary, type Logger } from '../logger';
import type { Store } from '../store/types';
import { singleLine, textBlock } from '../text';
import type { ApplicationReader, ApplicationRow } from './reader';
import { recipientsFor, type ApplicationRoute } from './routes';
import { branchLabel, teamLabel } from './taxonomy';

// Alerts the right team lead in a private chat when a new application
// appears in the Verify database. The cursor (createdAt, id of the last
// handled application) lives in the bot's own database. Logs carry counts and
// the reference only; the model is never called.

/** How often the job polls. */
export const APPLICATION_ALERT_INTERVAL_MS = 5 * 60 * 1000;
/** The most applications handled per tick. */
export const APPLICATION_BATCH = 50;

export interface ApplicationAlertOptions {
  reader: ApplicationReader;
  store: Pick<Store, 'getApplicationCursor' | 'setApplicationCursor'>;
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
  sent: number;
  denied: number;
  forbidden: number;
  failed: number;
  unrouted: number;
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
  if (adminBaseUrl !== undefined) lines.push(`${adminBaseUrl.replace(/\/+$/, '')}/applications`);
  return textBlock(lines.join('\n'));
}

/** A 403 from the Bot API: the person never started the bot. */
function isForbidden(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { error_code?: unknown; status?: unknown; code?: unknown };
  return record.error_code === 403 || record.status === 403 || record.code === 403;
}

/**
 * One tick. The first run only records the newest existing application. After
 * that each new application is handled in order and the cursor moves after
 * its sends. A recipient whose access cannot be determined stops the tick
 * before that application, so the next tick retries it.
 */
export async function runApplicationAlertsTick(options: ApplicationAlertOptions): Promise<void> {
  const { reader, store, logger } = options;
  const cursor = await store.getApplicationCursor();
  if (cursor === null) {
    const newest = await reader.newest();
    await store.setApplicationCursor(
      newest === null ? { lastCreatedAt: options.clock(), lastId: '' } : { lastCreatedAt: newest.createdAt, lastId: newest.id },
    );
    logger.info({ event: 'application_alerts_started', existing: newest !== null }, 'application alerts started');
    return;
  }

  const rows = await reader.after({ createdAt: cursor.lastCreatedAt, id: cursor.lastId }, APPLICATION_BATCH);
  const counts: Counts = { rows: 0, sent: 0, denied: 0, forbidden: 0, failed: 0, unrouted: 0 };
  let stalled = false;
  for (const row of rows) {
    const recipients = recipientsFor(options.routes, row.branch, row.team);
    if (recipients.length === 0) {
      counts.unrouted += 1;
    } else {
      const statuses = await Promise.all(recipients.map((id) => options.access.status(id)));
      if (statuses.includes('unknown')) {
        stalled = true;
        break;
      }
      const text = applicationAlertText(row, options.adminBaseUrl);
      for (const [index, recipient] of recipients.entries()) {
        if (statuses[index] !== 'allowed') {
          counts.denied += 1;
          continue;
        }
        try {
          await options.send(recipient, text);
          counts.sent += 1;
        } catch (error) {
          if (isForbidden(error)) counts.forbidden += 1;
          else {
            counts.failed += 1;
            logger.error({ event: 'application_alert_failed', reference: row.reference, err: errorSummary(error) }, 'application alert failed');
          }
        }
      }
    }
    await store.setApplicationCursor({ lastCreatedAt: row.createdAt, lastId: row.id });
    counts.rows += 1;
  }
  if (counts.rows > 0 || stalled) {
    logger.info({ event: 'application_alerts', ...counts, stalled }, 'application alerts handled');
  }
}
