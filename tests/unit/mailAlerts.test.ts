import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { alertMessage, maskContacts, runMailAlertsTick, type MailAlertsOptions } from '../../src/mail/alerts';
import { runMailWatchTick } from '../../src/mail/watch';
import type { MailAccess } from '../../src/mail/access';
import type { MailClient, MailEnvelope, MailText } from '../../src/mail/types';
import { createLogger } from '../../src/logger';
import { SpendLedger } from '../../src/model/spend';
import { MemoryStore } from '../helpers/memoryStore';
import { ScriptedModel, text } from '../helpers/fakeModel';
import { aMailbox, FakeMailClient } from '../helpers/fakeMail';

const NOW = new Date('2026-11-08T10:15:00.000Z');
const CHAT = -1001234567890;
const TOPIC = 5;
const INFO = aMailbox({ label: 'INFO_DE', readers: [7001], alerts: { chatId: CHAT, topicId: TOPIC } });

function envelope(uid: number): MailEnvelope {
  return {
    uid,
    fromName: null,
    fromAddress: null,
    subject: '',
    date: NOW,
    arrivedAt: NOW,
    seen: false,
    messageId: null,
  };
}

function mail(overrides: Partial<MailText>): MailText {
  return { from: 'Jane Roe <jane@example.org>', to: 'info@example.org', subject: 'Hello', date: NOW, text: 'Hi', attachments: [], ...overrides };
}

const verdicts = (...entries: object[]): string => JSON.stringify({ results: entries });

function setup(mails: Record<number, MailText>, sendFails: (n: number) => boolean = () => false) {
  const store = new MemoryStore();
  const model = new ScriptedModel();
  const sent: { chatId: number; threadId: number | undefined; text: string }[] = [];
  const logs: string[] = [];
  const logger = createLogger(
    'trace',
    new Writable({
      write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
        logs.push(chunk.toString());
        callback();
      },
    }),
  );
  const spend = new SpendLedger({ store, clock: () => NOW, logger, budgetsUsd: { exec: 70, member: 50 } });
  let attempts = 0;
  const client: MailClient = new FakeMailClient({
    listSince: (since) => {
      const after = since.kind === 'cursor' ? Number(since.lastUid) : 0;
      const uids = Object.keys(mails).map(Number).filter((uid) => uid > after).sort((a, b) => a - b);
      return Promise.resolve({ uidValidity: 5n, lastUid: BigInt(Math.max(after, ...uids)), messages: uids.map(envelope) });
    },
    fetchText: (uid) => Promise.resolve(mails[uid] ?? null),
  });
  const options: MailAlertsOptions = {
    mailboxes: [INFO],
    store,
    model,
    defaultModel: 'claude-haiku-5-5',
    spend,
    clock: () => NOW,
    logger,
    clientFor: () => client,
    send: (chatId, threadId, value) => {
      attempts += 1;
      if (sendFails(attempts)) return Promise.reject(new Error('telegram down'));
      sent.push({ chatId, threadId, text: value });
      return Promise.resolve();
    },
  };
  return { options, store, model, sent, logs };
}

describe('mail alerts', () => {
  it('drops spam, codes and Canva notices: nothing is sent and the cursor moves', async () => {
    const { options, store, model, sent } = setup({
      1: mail({ from: 'Canva <no-reply@example.org>', subject: 'Your design is ready' }),
      2: mail({ subject: 'Your code is 481516' }),
    });
    model.script(text(verdicts({ id: 1, kind: 'drop' }, { id: 2, kind: 'drop' })));

    expect(await runMailAlertsTick(options)).toBe(true);

    expect(sent).toEqual([]);
    expect((await store.getMailCursor('INFO_DE'))!.lastUid).toBe(2n);
  });

  it('posts an application in full with the sender address unmasked to the configured chat and topic', async () => {
    const body = 'I am applying for the volunteer role. Call me on +49 151 2345678.';
    const { options, model, sent } = setup({
      1: mail({
        from: 'Max Muster <max@example.org>',
        subject: 'Application: volunteer',
        text: body,
        attachments: [{ filename: 'cv.pdf', size: 10 }],
      }),
    });
    model.script(text(verdicts({ id: 1, kind: 'application' })));

    await runMailAlertsTick(options);

    expect(sent).toEqual([
      {
        chatId: CHAT,
        threadId: TOPIC,
        text: `Application · INFO_DE\nFrom: Max Muster <max@example.org>\nSubject: Application: volunteer\nAttachments: cv.pdf\n\n${body}`,
      },
    ]);
  });

  it('truncates a very long application and points to the mailbox', () => {
    const message = alertMessage('INFO_DE', 'application', mail({ text: 'x'.repeat(9000) }), undefined);
    expect(message.length).toBeLessThanOrEqual(4096);
    expect(message).toContain('…');
    expect(message.endsWith('(Full mail is in the mailbox.)')).toBe(true);
  });

  it('posts an important message as a summary with the phone number and email masked', async () => {
    const { options, model, sent } = setup({
      1: mail({ from: 'Jane Roe <jane@example.org>', subject: 'Partnership with Example Org', text: 'long text' }),
    });
    model.script(
      text(
        verdicts({
          id: 1,
          kind: 'important',
          summary: 'Jane Roe of Example Org proposes a partnership. Reach her at +49 151 2345678 or jane@example.org.',
        }),
      ),
    );

    await runMailAlertsTick(options);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toBe(
      'Correspondence · INFO_DE\nFrom: Jane Roe\nSubject: Partnership with Example Org\n\nJane Roe of Example Org proposes a partnership. Reach her at [phone] or [email].',
    );
    expect(sent[0]!.text).not.toContain('2345678');
    expect(sent[0]!.text).not.toContain('jane@example.org');
  });

  it('masks local digit runs of 7 or more and leaves short numbers and names', () => {
    expect(maskContacts('Call 0151 2345678 or 998901234567, room 204, Anna Beispiel, 12.11.2026')).toBe(
      'Call [phone] or [phone], room 204, Anna Beispiel, 12.11.2026',
    );
  });

  it('treats invalid classifier JSON as a failure: nothing is posted, the cursor stays, the next tick posts once', async () => {
    const { options, store, model, sent } = setup({ 1: mail({ subject: 'Application' }) });
    model.script(text('sure, post everything'), text(verdicts({ id: 1, kind: 'application' })));

    await runMailAlertsTick(options);
    expect(sent).toEqual([]);
    expect(await store.getMailCursor('INFO_DE')).toBeNull();

    await runMailAlertsTick(options);
    expect(sent).toHaveLength(1);
    expect((await store.getMailCursor('INFO_DE'))!.lastUid).toBe(1n);

    await runMailAlertsTick(options);
    expect(sent).toHaveLength(1);
  });

  it('rejects a reply that misses a message or invents an id', async () => {
    const { options, model, sent } = setup({ 1: mail({}), 2: mail({}) });
    model.script(text(verdicts({ id: 1, kind: 'application' })), text(verdicts({ id: 1, kind: 'drop' }, { id: 2, kind: 'drop' }, { id: 9, kind: 'drop' })));

    await runMailAlertsTick(options);
    await runMailAlertsTick(options);

    expect(sent).toEqual([]);
  });

  it('does not repost message 1 after a failed send of message 2 of 3 and retries message 2', async () => {
    const { options, store, model, sent } = setup(
      { 1: mail({ subject: 'One' }), 2: mail({ subject: 'Two' }), 3: mail({ subject: 'Three' }) },
      (attempt) => attempt === 2,
    );
    const all = verdicts({ id: 1, kind: 'application' }, { id: 2, kind: 'application' }, { id: 3, kind: 'application' });
    model.script(text(all), text(verdicts({ id: 2, kind: 'application' }, { id: 3, kind: 'application' })));

    await runMailAlertsTick(options);
    expect(sent.map((entry) => entry.text.split('\n')[2])).toEqual(['Subject: One']);
    expect((await store.getMailCursor('INFO_DE'))!.lastUid).toBe(1n);

    await runMailAlertsTick(options);
    expect(sent.map((entry) => entry.text.split('\n')[2])).toEqual(['Subject: One', 'Subject: Two', 'Subject: Three']);
    expect((await store.getMailCursor('INFO_DE'))!.lastUid).toBe(3n);
  });

  it('logs counts and labels only', async () => {
    const { options, model, logs } = setup({ 1: mail({ subject: 'Secret subject', text: 'Secret body' }) });
    model.script(text(verdicts({ id: 1, kind: 'application' })));

    await runMailAlertsTick(options);

    const output = logs.join('');
    expect(output).toContain('INFO_DE');
    expect(output).not.toMatch(/Secret|jane|example\.org|Jane/);
  });

  it('leaves a mailbox without alerts to the twice-daily digest and an alerts mailbox out of it', async () => {
    const plain = aMailbox({ label: 'IT', readers: [7001] });
    const store = new MemoryStore();
    const logger = createLogger('silent');
    const listCalls: string[] = [];
    const client = (label: string): MailClient =>
      new FakeMailClient({
        listSince: () => {
          listCalls.push(label);
          return Promise.resolve({ uidValidity: 1n, lastUid: 0n, messages: [] });
        },
      });
    const access = {
      mailboxesFor: () => Promise.resolve([plain]),
      readerStatus: () => Promise.resolve('allowed' as const),
    } satisfies Pick<MailAccess, 'mailboxesFor' | 'readerStatus'>;
    await runMailWatchTick({
      mailboxes: [plain, INFO],
      store,
      model: new ScriptedModel(),
      defaultModel: 'claude-haiku-5-5',
      spend: new SpendLedger({ store, clock: () => NOW, logger, budgetsUsd: { exec: 70, member: 50 } }),
      clock: () => new Date('2026-11-08T06:10:00.000Z'),
      logger,
      groupChatId: -1001000000777,
      clientFor: (mailbox) => client(mailbox.label),
      access,
      send: () => Promise.resolve(),
      linkTargets: { chatIds: [], usernames: [], invites: [] },
    });
    expect(listCalls).toEqual(['IT']);
  });
});
