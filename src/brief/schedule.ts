import { berlinDate, berlinHour, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import type { BriefResult } from './types';

/** How often the job checks whether the brief is due. */
export const BRIEF_INTERVAL_MS = 5 * 60 * 1000;

/** The claim key of one Berlin day's brief. */
export function briefJobKey(date: string): string {
  return `brief:${date}`;
}

export interface BriefTickOptions {
  store: Store;
  clock: Clock;
  logger: Logger;
  /** BRIEF_HOUR: the brief goes out at or after this Berlin hour. */
  hour: number;
  build: () => Promise<BriefResult>;
  send: (text: string) => Promise<void>;
}

/**
 * One tick of the daily job. Sends at most once per Berlin date: the row is
 * the guarantee. An absent key is claimed, a `failed` key of the same day is
 * retried with one conditional update, and a `running` or `finished` key is
 * left alone. A failure before or during the send moves the claim to
 * `failed`; once the send has returned, a failing finish is only logged and
 * the claim stays `running`, so the next tick never sends twice. Returns
 * true when a message went out.
 */
export async function runBriefTick(options: BriefTickOptions): Promise<boolean> {
  const now = options.clock();
  if (berlinHour(now) < options.hour) return false;
  const date = berlinDate(now);
  const key = briefJobKey(date);
  try {
    if (!(await options.store.claimJobRun(key, now)) && !(await options.store.retryJobRun(key, now))) return false;
  } catch (error) {
    logError(options.logger, error, 'brief_failed');
    return false;
  }
  let sent = false;
  try {
    const result = await options.build();
    await options.send(result.text);
    sent = true;
    await options.store.finishJobRun(key, now);
    options.logger.info({ event: 'brief_sent', ...result.counts }, 'morning brief sent');
    return true;
  } catch (error) {
    if (sent) {
      // The send happened; only recording it failed. The claim stays
      // running, so no tick repeats the brief until startup recovery.
      logError(options.logger, error, 'brief_finish_failed');
      return true;
    }
    await options.store
      .failJobRun(key)
      .catch((failError: unknown) => logError(options.logger, failError, 'brief_failed'));
    logError(options.logger, error, 'brief_failed');
    return false;
  }
}
