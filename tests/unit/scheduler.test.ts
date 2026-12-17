import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../src/logger';
import { scheduleEvery } from '../../src/scheduler';

const silent = createLogger('silent');

afterEach(() => {
  vi.useRealTimers();
});

describe('scheduleEvery', () => {
  it('runs the first tick at once under the same guard, so an interval tick while it runs is a no-op', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const job = vi.fn(() => {
      calls += 1;
      return calls === 1 ? first : Promise.resolve();
    });

    const stop = scheduleEvery(silent, 'brief', 1000, job, { runNow: true });
    expect(job).toHaveBeenCalledTimes(1);

    // The startup tick is still running when several intervals fire.
    await vi.advanceTimersByTimeAsync(5000);
    expect(job).toHaveBeenCalledTimes(1);

    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(job).toHaveBeenCalledTimes(2);
    stop();
  });

  it('logs a job that throws before returning a promise and keeps scheduling, so startup never throws', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const job = vi.fn((): Promise<unknown> => {
      calls += 1;
      if (calls === 1) throw new Error('ENOENT');
      return Promise.resolve();
    });

    let stop: () => void = () => {};
    expect(() => {
      stop = scheduleEvery(silent, 'heartbeat', 1000, job, { runNow: true });
    }).not.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(job).toHaveBeenCalledTimes(2);
    stop();
  });

  it('waits for the interval when runNow is not set', async () => {
    vi.useFakeTimers();
    const job = vi.fn(() => Promise.resolve());

    const stop = scheduleEvery(silent, 'mail_watch', 1000, job);
    expect(job).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(job).toHaveBeenCalledTimes(1);
    stop();
  });

  it('logs a failure and keeps the interval running', async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    const logger = createLogger(
      'trace',
      new Writable({
        write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
          logs.push(chunk.toString());
          callback();
        },
      }),
    );
    const job = vi.fn(() => Promise.reject(new Error('boom')));

    const stop = scheduleEvery(logger, 'knowledge_sync', 1000, job);
    await vi.advanceTimersByTimeAsync(1000);

    expect(job).toHaveBeenCalledTimes(1);
    expect(logs.join('')).toContain('knowledge_sync_failed');
    await vi.advanceTimersByTimeAsync(1000);
    expect(job).toHaveBeenCalledTimes(2);
    stop();
  });
});
