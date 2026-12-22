import Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { lines } from '../../src/copy';
import { berlinMonthStart } from '../../src/clock';
import { createHarness, GROUP_ID, HOUR, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { message, text, tool } from '../helpers/fakeModel';
import { MemoryStore } from '../helpers/memoryStore';
import { privateText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const usage = (at: Date, costMicroUsd: number, pool: 'exec' | 'member' = 'exec') => ({
  at,
  pool,
  telegramUserId: TG.bek.id,
  model: 'claude-haiku-5-5',
  inputTokens: 0,
  outputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  costMicroUsd,
});

describe('monthly budget', () => {
  it('once the stored cost of the month reaches the budget, there is no model call and the fixed line', async () => {
    h = await createHarness({ monthlyBudgetUsd: 1 });
    await h.store.recordUsage(usage(new Date('2026-11-02T10:00:00Z'), 600_000));
    await h.store.recordUsage(usage(new Date('2026-11-05T10:00:00Z'), 400_000));

    await h.send(privateText(TG.amina, 'one more question'));

    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([lines.budgetReached[0]]);
    expect(h.tg.callsOf('sendChatAction')).toHaveLength(0);
  });

  it('counts only the current Berlin calendar month', async () => {
    h = await createHarness({ monthlyBudgetUsd: 1 });
    // 31 October 23:30 UTC is already 1 November 00:30 in Berlin.
    await h.store.recordUsage(usage(new Date('2026-10-31T22:59:59Z'), 2_000_000));
    // 0.90 USD inside the month leaves room for the most one Haiku call can cost.
    await h.store.recordUsage(usage(new Date('2026-10-31T23:30:00Z'), 900_000));
    expect(berlinMonthStart(h.now.value).toISOString()).toBe('2026-10-31T23:00:00.000Z');
    h.model.script(text('Still within budget.'));

    await h.send(privateText(TG.amina, 'question'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Still within budget.']);
  });

  it('stops a tool loop that crosses the budget before the next model call', async () => {
    h = await createHarness({ monthlyBudgetUsd: 1 });
    // 10 million input tokens on Haiku: 1 USD.
    h.model.script(message(tool('list_teams', {}).content, 'tool_use', { input_tokens: 10_000_000 }), text('never sent'));

    await h.send(privateText(TG.amina, 'teams?'));

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([lines.budgetReached[0]]);
  });
});

describe('usage records', () => {
  it('stores the four token counts, the model and the computed cost of every response', async () => {
    h.model.script(
      message(tool('list_teams', {}).content, 'tool_use', {
        input_tokens: 1200,
        output_tokens: 300,
        cache_creation_input_tokens: 2000,
        cache_read_input_tokens: 0,
      }),
      text('Two teams.', { input_tokens: 150, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 2000 }),
    );

    await h.send(privateText(TG.amina, 'teams?'));

    // Haiku 5.5: 0.10 USD in, 0.50 out per million; 1h cache write without a TTL breakdown 0.20, read 0.01.
    // First: 1200*0.10 + 300*0.50 + 2000*0.20 = 120 + 150 + 400 = 670 micro-USD.
    // Second: 150*0.10 + 40*0.50 + 2000*0.01 = 15 + 20 + 20 = 55 micro-USD.
    expect(await h.store.costSince(new Date(0), 'exec')).toBe(725);
    if (h.store instanceof MemoryStore) {
      expect(h.store.usage.map(({ at: _at, ...rest }) => rest)).toEqual([
        { pool: 'exec', telegramUserId: TG.amina.id, model: 'claude-haiku-5-5', inputTokens: 1200, outputTokens: 300, cacheWriteTokens: 2000, cacheReadTokens: 0, costMicroUsd: 670 },
        { pool: 'exec', telegramUserId: TG.amina.id, model: 'claude-haiku-5-5', inputTokens: 150, outputTokens: 40, cacheWriteTokens: 0, cacheReadTokens: 2000, costMicroUsd: 55 },
      ]);
    }
  });

  it('prices a mixed cache write split and stores only the four token counts', async () => {
    h.model.script(
      text('Split.', {
        input_tokens: 1000,
        output_tokens: 100,
        cache_creation_input_tokens: 2000,
        cache_read_input_tokens: 1000,
        cache_creation: { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 1600 },
      }),
    );

    await h.send(privateText(TG.amina, 'split?'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Split.']);
    // Haiku 5.5: 1000*0.10 + 100*0.50 + 400*0.125 + 1600*0.20 + 1000*0.01 = 100 + 50 + 50 + 320 + 10 = 530 micro-USD.
    expect(await h.store.costSince(new Date(0), 'exec')).toBe(530);
    if (h.store instanceof MemoryStore) {
      expect(h.store.usage.map(({ at: _at, ...rest }) => rest)).toEqual([
        {
          pool: 'exec',
          telegramUserId: TG.amina.id,
          model: 'claude-haiku-5-5',
          inputTokens: 1000,
          outputTokens: 100,
          cacheWriteTokens: 2000,
          cacheReadTokens: 1000,
          costMicroUsd: 530,
        },
      ]);
    }
  });
});

describe('usage that could not be stored', () => {
  const tokens = (input: number) => ({ input_tokens: input, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });

  it('stops the answer, refuses model calls until a write succeeds, then stores the held usage first', async () => {
    h.failStore('recordUsage', 2);
    h.model.script(text('never sent', tokens(1000)), text('third answer', tokens(2000)));

    await h.send(privateText(TG.amina, 'first'));
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([lines.failed[0]]);

    // The held record still cannot be written: no model call.
    await h.send(privateText(TG.amina, 'second'));
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([lines.failed[0], lines.failed[0]]);

    await h.send(privateText(TG.bek, 'third'));
    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(TG.bek.id)).toEqual(['third answer']);
    // 1000*0.10 + 2000*0.10 micro-USD: both calls are stored.
    expect(await h.store.costSince(new Date(0), 'exec')).toBe(300);
    if (h.store instanceof MemoryStore) expect(h.store.usage.map((u) => u.telegramUserId)).toEqual([TG.amina.id, TG.bek.id]);
  });

  it('writes each usage row of overlapping answers exactly once, and keeps a failed one until it is written', async () => {
    let arrived = 0;
    let releaseBoth: () => void = () => undefined;
    const both = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });
    let firstArrived: () => void = () => undefined;
    const first = new Promise<void>((resolve) => {
      firstArrived = resolve;
    });
    const held = (answer: string, input: number) => async () => {
      arrived += 1;
      if (arrived === 1) firstArrived();
      if (arrived === 2) releaseBoth();
      await both;
      return text(answer, tokens(input));
    };
    h.model.script(held('for amina', 1000), held('for bek', 2000), text('never sent', tokens(3000)), text('fourth', tokens(4000)));
    h.onStore('recordUsage', async (call) => {
      // The first insert is slow, so the second answer reaches its flush meanwhile.
      if (call === 1) await new Promise((resolve) => setTimeout(resolve, 20));
      if (call === 3) throw new Error('store unavailable');
    });

    await h.deliver(privateText(TG.amina, 'a'));
    // The scripted answers go out in the order the calls arrive, so the second chat starts once the first call is held.
    await first;
    await h.deliver(privateText(TG.bek, 'b'));
    await h.app.idle();
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['for amina']);
    expect(h.tg.textsTo(TG.bek.id)).toEqual(['for bek']);
    expect(await h.store.costSince(new Date(0), 'exec')).toBe(300);

    // The third insert fails: the answer stops and the row is held.
    await h.send(privateText(TG.amina, 'c'));
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['for amina', lines.failed[0]]);
    expect(await h.store.costSince(new Date(0), 'exec')).toBe(300);

    // The held row is written first, then the new call's row.
    await h.send(privateText(TG.bek, 'd'));
    expect(h.tg.textsTo(TG.bek.id)).toEqual(['for bek', 'fourth']);
    // 100 + 200 + 300 + 400 micro-USD, each once.
    expect(await h.store.costSince(new Date(0), 'exec')).toBe(1000);
    if (h.store instanceof MemoryStore) expect(h.store.usage.map((u) => u.costMicroUsd).sort((x, y) => x - y)).toEqual([100, 200, 300, 400]);
  });

  it('stops a tool loop after the call whose usage could not be stored', async () => {
    h.failStore('recordUsage');
    h.model.script(tool('list_teams', {}), text('never sent'));

    await h.send(privateText(TG.amina, 'teams?'));

    expect(h.model.requests).toHaveLength(1);
    expect(h.linear.reads).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([lines.failed[0]]);
  });
});

describe('rate limit', () => {
  it('the 31st request in an hour gets the fixed line without a model call', async () => {
    h.model.repeat(text('ok'));
    for (let i = 0; i < 30; i += 1) await h.send(privateText(TG.amina, `question ${i}`));
    expect(h.model.requests).toHaveLength(30);

    await h.send(privateText(TG.amina, 'question 31'));

    expect(h.model.requests).toHaveLength(30);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe(lines.rateLimited[0]);

    await h.send(privateText(TG.bek, 'my first'));
    expect(h.model.requests).toHaveLength(31);
  });

  it('counts a question once, however many model calls its tools need', async () => {
    for (let i = 0; i < 30; i += 1) {
      h.model.script(tool('list_teams', {}), tool('list_teams', {}), text(`answer ${i}`));
      await h.send(privateText(TG.amina, `teams? ${i}`));
      expect(h.tg.lastTextTo(TG.amina.id)).toBe(`answer ${i}`);
    }
    expect(h.model.requests).toHaveLength(90);

    await h.send(privateText(TG.amina, 'question 31'));

    expect(h.model.requests).toHaveLength(90);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('⏳ 30 questions this hour. Rais needs his tea, back soon.');
  });

  it('gives the 30th question its look into the chat history', async () => {
    h.model.repeat(text('ok'));
    for (let i = 0; i < 29; i += 1) await h.send(privateText(TG.amina, `question ${i}`));
    h.model.script(tool('ask_chat_history', { question: 'what did I ask first?', range: 'recent' }), text('Question 0.'), text('You asked question 0.'));

    await h.send(privateText(TG.amina, 'what did I ask first?'));

    expect(h.model.toolResults(h.model.requests.length - 1)[0]!.content).toContain('"answer":"Question 0."');
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('You asked question 0.');
  });

  it('gives the 30th question its summary of another chat', async () => {
    const DE_INFOCOM = -1001000000701;
    const h = await createHarness({
      register: {
        on: true,
        groups: [
          { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
          { key: 'de-infocom', chatId: DE_INFOCOM, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' },
        ],
        exec: [TG.amina.id],
        brief: [],
        mail: new Map(),
        owner: TG.amina.id,
        members: { dailyRequests: 200, maxAnswerTokens: 400 },
      },
    });
    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'member');
    await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, source: 'card', now: h.now.value });
    await h.rawStore.replaceStructureRoles('DE', [{ name: 'Amina', branch: 'DE', team: 'infocom', role: 'Head of team', level: 'executive', toConfirm: false }], h.now.value, h.now.value);
    await h.rawStore.recordChatMessage({ chatId: DE_INFOCOM, conversationId: null, threadId: null, messageId: 9001, senderId: TG.bek.id, senderName: 'Bek', chatTitle: 'DE InfoCom', date: h.now.value, text: 'I will paint on Friday.' });
    h.model.repeat(text('ok'));
    for (let i = 0; i < 29; i += 1) await h.send(privateText(TG.amina, `question ${i}`));
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text('Bek paints.'));

    await h.send(privateText(TG.amina, 'what happened in DE InfoCom?'));

    expect(h.tg.lastTextTo(TG.amina.id)).toContain('Bek paints.');
  });

  it('frees up as the hour rolls on', async () => {
    h.model.repeat(text('ok'));
    for (let i = 0; i < 30; i += 1) await h.send(privateText(TG.amina, `question ${i}`));

    h.now.value = new Date(h.now.value.getTime() + HOUR);
    await h.send(privateText(TG.amina, 'later'));

    expect(h.model.requests).toHaveLength(31);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('ok');
  });
});

describe('model choice', () => {
  it('uses the default model with low effort for ordinary messages up to 800 characters', async () => {
    h.model.repeat(text('ok'));

    await h.send(privateText(TG.amina, 'short question'));
    await h.send(privateText(TG.amina, 'q'.repeat(800)));

    for (const request of h.model.requests) {
      expect(request.model).toBe('claude-haiku-5-5');
      expect(request.output_config).toEqual({ effort: 'low' });
    }
  });

  it('uses the strong model with medium effort for a message of 801 characters', async () => {
    h.model.script(text('ok'));

    await h.send(privateText(TG.amina, 'q'.repeat(801)));

    expect(h.model.requests[0]!.model).toBe('claude-sonnet-5-6');
    expect(h.model.requests[0]!.output_config).toEqual({ effort: 'medium' });
  });

  it('uses the strong model for /deep, without the command in the question', async () => {
    h.model.script(text('ok'));

    await h.send(privateText(TG.amina, '/deep how should we plan next semester?'));

    const request = h.model.requests[0]!;
    expect(request.model).toBe('claude-sonnet-5-6');
    expect(request.output_config).toEqual({ effort: 'medium' });
    expect((request.messages[0]!.content as { text: string }[]).at(-1)!.text).toBe('how should we plan next semester?');
  });

  it('prices a Sonnet response at Sonnet rates', async () => {
    h.model.script(text('ok', { input_tokens: 1000, output_tokens: 100 }));

    await h.send(privateText(TG.amina, '/deep think'));

    // 1000*2.00 + 100*10.00 = 3000 micro-USD.
    expect(await h.store.costSince(new Date(0), 'exec')).toBe(3000);
  });
});

describe('limits and stop reasons', () => {
  it('refuses a message over 4000 characters with a fixed line and no model call', async () => {
    await h.send(privateText(TG.amina, 'z'.repeat(4001)));

    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([lines.tooLong[0]]);
  });

  it('stops a model that keeps calling tools after 6 rounds and the last call, with the fixed line', async () => {
    h.model.repeat(tool('list_teams', {}));

    await h.send(privateText(TG.amina, 'loop forever'));

    expect(h.model.requests).toHaveLength(8);
    expect(h.linear.reads.filter((r) => r === 'listTeams')).toHaveLength(6);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([lines.tooManySteps[0]]);
  });

  it('answers a refusal with a fixed line', async () => {
    h.model.script(message([], 'refusal'));

    await h.send(privateText(TG.amina, 'something'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([lines.refusal[0]]);
  });

  it('does not run tools from a response cut off at max_tokens', async () => {
    h.model.script(message(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-3' }).content, 'max_tokens'));

    await h.send(privateText(TG.amina, 'move it'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([lines.cutOff[0]]);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('sends a thinking block back unchanged with the tool result', async () => {
    const thinking: Anthropic.ThinkingBlock = { type: 'thinking', thinking: 'The teams tool answers this.', signature: 'sig-abc123' };
    const call = tool('list_teams', {});
    h.model.script(message([thinking, ...call.content], 'tool_use'), text('Two teams.'));

    await h.send(privateText(TG.amina, 'teams?'));

    const assistantTurn = h.model.requests[1]!.messages.at(-2)!;
    expect(assistantTurn.role).toBe('assistant');
    expect(assistantTurn.content).toEqual([thinking, ...call.content]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Two teams.']);
  });

  it('sends a paused turn back and continues', async () => {
    h.model.script(message([{ type: 'text', text: 'thinking...', citations: null }], 'pause_turn'), text('Resumed answer.'));

    await h.send(privateText(TG.amina, 'long one'));

    expect(h.model.requests).toHaveLength(2);
    expect(h.model.requests[1]!.messages.at(-1)).toMatchObject({ role: 'assistant' });
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Resumed answer.']);
  });

  const headers = new Headers();
  it.each([
    ['429', new Anthropic.RateLimitError(429, { type: 'error' }, 'rate limited', headers), lines.busy[0]],
    ['529', new Anthropic.InternalServerError(529, { type: 'error' }, 'overloaded', headers), lines.busy[0]],
    ['503', new Anthropic.InternalServerError(503, { type: 'error' }, 'unavailable', headers), lines.busy[0]],
    ['a connection failure', new Anthropic.APIConnectionError({ message: 'socket hang up' }), lines.busy[0]],
    ['400', new Anthropic.BadRequestError(400, { type: 'error' }, 'bad request', headers), lines.failed[0]],
  ])('answers an API error (%s) with a fixed line and logs class and status only', async (_label, error, expected) => {
    h.model.script(error);

    await h.send(privateText(TG.amina, 'hello'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([expected]);
    const logged = h.logs.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.msg === 'model_call_failed');
    expect(logged).toBeDefined();
    const err = logged!.err as Record<string, unknown>;
    expect(Object.keys(err).sort()).toEqual(error.status === undefined ? ['name'] : ['name', 'status']);
    expect(err.name).toBe(error.constructor.name);
  });
});
