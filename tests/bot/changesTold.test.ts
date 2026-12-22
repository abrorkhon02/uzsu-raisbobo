import Anthropic from '@anthropic-ai/sdk';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { NO_CHANGE } from '../../src/assistant';
import { BURST_QUIET_MS } from '../../src/bot/bursts';
import type { CodeSource } from '../../src/github/code';
import { maxRequestCostMicroUsd } from '../../src/model/spend';
import type { SpendPool } from '../../src/store/types';
import { ask as askWeb, post, signed, startChatServer, type Started } from '../helpers/chatWeb';
import { message, text, tool, tools, type Step } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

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
const BATCH = { name: 'linear_batch', input: { steps: [{ action: 'create', team: 'OPS', title: 'Order badges' }, { action: 'create', team: 'OPS', title: 'Order lanyards', assignee: 'Zorro Nobody' }] } };
const call = ({ name, input }: { name: string; input: unknown }) => tool(name, input);

const ALREADY = 'Already done: your private reminder for 13 Nov 2026, 09:00 Berlin is set.';
const LEFT_OFF = 'Not done: step 2 (create "Order lanyards"): no person "Zorro Nobody"';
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

    expect(JSON.stringify(h.model.requests.at(-1)!.messages[0])).toContain(ALREADY);
  });
});

describe('a change before a reply that ends the turn from inside a tool', () => {
  it('is told ahead of a chat summary, which keeps its header, and is known to the next turn', async () => {
    await withSummary(h);
    h.model.script(call(REMINDER), tool('summarize_chat', { chat: 'DE Infocom' }), text('Bek found a hall.'), text('Yes.'));

    await h.send(privateText(TG.amina, 'remind me on Friday about receipts and summarise DE Infocom'));

    expect(told(h)).toEqual([ALREADY, 'Summary of DE InfoCom:\n\nBek found a hall.']);
    await h.send(privateText(TG.amina, 'and the reminder?'));
    expect(JSON.stringify(h.model.requests.at(-1)!.messages[0])).toContain(ALREADY);
  });

  it('is told ahead of a line about a summary that was not made', async () => {
    await withSummary(h);
    h.model.script(call(REMINDER), tool('summarize_chat', { chat: 'DE Infocom' }), new Error('boom'));

    await h.send(privateText(TG.amina, 'remind me on Friday about receipts and summarise DE Infocom'));

    expect(told(h)[0]).toBe(ALREADY);
    expect(told(h)).toHaveLength(2);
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

    expect((JSON.parse(body) as { answer: { markdown: string } }).answer.markdown).toBe(`${ALREADY}\n\nSummary of DE InfoCom:\n\nBek found a hall.`);
    const history = JSON.parse((await post(server.port, 'history', { initData: signed(server.h, TG.amina.id) })).body) as { rows: { role: string; markdown: string; firstPart?: string }[] };
    expect(history.rows.filter((row) => row.role === 'rais').map((row) => row.firstPart ?? row.markdown)).toEqual([ALREADY, 'Summary of DE InfoCom:\n\nBek found a hall.']);
  });
});

describe('a change made in a separate chat', () => {
  const WORDS = 'remind me on Friday about receipts and summarise DE Infocom';
  /** The rows of one chat of Amina's as the Mini App shows them; the main chat without a name. */
  async function rowsIn({ h: of, port }: Started, conversation?: string): Promise<string[]> {
    const { body } = await post(port, 'history', { initData: signed(of, TG.amina.id), ...(conversation === undefined ? {} : { conversation }) });
    return (JSON.parse(body) as { rows: { markdown: string; firstPart?: string }[] }).rows.map((row) => row.firstPart ?? row.markdown);
  }
  const startsChat = ({ h: of, port }: Started) => post(port, 'send', { initData: signed(of, TG.amina.id), text: WORDS, clientId: 'client-0001', new: 'chat' });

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

  it('stays told under the question that started the chat when the answer after it cannot be stored', async () => {
    server = await startChatServer({ register: REGISTER, pages: true });
    await withSummary(server.h);
    server.h.model.script(call(REMINDER), tool('summarize_chat', { chat: 'DE Infocom' }), text('Bek found a hall.'));
    // The ids of the turn, in order: the question, the line that tells the change, the answer.
    server.h.onStore('allocateChatMessageId', (n) => {
      if (n === 3) throw new Error('store unavailable');
    });

    expect((await startsChat(server)).status).toBe(500);

    const chats = await server.h.rawStore.listConversations(TG.amina.id, 10);
    expect(chats).toHaveLength(1);
    expect(await rowsIn(server, chats[0]!.id)).toEqual([WORDS, ALREADY]);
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
