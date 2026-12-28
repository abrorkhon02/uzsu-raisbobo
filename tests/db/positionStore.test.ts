import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import { testPrisma, truncateAll } from '../helpers/harness';
import { claimed, describePositionStore, deskOn, EXEC_IT, given, LEADER_DE, MALIKA, NOW, OWNER, place } from '../helpers/positionStoreSpec';

const prisma = testPrisma();
const { positions: store } = new PrismaStore(prisma);
const desk = deskOn(store);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

describePositionStore(() => Promise.resolve(store));

/** Until this many calls wait on a lock. */
async function lockWaiters(count: number): Promise<void> {
  await vi.waitFor(async () => {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS "n" FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    expect(row?.n).toBe(count);
  });
}

/** Starts the calls one after the other while no write can finish, each once the one before waits on a lock, and then lets go. */
async function atOnce(calls: (() => Promise<{ outcome: string }>)[]): Promise<string[]> {
  const started: Promise<{ outcome: string }>[] = [];
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('LOCK TABLE "positions" IN SHARE ROW EXCLUSIVE MODE');
      for (const call of calls) {
        started.push(call());
        await lockWaiters(started.length);
      }
    },
    { timeout: 15000 },
  );
  return (await Promise.all(started)).map(({ outcome }) => outcome);
}

const DE_OFFICER = place('DE', 'officer');

describe('positions, two calls at once', () => {
  it('lets only one of two deciders win', async () => {
    const id = await claimed(desk, MALIKA, DE_OFFICER);

    expect(await atOnce([() => desk.decline(LEADER_DE, id), () => desk.confirm(OWNER, id)])).toEqual(['declined', 'gone']);
    expect(await store.find(id)).toMatchObject({ state: 'declined', decidedBy: LEADER_DE });
  });

  it('refuses a decider whose own position is being ended', async () => {
    const position = await given(desk, EXEC_IT, place('DE', 'executive'));
    const id = await claimed(desk, MALIKA, DE_OFFICER);

    expect(await atOnce([() => desk.end(LEADER_DE, position), () => desk.confirm(EXEC_IT, id)])).toEqual(['ended', 'refused']);
    expect(await store.find(id)).toMatchObject({ state: 'claimed', decidedBy: null });
  });

  it('keeps one open claim of somebody who claims two', async () => {
    expect(await atOnce([() => desk.claim(MALIKA, DE_OFFICER), () => desk.claim(MALIKA, place('UK', 'member'))])).toEqual(['claimed', 'claimed']);

    expect((await store.of(MALIKA)).map(({ country, state }) => `${country} ${state}`).sort()).toEqual(['DE ended', 'UK claimed']);
  });

  it('counts the claims of somebody inside the lock', async () => {
    for (const wish of [DE_OFFICER, place('UK', 'member')]) await desk.ask(MALIKA, wish);

    expect(await atOnce([() => desk.ask(MALIKA, place('DE', 'member', 'operations')), () => desk.ask(MALIKA, place('UK', 'officer'))])).toEqual(['claimed', 'often']);
    expect(await store.of(MALIKA)).toHaveLength(3);
  });

  it('refuses a place whose "Not right" is being written', async () => {
    const id = await claimed(desk, MALIKA, DE_OFFICER);

    expect(await atOnce([() => desk.decline(LEADER_DE, id), () => desk.ask(MALIKA, DE_OFFICER)])).toEqual(['declined', 'declined']);
    expect(await store.of(MALIKA)).toHaveLength(1);
  });

  it('takes no row in which somebody decided about themselves', async () => {
    const id = await claimed(desk, MALIKA, DE_OFFICER);

    await expect(store.locked([MALIKA], (positions) => positions.change(id, { state: 'confirmed', decidedBy: MALIKA, decidedAt: NOW, since: '2026-12-28' }))).rejects.toThrow('positions_self_check');
    expect(await store.find(id)).toMatchObject({ state: 'claimed' });
  });
});
