import type { AccessStatus } from '../access';
import { berlinDate, berlinHour, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import type { BriefMessage, BriefResult } from './types';

/** How often the job checks whether the brief is due. */
export const BRIEF_INTERVAL_MS = 5 * 60 * 1000;

/** The claim key of one Berlin day's brief for one recipient. */
export function briefJobKey(date: string, recipientId: number): string {
  return `brief:${date}:${recipientId}`;
}

/** Written once and for good when a day's brief does not bring the recipient's tasks; the reminder then does. */
export function tasksOpenKey(date: string, recipientId: number): string {
  return `${briefJobKey(date, recipientId)}:tasks-open`;
}

/** The claim key of one Berlin day's brief before briefs were per recipient. */
export function legacyBriefJobKey(date: string): string {
  return `brief:${date}`;
}

export interface BriefTickOptions {
  store: Store;
  clock: Clock;
  logger: Logger;
  /** BRIEF_HOUR: the brief goes out at or after this Berlin hour. */
  hour: number;
  /** The register's brief recipients. */
  recipients: readonly number[];
  build: (recipientId: number) => Promise<BriefResult>;
  send: (recipientId: number, message: BriefMessage) => Promise<void>;
  /**
   * The exec rule, checked after each claim and again just before the send,
   * since building the brief takes long enough for a removal to land in
   * between. The check before the send is `fresh`: it asks Telegram again
   * instead of trusting a cached membership answer. Anything other than
   * `allowed` fails the claim, so the next tick asks again. Absent without
   * the register.
   */
  allowed?: (recipientId: number, options: { fresh: boolean }) => Promise<AccessStatus>;
}

/**
 * The tick of the daily brief job as main.ts schedules it: with the access
 * register on, every send is gated by the exec rule of `access`; without it
 * the register's brief list stands alone.
 */
export function createBriefTick(
  options: Omit<BriefTickOptions, 'allowed'> & {
    register: { on: boolean };
    access: { status: (userId: number, options: { fresh: boolean }) => Promise<AccessStatus> };
  },
): () => Promise<boolean> {
  const { register, access, ...tick } = options;
  // Brief recipients read in a private chat, so the exec rule applies as is.
  const gate = register.on ? { allowed: (recipientId: number, check: { fresh: boolean }) => access.status(recipientId, check) } : {};
  return () => runBriefTick({ ...tick, ...gate });
}

/**
 * One tick of the daily job: each recipient gets at most one brief per
 * Berlin date, under a claim of their own, so one failing recipient never
 * stops or repeats another's. A finished legacy `brief:<date>` row means
 * that day's brief already went out under the single-claim job, so nobody
 * gets another; a failed read of it sends nothing and the next tick asks
 * again. Returns true when any message went out.
 */
export async function runBriefTick(options: BriefTickOptions): Promise<boolean> {
  const now = options.clock();
  if (berlinHour(now) < options.hour) return false;
  const date = berlinDate(now);
  try {
    if ((await options.store.jobRunStatus(legacyBriefJobKey(date))) === 'finished') return false;
  } catch (error) {
    logError(options.logger, error, 'brief_failed');
    return false;
  }
  let any = false;
  for (const recipientId of options.recipients) {
    if (await sendOne(options, briefJobKey(date, recipientId), recipientId, now)) any = true;
  }
  return any;
}

/**
 * One recipient's brief. The row is the guarantee: an absent key is claimed,
 * a `failed` key of the same day is retried with one conditional update, and
 * a `running` or `finished` key is left alone. For a recipient who switched the
 * brief off the claim is finished without a brief. A recipient the exec rule does
 * not allow, before the build or just before the send, or a failure before
 * or during the send, moves the claim to
 * `failed`; once the send has returned, a failing
 * finish is only logged and the claim stays `running`, so the next tick never
 * sends twice.
 */
async function sendOne(options: BriefTickOptions, key: string, recipientId: number, now: Date): Promise<boolean> {
  try {
    if (!(await options.store.claimJobRun(key, now)) && !(await options.store.retryJobRun(key, now))) return false;
  } catch (error) {
    logError(options.logger, error, 'brief_failed');
    return false;
  }
  let sent = false;
  try {
    if (!(await options.store.schedules.briefOn(recipientId))) {
      // The day is over for the brief, so switching it on later brings tomorrow's; the reminder then brings the tasks.
      await options.store.finishJobRuns([tasksOpenKey(berlinDate(now), recipientId)], now);
      await options.store.finishJobRun(key, now);
      return false;
    }
    if (await withheld(options, key, recipientId, false)) return false;
    const result = await options.build(recipientId);
    if (await withheld(options, key, recipientId, true)) return false;
    await options.send(recipientId, result.message);
    sent = true;
    // The brief is out without the recipient's tasks, so the reminder brings them.
    if (!result.tasksRead) await options.store.finishJobRuns([tasksOpenKey(berlinDate(now), recipientId)], now);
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

/** True, with the claim failed, when the exec rule does not allow the recipient right now; `fresh` bypasses cached membership answers. */
async function withheld(options: BriefTickOptions, key: string, recipientId: number, fresh: boolean): Promise<boolean> {
  if (options.allowed === undefined) return false;
  const status = await options.allowed(recipientId, { fresh });
  if (status === 'allowed') return false;
  await options.store.failJobRun(key);
  options.logger.info({ event: 'brief_withheld', status }, 'morning brief withheld: recipient not allowed');
  return true;
}
