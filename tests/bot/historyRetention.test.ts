import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { historyCutoff } from '../../src/services/actions';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const usage = (at: Date) => ({
  at,
  pool: 'exec' as const,
  telegramUserId: TG.amina.id,
  model: 'm',
  inputTokens: 1,
  outputTokens: 1,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  costMicroUsd: 100,
});
const logEntry = (at: Date) => ({ at, telegramUserId: TG.amina.id, kind: 'add_comment' as const, linearIdentifier: 'OPS-1', outcome: 'done' as const });

describe('history retention', () => {
  it('puts the cut-off 24 calendar months before now', () => {
    expect(historyCutoff(new Date('2026-11-08T12:00:00.000Z')).toISOString()).toBe('2024-11-08T12:00:00.000Z');
  });

  it('clamps the day to the end of the target month', () => {
    expect(historyCutoff(new Date('2028-02-29T12:00:00.000Z')).toISOString()).toBe('2026-02-28T12:00:00.000Z');
    expect(historyCutoff(new Date('2026-03-31T00:00:00.000Z')).toISOString()).toBe('2024-03-31T00:00:00.000Z');
    expect(historyCutoff(new Date('2026-12-31T23:59:59.000Z')).toISOString()).toBe('2024-12-31T23:59:59.000Z');
  });

  it('the sweep deletes action log and usage rows older than 24 months and keeps the rest', async () => {
    const old = new Date('2024-10-01T00:00:00.000Z');
    const recent = new Date('2024-11-20T00:00:00.000Z');
    const thisMonth = new Date('2026-11-02T00:00:00.000Z');
    for (const at of [old, recent, thisMonth]) {
      await h.store.logAction(logEntry(at));
      await h.store.recordUsage(usage(at));
    }

    await h.advance(0);

    expect(await h.store.costSince(new Date(0), 'exec')).toBe(200);
    expect(await h.store.costSince(new Date('2026-11-01T00:00:00.000Z'), 'exec')).toBe(100);
    expect(await h.actionLog()).toHaveLength(2);
  });

  it('purgeHistory counts both tables and keeps a row exactly at the cut-off', async () => {
    const cut = new Date('2024-11-08T12:00:00.000Z');
    await h.store.logAction(logEntry(new Date(cut.getTime() - 1)));
    await h.store.logAction(logEntry(cut));
    await h.store.recordUsage(usage(new Date(cut.getTime() - 1)));
    await h.store.recordUsage(usage(new Date(cut.getTime() - 2)));

    expect(await h.store.purgeHistory(cut)).toEqual({ actionLog: 1, usage: 2 });
    expect(await h.store.purgeHistory(cut)).toEqual({ actionLog: 0, usage: 0 });
  });
});
