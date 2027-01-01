import { describe, expect, it } from 'vitest';
import { asExpected, compareTable, mayAsk, measure, readCalls, type CompareRun, type CompareResult, type ModelCall } from '../../lab/compare/measure';
import { COMPARE_QUESTIONS } from '../../lab/compare/questions';
import { scriptedModel } from '../../lab/scripted';
import { LAB_ALLOWLIST } from '../../lab/world/people';
import { seedPeople } from '../../lab/world/seed';
import { labLinear } from '../../lab/world/tasks';
import { emailId } from '../../src/linear/workspaces';
import { createLogger } from '../../src/logger';
import { AssigneeFinder } from '../../src/tools/assignee';
import { MemoryStore } from '../helpers/memoryStore';
import { CHECK_FIRST } from '../../src/model/unchecked';
import { TOOL_GROUPS, TOOL_PLACES } from '../../src/tools/groups';

const call = (fields: Partial<ModelCall>): ModelCall => ({ answer: true, tools: [], input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: 0, failed: false, ...fields });

const result = (id: string, fields: Partial<CompareResult>): CompareResult => ({
  id,
  person: 'anora',
  language: 'en',
  expected: 'none',
  asExpected: true,
  tools: [],
  rounds: 1,
  loads: 0,
  tokens: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4 },
  costUsd: 0.001,
  seconds: 1,
  answer: '',
  ...fields,
});

const run = (label: string, results: CompareResult[], stopped: string | null = null): CompareRun => ({ label, startedAt: '2026-12-23T00:00:00.000Z', scripted: true, limitUsd: 3, spentUsd: 0, stopped, results });

describe('the figures of one question', () => {
  it('counts every call in tokens and dollars, but rounds and tools only of the answering model', () => {
    const calls = [
      call({ tools: ['load_tools'], input: 100, cacheRead: 2000, cacheWrite: 30, output: 7, costUsd: 0.0000011 }),
      call({ tools: ['create_poll', 'pin_message'], input: 200, cacheRead: 1000, cacheWrite: 0, output: 5, costUsd: 0.0000012 }),
      call({ answer: false, tools: ['summarize_chat'], input: 40, cacheRead: 0, cacheWrite: 4, output: 1, costUsd: 0.000001 }),
    ];

    expect(measure(calls)).toEqual({
      tools: ['create_poll', 'pin_message'],
      rounds: 2,
      loads: 1,
      tokens: { input: 340, cacheRead: 3000, cacheWrite: 34, output: 13 },
      costUsd: 0.000003,
    });
  });
});

describe('the call log', () => {
  const began = '{"call":1,"began":true}';
  const ended = '{"call":1,"began":false,"answer":true,"tools":[],"input":5,"cacheRead":0,"cacheWrite":0,"output":1,"costUsd":0,"failed":false}';

  it('gives the calls that ended and how many still run, leaving a line still being written', () => {
    const read = readCalls(`${began}\n${ended}\n{"call":2,"began":true}\n{"call":3,"began":tr`);

    expect(read.running).toBe(1);
    expect(read.ended.map(({ input, output }) => ({ input, output }))).toEqual([{ input: 5, output: 1 }]);
  });

  it('is empty before the first call', () => {
    expect(readCalls('')).toEqual({ ended: [], running: 0 });
  });
});

describe('whether a question went as expected', () => {
  const measured = (tools: string[], rounds = 1): Parameters<typeof asExpected>[1] => ({ tools, rounds, loads: 0, tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, costUsd: 0 });

  it('takes the expected tool among others, and only no tool where none is expected', () => {
    expect(asExpected('create_poll', measured(['find_people', 'create_poll']))).toBe(true);
    expect(asExpected('create_poll', measured(['find_people']))).toBe(false);
    expect(asExpected('none', measured([]))).toBe(true);
    expect(asExpected('none', measured(['find_people']))).toBe(false);
  });

  it('is no success when the model was never asked', () => {
    expect(asExpected('none', measured([], 0))).toBe(false);
  });
});

describe('the spend limit of a run', () => {
  it('allows one more question only while another as dear as the dearest stays under it', () => {
    expect(mayAsk([], 3)).toBe(true);
    expect(mayAsk([1, 0.999], 3)).toBe(true);
    expect(mayAsk([1, 1], 3)).toBe(false);
    expect(mayAsk([1, 1.001], 3)).toBe(false);
  });
});

describe('the table of two runs', () => {
  it('puts the runs side by side with their totals and says why one stopped', () => {
    const before = run('old', [result('a', { costUsd: 0.5, seconds: 2 }), result('b', { expected: 'create_poll', asExpected: false, rounds: 2 })], 'the limit');
    const after = run('new', [result('a', { costUsd: 0.25, seconds: 1.5, loads: 1, tools: ['load'] })]);

    const lines = compareTable(before, after).split('\n').map((line) => line.split(/\s{2,}/));

    expect(lines).toEqual([
      ['question', 'expected', 'old', 'rounds', 'loads', 'read', 'USD', 's', 'new', 'rounds', 'loads', 'read', 'USD', 's'],
      ['a', 'none', 'ok none', '1', '0', '6', '0.5000', '2.0', 'ok load', '1', '1', '6', '0.2500', '1.5'],
      ['b', 'create_poll', 'NO none', '2', '0', '6', '0.0010', '1.0', 'not asked'],
      ['total', '1/2 ok', '3', '0', '12', '0.5010', '3.0', '1/1 ok', '1', '1', '6', '0.2500', '1.5'],
      ['old stopped early: the limit'],
    ]);
  });
});

describe('the scripted model', () => {
  it('answers the question behind a load of tools with its card, not as if a tool had run', async () => {
    const response = await scriptedModel.createMessage({
      model: 'claude-sonnet-5-6',
      max_tokens: 100,
      tools: [{ name: 'create_issue', input_schema: { type: 'object' } }],
      messages: [
        { role: 'user', content: 'create a task for the hall' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_load', name: 'load_tools', input: { group: 'linear_changes' } }] },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_load', content: [{ type: 'tool_reference', tool_name: 'create_issue' }] }],
        },
        { role: 'system', content: 'Rules of the group.' },
      ],
    });

    expect(response.content.flatMap((block) => (block.type === 'tool_use' ? [block.name] : []))).toEqual(['create_issue']);
  });
});

describe('the scripted model after an answer was sent back', () => {
  it('answers the question again, not the rules of the group loaded for it', async () => {
    const response = await scriptedModel.createMessage({
      model: 'claude-sonnet-5-6',
      max_tokens: 100,
      tools: [{ name: 'create_issue', input_schema: { type: 'object' } }],
      messages: [
        { role: 'user', content: 'create a task for the hall' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_load', name: 'load_tools', input: { group: 'linear_changes' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_load', content: [{ type: 'tool_reference', tool_name: 'create_issue' }] }] },
        { role: 'system', content: 'Rules of the group.' },
        { role: 'assistant', content: 'I checked, it is there.' },
        { role: 'user', content: CHECK_FIRST },
      ],
    });

    expect(response.content.flatMap((block) => (block.type === 'tool_use' ? [block.name] : []))).toEqual(['create_issue']);
  });
});

describe('the questions of a comparison', () => {
  it('are fifty-seven with their own names, twelve of them without a tool', () => {
    expect(COMPARE_QUESTIONS).toHaveLength(57);
    expect(new Set(COMPARE_QUESTIONS.map(({ id }) => id)).size).toBe(57);
    expect(COMPARE_QUESTIONS.filter(({ tool }) => tool === 'none')).toHaveLength(12);
  });

  it('expect a tool from every group', () => {
    const groups = COMPARE_QUESTIONS.flatMap(({ tool }) => {
      const place = tool === 'none' ? 'always' : TOOL_PLACES[tool];
      return place === 'always' ? [] : [place.group];
    });

    expect(TOOL_GROUPS.filter((group) => !groups.includes(group))).toEqual([]);
  });

  it('are asked in all four languages', () => {
    expect([...new Set(COMPARE_QUESTIONS.map(({ language }) => language))].sort()).toEqual(['de', 'en', 'ru', 'uz']);
  });

  it('send no person more messages than one hour allows', () => {
    const sent = new Map<string, number>();
    for (const { person, card } of COMPARE_QUESTIONS) sent.set(person, (sent.get(person) ?? 0) + (card === undefined ? 1 : 2));

    expect(Math.max(...sent.values())).toBeLessThanOrEqual(30);
  });
});

describe('the people of the lab', () => {
  async function labFinder(): Promise<AssigneeFinder> {
    const store = new MemoryStore();
    const now = new Date('2026-11-08T12:00:00.000Z');
    const linear = labLinear(now);
    await seedPeople({ store, linear, logger: createLogger('silent'), now });
    return new AssigneeFinder({ people: LAB_ALLOWLIST, store, linear });
  }

  it('are on people.json by their first name only, not all who have an account in Linear', () => {
    expect(LAB_ALLOWLIST.all.map(({ name }) => name)).toEqual(['Anora', 'Jahon', 'Malika', 'Bahrom', 'Kamola', 'Sardor', 'Gulnora']);
  });

  it('get their own tasks by the id the app asks with, and a new task keeps the id it is sent with', async () => {
    const linear = labLinear(new Date('2026-11-08T12:00:00.000Z'));
    const id = '55555555-5555-4555-8555-555555555555';

    const own = await linear.listIssues({ assigneeId: emailId('bahrom@lab.example'), openOnly: true, limit: 50 });
    const made = await linear.createIssue({ id, teamId: 'lab-ops', title: 'Buy tea' });

    expect(own.map((issue) => issue.identifier)).toEqual(['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4']);
    expect([made.id, (await linear.getIssue(id))?.title]).toEqual([id, 'Buy tea']);
  });

  it('are called by a first name or by the address by some Linear accounts, and one exec has none', async () => {
    const users = await labLinear(new Date('2026-11-08T12:00:00.000Z')).listUsers();

    expect(users.map(({ name }) => name)).toEqual(['Anora Labzoda', 'Jahon Sinovov', 'Malika Namunaeva', 'Bahrom Mashqov', 'Kamola', 'sardor@lab.example', 'Dilshod Sinovzoda', 'Sardor Namunazoda', 'Muhammadyusufjon Abdurahmonzoda-Sinovboyev', 'Gulbahor Tajribaxo‘jayeva-Mashqmuhamedova', 'Александра Пробникова-Испытательная']);
  });

  it.each([
    ['a full name, where the list holds the first name', 'Anora Labzoda', 'lab-user-anora', 'Anora'],
    ['the first name of an exec who is not on the list', 'Dilshod', 'lab-user-dilshod', 'Dilshod Sinovzoda'],
    ['a full name, where Linear holds the address', 'Sardor Taxminov', 'lab-user-sardor', 'Sardor'],
    ['the @username of a person who is not on the list', '@sardorn_lab', 'lab-user-sardorn', 'Sardor Namunazoda'],
  ])('are found by %s', async (_, written, id, name) => {
    const finder = await labFinder();

    expect(await finder.find(written, null)).toMatchObject({ user: { id }, name });
  });

  it.each([
    ['the first name', 'Gulnora'],
    ['the full name', 'Gulnora Mashqzoda'],
  ])('have no account for the exec without one, asked by %s', async (_, written) => {
    const finder = await labFinder();

    expect(await finder.find(written, null)).toEqual({ miss: { reason: 'no_account', name: 'Gulnora' } });
  });
});
