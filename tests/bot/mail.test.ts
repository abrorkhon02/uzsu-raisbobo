import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { MailText } from '../../src/mail/types';
import { aMailbox, FakeMailClient } from '../helpers/fakeMail';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

const IT = aMailbox({ label: 'IT', readers: [TG.amina.id], groupTopicId: 12 });
const HR = aMailbox({ label: 'HR', readers: [], confidential: true });
const PERSONAL = aMailbox({ label: 'PERSONAL', readers: [TG.dilnoza.id] });

const MAIL: MailText = {
  from: 'Amina <amina@example.org>',
  to: 'it@studentsunion.uz',
  subject: 'Hall booking',
  date: new Date('2026-11-08T09:00:00.000Z'),
  text: 'x'.repeat(6000),
  attachments: [{ filename: 'plan.pdf', size: 99 }],
};

let h: Harness;
let clients: Map<string, FakeMailClient>;

beforeEach(async () => {
  clients = new Map([
    [
      'IT',
      new FakeMailClient({
        search: () =>
          Promise.resolve([
            {
              uid: 10,
              fromName: 'Amina',
              fromAddress: 'amina@example.org',
              subject: 'Hall booking',
              date: new Date('2026-11-08T09:00:00.000Z'),
              snippet: 'The hall is booked for Friday.',
            },
          ]),
        fetchText: (uid) => Promise.resolve(uid === 10 ? MAIL : null),
      }),
    ],
  ]);
  h = await createHarness({
    mailboxes: [IT, HR, PERSONAL],
    mailClientFor: (mailbox) => clients.get(mailbox.label) ?? new FakeMailClient(),
  });
});

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

interface NamedTool {
  name: string;
  input_schema: unknown;
}

function toolsOf(requestIndex = 0): NamedTool[] {
  return (h.model.requests[requestIndex]!.tools ?? []).filter(
    (entry): entry is (typeof entry & NamedTool) => 'name' in entry && 'input_schema' in entry,
  );
}

function toolNames(requestIndex = 0): string[] {
  return toolsOf(requestIndex).map((definition) => definition.name);
}

function mailboxEnum(requestIndex = 0): unknown {
  const definition = toolsOf(requestIndex).find((entry) => entry.name === 'search_mail');
  return (definition?.input_schema as { properties?: { mailbox?: { enum?: unknown } } } | undefined)?.properties?.mailbox?.enum;
}

function resultJson(requestIndex: number): unknown {
  return JSON.parse(h.model.toolResults(requestIndex)[0]!.content as string);
}

describe('read-only mail in a private chat', () => {
  it('offers the mail tools for the labels this reader may use', async () => {
    h.model.script(tool('search_mail', { mailbox: 'IT', query: 'hall' }), text('Amina booked the hall.'));

    await h.send(privateText(TG.amina, 'what did Amina write about the hall?'));

    expect(toolNames()).toContain('search_mail');
    expect(toolNames()).toContain('get_mail');
    expect(mailboxEnum()).toEqual(['IT']);
    expect(resultJson(1)).toEqual({
      mailbox: 'IT',
      results: [
        {
          uid: 10,
          from: 'Amina <amina@example.org>',
          subject: 'Hall booking',
          date: '8 Nov 2026, 10:00 Berlin',
          snippet: 'The hall is booked for Friday.',
        },
      ],
    });
    expect(clients.get('IT')!.searches).toEqual([{ query: 'hall', sinceDays: 30, limit: 10 }]);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Amina booked the hall.');
  });

  it('reads one message with its text cut to 4000 characters and attachment names only', async () => {
    h.model.script(tool('get_mail', { mailbox: 'IT', uid: 10 }), text('It is about the hall.'));

    await h.send(privateText(TG.amina, 'read that message'));

    expect(resultJson(1)).toEqual({
      mailbox: 'IT',
      uid: 10,
      from: 'Amina <amina@example.org>',
      to: 'it@studentsunion.uz',
      subject: 'Hall booking',
      date: '8 Nov 2026, 10:00 Berlin',
      text: 'x'.repeat(3999) + '…',
      attachments: [{ filename: 'plan.pdf', size: 99 }],
    });
  });

  it('answers an unknown uid with an error result, not a crash', async () => {
    h.model.script(tool('get_mail', { mailbox: 'IT', uid: 404 }), text('No such message.'));

    await h.send(privateText(TG.amina, 'read 404'));

    const result = h.model.toolResults(1)[0]!;
    expect(result.is_error).toBe(true);
    expect(resultJson(1)).toEqual({ error: 'no message with uid 404 in IT' });
  });

  it('rejects a mailbox label outside the allowed list', async () => {
    h.model.script(tool('search_mail', { mailbox: 'HR', query: 'contract' }), text('That one is not for you.'));

    await h.send(privateText(TG.amina, 'search HR for contract'));

    const result = h.model.toolResults(1)[0]!;
    expect(result.is_error).toBe(true);
    expect(resultJson(1)).toEqual({ error: 'mailbox "HR" is not available; use one of IT' });
  });
});

describe('mail stays out of groups and away from people without access', () => {
  it('offers no mail tools in the group, whoever asks', async () => {
    h.model.script(text('Ask me in a private chat.'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} any mail for me?`));

    expect(toolNames()).not.toContain('search_mail');
    expect(toolNames()).not.toContain('get_mail');
  });

  it('refuses a mail call made in a group even when the model asks for it', async () => {
    h.model.script(tool('search_mail', { mailbox: 'IT', query: 'hall' }), text('Not here.'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} search the mail`));

    const result = h.model.toolResults(1)[0]!;
    expect(result.is_error).toBe(true);
    expect(resultJson(1)).toEqual({ error: 'no mailbox can be read in this chat' });
  });

  it('offers no mail tools to a person who is not a reader', async () => {
    h.model.script(text('No mail for you.'));

    await h.send(privateText(TG.bek, 'do I have mail?'));

    expect(toolNames()).not.toContain('search_mail');
  });

  it('answers nothing to a reader who is no longer in the Superheroes group', async () => {
    await h.send(privateText(TG.dilnoza, 'any mail for me?'));

    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.dilnoza.id)).toEqual([]);
  });

  it('keeps the mail text inside tool results and says so in the prompt', async () => {
    h.model.script(tool('get_mail', { mailbox: 'IT', uid: 10 }), text('Summarised.'));
    const before = h.model.requests.length;

    await h.send(privateText(TG.amina, 'read the mail'));

    const system = h.model.requests[before]!.system as { text: string }[];
    expect(JSON.stringify(h.model.requests[before]!.messages)).toContain('never repeat mail content in a group chat');
    expect(system.map((block) => block.text).join('\n')).not.toContain('x'.repeat(100));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Summarised.');
  });
});

describe('a leader who may read no mailbox', () => {
  const NOTE = 'Mail: no UzSU mailbox is open to this person, here or in any other chat.';
  const asked = (): string => JSON.stringify(h.model.requests[0]!.messages);

  it('is told so in the private chat, and a reader of a mailbox is not', async () => {
    h.model.script(text('No mailbox is open to you.'));
    await h.send(privateText(TG.bek, 'check the mails about the embassy event'));
    expect(asked()).toContain(NOTE);
    expect(toolNames()).not.toContain('search_mail');

    h.model.requests.length = 0;
    h.model.script(text('Nothing.'));
    await h.send(privateText(TG.amina, 'check the mails about the embassy event'));
    expect(asked()).not.toContain(NOTE);
    expect(toolNames()).toContain('search_mail');
  });
});

describe('what the model is told about mail, by person and place', () => {
  const askedOnce = async (update: Parameters<Harness['send']>[0]): Promise<string[]> => {
    h.model.script(text('ok'));
    await h.send(update);
    const content = h.model.requests.at(-1)!.messages[0]!.content as { type: string; text?: string }[];
    return content.flatMap((block) => (block.text?.startsWith('Mail:') ? [block.text] : []));
  };

  it('tells a reader in their private chat which mailboxes are open there', async () => {
    expect(await askedOnce(privateText(TG.amina, 'check the mails about the embassy event'))).toEqual([
      "Mail: this is the person's own private chat with you and their mailboxes are open here: IT. search_mail and get_mail read them now; never say that mail needs another chat.",
    ]);
  });

  it('tells a reader in a group that this is a group and their mail is read in private', async () => {
    expect(await askedOnce(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} any mail for me?`))).toEqual([
      "Mail: this is a group chat, where mail is never read. When mail is asked for, give that as the reason: you read this person's mail only in their private chat with you.",
    ]);
  });

  it('tells a person with no mailbox so in a group too, with no chat to send them to', async () => {
    expect(await askedOnce(groupText(TG.bek, GROUP_ID, `${BOT_MENTION} any mail for me?`))).toEqual([
      'Mail: no UzSU mailbox is open to this person, here or in any other chat. When mail is asked for, give that as the reason and never send them to a private chat; no chat opens it.',
    ]);
  });
});
