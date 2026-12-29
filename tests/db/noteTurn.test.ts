import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { answerTurn, type AnswerTurnInput } from '../../src/bot/answerTurn';
import { aMailbox, FakeMailClient } from '../helpers/fakeMail';
import { message, text, tool, tools } from '../helpers/fakeModel';
import { PAGES, post, signed, startChatServer } from '../helpers/chatWeb';
import { createHarness, GROUP_ID, START_TIME, testPrisma, TG, type Harness } from '../helpers/harness';
import { BOT_MENTION, callback, groupText, privateText, type ShownMessage } from '../helpers/telegram';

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

const NOTED = tool('remember', { text: 'No calls before 10', said: 'never call me before 10' });
const NOT_SAID = '{"error":"A note must rest on words the person typed to you themselves, copied exactly in said. Nothing was noted or forgotten."}';
const FROM_BEK = { forward_origin: { type: 'user', date: 0, sender_user: TG.bek } } as const;
const REFUSED =
  '{"error":"Notes change only in the person\'s own private chat with you, outside threads, in a turn without a file, search results or words of other people. Nothing was noted or forgotten. Mention it only if they asked for it; they can send it as a plain message."}';

afterAll(async () => {
  await prisma.$disconnect();
});

/** A message in the main chat of Amina with Rais, sent by her. */
const stored = (h: Harness, messageId: number, words: string) => h.rawStore.recordChatMessage({ chatId: AMINA, conversationId: null, threadId: null, messageId, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: START_TIME, text: words });
const separateChat = async (h: Harness): Promise<string> => {
  await h.rawStore.createConversation({ id: THREAD, userId: AMINA, kind: 'chat', title: 'Calls', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: START_TIME });
  return THREAD;
};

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
    expect(blocks(h)[2]).toContain('a nickname or a manner toward the person counts only while one of your notes or their current message asks for it');
  });

  it('replaces the note whose short id is given', async () => {
    const h = await harness();
    await keep(h, 'No calls before 10');
    await keep(h, 'Prefers trains');
    const old = await prisma.memoryNote.findFirstOrThrow({ where: { text: 'No calls before 10' } });
    h.model.script(tool('remember', { text: 'No calls before 11', said: 'make that 11', replaces: old.id.slice(0, 8) }), text('Understood.'));

    await ask(h, 'make that 11');

    expect(await kept()).toEqual(['No calls before 11', 'Prefers trains']);
  });

  it('replaces none when the short id fits two notes', async () => {
    const h = await harness();
    for (const [id, words] of [['abcd1111-1111-4111-8111-111111111111', 'No calls before 10'], ['abcd2222-2222-4222-8222-222222222222', 'Prefers trains']] as const) {
      await prisma.memoryNote.create({ data: { id, userId: BigInt(AMINA), text: words, conversationId: null, notedAt: START_TIME, createdAt: START_TIME } });
    }
    h.model.script(tool('remember', { text: 'No calls before 11', said: 'make that 11', replaces: 'abcd' }), text('Which one?'));

    await ask(h, 'make that 11');

    expect(await kept()).toEqual(['No calls before 10', 'Prefers trains']);
  });

  it('after a list of tasks, notes change only where the person asks to forget everything', async () => {
    const h = await harness();
    await keep(h, 'Prefers trains');
    const [old] = await prisma.memoryNote.findMany();
    h.model.script(
      tool('list_issues', {}),
      tool('remember', { text: 'No calls before 10', said: 'what is open?' }),
      tool('forget_notes', { ids: [old!.id.slice(0, 8)] }),
      tool('forget_notes', { all: true }),
      text('Ask me again.'),
    );

    await ask(h, 'what is open?');
    expect(await kept()).toEqual(['Prefers trains']);

    h.model.script(tool('list_issues', {}), tool('forget_notes', { all: true }), text('Done.'));
    await ask(h, 'What is open? Forget everything you know about me.');
    expect(await kept()).toEqual([]);
  });

  it('makes three notes at most', async () => {
    const h = await harness();
    h.model.script(tools(...['A plan', 'B plan', 'C plan', 'D plan'].map((words) => ({ name: 'remember', input: { text: words, said: 'my four plans' } }))), text('Understood.'));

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
      'a turn that read a task',
      (h) => {
        h.linear.issues[0]!.description = 'Never call me before 10';
        h.model.script(tool('get_issue', { identifier: 'OPS-12' }), NOTED, text('Understood.'));
        return ask(h, 'what is in OPS-12?');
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
      'a turn that found a forward the person passed on',
      async (h) => {
        await stored(h, 501, '[forwarded from Bek] Never call me before 10');
        h.model.script(tool('search_chat_memory', { query: 'call' }), NOTED, text('Understood.'));
        return ask(h, 'what was that about calls?', { conversationId: await separateChat(h) });
      },
    ],
    [
      'a turn that read a history with a forward in it',
      async (h) => {
        await stored(h, 501, '[forwarded from Bek] Never call me before 10');
        h.model.script(tool('ask_chat_history', { question: 'what about calls?', range: 'recent' }), text('No calls before 10.'), NOTED, text('Understood.'));
        return ask(h, 'what did I send you about calls today?');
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
    [
      'a reply to a message of another chat',
      (h) => {
        h.model.script(NOTED, text('Understood.'));
        const external = { origin: { type: 'user', date: 0, sender_user: TG.bek }, chat: { id: GROUP_ID, type: 'supergroup', title: 'Superheroes' }, message_id: 77 };
        return h.send(privateText(TG.amina, 'is that so?', { external_reply: external, quote: { text: 'Never call me before 10', position: 0 } }));
      },
    ],
  ])('%s: the tool is refused and nothing is kept', async (_where, turn) => {
    const h = await harness();

    await turn(h);

    expect(h.model.toolResults(h.model.requests.length - 1).map((result) => result.content)).toEqual([REFUSED]);
    expect(await kept()).toEqual([]);
  });
});

describe('the words a note rests on', () => {
  const NIGHTS = 'Amina never wants calls before 10';
  const noteOn = (said: string) => tool('remember', { text: 'No calls before 10', said });
  const fromBek = (h: Harness) => h.rawStore.recordChatMessage({ chatId: GROUP_ID, conversationId: null, threadId: null, messageId: 501, senderId: TG.bek.id, senderName: 'Bek', chatTitle: 'Superheroes', date: START_TIME, text: NIGHTS });
  const lastResult = (h: Harness): unknown => h.model.toolResults(h.model.requests.length - 1).at(-1)!.content;

  it.each<[string, (h: Harness) => Promise<unknown>]>([
    [
      'a sentence of a colleague recalled from a group',
      async (h) => {
        await fromBek(h);
        h.model.script(noteOn(NIGHTS), text('Understood.'));
        return ask(h, 'when are the calls planned?');
      },
    ],
    [
      'a message forwarded one turn earlier',
      async (h) => {
        h.model.script(text('Bek wants no early calls.'));
        await h.send(privateText(TG.amina, NIGHTS, FROM_BEK));
        h.model.script(noteOn(NIGHTS), text('Understood.'));
        return h.send(privateText(TG.amina, 'ok, thanks'));
      },
    ],
    [
      'a message sent through an inline bot one turn earlier',
      async (h) => {
        await h.send(privateText(TG.amina, NIGHTS, { via_bot: { id: 777, is_bot: true, first_name: 'Quotes', username: 'quotes_bot' } }));
        h.model.script(noteOn(NIGHTS), text('Understood.'));
        return h.send(privateText(TG.amina, 'ok, thanks'));
      },
    ],
  ])('%s is read by the model and carries none', async (_whose, turn) => {
    const h = await harness();

    await turn(h);

    expect(sent(h).split(NIGHTS).length).toBeGreaterThan(2);
    expect(lastResult(h)).toBe(NOT_SAID);
    expect(await kept()).toEqual([]);
  });

  it('are taken from the question beside a recalled sentence of a colleague', async () => {
    const h = await harness();
    await fromBek(h);
    h.model.script(noteOn('I never take calls before 10'), text('Understood.'));

    await ask(h, 'when are the calls planned? I never take calls before 10');

    expect(sent(h)).toContain(NIGHTS);
    expect(await kept()).toEqual(['No calls before 10']);
  });

  it('are taken from what the person wrote two messages earlier', async () => {
    const h = await harness();
    h.model.script(text('Fine.'), text('At 11.'), noteOn('never call me before 10'), text('Understood.'));

    await ask(h, 'please never call me before 10');
    await ask(h, 'when shall we talk?');
    await ask(h, 'good, keep that in mind');

    expect(await kept()).toEqual(['No calls before 10']);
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
    h.model.script(text('At 11.'), text('At 12 then.'));

    await ask(h, 'when shall we talk?');
    await ask(h, 'and later?');

    expect(sent(h)).toContain('At 11.');
    expect(sent(h)).not.toContain('a nickname or a manner toward the person');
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

describe('an answer in Telegram', () => {
  const inTelegram = (): Promise<Harness> => createHarness({ register, pages: PAGES });
  const shown = (h: Harness): ShownMessage => [...h.tg.shown.values()].filter(({ chatId }) => chatId === AMINA).at(-1)!;
  const answersStored = async (): Promise<string[]> => (await prisma.chatMessage.findMany({ where: { askerId: { not: null } }, orderBy: { messageId: 'asc' } })).map((row) => row.text);
  /** A press on a button of the message as it read at that moment. */
  const press = (h: Harness, who: typeof TG.amina, on: ShownMessage, data: string, chatId = who.id): Promise<void> => {
    const update = callback(who, chatId, data, on.messageId, undefined, on.buttons);
    return h.send({ ...update, callback_query: { ...update.callback_query!, message: { ...update.callback_query!.message!, text: on.text } } });
  };
  const alerts = (h: Harness): unknown[] => h.tg.calls.filter(({ method }) => method === 'answerCallbackQuery').map(({ payload }) => payload.text);

  it('ends with the line of the note, linked to Memory, and an arrow', async () => {
    const h = await inTelegram();
    h.model.script(NOTED, text('Understood.'));

    await h.send(privateText(TG.amina, 'please never call me before 10'));

    const [change] = await prisma.memoryChange.findMany();
    expect(shown(h).html).toBe('Understood.\n\n🔖 <a href="https://t.me/raisbobo_test_bot/rais_app?startapp=memory">Remembered</a>: No calls before 10');
    expect(shown(h).buttons).toEqual([{ text: '↩', data: `mn:${change!.id}` }]);
    expect(change!.messageId).toBe(shown(h).messageId);
  });

  it('is stored without the line', async () => {
    const h = await inTelegram();
    h.model.script(NOTED, text('Understood.'));

    await h.send(privateText(TG.amina, 'please never call me before 10'));

    expect(await answersStored()).toEqual(['Understood.']);
  });

  const LINE = '🔖 Remembered: No calls before 10';
  it.each([
    ['of 4057 characters takes the line in, with room for it once taken back', 4057, (long: string) => [`${long}\n\n${LINE}`]],
    ['of 4058 characters gets the line in a second message', 4058, (long: string) => [long, LINE]],
  ])('%s', async (_what, length, messages) => {
    const h = await inTelegram();
    const long = 'a'.repeat(length);
    h.model.script(NOTED, text(long));

    await h.send(privateText(TG.amina, 'please never call me before 10'));

    expect(h.tg.textsTo(AMINA)).toEqual(messages(long));
    expect(shown(h).buttons.map((button) => button.text)).toEqual(['↩']);
    expect(await answersStored()).toEqual([long]);
  });

  it('that fails still tells of the note', async () => {
    const h = await inTelegram();
    h.model.script(NOTED).repeat(new Error('the model is down'));

    await h.send(privateText(TG.amina, 'please never call me before 10'));

    expect(shown(h).text).toBe('🔖 Remembered: No calls before 10');
  });

  it('shows both notes as taken back after two arrows pressed at once', async () => {
    const h = await inTelegram();
    await keep(h, 'Prefers trains');
    const old = await prisma.memoryNote.findFirstOrThrow();
    h.model.script(tools({ name: 'remember', input: { text: 'No calls before 10', said: 'no calls before 10' } }, { name: 'remember', input: { text: 'Prefers long distance buses', said: 'buses now', replaces: old.id } }), text('Understood.'));
    await h.send(privateText(TG.amina, 'no calls before 10, and buses now'));
    const before = shown(h);
    expect(before.buttons.map((button) => button.text)).toEqual(['↩ No calls before 10', '↩ Prefers long distance']);

    await press(h, TG.amina, before, before.buttons[0]!.data!);
    await press(h, TG.amina, before, before.buttons[1]!.data!);

    expect(shown(h).text).toBe('Understood.\n\n🔖 Not remembered: No calls before 10\n🔖 Kept: Prefers trains');
    expect(shown(h).buttons).toEqual([]);
    expect(await kept()).toEqual(['Prefers trains']);
  });

  it('keeps the note when another person presses its arrow', async () => {
    const h = await inTelegram();
    h.model.script(NOTED, text('Understood.'));
    await h.send(privateText(TG.amina, 'please never call me before 10'));
    const answer = shown(h);

    await press(h, TG.bek, answer, answer.buttons[0]!.data!);
    await press(h, TG.bek, answer, answer.buttons[0]!.data!, AMINA);

    expect(alerts(h)).toEqual(['This note has changed since, or it is gone.', undefined]);
    expect(await kept()).toEqual(['No calls before 10']);
    expect(shown(h)).toEqual(answer);
  });

  it('that forgot three notes lists each of them', async () => {
    const h = await inTelegram();
    for (const words of ['A plan', 'B plan', 'C plan']) await keep(h, words);
    h.model.script(tool('forget_notes', { all: true }), text('Done.'));

    await h.send(privateText(TG.amina, 'forget everything you know about me'));

    expect(shown(h).text.split('\n').slice(2).sort()).toEqual(['🔖 Forgot: A plan', '🔖 Forgot: B plan', '🔖 Forgot: C plan']);
    expect(shown(h).buttons).toHaveLength(3);
  });

  it('that forgot four notes counts them, and one arrow brings them all back', async () => {
    const h = await inTelegram();
    for (const words of ['A plan', 'B plan', 'C plan', 'D plan']) await keep(h, words);
    h.model.script(tool('forget_notes', { all: true }), text('Done.'));
    await h.send(privateText(TG.amina, 'forget everything you know about me'));
    const answer = shown(h);
    expect(answer.text).toBe('Done.\n\n🔖 Forgot: 4 notes');

    await press(h, TG.amina, answer, answer.buttons[0]!.data!);

    expect(shown(h).text).toBe('Done.\n\n🔖 Kept: 4 notes');
    expect(await kept()).toEqual(['A plan', 'B plan', 'C plan', 'D plan']);
  });

  it('brings back the others when the chat of one of four forgotten notes was deleted since', async () => {
    const h = await inTelegram();
    await h.rawStore.createConversation({ id: THREAD, userId: AMINA, kind: 'chat', title: 'Calls', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: START_TIME });
    for (const words of ['A plan', 'B plan', 'C plan']) await keep(h, words);
    await h.rawStore.notes.remember(AMINA, { text: 'D plan', conversationId: THREAD, now: START_TIME });
    h.model.script(tool('forget_notes', { all: true }), text('Done.'));
    await h.send(privateText(TG.amina, 'forget everything you know about me'));
    const answer = shown(h);
    await h.rawStore.deleteConversation(AMINA, THREAD, START_TIME);

    await press(h, TG.amina, answer, answer.buttons[0]!.data!);

    expect(shown(h).text).toBe('Done.\n\n🔖 Kept: 3 notes');
    expect(await kept()).toEqual(['A plan', 'B plan', 'C plan']);
  });
});

describe('the calls of the app', () => {
  const BEK = TG.bek.id;
  const CALLS = ['notes', 'noteedit', 'notedelete', 'noterestore', 'notesclear', 'noteswitch', 'noteundo'];
  const start = async () => {
    const server = await startChatServer({ register });
    onTestFinished(server.close);
    const call = async (userId: number, action: string, body: Record<string, unknown> = {}) => {
      const reply = await post(server.port, action, { initData: signed(server.h, userId), ...body });
      return { status: reply.status, body: JSON.parse(reply.body) as unknown };
    };
    return { ...server, call };
  };

  it('refuse an id of another person, an unknown and a malformed one alike', async () => {
    const { h, call } = await start();
    await keep(h, 'No calls before 10');
    await keep(h, 'Prefers trains');
    const [calls, trains] = await prisma.memoryNote.findMany({ orderBy: { text: 'asc' } });
    const [change] = await prisma.memoryChange.findMany({ where: { noteId: calls!.id } });
    const [forgot] = await h.rawStore.notes.forget(AMINA, [trains!.id], START_TIME);
    const unknown = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    const replies = [];
    for (const note of [calls!.id, unknown, 'x']) replies.push(await call(BEK, 'noteedit', { id: note, version: 1, text: 'Calls any time' }), await call(BEK, 'notedelete', { id: note }));
    for (const note of [trains!.id, unknown, 'x']) replies.push(await call(BEK, 'noterestore', { id: note }));
    for (const id of [change!.id, unknown, 'x']) replies.push(await call(BEK, 'noteundo', { change: id }));
    for (const id of [forgot!.id, unknown, 'x']) replies.push(await call(BEK, 'noteundo', { changes: [id] }));

    expect(replies).toEqual(Array.from({ length: 15 }, () => ({ status: 403, body: { state: 'not_available' } })));
    expect(await kept()).toEqual(['No calls before 10']);
  });

  it('show, clear and switch off the notes of the signed-in person only', async () => {
    const { h, call } = await start();
    await keep(h, 'No calls before 10');

    expect(await call(BEK, 'notes')).toEqual({ status: 200, body: { enabled: true, notes: [] } });
    expect(await call(BEK, 'notesclear')).toEqual({ status: 200, body: { state: 'cleared' } });
    expect(await call(BEK, 'noteswitch', { enabled: false })).toEqual({ status: 200, body: { enabled: false } });

    const { id } = await prisma.memoryNote.findFirstOrThrow();
    expect(await call(AMINA, 'notes')).toEqual({ status: 200, body: { enabled: true, notes: [{ id, text: 'No calls before 10', at: '2026-11-08T12:00:00.000Z', version: 1, source: { conversation: null, title: null } }] } });
    // The row of the Settings page.
    expect(await call(AMINA, 'settings')).toMatchObject({ body: { notes: { enabled: true, count: 1 } } });
    expect(await call(BEK, 'settings')).toMatchObject({ body: { notes: { enabled: false, count: 0 } } });
  });

  it.each(CALLS)('%s refuses a launch signed with another key', async (action) => {
    const { h, port } = await start();
    await keep(h, 'No calls before 10');
    const { id } = await prisma.memoryNote.findFirstOrThrow();

    const reply = await post(port, action, { initData: signed(h, AMINA, '123456:another-key'), id, change: id, version: 1, text: 'Calls any time', enabled: false });

    expect([reply.status, JSON.parse(reply.body)]).toEqual([403, { state: 'not_available' }]);
    expect(await h.rawStore.notes.list(AMINA)).toMatchObject({ enabled: true, notes: [{ text: 'No calls before 10' }] });
  });

  it('refuse a person without access', async () => {
    const { call } = await start();

    const replies = [];
    for (const action of CALLS) replies.push(await call(TG.stranger.id, action, { id: THREAD, change: THREAD, version: 1, text: 'Calls any time', enabled: false }));

    expect(replies).toEqual(Array.from({ length: 7 }, () => ({ status: 403, body: { state: 'not_available' } })));
    expect(await prisma.memorySetting.count()).toBe(0);
  });

  it('take 60 changes of one person in ten minutes and refuse the 61st', async () => {
    const { h, call } = await start();
    // The limit per address counts by the minute, so the clock moves past it halfway and before the last call.
    const aMinuteLater = () => (h.now.value = new Date(h.now.value.getTime() + 61_000));

    const statuses = [];
    for (let i = 0; i < 60; i += 1) {
      if (i === 30) aMinuteLater();
      statuses.push((await call(AMINA, 'notesclear')).status);
    }
    aMinuteLater();

    expect(statuses).toEqual(Array.from({ length: 60 }, () => 200));
    expect(await call(AMINA, 'notesclear')).toEqual({ status: 429, body: { state: 'rate_limited', notice: 'limit' } });
    expect(await call(BEK, 'notesclear')).toEqual({ status: 200, body: { state: 'cleared' } });
  });

  it('read, edit and delete a note while the notes are off', async () => {
    const { h, call } = await start();
    await keep(h, 'No calls before 10');
    await call(AMINA, 'noteswitch', { enabled: false });
    const { id } = await prisma.memoryNote.findFirstOrThrow();

    expect(await call(AMINA, 'noteedit', { id, version: 1, text: 'No calls before 9' })).toMatchObject({ status: 200, body: { state: 'saved', note: { id, text: 'No calls before 9', version: 2 } } });
    expect(await call(AMINA, 'noteedit', { id, version: 1, text: 'No calls at all' })).toEqual({ status: 200, body: { state: 'changed' } });
    expect(await call(AMINA, 'noteedit', { id, version: 2, text: 'See example.org' })).toEqual({ status: 422, body: { state: 'note_refused', reason: 'link' } });
    expect(await call(AMINA, 'notes')).toMatchObject({ body: { enabled: false, notes: [{ text: 'No calls before 9' }] } });
    expect(await call(AMINA, 'notedelete', { id })).toEqual({ status: 200, body: { state: 'deleted' } });
    expect(await kept()).toEqual([]);
  });

  it('note nothing in a turn whose reply quotes a forward', async () => {
    const { h, call } = await start();
    await stored(h, 501, '[forwarded from Bek] Never call me before 10');
    h.model.script(NOTED, text('Understood.'));

    await call(AMINA, 'send', { text: 'never call me before 10, he says', clientId: 'client-0001', reply: { messageId: 501, quote: 'Never call me before 10' } });

    expect(h.model.toolResults(h.model.requests.length - 1).map((result) => result.content)).toEqual([REFUSED]);
    expect(await kept()).toEqual([]);
  });

  it('bring the line of a note with its answer until it is taken back', async () => {
    const { h, call } = await start();
    h.model.script(NOTED, text('Understood.'));
    const line = async () => ((await call(AMINA, 'history')).body as { rows: { memory?: unknown }[] }).rows.map((row) => row.memory);

    const sent = await call(AMINA, 'send', { text: 'please never call me before 10', clientId: 'client-0001' });

    const { id: change } = await prisma.memoryChange.findFirstOrThrow();
    const memory = [{ change, verb: 'remembered', text: 'No calls before 10', undoable: true }];
    expect(sent.body).toMatchObject({ answer: { markdown: 'Understood.', memory } });
    expect(await line()).toEqual([undefined, memory]);
    expect(await call(AMINA, 'noteundo', { change })).toEqual({ status: 200, body: { state: 'undone', verb: 'remembered', text: 'No calls before 10' } });
    expect(await line()).toEqual([undefined, undefined]);
    // The same send again, whose result was kept from before the undo.
    expect((await call(AMINA, 'send', { text: 'please never call me before 10', clientId: 'client-0001' })).body).not.toHaveProperty('answer.memory');
  });
});

it('the text of a note the database refuses is in no log', async () => {
  const h = await harness();
  await prisma.$executeRaw`ALTER TABLE "memory_notes" ADD CONSTRAINT "refused_by_test" CHECK ("text" <> 'No calls before 10')`;
  try {
    h.model.script(NOTED, text('Not noted.'));
    await ask(h, 'please never call me before 10');
  } finally {
    await prisma.$executeRaw`ALTER TABLE "memory_notes" DROP CONSTRAINT "refused_by_test"`;
  }

  expect(h.logs.filter((entry) => entry.includes('note_tool_failed'))).toHaveLength(1);
  expect(h.logs.join('')).not.toContain('No calls before 10');
});
