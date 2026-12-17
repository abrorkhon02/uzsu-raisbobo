import { logError, type Logger } from './logger';

export type Stop = () => void;

export interface ScheduleEveryOptions {
  /**
   * Runs one tick at once, under the same in-flight flag as the interval
   * ticks. A tick still running when the interval fires makes that tick a
   * no-op.
   */
  runNow?: boolean;
}

/**
 * Runs a job every `intervalMs`. A run that is still going when the next
 * tick arrives makes that tick a no-op, and a failure, including a synchronous throw, is logged, never thrown.
 */
export function scheduleEvery(
  logger: Logger,
  name: string,
  intervalMs: number,
  job: () => Promise<unknown>,
  options: ScheduleEveryOptions = {},
): Stop {
  let running = false;
  const tick = (): void => {
    if (running) return;
    running = true;
    let started: Promise<unknown>;
    try {
      started = job();
    } catch (error) {
      started = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    started
      .catch((error: unknown) => logError(logger, error, `${name}_failed`))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, intervalMs);
  if (options.runNow === true) tick();
  return () => clearInterval(timer);
}
