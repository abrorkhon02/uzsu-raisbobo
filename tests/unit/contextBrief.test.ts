import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, errorSummary } from '../../src/logger';
import { BRIEF_TIMEOUT_MS, ContextBrief } from '../../src/memory/contextBrief';
import { SpendLedger } from '../../src/model/spend';
import { MemoryStore } from '../helpers/memoryStore';

afterEach(() => vi.useRealTimers());

describe('context brief time limit', () => {
  it('logs a call past the limit by its error class and elapsed milliseconds, with no text', async () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    const logger = createLogger(
      'trace',
      new Writable({
        write(chunk: Buffer, _encoding, done) {
          lines.push(chunk.toString());
          done();
        },
      }),
    );
    let now = new Date('2026-11-08T12:00:00.000Z');
    const spend = new SpendLedger({ store: new MemoryStore(), logger, clock: () => now, budgetsUsd: { exec: 50, member: 30 } });
    let asked = false;
    const brief = new ContextBrief({
      model: {
        createMessage: () => {
          asked = true;
          return new Promise(() => undefined);
        },
      },
      spend,
      logger,
      clock: () => now,
    });

    const result = brief.brief('secret-older-words', 'secret-new-words', { pool: 'exec', userId: 7001 });
    await vi.waitFor(() => expect(asked).toBe(true));
    now = new Date('2026-11-08T12:00:08.012Z');
    await vi.advanceTimersByTimeAsync(BRIEF_TIMEOUT_MS);

    expect(await result).toBeNull();
    const entries = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.msg === 'context_brief_failed');
    expect(entries.map(({ err, elapsedMs }) => ({ err, elapsedMs }))).toEqual([{ err: { name: 'CallTimedOut' }, elapsedMs: 8012 }]);
    expect(lines.join('')).not.toContain('secret');
  });

  it('names a plain error by its class', () => {
    const lines: string[] = [];
    const logger = createLogger('trace', new Writable({ write: (chunk: Buffer, _encoding, done) => (lines.push(chunk.toString()), done()) }));
    logger.error({ err: errorSummary(new Error('secret')) }, 'context_brief_failed');
    expect((JSON.parse(lines[0]!) as { err: unknown }).err).toEqual({ name: 'Error' });
  });
});
