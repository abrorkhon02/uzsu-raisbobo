import { describe, expect, it } from 'vitest';
import { LinearError } from '../../../src/linear/types';
import { parsePeople } from '../../../src/people';
import { findRecipient, personByTelegramId, reminderDirectory } from '../../../src/reminders/directory';
import { EMAIL_WRITER_UNKNOWN, type NewRegisterPerson } from '../../../src/store/types';
import { MemoryStore } from '../../helpers/memoryStore';

const NOW = new Date('2026-10-28T08:00:00.000Z');
const people = parsePeople(JSON.stringify([{ name: 'Amina Karimova', telegramId: 7001, linearEmail: 'Amina@example.org' }]));
const users = [
  { id: 'DE:u1', name: 'Amina', email: 'amina@example.org' },
  { id: 'UK:u2', name: 'Oybek', email: 'oybek@example.org' },
];

/** Linear as it answers for one account by its id, a suspended one too. */
const accounts = (...held: { id: string; email: string; active?: boolean }[]) => ({
  account: (id: string) => {
    const found = held.find((each) => each.id === id);
    return Promise.resolve(found === undefined ? null : { active: false, ...found, name: 'Someone', invited: false, inviteOpen: false, app: false, memberships: [] });
  },
});
const nobody = accounts();

async function recipientsOf(...entries: Omit<NewRegisterPerson, 'source' | 'now'>[]) {
  const store = new MemoryStore();
  for (const entry of entries) expect(await store.insertRegisterPerson({ ...entry, source: 'linear', now: NOW })).not.toBeNull();
  const { recipients, unproven } = await reminderDirectory({ store, people, users, linear: nobody });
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

  // Amina (7001) is in people.json, Oybek (8001) is not.
  it.each<[string, { telegramId: number; email: string; linearId?: string; emailBy: number }, string | null]>([
    ['leaves out an address that the person alone wrote', { telegramId: 8001, email: 'oybek@example.org', emailBy: 8001 }, null],
    ['keeps an address the person wrote beside a Linear link', { telegramId: 8001, email: 'oybek@example.org', linearId: 'UK:u2', emailBy: 8001 }, 'oybek@example.org'],
    ['keeps a people.json person who wrote another address, by that of people.json', { telegramId: 7001, email: 'oybek@example.org', emailBy: 7001 }, 'amina@example.org'],
    ['keeps an address somebody else wrote', { telegramId: 8001, email: 'oybek@example.org', emailBy: 9001 }, 'oybek@example.org'],
    ['keeps an address of an unknown writer', { telegramId: 8001, email: 'oybek@example.org', emailBy: EMAIL_WRITER_UNKNOWN }, 'oybek@example.org'],
  ])('%s', async (_what, { emailBy, ...fields }, expected) => {
    const store = new MemoryStore();
    const entry = (await store.insertRegisterPerson({ name: 'Someone', ...fields, source: 'card', now: NOW }))!;
    store.register.set(entry.id, { ...entry, emailBy });

    const { recipients } = await reminderDirectory({ store, people, users, linear: nobody });

    expect(recipients.find((recipient) => recipient.entry.telegramId === fields.telegramId)?.assigneeEmail ?? null).toBe(expected);
    // The commands and buttons of the reminders know the same people.
    expect((await personByTelegramId({ store, people }, fields.telegramId)) !== null).toBe(expected !== null);
  });

  /** An entry whose link leads to no active account, while its address has one. */
  async function linkedElsewhere(emailBy: number): Promise<MemoryStore> {
    const store = new MemoryStore();
    const entry = (await store.insertRegisterPerson({ name: 'Someone', telegramId: 8001, email: 'oybek@example.org', linearId: 'DE:old', source: 'card', now: NOW }))!;
    store.register.set(entry.id, { ...entry, emailBy });
    return store;
  }

  it.each<[string, number, Parameters<typeof accounts>, string | null]>([
    ['leaves out an address that the person wrote beside a link whose Linear user is gone', 8001, [], null],
    ['keeps an address that somebody else wrote beside such a link', 9001, [], 'oybek@example.org'],
    ['keeps an address that the person wrote beside a link to a suspended account that has it', 8001, [{ id: 'DE:old', email: 'Oybek@example.org' }], 'oybek@example.org'],
    ['leaves out an address that the person wrote beside a link to an account with another one', 8001, [{ id: 'DE:old', email: 'other@example.org' }], null],
  ])('%s', async (_what, emailBy, held, expected) => {
    const store = await linkedElsewhere(emailBy);

    const { recipients } = await reminderDirectory({ store, people, users, linear: accounts(...held) });

    expect(recipients.find((recipient) => recipient.entry.telegramId === 8001)?.assigneeEmail ?? null).toBe(expected);
  });

  it('fails for the one person whose linked account cannot be read, and serves everybody else', async () => {
    const deps = { store: await linkedElsewhere(8001), people, users, linear: { account: () => Promise.reject(new Error('Linear does not answer')) } };

    expect((await reminderDirectory(deps)).recipients.map(({ entry }) => entry.telegramId)).toEqual([7001]);
    expect((await findRecipient(deps, 7001))?.assigneeEmail).toBe('amina@example.org');
    await expect(findRecipient(deps, 8001)).rejects.toEqual(expect.any(LinearError));
  });

  // The list of users says that UK:u2 has oybek@example.org; it may be minutes old.
  const [LINKED, BESIDE, UNLINKED] = ['UK:u2', 'DE:old', null];
  it.each<[string, string | null, number, Parameters<typeof accounts>, string | null]>([
    ['finds a person whose linked account has the address of the list', LINKED, 9001, [{ id: 'UK:u2', email: 'Oybek@example.org', active: true }], 'oybek@example.org'],
    ['fails for a person whose linked account has another address by now', LINKED, 9001, [{ id: 'UK:u2', email: 'new@example.org', active: true }], null],
    ['fails for a person whose linked account is gone by now', LINKED, 9001, [], null],
    ['fails for a person whose linked account is suspended by now', LINKED, 9001, [{ id: 'UK:u2', email: 'oybek@example.org' }], null],
    ['fails for a person whose linked account is active under another address and not in the list yet', BESIDE, 9001, [{ id: 'DE:old', email: 'new@example.org', active: true }], null],
    ['finds a person by address beside a link to a suspended account', BESIDE, 9001, [{ id: 'DE:old', email: 'before@example.org' }], 'oybek@example.org'],
    ['finds a person by an address of their own word that the linked account has', BESIDE, 8001, [{ id: 'DE:old', email: 'oybek@example.org' }], 'oybek@example.org'],
    ['finds a person without a link', UNLINKED, 9001, [], 'oybek@example.org'],
  ])('%s, with at most one read of the account', async (_what, linearId, emailBy, held, expected) => {
    const store = new MemoryStore();
    const entry = (await store.insertRegisterPerson({ name: 'Oybek', telegramId: 8001, email: 'oybek@example.org', ...(linearId === null ? {} : { linearId }), source: 'card', now: NOW }))!;
    store.register.set(entry.id, { ...entry, emailBy });
    const reads: string[] = [];
    const linear = { account: (id: string) => (reads.push(id), accounts(...held).account(id)) };

    const found = findRecipient({ store, people, users, linear }, 8001);

    // A LinearError that wrote nothing: an undo that meets it can be pressed again.
    if (expected === null) await expect(found).rejects.toEqual(expect.any(LinearError));
    else expect((await found)?.assigneeEmail).toBe(expected);
    expect(reads).toEqual(linearId === null ? [] : [linearId]);
  });

  it('keeps a people.json person the register does not hold', async () => {
    expect((await recipientsOf()).got).toEqual([[7001, 'amina@example.org']]);
  });
});
