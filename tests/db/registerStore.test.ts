import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { RegisterFields } from '../../src/store/types';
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

const EMAIL_ACTIONS = [1, 2, 3, 4, 5, 6, 7].map((n) => `3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f61${n}`);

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

    expect([...outcomes].sort()).toEqual(['conflict', 'done']);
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

  it('never holds two rows for one name, whichever of an insert and an add card goes first', async () => {
    await runningAction(ACTIONS[0]);

    const [inserted, outcome] = await Promise.all([
      store.insertRegisterPerson({ name: 'Malika', source: 'people', now: NOW }),
      store.applyRegisterChange({ actionId: ACTIONS[0], personId: null, before: {}, after: { name: ' malika ' }, updatedBy: 5, now: NOW }),
    ]);

    expect((inserted !== null && outcome === 'conflict') || (inserted === null && outcome === 'done')).toBe(true);
    expect((await store.findRegisterPeople({ limit: 10 })).length).toBe(1);
  });

  it('refuses a seed insert of a name a card already added', async () => {
    await runningAction(ACTIONS[0]);
    expect(await store.applyRegisterChange({ actionId: ACTIONS[0], personId: null, before: {}, after: { name: 'Malika' }, updatedBy: 5, now: NOW })).toBe('done');

    expect(await store.insertRegisterPerson({ name: 'MALIKA ', source: 'people', now: NOW })).toBeNull();
    expect((await store.findRegisterPeople({ limit: 10 })).length).toBe(1);
  });

  it('fails a card that renames onto an existing name as a conflict and keeps the action running', async () => {
    await store.insertRegisterPerson({ name: 'Malika', source: 'card', now: NOW });
    const other = (await store.insertRegisterPerson({ name: 'Nodira', source: 'card', now: NOW }))!;
    await runningAction(ACTIONS[0]);

    const outcome = await store.applyRegisterChange({ actionId: ACTIONS[0], personId: other.id, before: { name: 'Nodira' }, after: { name: 'malika' }, updatedBy: 5, now: NOW });

    expect(outcome).toBe('conflict');
    expect((await store.getRegisterPerson(other.id))!.name).toBe('Nodira');
    expect((await store.getPending(ACTIONS[0]))?.state).toBe('running');
  });
});

describe('a card for a person renamed since', () => {
  it('is stale when the stored name is no longer the one the card showed, and writes nothing', async () => {
    const person = (await store.insertRegisterPerson({ name: 'Malika Example', source: 'telegram', now: NOW }))!;
    await runningAction(ACTIONS[0]);

    const outcome = await store.applyRegisterChange({
      actionId: ACTIONS[0],
      personId: person.id,
      before: { name: 'Sardor Example', email: null },
      after: { email: 'sardor@example.org' },
      updatedBy: 5,
      now: NOW,
    });

    expect(outcome).toBe('stale');
    expect(await store.getRegisterPerson(person.id)).toMatchObject({ name: 'Malika Example', email: null });
    expect((await store.getPending(ACTIONS[0]))?.state).toBe('running');
  });
});

describe('register table constraints', () => {
  const insertNamed = (name: string, extra: Record<string, string> = {}) => {
    const columns = Object.keys(extra);
    const names = columns.map((c) => ', "' + c + '"').join('');
    const params = columns.map((_, i) => ', $' + String(i + 2)).join('');
    return prisma.$executeRawUnsafe(
      'INSERT INTO "register_people" ("id", "name", "source", "created_at", "updated_at"' + names + ") VALUES (gen_random_uuid(), $1, 'card', now(), now()" + params + ')',
      name,
      ...columns.map((c) => extra[c]),
    );
  };

  it('rejects an @ in a name, team or role', async () => {
    await expect(insertNamed('a@b.example')).rejects.toThrow(/register_people_name_no_at/);
    await expect(insertNamed('Base', { team: 'leak@uzsu.example' })).rejects.toThrow(/register_people_team_no_at/);
    await expect(insertNamed('Base', { role: 'x@y' })).rejects.toThrow(/register_people_role_no_at/);
  });

  it('rejects a username that is not 4 to 32 lowercase letters, digits or underscores', async () => {
    for (const bad of ['ab', 'Malika_Y', 'mal@ika', 'x'.repeat(33)]) {
      await expect(insertNamed('Base', { telegram_username: bad })).rejects.toThrow(/register_people_username_shape/);
    }
    await expect(insertNamed('Base', { telegram_username: 'malika_y' })).resolves.toBe(1);
  });

  it('rejects two names that differ only in case or surrounding spaces', async () => {
    await insertNamed('Base');
    await expect(insertNamed('  BASE ')).rejects.toThrow(/23505.*already exists/s);
  });

  it('keeps the result of a card with its change, and nothing of it when the change is refused', async () => {
    const person = (await store.insertRegisterPerson({ name: 'Malika', team: 'Events', source: 'card', now: NOW }))!;
    const kept = { end: 'done', results: [{ what: 'Change in the people register', title: 'Malika', state: 'done' as const }] };
    const change = (actionId: string, before: string) => store.applyRegisterChange({ actionId, personId: person.id, before: { team: before }, after: { team: 'Media' }, updatedBy: 5, now: NOW, kept });
    await runningAction(ACTIONS[0]);
    await runningAction(ACTIONS[1]);

    expect(await change(ACTIONS[0], 'IT')).toBe('stale');
    expect(await change(ACTIONS[1], 'Events')).toBe('done');

    expect(await store.getPending(ACTIONS[0])).toMatchObject({ state: 'running', payload: {} });
    expect((await store.getPending(ACTIONS[1]))?.payload).toEqual({ end: 'done', results: [{ what: 'Change in the people register', title: 'Malika', state: 'done' }] });
  });

  it('keeps who wrote the email: the card that changes it, not one that changes the role or repeats an address with a known writer, and nobody after a sync', async () => {
    for (const id of EMAIL_ACTIONS) await runningAction(id);
    const person = (await store.insertRegisterPerson({ name: 'Malika', source: 'linear', now: NOW }))!;
    const emailBy = async (id = person.id) => (await store.getRegisterPerson(id))!.emailBy;
    const card = (action: number, updatedBy: number, personId: string | null, before: Partial<RegisterFields>, after: Partial<RegisterFields>) =>
      store.applyRegisterChange({ actionId: EMAIL_ACTIONS[action]!, personId, before, after, updatedBy, now: NOW });

    expect(await store.fillRegisterPerson(person.id, { email: 'malika.sync@example.test' }, NOW)).toBe(true);
    expect(await emailBy()).toBeNull();
    expect(await card(0, 5, person.id, { email: 'malika.sync@example.test' }, { email: 'malika@example.test' })).toBe('done');
    expect(await emailBy()).toBe(5);
    expect(await card(1, 6, person.id, { role: null }, { role: 'Coordinator' })).toBe('done');
    expect(await emailBy()).toBe(5);
    expect(await card(2, 7, person.id, {}, { email: 'Malika@example.test', team: 'Events' })).toBe('done');
    expect(await store.getRegisterPerson(person.id)).toMatchObject({ email: 'malika@example.test', role: 'Coordinator', team: 'Events', updatedBy: 7, emailBy: 5 });
    // After a rollback the writer is not known: then the same address, written again, has one.
    await prisma.registerPerson.update({ where: { id: person.id }, data: { emailBy: 0n } });
    expect(await card(4, 9, person.id, {}, { email: 'malika@example.test' })).toBe('done');
    expect(await emailBy()).toBe(9);
    // The person's own word for it gives way to whoever confirms it, and to nobody else's.
    await prisma.registerPerson.update({ where: { id: person.id }, data: { telegramId: 77n, emailBy: 77n } });
    expect(await card(5, 77, person.id, {}, { email: 'malika@example.test' })).toBe('done');
    expect(await emailBy()).toBe(77);
    expect(await card(6, 5, person.id, {}, { email: 'malika@example.test' })).toBe('done');
    expect(await emailBy()).toBe(5);

    expect(await card(3, 8, null, {}, { name: 'Nodira', email: 'nodira@example.test' })).toBe('done');
    expect(await emailBy((await store.findRegisterPersonByContact({ email: 'nodira@example.test' }))!.id)).toBe(8);
  });

  it('refuses an insert, a fill and a card holding an @ outside the email without touching the row', async () => {
    expect(await store.insertRegisterPerson({ name: 'ok', team: 'a@b.example', source: 'card', now: NOW })).toBeNull();
    const person = (await store.insertRegisterPerson({ name: 'Malika', source: 'card', now: NOW }))!;
    expect(await store.fillRegisterPerson(person.id, { role: 'x@y.example', telegramUsername: 'ab' }, NOW)).toBe(false);
    await runningAction(ACTIONS[0]);
    expect(await store.applyRegisterChange({ actionId: ACTIONS[0], personId: person.id, before: {}, after: { team: 'a@b.example' }, updatedBy: 5, now: NOW })).toBe('conflict');
    expect(await store.getRegisterPerson(person.id)).toMatchObject({ role: null, team: null, telegramUsername: null });
  });
});
