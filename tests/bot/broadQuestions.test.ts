import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { HttpLinearClient } from '../../src/linear/http';
import { createLogger } from '../../src/logger';
import { SUMMARY_SYSTEM } from '../../src/memory/contextBrief';
import { message, text, tool, tools, type Step } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_INFOCOM = -1001000000701;
const UK_INFOCOM = -1001000000702;
const QUESTION = 'What should I know before the leadership meeting?';
const ANSWER = 'Two tasks are open. Ask me for a summary of that chat on its own.';
const NOTICE =
  '{"notice":"No summary was made: a chat summary is only given on its own. Answer from what the other tools found, and say in one line that a summary of that chat can be asked for on its own. This is not a failure, so never call it one."}';
const SUMMARY = { name: 'summarize_chat', input: { chat: 'DE Infocom' } };
const TASKS = { name: 'list_issues', input: {} };

const register = (): AccessRegister => ({
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec', branch: 'DE', team: 'leadership' },
    { key: 'de-infocom', chatId: DE_INFOCOM, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' },
    { key: 'uk-infocom', chatId: UK_INFOCOM, country: 'UK', kind: 'exec', branch: 'UK', team: 'infocom' },
  ],
  exec: [TG.amina.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 200, maxAnswerTokens: 400 },
});

/** Amina heads InfoCom in Germany, so she may have a summary of DE Infocom and none of UK Infocom; both hold a message. */
async function leader(options: Parameters<typeof createHarness>[0] = {}): Promise<Harness> {
  const h = await createHarness({ register: register(), ...options });
  await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, telegramUsername: 'aminak', source: 'card', now: h.now.value });
  await h.rawStore.replaceStructureRoles('DE', [{ name: 'Amina', branch: 'DE', team: 'infocom', role: 'Head of InfoCom', level: 'executive', toConfirm: false }], h.now.value, h.now.value);
  for (const [index, chatId] of [DE_INFOCOM, UK_INFOCOM].entries()) {
    await h.rawStore.recordChatMessage({ chatId, conversationId: null, threadId: null, messageId: 600_001 + index, senderId: TG.bek.id, senderName: 'Bek', chatTitle: null, date: h.now.value, text: 'The poster is late.' });
  }
  return h;
}

async function ask(h: Harness, ...steps: Step[]): Promise<void> {
  h.model.script(...steps);
  await h.send(privateText(TG.amina, QUESTION));
}

const summariesMade = (h: Harness): number => h.model.requests.filter((request) => request.system === SUMMARY_SYSTEM).length;
const lastSent = (h: Harness): string => h.tg.textsTo(TG.amina.id).at(-1)!;
const results = (h: Harness, request: number): unknown[] => h.model.toolResults(request).map((result) => result.content);

describe('a chat summary beside other lookups', () => {
  it.each([
    ['before', [SUMMARY, TASKS], 0],
    ['after', [TASKS, SUMMARY], 1],
  ] as const)('is not made when the call stands %s another lookup of the same response, and the answer goes on', async (_place, calls, position) => {
    const h = await leader();

    await ask(h, tools(...calls), text(ANSWER));

    expect(results(h, 1)[position]).toBe(NOTICE);
    expect(h.model.toolResults(1)[position]!.is_error).toBeUndefined();
    expect(h.model.toolResults(1).map((result) => result.tool_use_id)).toEqual(
      (h.model.requests[1]!.messages.at(-2)!.content as Anthropic.ToolUseBlockParam[]).map((block) => block.id),
    );
    expect(summariesMade(h)).toBe(0);
    expect(lastSent(h)).toBe(ANSWER);
  });

  it('gives each of two summaries before another lookup its own result', async () => {
    const h = await leader();

    await ask(h, tools(SUMMARY, { name: 'summarize_chat', input: { chat: 'UK Infocom' } }, TASKS), text(ANSWER));

    expect(results(h, 1).slice(0, 2)).toEqual([NOTICE, NOTICE]);
    expect(h.model.toolResults(1).map((result) => result.tool_use_id)).toEqual(
      (h.model.requests[1]!.messages.at(-2)!.content as Anthropic.ToolUseBlockParam[]).map((block) => block.id),
    );
  });

  it('is offered in one line that also stands beside a card', async () => {
    const h = await leader();
    const line = 'The card is ready. Ask me for a summary of DE Infocom on its own.';

    await ask(h, tools(TASKS), tools({ name: 'create_issue', input: { team: 'OPS', title: 'Order badges' } }, SUMMARY), text(line));

    expect(results(h, 2)[1]).toBe(NOTICE);
    expect(lastSent(h)).toBe(line);
  });

  it('is offered beside a card when the model left the call out', async () => {
    const h = await leader();
    const line = 'Not done: the summary of DE Infocom, ask for it on its own.';

    await ask(h, tools(TASKS), tools({ name: 'create_issue', input: { team: 'OPS', title: 'Order badges' } }), text(`The card is ready.\n\n${line}`));

    expect(lastSent(h)).toBe(line);
  });

  it('is not made after an earlier round found something', async () => {
    const h = await leader();

    await ask(h, tools(TASKS), tools(SUMMARY), text(ANSWER));

    expect(results(h, 2)).toEqual([NOTICE]);
    expect(summariesMade(h)).toBe(0);
    expect(lastSent(h)).toBe(ANSWER);
  });

  it('is not made after a web search found something', async () => {
    const h = await leader({ webSearchDailyPerUser: 50 });
    const search = message(
      [
        { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'agenda' }, caller: { type: 'direct' } },
        { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', caller: { type: 'direct' }, content: [{ type: 'web_search_result', url: 'https://example.org/', title: 'A page', page_age: null, encrypted_content: 'opaque' }] },
      ],
      'pause_turn',
    );

    await ask(h, search, tools(SUMMARY), text(ANSWER));

    expect(results(h, 2)).toEqual([NOTICE]);
    expect(summariesMade(h)).toBe(0);
  });

  const everyKind = tools(...['DE Infocom', 'UK Infocom', 'No Such Chat'].map((chat) => ({ name: 'summarize_chat', input: { chat } })));

  it('gives an allowed, a forbidden and an unknown chat the same words', async () => {
    const h = await leader();

    await ask(h, tools(TASKS), everyKind, text(ANSWER));

    expect(results(h, 2)).toEqual([NOTICE, NOTICE, NOTICE]);
  });

  it('asks Telegram about no chat, whether it is allowed, forbidden or unknown', async () => {
    const h = await leader();
    // What Telegram is asked about a chat between the calls of the model and the answer they get.
    const lookedUp = (): number[] => [...h.tg.callsOf('getChatMember'), ...h.tg.callsOf('getChat')].map((call) => (call.payload as { chat_id: number }).chat_id).filter((chatId) => chatId === DE_INFOCOM || chatId === UK_INFOCOM);
    let before: number[] = [];
    let after: number[] = [];

    await ask(
      h,
      tools(TASKS),
      () => {
        before = lookedUp();
        return everyKind;
      },
      () => {
        after = lookedUp();
        return text(ANSWER);
      },
    );

    expect(h.model.requests).toHaveLength(3);
    expect(after.slice(before.length)).toEqual([]);
  });

  it('is not made for a member either', async () => {
    const h = await leader();
    h.model.script(tools({ name: 'list_reminders', input: {} }, SUMMARY), text('The poster is late.'));

    await h.send(privateText(TG.member, QUESTION));

    expect(results(h, 1)[1]).toBe(NOTICE);
    expect(h.tg.textsTo(TG.member.id)).toEqual(['The poster is late.']);
  });

  it('leaves the answer of the model stored for the next question', async () => {
    const h = await leader();

    await ask(h, tools(TASKS, SUMMARY), text(ANSWER));

    const rows = await h.rawStore.searchChatMessages({ chatIds: [TG.amina.id], privateRows: { only: null }, terms: ['open'], match: 'all', since: new Date(0), limit: 10, includeExecRows: true });
    expect(rows.map((row) => row.text)).toEqual([ANSWER]);
  });
});

describe('a chat summary that is all that was asked', () => {
  const MADE = 'Summary of the chat:\n\nThe poster is late.';

  it.each([
    ['ask_chat_history', { question: 'What happened in DE Infocom?', range: 'recent' }],
    ['search_chat_memory', { query: 'zeppelin' }],
  ])('ends the turn after %s found no message', async (name, input) => {
    const h = await leader();

    await ask(h, tool(name, input), tools(SUMMARY), text('The poster is late.'));

    expect(h.model.toolResults(1)[0]!.is_error).toBeUndefined();
    expect(summariesMade(h)).toBe(1);
    expect(lastSent(h)).toBe(MADE);
  });

  it('ends the turn after a round that only loaded tools', async () => {
    const h = await leader();

    await ask(h, tool('load_tools', { group: 'meetings' }), tools(SUMMARY), text('The poster is late.'));

    expect(summariesMade(h)).toBe(1);
    expect(h.model.requests).toHaveLength(3);
    expect(lastSent(h)).toBe(MADE);
  });

  it.each([
    ['in an earlier round', [tools({ name: 'get_issue', input: {} }), tools(SUMMARY)]],
    ['beside it', [tools(SUMMARY, { name: 'get_issue', input: {} })]],
  ] as const)('ends the turn when the only other lookup, %s, failed', async (_place, steps) => {
    const h = await leader();

    await ask(h, ...steps, text('The poster is late.'));

    expect(summariesMade(h)).toBe(1);
    expect(h.model.requests).toHaveLength(steps.length + 1);
    expect(lastSent(h)).toBe(MADE);
  });
});

describe('a request Linear does not answer', () => {
  /** The words the model reads and the line logged when Linear answers every request with this. */
  async function failedWith(status: number, body: unknown): Promise<{ told: unknown; line: unknown }> {
    const linearClient = new HttpLinearClient({
      apiKey: 'not-a-key',
      logger: createLogger('silent'),
      fetch: () => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })),
      sleep: () => Promise.resolve(),
      now: () => new Date('2026-12-01T12:00:00.000Z'),
    });
    const h = await leader({ linearClient });
    await ask(h, tool('get_issue', { identifier: 'ZEBRA-12' }), text('No.'));
    const { level: _level, time: _time, ...line } = JSON.parse(h.logs.find((entry) => entry.includes('"msg":"tool_failed"'))!) as Record<string, unknown>;
    return { told: results(h, 1)[0], line };
  }
  const refusedWith = (code: unknown) => ({ errors: [{ message: 'Field zebra is not allowed', extensions: { code } }] });
  const REJECTED = '{"error":"Linear rejected this request. Change or leave out the filters, or answer from the other results."}';
  const UNREACHED = '{"error":"The tool failed, probably because Linear could not be reached. Tell the person to try again later."}';

  it('tells the model of a rejected request, and logs the tool and the code without the message or the arguments', async () => {
    expect(await failedWith(400, refusedWith('GRAPHQL_VALIDATION_FAILED'))).toEqual({
      told: REJECTED,
      line: { err: { name: 'LinearError', code: 'HTTP_400' }, tool: 'get_issue', reason: 'GRAPHQL_VALIDATION_FAILED', msg: 'tool_failed' },
    });
  });

  it.each([
    ['is a sentence', refusedWith('Field zebra is not allowed')],
    ['is one character too long', refusedWith('A'.repeat(41))],
    ['is a number', refusedWith(7)],
    ['stands in a body of another shape', { errors: 'zebra' }],
  ])('logs no code when it %s', async (_case, body) => {
    expect(await failedWith(400, body)).toEqual({ told: REJECTED, line: { err: { name: 'LinearError', code: 'HTTP_400' }, tool: 'get_issue', msg: 'tool_failed' } });
  });

  it('logs a code of 40 characters', async () => {
    expect((await failedWith(400, refusedWith('A'.repeat(40)))).line).toMatchObject({ reason: 'A'.repeat(40) });
  });

  it.each([
    [401, 'UNAUTHORIZED'],
    [403, 'UNAUTHORIZED'],
    [429, 'RATE_LIMITED'],
    [408, 'HTTP_408'],
    [503, 'HTTP_503'],
  ])('still says that Linear could not be reached on HTTP %i', async (status, code) => {
    expect(await failedWith(status, {})).toEqual({ told: UNREACHED, line: { err: { name: 'LinearError', code }, tool: 'get_issue', msg: 'tool_failed' } });
  });
});
