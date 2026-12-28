import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { RegisterLink } from '../../src/store/types';
import { testPrisma, truncateAll } from '../helpers/harness';
import { deskOn, given, LEADER_DE, MALIKA, NOW, OWNER, place } from '../helpers/positionStoreSpec';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

const EMAIL = 'malika@example.org';
const EARLIER = new Date('2026-12-01T10:00:00.000Z');
const LATER = new Date('2026-12-02T10:00:00.000Z');

async function linkOf(userId = MALIKA, over: Partial<RegisterLink> = {}): Promise<RegisterLink> {
  const positionId = await given(deskOn(store.positions), userId, place('DE', 'officer'));
  return { telegramId: userId, positionId, email: EMAIL, linearIds: ['DE_IT:m-it', 'DE_OPS:m-ops'], name: 'Malika Karimova', now: NOW, ...over };
}
const rows = () => prisma.registerPerson.findMany({ orderBy: { name: 'asc' } });

describe('the register write that links a person to Linear', () => {
  it('merges a bare profile into the entry of the address and loses no field of either', async () => {
    const target = (await store.insertRegisterPerson({ name: 'Malika Example', email: EMAIL, linearId: 'DE_OPS:m-ops', role: 'Officer', source: 'linear', now: LATER }))!;
    const bare = (await store.insertRegisterPerson({ name: 'malika', telegramId: MALIKA, telegramUsername: 'malika', country: 'DE', team: 'IT', source: 'telegram', now: EARLIER }))!;
    await prisma.registerPerson.update({ where: { id: bare.id }, data: { beforeDetails: true, detailsNoteAt: LATER, updatedBy: 5n } });

    expect(await store.linkRegisterLinear(await linkOf())).toBe('linked');

    expect(await rows()).toEqual([
      {
        id: target.id,
        name: 'Malika Example',
        telegramId: BigInt(MALIKA),
        telegramUsername: 'malika',
        telegramIdByUsername: false,
        email: EMAIL,
        emailBy: BigInt(MALIKA),
        linearId: 'DE_OPS:m-ops',
        country: 'DE',
        team: 'IT',
        role: 'Officer',
        source: 'linear',
        beforeDetails: true,
        detailsNoteAt: LATER,
        updatedBy: 5n,
        createdAt: EARLIER,
        updatedAt: NOW,
      },
    ]);
  });

  it('makes a new entry that no Structure role can match by its typed name', async () => {
    expect(await store.linkRegisterLinear(await linkOf())).toBe('linked');
    expect(await rows()).toMatchObject([{ name: 'Malika Karimova', telegramId: BigInt(MALIKA), email: EMAIL, emailBy: BigInt(MALIKA), linearId: 'DE_IT:m-it' }]);

    const [role] = await store.replaceStructureRoles('DE', [{ name: 'Malika Karimova', branch: 'DE', team: 'it', role: 'IT executive', level: 'executive', toConfirm: false }], NOW, NOW);
    expect(role!.registerPersonId).toBeNull();
  });

  it('names nobody when a new entry would take the name of another', async () => {
    await store.insertRegisterPerson({ name: 'malika karimova', source: 'card', now: EARLIER });

    expect(await store.linkRegisterLinear(await linkOf())).toBe('two');
    expect(await rows()).toMatchObject([{ name: 'malika karimova', telegramId: null, email: null, linearId: null }]);
  });

  it('writes nothing once the position ended, or for somebody who does not hold it', async () => {
    const link = await linkOf();
    expect(await store.linkRegisterLinear({ ...link, telegramId: LEADER_DE })).toBe('skipped');
    await deskOn(store.positions).end(OWNER, link.positionId);

    expect(await store.linkRegisterLinear(link)).toBe('skipped');
    expect(await rows()).toEqual([]);
  });

  it('keeps the profile when the entry of the address holds a higher Structure role', async () => {
    await store.insertRegisterPerson({ name: 'Malika Example', email: EMAIL, source: 'linear', now: EARLIER });
    await store.insertRegisterPerson({ name: 'malika', telegramId: MALIKA, source: 'telegram', now: EARLIER });
    await store.replaceStructureRoles('DE', [{ name: 'Malika Example', branch: 'DE', team: 'it', role: 'IT executive', level: 'executive', toConfirm: false }], NOW, NOW);
    const before = await rows();

    expect(await store.linkRegisterLinear(await linkOf())).toBe('held');
    expect(await rows()).toEqual(before);
  });

  it('gives an address to one of two people linked at once', async () => {
    const links = [await linkOf(), await linkOf(LEADER_DE + 100, { name: 'Bek' })];

    expect((await Promise.all(links.map((link) => store.linkRegisterLinear(link)))).sort()).toEqual(['held', 'linked']);
    expect(await rows()).toHaveLength(1);
  });

  it('says of a failed write only that it failed, never the address', async () => {
    const failed: unknown = await store.linkRegisterLinear(await linkOf(MALIKA, { linearIds: ['x'.repeat(65)] })).catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(Error);
    expect((failed as Error).message).toBe('register link not written');
    expect(await rows()).toEqual([]);
  });
});
