import { describe, expect, it } from 'vitest';
import { loadMailboxes, parseMailboxes, mailboxPassword } from '../../src/mail/config';
import { People } from '../../src/people';

const PEOPLE = new People([
  { name: 'Amina', telegramId: 7001, linearEmail: 'amina@uzsu.example' },
  { name: 'Bek', telegramId: 7002, linearEmail: 'bek@uzsu.example' },
]);

const ENV = { MAIL_PASSWORD_IT: 'correct horse battery staple' };

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: 'IT',
    address: 'it@studentsunion.uz',
    imap: { host: 'mail.example.org', port: 993, user: 'it@studentsunion.uz', passwordEnv: 'MAIL_PASSWORD_IT' },
    readers: [7001],
    confidential: false,
    groupTopicId: 12,
    ...overrides,
  };
}

const parse = (entries: unknown[], env: Record<string, string | undefined> = ENV) =>
  parseMailboxes(JSON.stringify(entries), { people: PEOPLE, env });

describe('the mailbox map', () => {
  it('parses a mailbox and fills the defaults', () => {
    const [mailbox] = parse([entry({ confidential: undefined, groupTopicId: undefined })]);
    expect(mailbox).toEqual({
      label: 'IT',
      address: 'it@studentsunion.uz',
      imap: { host: 'mail.example.org', port: 993, user: 'it@studentsunion.uz', passwordEnv: 'MAIL_PASSWORD_IT' },
      readers: [7001],
      // Private unless the file says otherwise.
      confidential: true,
    });
  });

  it('keeps the group topic of a non-confidential mailbox', () => {
    const [mailbox] = parse([entry()]);
    expect(mailbox).toMatchObject({ label: 'IT', confidential: false, groupTopicId: 12 });
  });

  it('rejects a mailbox that is private by default with a group topic', () => {
    expect(() => parse([entry({ confidential: undefined })])).toThrow(
      /mailbox IT: groupTopicId is not allowed on a confidential mailbox/,
    );
  });

  it('rejects the General topic as a group topic', () => {
    expect(() => parse([entry({ groupTopicId: 1 })])).toThrow(/must be greater than 1: topic 1 is the General topic/);
  });

  it('rejects a confidential mailbox with a group topic, naming the label and the rule only', () => {
    expect(() => parse([entry({ confidential: true })])).toThrow(/mailbox IT: groupTopicId is not allowed on a confidential mailbox/);
    expect(() => parse([entry({ confidential: true })])).not.toThrow(/studentsunion/);
  });

  it('rejects a duplicate reader in one mailbox', () => {
    expect(() => parse([entry({ readers: [7001, 7001] })])).toThrow(/mailbox IT\.readers: must not list the same person twice/);
  });

  it('rejects whitespace in the IMAP host or user', () => {
    expect(() => parse([entry({ imap: { host: 'mail example.org', port: 993, user: 'it@studentsunion.uz', passwordEnv: 'MAIL_PASSWORD_IT' } })])).toThrow(
      /host must be a host name without spaces/,
    );
    expect(() => parse([entry({ imap: { host: 'mail.example.org', port: 993, user: 'it @studentsunion.uz', passwordEnv: 'MAIL_PASSWORD_IT' } })])).toThrow(
      /user must be a login name without spaces/,
    );
  });

  it('rejects a reader who is not in people.json, without naming the id', () => {
    expect(() => parse([entry({ readers: [9999] })])).toThrow(/mailbox IT\.readers: every reader must be a person in people\.json/);
    expect(() => parse([entry({ readers: [9999] })])).not.toThrow(/9999/);
  });

  it('rejects a password variable that is not set, without printing any value', () => {
    const error = (() => {
      try {
        parse([entry()], {});
      } catch (caught) {
        return caught as Error;
      }
      throw new Error('the map was accepted');
    })();
    expect(error.message).toContain('mailbox IT.imap.passwordEnv: must name a MAIL_PASSWORD_<LABEL> variable that is set');
    expect(error.message).not.toContain('correct horse');
  });

  it('rejects a passwordEnv that is not a MAIL_PASSWORD_ name', () => {
    expect(() => parse([entry({ imap: { host: 'mail.example.org', port: 993, user: 'it', passwordEnv: 'IMAP_PASS' } })])).toThrow(
      /passwordEnv: must name a MAIL_PASSWORD_<LABEL> variable that is set/,
    );
  });

  it('rejects a label outside A-Z, 0-9 and _', () => {
    expect(() => parse([entry({ label: 'it' })])).toThrow(/label: label must be 1 to 20 characters of A-Z, 0-9 and _/);
  });

  it('rejects one label twice', () => {
    expect(() => parse([entry(), entry({ readers: [7002] })])).toThrow(/mailbox IT: is listed twice/);
  });

  it('rejects a mailbox with no readers', () => {
    expect(() => parse([entry({ readers: [] })])).toThrow(/readers: must list at least one Telegram id/);
  });

  it('turns mail off when the file is missing', () => {
    expect(loadMailboxes('config/does-not-exist.json', { people: PEOPLE, env: ENV })).toBeNull();
  });

  it('reads the password only when a connection is made', () => {
    const [mailbox] = parse([entry()]);
    expect(mailboxPassword(mailbox!, ENV)).toBe('correct horse battery staple');
    expect(() => mailboxPassword(mailbox!, {})).toThrow(/mailbox IT\.imap\.passwordEnv/);
  });
});

describe('mailbox alerts setting', () => {
  it('keeps a valid alerts chat and topic, also on a confidential mailbox', () => {
    const [mailbox] = parse([entry({ confidential: true, groupTopicId: undefined, alerts: { chatId: -1001234567890, topicId: 5 } })]);
    expect(mailbox!.alerts).toEqual({ chatId: -1001234567890, topicId: 5 });
  });

  it('allows alerts without a topic', () => {
    const [mailbox] = parse([entry({ alerts: { chatId: -1001234567890 } })]);
    expect(mailbox!.alerts).toEqual({ chatId: -1001234567890 });
  });

  it('rejects an alerts chat id that is not a -100 supergroup id', () => {
    expect(() => parse([entry({ alerts: { chatId: 12345 } })])).toThrow(/alerts\.chatId: chatId must be a supergroup chat id starting with -100/);
    expect(() => parse([entry({ alerts: { chatId: -4012345678 } })])).toThrow(/chatId must be a supergroup chat id starting with -100/);
  });

  it('rejects topic 1 as the alerts topic', () => {
    expect(() => parse([entry({ alerts: { chatId: -1001234567890, topicId: 1 } })])).toThrow(
      /alerts\.topicId: topicId must be a whole number greater than 1: topic 1 is the General topic/,
    );
  });
});
