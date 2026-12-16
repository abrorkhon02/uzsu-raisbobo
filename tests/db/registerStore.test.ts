import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

const NOW = new Date('2026-12-01T10:00:00.000Z');
const CHAT = -1001234567890;
const ACTIONS = ['3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f601', '3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f602'] as const;

async function runningAction(id: string): Promise<void> {
  await store.createPending({ id, telegramUserId: 5_123_456_789, chatId: CHAT, kind: 'update_person', payload: {}, createdAt: NOW, expiresAt: new Date(NOW.getTime() + 600_000) });
  expect(await store.claimPending(id, NOW)).toBe(true);
}

describe('register writes under lock', () => {
  it('lets exactly one of two simultaneous add cards for the same name apply', async () => {
    await runningAction(ACTIONS[0]);
    await runningAction(ACTIONS[1]);

    const outcomes = await Promise.all(
      ACTIONS.map((actionId) => store.applyRegisterChange({ actionId, personId: null, before: {}, after: { name: 'Malika Yusupova' }, updatedBy: 5, now: NOW })),
    );

    expect([...outcomes].sort()).toEqual(['done', 'stale']);
    expect((await store.findRegisterPeople({ limit: 10 })).map((p) => p.name)).toEqual(['Malika Yusupova']);
    const states = await Promise.all(ACTIONS.map(async (id) => (await store.getPending(id))?.state));
    expect([...states].sort()).toEqual(['done', 'running']);
  });

  it('lets exactly one of two simultaneous changes built on the same before value apply', async () => {
    const person = (await store.insertRegisterPerson({ name: 'Malika', team: 'Events', source: 'card', now: NOW }))!;
    await runningAction(ACTIONS[0]);
    await runningAction(ACTIONS[1]);

    const outcomes = await Promise.all(
      (['InfoCom', 'Board'] as const).map((team, index) =>
        store.applyRegisterChange({ actionId: ACTIONS[index]!, personId: person.id, before: { team: 'Events' }, after: { team }, updatedBy: 5, now: NOW }),
      ),
    );

    expect([...outcomes].sort()).toEqual(['done', 'stale']);
    const final = (await store.getRegisterPerson(person.id))!.team;
    expect(['InfoCom', 'Board']).toContain(final);
  });

  it('serializes an insert with an add card of the same name through the register lock', async () => {
    await runningAction(ACTIONS[0]);

    const [inserted, outcome] = await Promise.all([
      store.insertRegisterPerson({ name: 'Malika', source: 'people', now: NOW }),
      store.applyRegisterChange({ actionId: ACTIONS[0], personId: null, before: {}, after: { name: 'Malika' }, updatedBy: 5, now: NOW }),
    ]);

    expect(inserted).not.toBeNull();
    expect(['done', 'stale']).toContain(outcome);
    expect((await store.findRegisterPeople({ limit: 10 })).length).toBe(outcome === 'done' ? 2 : 1);
  });
});
