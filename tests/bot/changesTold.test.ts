import Anthropic from '@anthropic-ai/sdk';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { NO_CHANGE } from '../../src/assistant';
import type { AnswerTurnResult } from '../../src/bot/answerTurn';
import { BURST_QUIET_MS } from '../../src/bot/bursts';
import { MAX_CODE_CALLS_PER_DAY } from '../../src/code/agent';
import type { CodeSource } from '../../src/github/code';
import { maxRequestCostMicroUsd } from '../../src/model/spend';
import type { SpendPool } from '../../src/store/types';
import { contextOf } from '../helpers/context';
import { ask as askWeb, post, signed, startChatServer, type Started } from '../helpers/chatWeb';
import { message, text, tool, tools, type Call, type Step } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, documentMessage, groupChat, groupText, photoMessage, privateChat, privateText } from '../helpers/telegram';

// However a turn ends, a change it made is told exactly once, and nothing asks for the same thing again.

const DE_INFOCOM = -1001000000701;
const MEMBERS = -1001000000400;
const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec', branch: 'DE', team: 'leadership' },
    { key: 'de-infocom', chatId: DE_INFOCOM, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
};

const REMINDER = { name: 'set_reminder', input: { text: 'Receipts', due: '2026-11-13T09:00:00+01:00', target: 'me' } };
const CARD = { name: 'create_issue', input: { team: 'OPS', title: 'Order badges' } };
const BATCH = { name: 'linear_batch', input: { steps: [{ action: 'create', team: 'OPS', title: 'Order badges' }, { action: 'create', team: 'Space', title: 'Order lanyards' }] } };
const call = ({ name, input }: { name: string; input: unknown }) => tool(name, input);

const ALREADY = 'Already done: your private reminder for 13 Nov 2026, 09:00 Berlin is set.';
const LEFT_OFF = 'Not done: create "Order lanyards": no team "Space"';
const REST_FAILED = '⚠️ The rest did not work, and it is my fault.';
const ASKED = 'remind me on Friday about receipts and create a task to order badges';

const source: CodeSource = {
  tree: () => Promise.resolve({ paths: ['src/scan.ts'], truncated: false }),
  read: () => Promise.resolve({ text: 'export {}', fromLine: 1, toLine: 1, totalLines: 1, truncated: false }),
  search: () => Promise.resolve({ hits: [], fallback: false }),
  recent: () => Promise.resolve([]),
};
const code = { source, repos: ['example-org/verifier-app'] };

let h: Harness;
beforeEach(async () => {
  h = await createHarness({ register: REGISTER, monthlyBudgetUsd: 1, memberMonthlyBudgetUsd: 1, code });
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
});
let server: Started | null = null;
afterEach(async () => {
  vi.useRealTimers();
  await server?.close();
  server = null;
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const reminders = async (of: Harness, userId: number = TG.amina.id) => (await of.rawStore.listActiveChatReminders({ createdBy: userId })).map((row) => row.text);
/** What Amina's private chat got as text, without the cards. */
const told = (of: Harness): string[] => {
  const cards = new Set(of.tg.cardsIn(TG.amina.id).map((card) => card.text));
  return of.tg.textsTo(TG.amina.id).filter((sent) => !cards.has(sent));
};
const spend = (of: Harness, pool: SpendPool, costMicroUsd: number) =>
  of.store.recordUsage({ at: of.now.value, pool, telegramUserId: TG.bek.id, model: 'claude-haiku-5-5', inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd });

/** Amina may summarise DE InfoCom, which holds one message. */
async function withSummary(of: Harness): Promise<void> {
  await of.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, source: 'card', now: of.now.value });
  await of.rawStore.replaceStructureRoles('DE', [{ name: 'Amina', branch: 'DE', team: 'infocom', role: 'Head of InfoCom', level: 'executive', toConfirm: false }], of.now.value, of.now.value);
  await of.rawStore.recordChatMessage({ chatId: DE_INFOCOM, conversationId: null, threadId: null, messageId: 9001, senderId: TG.bek.id, senderName: 'Bek', chatTitle: 'DE InfoCom', date: of.now.value, text: 'The hall is free.' });
}

describe('a change beside a posted card', () => {
  it.each<[string, Step[], string[]]>([
    ['the answer is empty', [call(REMINDER), call(CARD), text('')], [ALREADY]],
    ['both came in one round and the answer is empty', [tools(REMINDER, CARD), text('')], [ALREADY]],
    ['the note that named it is withheld', [call(REMINDER), call(CARD), text('Your reminder is set and the task card is below.')], [ALREADY]],
    ['a step was left off the card', [call(REMINDER), call(BATCH), text('')], [`${LEFT_OFF}\n${ALREADY}`]],
    ['only a "Not done:" line of the answer goes out', [call(REMINDER), call(CARD), text('Not done: the hall booking, no tool for it.\nYour reminder is set.')], [`Not done: the hall booking, no tool for it.\n${ALREADY}`]],
  ])('is told by code when %s', async (_, script, expected) => {
    h.model.script(...script);

    await h.send(privateText(TG.amina, ASKED));

    expect(await reminders(h)).toEqual(['Receipts']);
    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
    expect(told(h)).toEqual(expected);
  });

  it('is not told a second time when the answer that tells it goes out', async () => {
    const answer = 'Your reminder for Friday is set.\n\nWho should order the badges?';
    h.model.script(call(REMINDER), call(CARD), text(answer));

    await h.send(privateText(TG.amina, ASKED));

    expect(told(h)).toEqual([answer]);
  });

  it('is known to the next turn', async () => {
    h.model.script(call(REMINDER), call(CARD), text(''), text('Yes.'));
    await h.send(privateText(TG.amina, ASKED));
    await h.send(privateText(TG.amina, 'and the reminder?'));

    expect(contextOf(h.model.requests.at(-1)!).recent.join('\n')).toContain(ALREADY);
  });
});

describe('the steps of a turn that asks for a chat summary', () => {
  const NOT_REACHED = { state: 'failed', note: 'Rais did not get to this. The answer goes on without it.' };
  const stepsOf = async (days: object, calls: { before: Call[]; after: Call[] }, next: Step): Promise<object[]> => {
    server = await startChatServer({ register: REGISTER, pages: true });
    await withSummary(server.h);
    server.h.model.script(tools(...calls.before, { name: 'summarize_chat', input: { chat: 'DE Infocom', ...days } }, ...calls.after), next);
    const { body } = await askWeb(server.port, signed(server.h, TG.amina.id), 'summarise DE Infocom');
    return (JSON.parse(body) as { steps: object[] }).steps;
  };

  it('have it as not reached when a look-up asked for after it found something', async () => {
    const steps = await stepsOf({}, { before: [], after: [{ name: 'list_teams', input: {} }, { name: 'list_people', input: {} }] }, text('Two teams, and Bek is in both.'));

    expect(steps).toEqual([
      { id: '1', text: 'Summarize a chat', ...NOT_REACHED },
      { id: '2', text: 'Look up Linear teams', state: 'done' },
      { id: '3', text: 'Look up people in Linear', state: 'done' },
    ]);
  });

  it.each([
    ['done when it was made', {}, text('Bek found a hall.'), { state: 'done' }],
    ['done when the days asked hold no message', { from: '2026-11-05', to: '2026-11-05' }, text('never asked'), { state: 'done' }],
    ['failed when it was not', {}, new Error('boom'), { state: 'failed', note: 'This did not work. The answer goes on without it.' }],
  ])('have it, when no look-up found anything, as %s, and the task asked for after it as not reached', async (_name, days, made, summary) => {
    const steps = await stepsOf(days, { before: [{ name: 'search_chat_memory', input: { query: 'zebra' } }], after: [CARD] }, made);

    expect(steps).toEqual([
      { id: '1', text: 'Search the chat history', state: 'done' },
      { id: '2', text: 'Summarize a chat', ...summary },
      { id: '3', text: 'Prepare a Linear task', ...NOT_REACHED },
    ]);
  });
});

describe('a change before a reply that ends the turn from inside a tool', () => {
  it('is told ahead of a chat summary, which keeps its header, and is known to the next turn', async () => {
    await withSummary(h);
    h.model.script(call(REMINDER), tool('summarize_chat', { chat: 'DE Infocom' }), text('Bek found a hall.'), text('Yes.'));

    await h.send(privateText(TG.amina, 'remind me on Friday about receipts and summarise DE Infocom'));

    expect(told(h)).toEqual([ALREADY, 'Summary of DE InfoCom:\n\nBek found a hall.']);
    await h.send(privateText(TG.amina, 'and the reminder?'));
    expect(contextOf(h.model.requests.at(-1)!).recent.join('\n')).toContain(ALREADY);
  });

  it('is told ahead of a line about a summary that was not made', async () => {
    await withSummary(h);
    h.model.script(call(REMINDER), tool('summarize_chat', { chat: 'DE Infocom' }), new Error('boom'));

    await h.send(privateText(TG.amina, 'remind me on Friday about receipts and summarise DE Infocom'));

    expect(told(h)).toEqual([ALREADY, '⚠️ The rest did not work, and it is my fault.']);
  });

  it('is told ahead of a code answer', async () => {
    h.model.script(call(REMINDER), tool('ask_code', { question: 'How does the scan work?' }), text('It reads the QR code.'));

    await h.send(privateText(TG.amina, 'remind me on Friday about receipts, and how does the scan work?'));

    expect(told(h)).toEqual([ALREADY, 'It reads the QR code.']);
  });

  it('is told in front of the fixed line of a refused tool', async () => {
    h.model.script(call(REMINDER), tool('linear_invite', { person: 'new@example.test', team: 'OPS' }));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} remind me on Friday about receipts and invite new@example.test`));

    expect(h.tg.textsTo(GROUP_ID)).toEqual([`${ALREADY}\nInvites work in a private chat with me.`]);
  });

  it('is told on top of a chat summary in the web chat, and as a row of its own in the history', async () => {
    server = await startChatServer({ register: REGISTER, pages: true });
    await withSummary(server.h);
    server.h.model.script(call(REMINDER), tool('summarize_chat', { chat: 'DE Infocom' }), text('Bek found a hall.'));

    const { body } = await askWeb(server.port, signed(server.h, TG.amina.id), 'remind me on Friday about receipts and summarise DE Infocom');

    const sent = JSON.parse(body) as { told: { markdown: string }; answer: { markdown: string } };
    expect([sent.told.markdown, sent.answer.markdown]).toEqual([ALREADY, 'Summary of DE InfoCom:\n\nBek found a hall.']);
    const history = JSON.parse((await post(server.port, 'history', { initData: signed(server.h, TG.amina.id) })).body) as { rows: { role: string; markdown: string; firstPart?: string }[] };
    expect(history.rows.filter((row) => row.role === 'rais').map((row) => row.firstPart ?? row.markdown)).toEqual([ALREADY, 'Summary of DE InfoCom:\n\nBek found a hall.']);
  });

  it('is marked as not saved on top of the answer when its row cannot be written', async () => {
    server = await startChatServer({ register: REGISTER, pages: true });
    await withSummary(server.h);
    const record = server.h.rawStore.recordChatMessage.bind(server.h.rawStore);
    server.h.rawStore.recordChatMessage = (row, shownText) => (row.answer === undefined ? record(row, shownText) : Promise.reject(new Error('database down')));
    server.h.model.script(call(REMINDER), tool('summarize_chat', { chat: 'DE Infocom' }), text('Bek found a hall.'));

    const { body } = await askWeb(server.port, signed(server.h, TG.amina.id), 'remind me on Friday about receipts and summarise DE Infocom');

    const { told: row } = JSON.parse(body) as { told: Extract<AnswerTurnResult, { kind: 'answered' }>['told'] };
    expect([row?.markdown, row?.unsaved]).toEqual([ALREADY, true]);
  });
});

describe('a change made in a separate chat', () => {
  const WORDS = 'remind me on Friday about receipts and summarise DE Infocom';
  /** The rows of one chat of Amina's as the Mini App shows them; the main chat without a name. */
  async function rowsIn({ h: of, port }: Started, conversation?: string): Promise<string[]> {
    const { body } = await post(port, 'history', { initData: signed(of, TG.amina.id), ...(conversation === undefined ? {} : { conversation }) });
    return (JSON.parse(body) as { rows: { markdown: string; firstPart?: string }[] }).rows.map((row) => row.firstPart ?? row.markdown);
  }
  const startsChat = ({ h: of, port }: Started, body: object = {}) => post(port, 'send', { initData: signed(of, TG.amina.id), text: WORDS, clientId: 'client-0001', new: 'chat', ...body });

  it('is told in that chat only', async () => {
    server = await startChatServer({ register: REGISTER, pages: true });
    await withSummary(server.h);
    server.h.model.script(call(REMINDER), tool('summarize_chat', { chat: 'DE Infocom' }), text('Bek found a hall.'));

    const sent = JSON.parse((await startsChat(server)).body) as { conversation: { id: string } };

    expect(await reminders(server.h)).toEqual(['Receipts']);
    expect(await rowsIn(server, sent.conversation.id)).toEqual([WORDS, ALREADY, 'Summary of DE InfoCom:\n\nBek found a hall.']);
    expect(await rowsIn(server)).toEqual([]);
    expect(told(server.h)).toEqual([]);
  });

  it.each([1, 2])('stays told under the question that started the chat when the store fails %i times once the answer is there', async (times) => {
    server = await startChatServer({ register: REGISTER, pages: true });
    await withSummary(server.h);
    const h = server.h;
    h.model.script(call(REMINDER), tool('summarize_chat', { chat: 'DE Infocom' }), () => {
      // The next read of the conversation decides whether the answer may be kept, the one after it whether the change can be told.
      h.failStore('getConversation', times);
      return text('Bek found a hall.');
    });

    expect((await startsChat(server)).status).toBe(200);
    expect((await startsChat(server)).status).toBe(200);

    expect(await reminders(h)).toEqual(['Receipts']);
    const chats = await server.h.rawStore.listConversations(TG.amina.id, 10);
    expect(chats).toHaveLength(1);
    expect(await rowsIn(server, chats[0]!.id)).toEqual([WORDS, `${ALREADY}\n${REST_FAILED}`]);
  });

  it('comes with the places of the picks left out when the turn then fails', async () => {
    server = await startChatServer({ register: REGISTER });
    const h = server.h;
    h.model.script(call(REMINDER), () => {
      h.failStore('getConversation');
      return text('Your reminder is set.');
    });

    const res = await startsChat(server, { mentions: [{ kind: 'page', id: 'no-such-page' }] });

    expect(JSON.parse(res.body)).toMatchObject({ answer: { markdown: `${ALREADY}\n${REST_FAILED}` }, dropped: [0] });
  });
});

describe('a change of a turn that then fails', () => {
  it('is told when a store read throws on the way', async () => {
    h.model.script(() => {
      h.failStore('costSince');
      return call(REMINDER);
    });

    await h.send(privateText(TG.amina, ASKED));

    expect(await reminders(h)).toEqual(['Receipts']);
    expect(told(h)).toEqual([`${ALREADY}\n${REST_FAILED}`]);
  });

  it('is told without asking again when the model cannot be reached (busy)', async () => {
    h.model.script(call(REMINDER), new Anthropic.APIConnectionError({ message: 'down' }));

    await h.send(privateText(TG.amina, ASKED));

    expect(told(h)).toEqual([`${ALREADY}\n${REST_FAILED}`]);
  });

  it('is told without asking again when another call holds the rest of the budget (budgetHeld)', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let other: Promise<void> = Promise.resolve();
    h.model.script(
      async () => {
        other = h.send(privateText(TG.bek, 'hello'));
        await vi.waitFor(() => expect(h.model.requests).toHaveLength(2));
        await spend(h, 'exec', 1_000_000 - Math.floor(maxRequestCostMicroUsd(h.model.requests[0]!) * 1.5));
        return call(REMINDER);
      },
      async () => {
        await gate;
        return text('Hello.');
      },
    );

    const asked = h.send(privateText(TG.amina, ASKED));
    await vi.waitFor(() => expect(told(h)).toHaveLength(1));
    release();
    await Promise.all([asked, other]);

    expect(h.logs.join('')).not.toContain('"budget_reached"');
    expect(told(h)).toEqual([`${ALREADY}\n${REST_FAILED}`]);
  });

  it('is told without asking again when the member budget is used up (memberBudgetReached)', async () => {
    h.model.script(async () => {
      await spend(h, 'member', 1_000_000);
      return call(REMINDER);
    });

    await h.send(privateText(TG.member, 'remind me on Friday about receipts'));

    expect(await reminders(h, TG.member.id)).toEqual(['Receipts']);
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.member.id)).toEqual([`${ALREADY}\n${REST_FAILED}`]);
  });

  it('is told without asking again when the turn runs out of steps (tooManySteps)', async () => {
    const paused = message([], 'pause_turn');
    h.model.script(call(REMINDER), ...Array.from({ length: 20 }, () => paused));

    await h.send(privateText(TG.amina, ASKED));

    expect(h.logs.join('')).toContain('tool_rounds_capped');
    expect(told(h)).toEqual([`${ALREADY}\n${REST_FAILED}`]);
  });
});

it('keeps the line on a step left off a posted card when the next call fails and nothing was changed', async () => {
  h.model.script(call(BATCH), new Error('boom'));

  await h.send(privateText(TG.amina, 'create tasks for badges and lanyards'));

  expect(told(h)).toEqual([`${LEFT_OFF}\n${REST_FAILED}`]);
});

describe('a failure after a posted card when nothing was changed', () => {
  it.each<[string, () => void]>([
    ['the model call fails', () => h.model.script(call(CARD), new Error('boom'))],
    [
      'a store read throws',
      () =>
        h.model.script(() => {
          h.failStore('costSince');
          return call(CARD);
        }),
    ],
  ])('does not ask for all of it again when %s', async (_, script) => {
    script();

    await h.send(privateText(TG.amina, 'create a task to order badges'));

    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
    expect(told(h)).toEqual([REST_FAILED]);
  });
});

it('tells a change of a follow-up that the model answers with nothing to add', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  h.model.script(
    async () => {
      await gate;
      return text('The ladder is in the cellar.');
    },
    call(REMINDER),
    text(NO_CHANGE),
  );
  await h.deliver(privateText(TG.amina, 'Where is the ladder?'));
  await vi.advanceTimersByTimeAsync(BURST_QUIET_MS);
  await vi.waitFor(() => expect(h.model.requests).toHaveLength(1));
  await h.deliver(privateText(TG.amina, 'ok, got it'));
  await vi.advanceTimersByTimeAsync(BURST_QUIET_MS);
  release();
  await h.app.idle();

  expect(h.model.requests).toHaveLength(3);
  expect(told(h)).toEqual(['The ladder is in the cellar.', ALREADY]);
});

// Every ending of a turn, after a change, after nothing but a posted card, and with nothing left behind.
type Left = 'change' | 'card' | 'nothing';
const before = (left: Left): Step[] => (left === 'change' ? [call(REMINDER)] : left === 'card' ? [call(BATCH)] : []);
const SUMMARY = 'Summary of DE InfoCom:\n\nBek found a hall.';
const FAILED = '⚠️ That did not work, and it is my fault. Try again in a bit.';
const INVITES = 'Invites work in a private chat with me.';
const rejected = () => new Anthropic.BadRequestError(400, { type: 'error' }, 'bad request', new Headers());
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const REMINDER_ASKED = 'remind me on Friday about receipts';

/** Asks in Amina's private chat for what the script does, and gives what she got as text. */
async function inPrivate(...script: Step[]): Promise<string[]> {
  h.model.script(...script);
  await h.send(privateText(TG.amina, ASKED));
  return told(h);
}

/** Runs a turn whose model calls end as named, and gives the texts it brought the chat, cards apart. */
const ENDINGS: Record<string, (left: Left) => Promise<string[]>> = {
  failed: (left) => inPrivate(...before(left), new Error('boom')),
  busy: (left) => inPrivate(...before(left), new Anthropic.APIConnectionError({ message: 'down' })),
  'too many steps': (left) => inPrivate(...before(left), ...Array.from({ length: 20 }, () => message([], 'pause_turn'))),
  'cut off': (left) => inPrivate(...before(left), { ...text('Your rem'), stop_reason: 'max_tokens' }),
  'empty answer': (left) => inPrivate(...before(left), text('')),
  'summary made': async (left) => {
    await withSummary(h);
    return inPrivate(...before(left), tool('summarize_chat', { chat: 'DE Infocom' }), text('Bek found a hall.'));
  },
  'summary failed': async (left) => {
    await withSummary(h);
    return inPrivate(...before(left), tool('summarize_chat', { chat: 'DE Infocom' }), new Error('boom'));
  },
  'code limit': async (left) => {
    for (let index = 0; index < MAX_CODE_CALLS_PER_DAY; index += 1) {
      h.model.script(tool('ask_code', { question: `Question ${index}?` }), text(`Answer ${index}.`));
      await h.send(privateText(TG.amina, `question ${index}?`));
    }
    const earlier = told(h).length;
    return (await inPrivate(...before(left), tool('ask_code', { question: 'One more?' }))).slice(earlier);
  },
  'code busy': async (left) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    // Amina's own code question in the group holds her one slot while her private chat asks another.
    h.model.script(tool('ask_code', { question: 'First?' }), async () => {
      await gate;
      return text('First answer.');
    });
    await h.deliver(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} first?`));
    h.app.flushBursts();
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(2));
    h.model.script(...before(left), tool('ask_code', { question: 'Second?' }));
    await h.deliver(privateText(TG.amina, ASKED));
    h.app.flushBursts();
    await vi.waitFor(() => expect(told(h).at(-1)).toMatch(/code question/));
    release();
    await h.app.idle();
    return told(h);
  },
  thrown: async (left) => {
    const throwing = (): void => h.failStore('costSince');
    if (left === 'nothing') {
      throwing();
      return inPrivate();
    }
    const [step] = before(left) as [Anthropic.Message];
    return inPrivate(() => {
      throwing();
      return step;
    });
  },
  'refused tool': async (left) => {
    h.model.script(...before(left), tool('linear_invite', { person: 'new@example.test', team: 'OPS' }));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ${REMINDER_ASKED} and invite new@example.test`));
    const cards = new Set(h.tg.cardsIn(GROUP_ID).map((card) => card.text));
    return h.tg.textsTo(GROUP_ID).filter((sent) => !cards.has(sent));
  },
  // A file turn may set no reminder: the change there is a message forgotten from a reply to the person's own document.
  'file rejected': async (left) => {
    if (left !== 'change') {
      h.tg.addFile('f1', JPEG);
      h.model.script(...before(left), rejected());
      await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'f1', size: JPEG.length, width: 100 }], 'make these tasks'));
      return told(h);
    }
    h.tg.addFile('d1', 'Hello');
    const first = documentMessage(TG.amina, groupChat(GROUP_ID), { id: 'd1', name: 'a.txt', mime: 'text/plain', size: 5 }, `${BOT_MENTION} read`);
    h.model.script(text('Read.'));
    await h.send(first);
    h.model.script(tool('forget_message', {}), rejected());
    await h.send(
      groupText(TG.amina, GROUP_ID, `${BOT_MENTION} forget this`, {
        reply_to_message: { message_id: first.message!.message_id, date: 0, chat: groupChat(GROUP_ID), from: TG.amina, document: { file_id: 'd1', file_unique_id: 'd1', file_name: 'a.txt', mime_type: 'text/plain', file_size: 5 } },
      }),
    );
    return h.tg.textsTo(GROUP_ID).slice(1);
  },
};

const BUSY = '🫖 Too many questions at once. Try again in a minute.';
const CODE_BUSY = 'Another code question is still being answered.';
const CODE_LIMIT = 'The code questions of today are used up.';
const after = (line: string): [string[], string[]] => [[`${ALREADY}\n${line}`], [`${LEFT_OFF}\n${line}`]];
const beside = (line: string): [string[], string[]] => [[ALREADY, line], [LEFT_OFF, line]];

describe('every ending of a turn', () => {
  it.each<[string, [string[], string[]], string[]]>([
    ['failed', after(REST_FAILED), [FAILED]],
    ['busy', after(REST_FAILED), [BUSY]],
    ['too many steps', after(REST_FAILED), ['I went around in circles on that one. Try asking it more simply.']],
    ['cut off', after('✂️ I ran out of room for the rest.'), ['✂️ I ran out of room. Ask a narrower question.']],
    ['file rejected', [['Already done: the message was deleted from my memory.\n⚠️ I could not read that file.'], [`${LEFT_OFF}\n⚠️ I could not read that file.`]], ['⚠️ I could not read that file. Try another one.']],
    ['empty answer', [[ALREADY], [LEFT_OFF]], ['I have nothing useful to say to that. Try asking differently.']],
    ['refused tool', after(INVITES), [INVITES]],
    ['summary made', beside(SUMMARY), [SUMMARY]],
    ['summary failed', beside(REST_FAILED), [FAILED]],
    ['code busy', beside(CODE_BUSY), [`${CODE_BUSY} Try again in a minute.`]],
    ['code limit', beside(CODE_LIMIT), [`${CODE_LIMIT} Try again tomorrow.`]],
    // With nothing left behind, a throw brings no text, as before: the chat only logs it.
    ['thrown', after(REST_FAILED), []],
  ])('%s: tells what was left behind and never asks for it again', async (ending, [changed, carded], plain) => {
    const got: Record<Left, string[]> = { change: [], card: [], nothing: [] };
    for (const left of ['change', 'card', 'nothing'] as const) {
      h = await createHarness({ register: REGISTER, monthlyBudgetUsd: 1, memberMonthlyBudgetUsd: 1, code });
      got[left] = await ENDINGS[ending]!(left);
    }

    expect(got).toEqual({ change: changed, card: carded, nothing: plain });
  });

  it('logs the class of an error thrown after a change, never its message', async () => {
    await ENDINGS.thrown!('change');

    const lines = h.logs.join('').split('\n').filter((entry) => entry.includes('turn_failed_after_change'));
    expect(lines.map((entry) => (JSON.parse(entry) as { err: unknown }).err)).toEqual([{ name: 'Error' }]);
    expect(lines.join('')).not.toContain('store unavailable');
  });
});
