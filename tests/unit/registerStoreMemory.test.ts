import { describe, expect, it } from 'vitest';
import { describeEmailChange } from '../helpers/emailChange';
import { MemoryStore } from '../helpers/memoryStore';

const NOW = new Date('2026-12-01T10:00:00.000Z');
const CHAT = -1001234567890;
const ACTION = '3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f601';

async function runningAction(store: MemoryStore): Promise<void> {
  await store.createPending({ id: ACTION, telegramUserId: 5_123_456_789, chatId: CHAT, kind: 'update_person', payload: {}, createdAt: NOW, expiresAt: new Date(NOW.getTime() + 600_000) });
  expect(await store.claimPending(ACTION, NOW)).toBe(true);
}

describe('register refusals in the memory store', () => {
  it('refuses an insert, a fill and a card holding an @ outside the email or a malformed username', async () => {
    const store = new MemoryStore();
    expect(await store.insertRegisterPerson({ name: 'ok', team: 'a@b.example', source: 'card', now: NOW })).toBeNull();
    expect(await store.insertRegisterPerson({ name: 'ok', telegramUsername: 'ab', source: 'card', now: NOW })).toBeNull();
    const person = (await store.insertRegisterPerson({ name: 'Malika', source: 'card', now: NOW }))!;
    expect(await store.fillRegisterPerson(person.id, { role: 'x@y.example', telegramUsername: 'ab' }, NOW)).toBe(false);
    expect(await store.fillRegisterPerson(person.id, { name: 'malika@x.example', team: 'x@y' }, NOW)).toBe(false);
    await runningAction(store);
    expect(await store.applyRegisterChange({ actionId: ACTION, personId: person.id, before: {}, after: { team: 'a@b.example' }, updatedBy: 5, now: NOW })).toBe('conflict');
    expect(await store.getRegisterPerson(person.id)).toMatchObject({ role: null, team: null, telegramUsername: null, name: 'Malika' });
  });

  it('refuses duplicate names, usernames and emails on insert, fill and card apply, and stale or missing targets', async () => {
    const store = new MemoryStore();
    const first = (await store.insertRegisterPerson({ name: 'Malika', telegramUsername: 'malika_y', email: 'malika@example.org', source: 'card', now: NOW }))!;
    expect(await store.insertRegisterPerson({ name: ' malika ', source: 'people', now: NOW })).toBeNull();
    expect(await store.insertRegisterPerson({ name: 'Other', telegramUsername: 'MALIKA_Y', source: 'people', now: NOW })).toBeNull();
    expect(await store.insertRegisterPerson({ name: 'Other', email: 'MALIKA@example.org', source: 'people', now: NOW })).toBeNull();
    const other = (await store.insertRegisterPerson({ name: 'Nodira', source: 'card', now: NOW }))!;
    expect(await store.fillRegisterPerson(other.id, { telegramUsername: 'malika_y', email: 'malika@example.org', name: 'Malika' }, NOW)).toBe(false);

    await runningAction(store);
    expect(await store.applyRegisterChange({ actionId: ACTION, personId: other.id, before: { name: 'Stale' }, after: { name: 'Changed' }, updatedBy: 5, now: NOW })).toBe('stale');
    expect(await store.applyRegisterChange({ actionId: ACTION, personId: first.id, before: { name: 'Malika' }, after: { name: 'Nodira' }, updatedBy: 5, now: NOW })).toBe('conflict');
    expect(await store.applyRegisterChange({ actionId: ACTION, personId: 'missing-id', before: {}, after: { team: 'InfoCom' }, updatedBy: 5, now: NOW })).toBe('missing');
    expect(await store.applyRegisterChange({ actionId: 'unknown-action', personId: other.id, before: {}, after: { team: 'InfoCom' }, updatedBy: 5, now: NOW })).toBe('not_running');
  });

  it('answers stale when the stored name is no longer the one the card showed, and writes nothing', async () => {
    const store = new MemoryStore();
    const person = (await store.insertRegisterPerson({ name: 'Malika Example', source: 'telegram', now: NOW }))!;
    await runningAction(store);

    const outcome = await store.applyRegisterChange({
      actionId: ACTION,
      personId: person.id,
      before: { name: 'Sardor Example', email: null },
      after: { email: 'sardor@example.org' },
      updatedBy: 5,
      now: NOW,
    });

    expect(outcome).toBe('stale');
    expect(await store.getRegisterPerson(person.id)).toMatchObject({ name: 'Malika Example', email: null });
    expect((await store.getPending(ACTION))?.state).toBe('running');
  });
});

describeEmailChange(() => Promise.resolve(new MemoryStore()));
