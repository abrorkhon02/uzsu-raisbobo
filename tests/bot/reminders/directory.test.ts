import { describe, expect, it } from 'vitest';
import { parsePeople } from '../../../src/people';
import { reminderDirectory } from '../../../src/reminders/directory';
import type { NewRegisterPerson } from '../../../src/store/types';
import { MemoryStore } from '../../helpers/memoryStore';

const NOW = new Date('2026-10-28T08:00:00.000Z');
const people = parsePeople(JSON.stringify([{ name: 'Amina Karimova', telegramId: 7001, linearEmail: 'Amina@example.org' }]));
const users = [
  { id: 'DE:u1', name: 'Amina', email: 'amina@example.org' },
  { id: 'UK:u2', name: 'Oybek', email: 'oybek@example.org' },
];

async function recipientsOf(...entries: Omit<NewRegisterPerson, 'source' | 'now'>[]) {
  const store = new MemoryStore();
  for (const entry of entries) expect(await store.insertRegisterPerson({ ...entry, source: 'linear', now: NOW })).not.toBeNull();
  const { recipients, unproven } = await reminderDirectory({ store, people, users });
  return { got: recipients.map((r) => [r.entry.telegramId, r.assigneeEmail]), unproven };
}

describe('who the daily run may write to', () => {
  it('finds a register person by email who is not in people.json', async () => {
    expect((await recipientsOf({ name: 'Oybek', telegramId: 8001, email: 'oybek@example.org' })).got).toContainEqual([8001, 'oybek@example.org']);
  });

  it('finds a person by Linear id after their register email changed', async () => {
    expect((await recipientsOf({ name: 'Oybek', telegramId: 8001, email: 'new@example.org', linearId: 'UK:u2' })).got).toContainEqual([8001, 'oybek@example.org']);
  });

  it('gives a Linear user to the entry with its Linear id, not to another entry holding its email', async () => {
    const { got } = await recipientsOf(
      { name: 'Wrong', telegramId: 8002, email: 'oybek@example.org' },
      { name: 'Oybek', telegramId: 8001, email: 'new@example.org', linearId: 'UK:u2' },
    );
    expect(got).toEqual([[7001, 'amina@example.org'], [8001, 'oybek@example.org']]);
  });

  it('leaves both out when two people match one Linear user equally', async () => {
    expect(await recipientsOf({ name: 'Other', telegramId: 8003, email: 'amina@example.org' })).toEqual({ got: [], unproven: 2 });
  });

  it('keeps a people.json person the register does not hold', async () => {
    expect((await recipientsOf()).got).toEqual([[7001, 'amina@example.org']]);
  });
});
