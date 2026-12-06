import { describe, expect, it } from 'vitest';
import { MailAccess } from '../../src/mail/access';
import type { Person } from '../../src/people';
import { aMailbox } from '../helpers/fakeMail';

const AMINA: Person = { name: 'Amina', telegramId: 7001, linearEmail: 'amina@uzsu.example' };

const IT = aMailbox({ label: 'IT', readers: [7001] });
const HR = aMailbox({ label: 'HR', readers: [7001, 7002] });
const PRIVATE = { id: 7001, type: 'private' };
const GROUP = { id: -1001000000777, type: 'supergroup' };

/** The bot's access check, stubbed: only the listed people are allowed right now. */
const access = (allowed: number[], unknown: number[] = []) => ({
  allowedPerson: (id: number): Promise<Person | null> => Promise.resolve(allowed.includes(id) ? { ...AMINA, telegramId: id } : null),
  status: (id: number): Promise<'allowed' | 'denied' | 'unknown'> =>
    Promise.resolve(unknown.includes(id) ? 'unknown' : allowed.includes(id) ? 'allowed' : 'denied'),
});

const rule = (allowed: number[], mailboxes = [IT, HR], unknown: number[] = []) =>
  new MailAccess({ access: access(allowed, unknown), mailboxes });

describe('the mail access rule', () => {
  it('allows a reader in the private chat with that reader', async () => {
    const mailboxes = await rule([7001]).mailboxesFor(7001, PRIVATE);
    expect(mailboxes.map((mailbox) => mailbox.label)).toEqual(['IT', 'HR']);
  });

  it('gives nothing to the same person in the group', async () => {
    expect(await rule([7001]).mailboxesFor(7001, GROUP)).toEqual([]);
  });

  it('gives nothing to a non-reader in a private chat', async () => {
    expect(await rule([7002]).mailboxesFor(7002, PRIVATE)).toEqual([]);
  });

  it('gives nothing in another private chat', async () => {
    expect(await rule([7001]).mailboxesFor(7001, { id: 7002, type: 'private' })).toEqual([]);
  });

  it('gives nothing to a reader who is no longer allowed by the access check', async () => {
    expect(await rule([], [IT]).mailboxesFor(7001, PRIVATE)).toEqual([]);
  });

  it('returns only the mailboxes that name the reader', async () => {
    expect((await rule([7002]).mailboxesFor(7002, { id: 7002, type: 'private' })).map((mailbox) => mailbox.label)).toEqual(['HR']);
  });

  it('returns nothing when no mailbox is configured', async () => {
    expect(await new MailAccess({ access: access([7001]), mailboxes: [] }).mailboxesFor(7001, PRIVATE)).toEqual([]);
  });

  it('fails closed for the interactive paths when the membership lookup is unknown', async () => {
    expect(await rule([], [IT], [7001]).mailboxesFor(7001, PRIVATE)).toEqual([]);
  });
});

describe('the reader status of the watch', () => {
  it('tells a failed membership lookup apart from a refusal', async () => {
    expect(await rule([7001]).readerStatus(7001)).toBe('allowed');
    expect(await rule([]).readerStatus(7001)).toBe('denied');
    expect(await rule([], [IT], [7001]).readerStatus(7001)).toBe('unknown');
  });

  it('is denied for someone no mailbox lists as a reader, without a membership lookup', async () => {
    expect(await rule([], [IT]).readerStatus(7002)).toBe('denied');
  });
});
