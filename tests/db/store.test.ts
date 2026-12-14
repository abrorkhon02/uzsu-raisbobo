import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { NewPendingAction } from '../../src/store/types';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const store = new PrismaStore(prisma);
const T0 = new Date('2026-11-08T12:00:00.000Z');
const MINUTE = 60 * 1000;
/** A Telegram user id above 32 bits, as Telegram issues them. */
const BIG_USER = 5_123_456_789;
const GROUP = -1001000000777;

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

function action(over: Partial<NewPendingAction> = {}): NewPendingAction {
  return {
    id: randomUUID(),
    telegramUserId: BIG_USER,
    chatId: GROUP,
    kind: 'add_comment',
    payload: { kind: 'add_comment', askerName: 'Amina', issueId: 'i1', identifier: 'OPS-12', title: 'T', body: 'RaisBobo, for Amina:\n\nhi' },
    createdAt: T0,
    expiresAt: new Date(T0.getTime() + 10 * MINUTE),
    ...over,
  };
}

describe('PrismaStore pending actions', () => {
  it('round-trips a pending action with large ids and its JSON payload', async () => {
    const a = action();
    await store.createPending(a);
    await store.setCardMessage(a.id, 5001);

    expect(await store.getPending(a.id)).toEqual({ ...a, cardMessageId: 5001, state: 'pending', resolvedAt: null, claimedAt: null });
    expect(await store.getPending(randomUUID())).toBeNull();
  });

  it('lets exactly one of many simultaneous claims win', async () => {
    const a = action();
    await store.createPending(a);

    const results = await Promise.all(Array.from({ length: 8 }, () => store.claimPending(a.id, T0)));

    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await store.getPending(a.id))?.state).toBe('running');
  });

  it('lets exactly one of two processes claim, each with its own connection', async () => {
    const a = action();
    await store.createPending(a);
    const { PrismaClient } = await import('@prisma/client');
    const other = new PrismaClient({ datasourceUrl: process.env.TEST_DATABASE_URL!, log: [] });
    try {
      const results = await Promise.all([store.claimPending(a.id, T0), new PrismaStore(other).claimPending(a.id, T0)]);
      expect(results.filter(Boolean)).toHaveLength(1);
    } finally {
      await other.$disconnect();
    }
  });

  it('does not claim or cancel an expired action, and expires it once', async () => {
    const a = action();
    await store.createPending(a);
    const late = a.expiresAt;

    expect(await store.claimPending(a.id, late)).toBe(false);
    expect(await store.cancelPending(a.id, late)).toBe(false);
    expect((await store.duePendingExpiries(late)).map((r) => r.id)).toEqual([a.id]);
    expect(await store.expirePending(a.id, late)).toBe(true);
    expect(await store.expirePending(a.id, late)).toBe(false);
    expect(await store.getPending(a.id)).toMatchObject({ state: 'expired', resolvedAt: late, payload: {} });
    expect(await store.duePendingExpiries(late)).toEqual([]);
  });

  it('does not expire an action that is still in time', async () => {
    const a = action();
    await store.createPending(a);

    expect(await store.expirePending(a.id, new Date(a.expiresAt.getTime() - 1))).toBe(false);
    expect(await store.duePendingExpiries(new Date(a.expiresAt.getTime() - 1))).toEqual([]);
  });

  it('finishes only a running action; the payload is cleared in its own step', async () => {
    const a = action();
    await store.createPending(a);
    await store.finishPending(a.id, 'done', T0);
    expect((await store.getPending(a.id))?.state).toBe('pending');

    await store.claimPending(a.id, T0);
    await store.finishPending(a.id, 'failed', T0);

    expect(await store.getPending(a.id)).toMatchObject({ state: 'failed', resolvedAt: T0, payload: a.payload });
    expect(await store.claimPending(a.id, T0)).toBe(false);

    await store.clearPayload(a.id);
    expect(await store.getPending(a.id)).toMatchObject({ state: 'failed', payload: {} });
  });

  it('stamps the claim time and lists running actions claimed at or before a cutoff', async () => {
    const early = action();
    const late = action();
    const waiting = action();
    for (const a of [early, late, waiting]) await store.createPending(a);
    await store.claimPending(early.id, T0);
    await store.claimPending(late.id, new Date(T0.getTime() + MINUTE));

    expect(await store.getPending(early.id)).toMatchObject({ state: 'running', claimedAt: T0 });
    expect((await store.runningClaimedBefore(T0)).map((r) => r.id)).toEqual([early.id]);
    expect((await store.runningClaimedBefore(new Date(T0.getTime() + MINUTE))).map((r) => r.id).sort()).toEqual([early.id, late.id].sort());
    expect(await store.runningClaimedBefore(new Date(T0.getTime() - 1))).toEqual([]);
  });

  it('lists a running action with no claim time, as rows from before the claim time was stored', async () => {
    const a = action();
    await store.createPending(a);
    await prisma.pendingAction.update({ where: { id: a.id }, data: { state: 'running' } });

    expect(await store.getPending(a.id)).toMatchObject({ state: 'running', claimedAt: null });
    expect((await store.runningClaimedBefore(new Date(0))).map((r) => r.id)).toEqual([a.id]);
    expect(await store.interruptPending(a.id, T0)).toBe(true);
    expect(await store.runningClaimedBefore(T0)).toEqual([]);
  });

  it('interrupts only a running action, once, clearing the payload', async () => {
    const a = action();
    await store.createPending(a);
    expect(await store.interruptPending(a.id, T0)).toBe(false);
    expect((await store.getPending(a.id))?.state).toBe('pending');

    await store.claimPending(a.id, T0);
    const later = new Date(T0.getTime() + 5 * MINUTE);
    expect(await store.interruptPending(a.id, later)).toBe(true);
    expect(await store.interruptPending(a.id, later)).toBe(false);

    expect(await store.getPending(a.id)).toMatchObject({ state: 'interrupted', resolvedAt: later, payload: {} });
    expect(await store.runningClaimedBefore(later)).toEqual([]);
    await store.finishPending(a.id, 'done', later);
    expect((await store.getPending(a.id))?.state).toBe('interrupted');
  });

  it('writes an interrupted outcome to the action log', async () => {
    await store.logAction({ at: T0, telegramUserId: BIG_USER, kind: 'add_comment', linearIdentifier: 'OPS-12', outcome: 'interrupted' });

    expect((await prisma.actionLog.findMany()).map((r) => r.outcome)).toEqual(['interrupted']);
  });

  it('cancels once, clearing the payload', async () => {
    const a = action();
    await store.createPending(a);

    expect(await store.cancelPending(a.id, T0)).toBe(true);
    expect(await store.cancelPending(a.id, T0)).toBe(false);
    expect(await store.claimPending(a.id, T0)).toBe(false);
    expect(await store.getPending(a.id)).toMatchObject({ state: 'cancelled', payload: {} });
  });

  it('purges resolved actions after the retention and any action past the maximum age', async () => {
    const resolvedOld = action();
    const resolvedNew = action();
    const stuck = action({ createdAt: new Date(T0.getTime() - 49 * 60 * MINUTE) });
    const open = action();
    for (const a of [resolvedOld, resolvedNew, stuck, open]) await store.createPending(a);
    await store.cancelPending(resolvedOld.id, new Date(T0.getTime() - 25 * 60 * MINUTE + 10 * MINUTE));
    await store.cancelPending(resolvedNew.id, T0);
    await store.claimPending(stuck.id, new Date(T0.getTime() - 49 * 60 * MINUTE));

    const count = await store.purgePending(new Date(T0.getTime() - 24 * 60 * MINUTE), new Date(T0.getTime() - 48 * 60 * MINUTE));

    expect(count).toBe(2);
    expect(await store.getPending(resolvedOld.id)).toBeNull();
    expect(await store.getPending(stuck.id)).toBeNull();
    expect(await store.getPending(resolvedNew.id)).not.toBeNull();
    expect(await store.getPending(open.id)).not.toBeNull();
  });

  it('deletes an action whose card could not be posted', async () => {
    const a = action();
    await store.createPending(a);
    await store.deletePending(a.id);
    await store.deletePending(a.id);

    expect(await store.getPending(a.id)).toBeNull();
  });
});

describe('PrismaStore job runs, mail cursors and knowledge pages', () => {
  it('claims a job once; a running or finished claim blocks every later claim', async () => {
    expect(await store.claimJobRun('brief:2026-11-08', T0)).toBe(true);
    expect(await store.claimJobRun('brief:2026-11-08', T0)).toBe(false);
    await store.finishJobRun('brief:2026-11-08', new Date(T0.getTime() + MINUTE));
    expect(await store.claimJobRun('brief:2026-11-08', T0)).toBe(false);
  });

  it('retries only a failed run, once, and never an absent, running or finished one', async () => {
    expect(await store.retryJobRun('brief:absent', T0)).toBe(false);

    await store.claimJobRun('brief:running', T0);
    expect(await store.retryJobRun('brief:running', T0)).toBe(false);

    await store.claimJobRun('brief:finished', T0);
    await store.finishJobRun('brief:finished', T0);
    expect(await store.retryJobRun('brief:finished', T0)).toBe(false);

    await store.claimJobRun('brief:failed', T0);
    await store.failJobRun('brief:failed');
    expect(await store.retryJobRun('brief:failed', new Date(T0.getTime() + MINUTE))).toBe(true);
    expect(await store.retryJobRun('brief:failed', T0)).toBe(false);
  });

  it('lets exactly one of many simultaneous retries of a failed run win', async () => {
    await store.claimJobRun('mail:2026-11-08@07:IT', T0);
    await store.failJobRun('mail:2026-11-08@07:IT');

    const results = await Promise.all(Array.from({ length: 8 }, () => store.retryJobRun('mail:2026-11-08@07:IT', T0)));

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('deletes only the running rows at startup and keeps failed and finished ones', async () => {
    await store.claimJobRun('brief:2026-11-08', T0);
    await store.claimJobRun('mail:2026-11-08@07:IT', T0);
    await store.failJobRun('mail:2026-11-08@07:IT');
    await store.claimJobRun('knowledge:2026-11-08', T0);
    await store.finishJobRun('knowledge:2026-11-08', T0);

    expect(await store.releaseInterruptedJobRuns()).toBe(1);
    expect(await store.claimJobRun('brief:2026-11-08', T0)).toBe(true);
    expect(await store.retryJobRun('mail:2026-11-08@07:IT', T0)).toBe(true);
    expect(await store.claimJobRun('knowledge:2026-11-08', T0)).toBe(false);
  });

  it('round-trips a mail cursor with a bigint UIDVALIDITY', async () => {
    const cursor = { uidValidity: 9_007_199_254_740_993n, lastUid: 12_345n, failedUids: { "1": 2 }, owedAfter: 7n };
    await store.setMailCursor('IT', cursor);

    expect(await store.getMailCursor('IT')).toEqual(cursor);
    await store.setMailCursor('IT', { ...cursor, failedUids: {}, owedAfter: 0n });
    expect(await store.getMailCursor('IT')).toEqual({ ...cursor, failedUids: {}, owedAfter: 0n });
    expect(await store.getMailCursor('HR')).toBeNull();
  });

  it('the owed_after migration empties legacy counts and keeps the read position', async () => {
    const legacy = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [String(index + 100), 2]));
    legacy['10'] = 2;
    await prisma.$executeRaw`INSERT INTO "mail_cursors" ("label", "uid_validity", "last_uid", "failed_uids", "owed_after")
      VALUES ('IT', 9007199254740993, 12345, ${JSON.stringify(legacy)}::jsonb, 77)`;
    expect(Object.keys((await store.getMailCursor('IT'))!.failedUids)).toHaveLength(61);

    const sql = readFileSync(join(__dirname, '../../prisma/migrations/20261214120000_mail_owed_after/migration.sql'), 'utf8');
    const update = sql
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n')
      .split(';')
      .map((statement) => statement.trim())
      .find((statement) => statement.startsWith('UPDATE'));
    expect(update).toBeDefined();
    await prisma.$executeRawUnsafe(update!);

    expect(await store.getMailCursor('IT')).toEqual({
      uidValidity: 9_007_199_254_740_993n,
      lastUid: 12_345n,
      failedUids: {},
      owedAfter: 0n,
    });
  });

  it('round-trips a knowledge page', async () => {
    const page = {
      id: 'p1',
      title: 'Budget',
      url: 'https://www.notion.so/p1',
      text: 'The budget is approved.',
      editedAt: T0,
      syncedAt: T0,
    };
    await store.upsertKnowledgePage(page);

    expect(await store.listKnowledgePages()).toEqual([page]);
    await store.deleteKnowledgePages(['p1']);
    expect(await store.listKnowledgePages()).toEqual([]);
  });
});

describe('PrismaStore usage and action log', () => {
  it('sums the cost of the usage recorded at or after a moment', async () => {
    const base = { telegramUserId: BIG_USER, model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 2, cacheWriteTokens: 3, cacheReadTokens: 4 };
    await store.recordUsage({ ...base, at: new Date('2026-10-31T22:59:59.999Z'), costMicroUsd: 1_000_000 });
    await store.recordUsage({ ...base, at: new Date('2026-10-31T23:00:00.000Z'), costMicroUsd: 2_500_000_000 });
    await store.recordUsage({ ...base, at: T0, costMicroUsd: 7 });

    expect(await store.costSince(new Date('2026-10-31T23:00:00.000Z'))).toBe(2_500_000_007);
    expect(await store.costSince(new Date('2027-01-01T00:00:00.000Z'))).toBe(0);
    const row = await prisma.usageRecord.findFirst({ where: { at: T0 } });
    expect(row).toMatchObject({ telegramUserId: BigInt(BIG_USER), inputTokens: 10, outputTokens: 2, cacheWriteTokens: 3, cacheReadTokens: 4, costMicroUsd: 7n });
  });

  it('writes action log rows without any payload', async () => {
    await store.logAction({ at: T0, telegramUserId: BIG_USER, kind: 'create_issue', linearIdentifier: null, outcome: 'refused' });

    const rows = await prisma.actionLog.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ telegramUserId: BigInt(BIG_USER), kind: 'create_issue', linearIdentifier: null, outcome: 'refused' });
  });
});
