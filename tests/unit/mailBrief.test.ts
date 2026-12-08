import { describe, expect, it } from 'vitest';
import { collectLinear } from '../../src/brief/collect';
import { formatBrief } from '../../src/brief/format';
import { MAIL_BRIEF_DAYS, MAIL_BRIEF_WAITING_HOURS, readMail } from '../../src/brief/mail';
import type { BriefData, BriefMailSection } from '../../src/brief/types';
import { MailAccess } from '../../src/mail/access';
import type { Mailbox } from '../../src/mail/config';
import type { Person } from '../../src/people';
import type { Pick } from '../../src/text';
import { aMailbox, FakeMailClient } from '../helpers/fakeMail';

const NOW = new Date('2026-11-08T12:00:00.000Z');
const pick: Pick = (variants) => variants[0]!;

function data(mail?: BriefMailSection | null): BriefData {
  return {
    linear: collectLinear([], '2026-11-08', NOW),
    github: { configured: false, repos: [] },
    health: [],
    ...(mail === undefined ? {} : { mail }),
  };
}

describe('the MAIL section of the brief', () => {
  it('shows unread counts and the over-two-days line per mailbox', () => {
    const text = formatBrief(
      data({
        mailboxes: [
          { label: 'IT', unread: { unread: 3, waiting: 1 } },
          { label: 'HR', unread: null },
        ],
      }),
      NOW,
      pick,
    );

    expect(text).toContain('MAIL\nIT: 3 unread, 1 waiting over 2 days\nHR: could not be read');
  });

  it('says "nothing" when the recipient has no mailbox with mail', () => {
    expect(formatBrief(data({ mailboxes: [] }), NOW, pick)).toContain('MAIL\nnothing');
  });

  it('leaves the section out when mail is off or not addressed to the recipient', () => {
    expect(formatBrief(data(), NOW, pick)).not.toContain('MAIL');
    expect(formatBrief(data(null), NOW, pick)).not.toContain('MAIL');
  });
});

describe('reading the mail counts', () => {
  const IT = aMailbox({ label: 'IT', readers: [7001] });
  const HR = aMailbox({ label: 'HR', readers: [7002] });
  const person = (telegramId: number): Person => ({
    name: `Person ${telegramId}`,
    telegramId,
    linearEmail: `person-${telegramId}@uzsu.example`,
  });
  /** The real access rule, with people allowed unless the test refuses them. */
  const access = (mailboxes: readonly Mailbox[], allowed: readonly number[] = [7001, 7002]): MailAccess =>
    new MailAccess({
      access: {
        allowedPerson: (id) => Promise.resolve(allowed.includes(id) ? person(id) : null),
        status: (id) => Promise.resolve(allowed.includes(id) ? 'allowed' : 'denied'),
      },
      mailboxes,
    });

  it('covers only the mailboxes that name the recipient', async () => {
    const clients = new Map([
      ['IT', new FakeMailClient({ unreadSummary: () => Promise.resolve({ unread: 3, waiting: 1 }) })],
      ['HR', new FakeMailClient({ unreadSummary: () => Promise.resolve({ unread: 99, waiting: 99 }) })],
    ]);
    const section = await readMail({
      access: access([IT, HR]),
      recipientId: 7001,
      clientFor: (mailbox) => clients.get(mailbox.label)!,
    });

    expect(section).toEqual({ mailboxes: [{ label: 'IT', unread: { unread: 3, waiting: 1 } }] });
    expect(clients.get('IT')!.unreadCalls).toEqual([{ sinceDays: MAIL_BRIEF_DAYS, waitingHours: MAIL_BRIEF_WAITING_HOURS }]);
    expect(clients.get('HR')!.unreadCalls).toEqual([]);
  });

  it('marks one unreadable mailbox without losing the other', async () => {
    const clients = new Map([
      ['IT', new FakeMailClient({ unreadSummary: () => Promise.resolve({ unread: 3, waiting: 1 }) })],
      ['HR', new FakeMailClient({ unreadSummary: () => Promise.reject(new Error('down')) })],
    ]);
    const section = await readMail({
      access: access([IT, { ...HR, readers: [7001] }]),
      recipientId: 7001,
      clientFor: (mailbox) => clients.get(mailbox.label)!,
    });

    expect(section).toEqual({
      mailboxes: [
        { label: 'IT', unread: { unread: 3, waiting: 1 } },
        { label: 'HR', unread: null },
      ],
    });
  });

  it('omits a mailbox the access rule refuses', async () => {
    const client = new FakeMailClient();
    const section = await readMail({
      access: access([IT], []),
      recipientId: 7001,
      clientFor: () => client,
    });

    expect(section).toBeNull();
    expect(client.unreadCalls).toEqual([]);
  });

  it('returns no section when no mailbox names the recipient', async () => {
    const section = await readMail({ access: access([IT]), recipientId: 7002, clientFor: () => new FakeMailClient() });
    expect(section).toBeNull();
  });
});
