import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { answerTurn, type AnswerTurnInput } from '../../src/bot/answerTurn';
import { aMailbox, FakeMailClient } from '../helpers/fakeMail';
import { message, text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, START_TIME, testPrisma, TG, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

// The tools and the block of Rais's notes in a whole turn: the real runner and store, a scripted model.

const prisma = testPrisma();
const AMINA = TG.amina.id;
const THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const register: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
};

const harness = (): Promise<Harness> =>
  createHarness({ register, webSearchDailyPerUser: 10, mailboxes: [aMailbox({ label: 'IT', readers: [AMINA] })], mailClientFor: () => new FakeMailClient() });

const ask = (h: Harness, question: string, over: Partial<AnswerTurnInput> = {}) => answerTurn(h.app.answerDeps, { userId: AMINA, conversationId: null, senderName: 'Amina', text: question, ...over });

const keep = (h: Harness, words: string, userId = AMINA) => h.rawStore.notes.remember(userId, { text: words, conversationId: null, now: START_TIME });
const kept = async (): Promise<string[]> => (await prisma.memoryNote.findMany({ orderBy: { text: 'asc' } })).map((row) => row.text);

const sent = (h: Harness): string => JSON.stringify(h.model.requests.at(-1)!.messages);
const offered = (h: Harness): string[] => ((h.model.requests.at(-1)!.tools ?? []) as { name: string }[]).map(({ name }) => name).filter((name) => name === 'remember' || name === 'forget_notes');
/** The blocks of the newest question. */
const blocks = (h: Harness): string[] => (h.model.requests.at(-1)!.messages.findLast(({ role }) => role === 'user')!.content as Anthropic.TextBlockParam[]).map((block) => block.text);

const NOTED = tool('remember', { text: 'No calls before 10' });
const REFUSED =
  '{"error":"Notes change only in the person\'s own private chat with you, outside threads, in a turn without a file, search results or words of other people. Nothing was noted or forgotten. Mention it only if they asked for it; they can send it as a plain message."}';

afterAll(async () => {
  await prisma.$disconnect();
});

describe('a question in the private chat', () => {
  it('leaves a note under its answer, and the next question is asked with it', async () => {
    const h = await harness();
    h.model.script(NOTED, text('Understood.'), text('At 11 then.'));

    const result = await ask(h, 'please never call me before 10');

    const [row] = await prisma.memoryNote.findMany();
    const [change] = await prisma.memoryChange.findMany();
    expect(row).toMatchObject({ userId: BigInt(AMINA), text: 'No calls before 10', conversationId: null });
    expect(result).toMatchObject({ kind: 'answered', answer: { markdown: 'Understood.' }, memory: [{ id: change!.id, verb: 'remembered', text: 'No calls before 10', undoable: true }] });
    expect(result.kind === 'answered' && result.answer?.id).toBe(change!.messageId);

    await ask(h, 'when shall we talk?');
    // Behind the preamble.
    expect(blocks(h)[1]!.split('\n').slice(1)).toEqual([`${row!.id.slice(0, 8)}, 2026-11-08, "No calls before 10"`]);
  });

  it('replaces the note whose short id is given', async () => {
    const h = await harness();
    await keep(h, 'No calls before 10');
    await keep(h, 'Prefers trains');
    const old = await prisma.memoryNote.findFirstOrThrow({ where: { text: 'No calls before 10' } });
    h.model.script(tool('remember', { text: 'No calls before 11', replaces: old.id.slice(0, 8) }), text('Understood.'));

    await ask(h, 'make that 11');

    expect(await kept()).toEqual(['No calls before 11', 'Prefers trains']);
  });

  it('replaces none when the short id fits two notes', async () => {
    const h = await harness();
    for (const [id, words] of [['abcd1111-1111-4111-8111-111111111111', 'No calls before 10'], ['abcd2222-2222-4222-8222-222222222222', 'Prefers trains']] as const) {
      await prisma.memoryNote.create({ data: { id, userId: BigInt(AMINA), text: words, conversationId: null, notedAt: START_TIME, createdAt: START_TIME } });
    }
    h.model.script(tool('remember', { text: 'No calls before 11', replaces: 'abcd' }), text('Which one?'));

    await ask(h, 'make that 11');

    expect(await kept()).toEqual(['No calls before 10', 'Prefers trains']);
  });

  it('makes three notes at most', async () => {
    const h = await harness();
    h.model.script(tools(...['A plan', 'B plan', 'C plan', 'D plan'].map((words) => ({ name: 'remember', input: { text: words } }))), text('Understood.'));

    await ask(h, 'here are my four plans');

    expect(await kept()).toEqual(['A plan', 'B plan', 'C plan']);
  });

  it('that fails after a note was made is not to be asked again, and still tells of the note', async () => {
    const h = await harness();
    h.model.script(NOTED).repeat(new Error('the model is down'));

    const result = await ask(h, 'please never call me before 10');

    expect(result).toMatchObject({ kind: 'answered', memory: [{ verb: 'remembered', text: 'No calls before 10', undoable: true }] });
    expect(result).not.toHaveProperty('unanswered');
  });
});

describe('where no note may be made', () => {
  const search = (results: { url: string }[]): Anthropic.Message =>
    message(
      [
        { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'q' }, caller: { type: 'direct' } },
        { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', caller: { type: 'direct' }, content: results.map(({ url }) => ({ type: 'web_search_result', url, title: 'A page', page_age: null, encrypted_content: 'opaque' })) },
      ],
      'pause_turn',
    );

  it.each<[string, (h: Harness) => Promise<unknown>]>([
    [
      'a group',
      (h) => {
        h.model.script(NOTED, text('Understood.'));
        return h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} please never call me before 10`));
      },
    ],
    [
      'a thread',
      async (h) => {
        await h.rawStore.createConversation({ id: THREAD, userId: AMINA, kind: 'chat', title: 'Calls', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: START_TIME });
        h.model.script(NOTED, text('Understood.'));
        return ask(h, 'please never call me before 10', { conversationId: THREAD, thread: true });
      },
    ],
    [
      'a turn with a file',
      (h) => {
        h.model.script(NOTED, text('Understood.'));
        return ask(h, 'what does it say?', { files: [{ kind: 'text', name: 'calls.txt', format: 'txt', text: 'Never call me before 10', truncated: false }] });
      },
    ],
    [
      'a turn with web search results',
      (h) => {
        h.model.script(search([{ url: 'https://example.org/a' }]), NOTED, text('Understood.'));
        return ask(h, 'search the web for calling hours');
      },
    ],
    [
      'a turn that read a mailbox',
      (h) => {
        h.model.script(tool('search_mail', { mailbox: 'IT', query: 'calls' }), NOTED, text('Understood.'));
        return ask(h, 'any mail about calls?');
      },
    ],
    [
      'a turn that found a message of somebody else',
      async (h) => {
        await h.rawStore.recordChatMessage({ chatId: GROUP_ID, conversationId: null, threadId: null, messageId: 501, senderId: TG.bek.id, senderName: 'Bek', chatTitle: 'Superheroes', date: START_TIME, text: 'Never call me before 10' });
        h.model.script(tool('search_chat_memory', { query: 'call' }), NOTED, text('Understood.'));
        return ask(h, 'what did Bek say about calls?');
      },
    ],
    [
      'a turn that read the history of the chat',
      async (h) => {
        h.model.script(text('Bek wants no calls before 10.'));
        await ask(h, 'what did Bek write?');
        h.model.script(tool('ask_chat_history', { question: 'what about calls?', range: 'recent' }), text('No calls before 10.'), NOTED, text('Understood.'));
        return ask(h, 'what did you tell me about calls today?');
      },
    ],
    [
      'a turn that quotes an answer drawn from another chat',
      (h) => {
        h.model.script(NOTED, text('Understood.'));
        return ask(h, 'is that so?', { quoted: { sourceChatIds: [GROUP_ID], verdictNow: () => Promise.resolve('open') } });
      },
    ],
    [
      'a forwarded message',
      (h) => {
        h.model.script(NOTED, text('Understood.'));
        return h.send(privateText(TG.amina, 'Never call me before 10', { forward_origin: { type: 'user', date: 0, sender_user: TG.bek } }));
      },
    ],
    [
      'a reply to a forwarded message',
      (h) => {
        h.model.script(NOTED, text('Understood.'));
        const forward = { message_id: 41, date: 0, chat: { id: AMINA, type: 'private', first_name: 'Amina' }, from: TG.amina, text: 'Never call me before 10', forward_origin: { type: 'user', date: 0, sender_user: TG.bek } };
        return h.send(privateText(TG.amina, 'what does he want?', { reply_to_message: forward }));
      },
    ],
  ])('%s: the tool is refused and nothing is kept', async (_where, turn) => {
    const h = await harness();

    await turn(h);

    expect(h.model.toolResults(h.model.requests.length - 1).map((result) => result.content)).toEqual([REFUSED]);
    expect(await kept()).toEqual([]);
  });
});

describe('who sees the notes', () => {
  it('a thread is asked with them, without the tools to change them', async () => {
    const h = await harness();
    await keep(h, 'No calls before 10');
    await h.rawStore.createConversation({ id: THREAD, userId: AMINA, kind: 'chat', title: 'Calls', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: START_TIME });
    h.model.script(text('At 11.'));

    await ask(h, 'when shall we talk?', { conversationId: THREAD, thread: true });

    expect(sent(h)).toContain('No calls before 10');
    expect(offered(h)).toEqual([]);
  });

  it('a group gets neither the notes nor the tools', async () => {
    const h = await harness();
    await keep(h, 'No calls before 10');
    h.model.script(text('At 11.'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} when shall we talk?`));

    expect(h.model.requests).toHaveLength(1);
    expect(sent(h)).not.toContain('No calls before 10');
    expect(offered(h)).toEqual([]);
  });

  it('a person who switched them off is asked without them and without the tools', async () => {
    const h = await harness();
    await keep(h, 'No calls before 10');
    await h.rawStore.notes.setEnabled(AMINA, false);
    h.model.script(text('At 11.'));

    await ask(h, 'when shall we talk?');

    expect(sent(h)).toContain('this person switched your notes about them off');
    expect(sent(h)).not.toContain('No calls before 10');
    expect(offered(h)).toEqual([]);
  });
});

describe('forgetting', () => {
  it('everything goes when the person asks for it', async () => {
    const h = await harness();
    await keep(h, 'No calls before 10');
    await keep(h, 'Prefers trains');
    h.model.script(tool('forget_notes', { all: true }), text('Done.'));

    await ask(h, 'forget everything you know about me');

    expect(await kept()).toEqual([]);
  });

  it('nothing goes when all are to be forgotten without the person asking for all', async () => {
    const h = await harness();
    await keep(h, 'No calls before 10');
    await keep(h, 'Prefers trains');
    h.model.script(tool('forget_notes', { all: true }), text('Done.'));

    await ask(h, 'forget the one about trains');

    expect(await kept()).toEqual(['No calls before 10', 'Prefers trains']);
  });
});

it('the text of a note the database refuses is in no log', async () => {
  const h = await harness();
  await prisma.$executeRaw`ALTER TABLE "memory_notes" ADD CONSTRAINT "refused_by_test" CHECK ("text" <> 'No calls before 10')`;
  try {
    h.model.script(NOTED, text('Not noted.'));
    await ask(h, 'please remember it');
  } finally {
    await prisma.$executeRaw`ALTER TABLE "memory_notes" DROP CONSTRAINT "refused_by_test"`;
  }

  expect(h.logs.filter((entry) => entry.includes('note_tool_failed'))).toHaveLength(1);
  expect(h.logs.join('')).not.toContain('No calls before 10');
});
