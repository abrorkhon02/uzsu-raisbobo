import { berlinDate, TIME_ZONE, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import type { BriefResult } from './types';

/** How often the job checks whether the brief is due. */
export const BRIEF_INTERVAL_MS = 5 * 60 * 1000;

const hourFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  hourCycle: 'h23',
});

/** The Berlin wall-clock hour of an instant, 0 to 23. */
export function berlinHour(instant: Date): number {
  return Number(hourFormat.format(instant));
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
 * One tick of the daily job. Sends at most once per Berlin date: the claim is
 * the guarantee, and it is released when sending fails so a later tick can
 * try again. Returns true when a message went out.
 */
export async function runBriefTick(options: BriefTickOptions): Promise<boolean> {
  const now = options.clock();
  if (berlinHour(now) < options.hour) return false;
  const date = berlinDate(now);
  let claimed = false;
  try {
    claimed = await options.store.claimBriefRun(date, now);
    if (!claimed) return false;
    const result = await options.build();
    await options.send(result.text);
    options.logger.info({ event: 'brief_sent', ...result.counts }, 'morning brief sent');
    return true;
  } catch (error) {
    if (claimed) {
      await options.store
        .releaseBriefRun(date)
        .catch((releaseError: unknown) => logError(options.logger, releaseError, 'brief_failed'));
    }
    logError(options.logger, error, 'brief_failed');
    return false;
  }
}
