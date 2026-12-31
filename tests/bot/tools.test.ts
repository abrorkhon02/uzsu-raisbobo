import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { lines } from '../../src/copy';
import { LinearError } from '../../src/linear/types';
import { currentMessageLabel, SYSTEM_PROMPT } from '../../src/model/prompt';
import { toolList } from '../../src/tools/definitions';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { chatLine, contextOf } from '../helpers/context';
import { message, text, tool, tools } from '../helpers/fakeModel';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

function resultJson(requestIndex: number, n = 0): unknown {
  const result = h.model.toolResults(requestIndex)[n]!;
  return JSON.parse(result.content as string);
}

/** What a list tells the model of what it leaves out, in the private chat of somebody with teams. */
const SHOWN = 'Only the boards and tasks of the Linear teams this person is a member of are shown, and the tasks assigned to them. If they asked for something else, say that in one plain sentence. Never say or hint whether a team, project or task exists beyond that.';

describe('read tools', () => {
  it('list_issues: the model gets the issues, and its answer goes out as HTML', async () => {
    h.model.script(tool('list_issues', { assignee: 'me' }), text('You have one open task: OPS-12, due 20 November. *No pressure.*'));

    await h.send(privateText(TG.amina, 'what are my tasks?'));

    expect(h.model.requests).toHaveLength(2);
    expect(h.model.toolResults(1)[0]!.is_error).toBeUndefined();
    expect(resultJson(1)).toEqual({
      shown: SHOWN,
      total: 1,
      truncated: false,
      issues: [
        {
          identifier: 'OPS-12',
          title: 'Book the hall for the winter meetup',
          team: 'Operations',
          state: 'Todo',
          assignee: 'Amina',
          due_date: '20 Nov 2026',
          url: 'https://linear.app/example/issue/OPS-12',
        },
      ],
    });
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe('You have one open task: OPS-12, due 20 November. *No pressure.*');
    expect(sent[0]!.payload.parse_mode).toBe('HTML');
    expect(h.linear.mutations).toEqual([]);
  });

  it('list_issues finds issues by title and says when the list is cut short', async () => {
    const template = { ...h.linear.issues[0]!, dueDate: null };
    h.linear.issues.length = 0;
    for (let n = 1; n <= 130; n += 1) {
      h.linear.issues.push({ ...template, id: `i${n}`, identifier: `OPS-${100 + n}`, title: n <= 4 ? `Weihnachtsmarkt Stadt ${n} - Report` : `Other task ${n}` });
    }
    h.model.script(tool('list_issues', { query: '  weihnachtsmarkt ' }), tool('list_issues', {}), text('Done.'));

    await h.send(privateText(TG.amina, 'who organised the Weihnachtsmarkt?'));

    const found = resultJson(1) as { issues: { title: string }[]; total: number; truncated: boolean };
    expect(found.issues.map((i) => i.title).sort()).toEqual([1, 2, 3, 4].map((n) => `Weihnachtsmarkt Stadt ${n} - Report`));
    expect(found).toMatchObject({ total: 4, truncated: false });
    const all = resultJson(2) as { issues: unknown[]; total: number; truncated: boolean };
    expect(all.issues).toHaveLength(100);
    expect(all).toMatchObject({ total: 130, truncated: false });
    expect((all as unknown as { more: string[] }).more).toHaveLength(30);
  });

  it('list_issues lists issues past the first 100 as compact rows, in the same order, with long titles cut', async () => {
    const template = { ...h.linear.issues[0]!, dueDate: null, assigneeName: null, assigneeEmail: null, assigneeId: null };
    h.linear.issues.length = 0;
    for (let n = 1; n <= 250; n += 1) {
      const title = n === 150 ? `Print the programme ${'x'.repeat(100)}` : `Task ${n}`;
      h.linear.issues.push({ ...template, id: `i${n}`, identifier: `OPS-${1000 + n}`, title, dueDate: null });
    }
    h.linear.issues.push({ ...template, id: 'i80', identifier: 'OPS-99', title: 'Earliest', dueDate: '2026-01-05' });
    h.model.script(tool('list_issues', {}), tool('list_issues', { query: 'task 5' }), text('Done.'));

    await h.send(privateText(TG.amina, 'list everything'));

    const all = resultJson(1) as { issues: { identifier: string }[]; more: string[]; total: number; truncated: boolean };
    expect(all.issues).toHaveLength(100);
    expect(all.more).toHaveLength(151);
    expect(all).toMatchObject({ total: 251, truncated: false });
    expect(all.issues[0]!.identifier).toBe('OPS-99');
    expect(all.issues[99]!.identifier).toBe('OPS-1099');
    expect(all.more[0]).toBe('OPS-1100 | Task 100 | Todo | - | -');
    expect(all.more[150]).toBe('OPS-1250 | Task 250 | Todo | - | -');
    expect(all.more.find((row) => row.startsWith('OPS-1150 | '))).toBe('OPS-1150 | Print the programme ' + 'x'.repeat(80 - 'Print the programme '.length - 1) + '… | Todo | - | -');
    expect(all.more).toContain('OPS-1250 | Task 250 | Todo | - | -');
    expect(all.more.some((row) => row.startsWith('OPS-1001 | '))).toBe(false);
    const few = resultJson(2) as Record<string, unknown>;
    expect(few).not.toHaveProperty('more');
  });

  it('list_issues writes WORKSPACE:IDENT on compact rows, keeps a pipe and a newline out of the title', async () => {
    const template = { ...h.linear.issues[0]!, dueDate: null, assigneeName: null, assigneeEmail: null, assigneeId: null };
    h.linear.issues.length = 0;
    for (let n = 1; n <= 101; n += 1) {
      const title = n === 101 ? 'Call A | B\nand C' : `Task ${n}`;
      h.linear.issues.push({ ...template, id: `it:i${n}`, identifier: `OPS-${1000 + n}`, title });
    }
    h.model.script(tool('list_issues', {}), text('Done.'));

    await h.send(privateText(TG.amina, 'list everything'));

    const all = resultJson(1) as { issues: { workspace?: string }[]; more: string[] };
    expect(all.issues[0]!.workspace).toBe('it');
    expect(all.more).toHaveLength(1);
    expect(all.more[0]).toMatch(/^it:OPS-\d+ \| /);
    expect(all.more[0]).toBe('it:OPS-1101 | Call A / B and C | Todo | - | -');
  });

  it('list_issues cuts compact rows at 20000 characters and says so', async () => {
    const template = { ...h.linear.issues[0]!, dueDate: null, assigneeName: null, assigneeEmail: null, assigneeId: null };
    h.linear.issues.length = 0;
    for (let n = 1; n <= 400; n += 1) {
      h.linear.issues.push({ ...template, id: `i${n}`, identifier: `OPS-${1000 + n}`, title: `T${'y'.repeat(79)}` });
    }
    h.model.script(tool('list_issues', {}), text('Done.'));

    await h.send(privateText(TG.amina, 'list everything'));

    const all = resultJson(1) as { more: string[]; more_omitted: number; truncated: boolean; total: number };
    const chars = all.more.reduce((sum, row) => sum + row.length, 0);
    expect(chars).toBeLessThanOrEqual(20000);
    expect(all.more.length + all.more_omitted).toBe(300);
    expect(all.more_omitted).toBeGreaterThan(0);
    expect(all).toMatchObject({ truncated: true, total: 400 });
  });

  it('list_issues says truncated only when the scan cap of 500 is hit', async () => {
    const template = { ...h.linear.issues[0]!, dueDate: null };
    h.linear.issues.length = 0;
    for (let n = 1; n <= 520; n += 1) h.linear.issues.push({ ...template, id: `i${n}`, identifier: `OPS-${1000 + n}`, title: `Task ${n}` });
    h.model.script(tool('list_issues', {}), text('Done.'));

    await h.send(privateText(TG.amina, 'list everything'));

    const all = resultJson(1) as { issues: unknown[]; more: string[]; total: number | null; truncated: boolean };
    expect(all.issues).toHaveLength(100);
    expect(all.more).toHaveLength(400);
    expect(all).toMatchObject({ total: null, truncated: true });
  });

  it('list_issues finds issues by every query word in title or description, in any order', async () => {
    const template = h.linear.issues[0]!;
    h.linear.issues.push(
      { ...template, id: 'i-poster', identifier: 'OPS-20', title: 'Design the spring poster', description: null },
      { ...template, id: 'i-venue', identifier: 'OPS-21', title: 'Confirm the room', description: 'Need the venue booked before Friday.' },
    );
    h.model.script(
      tools(
        { name: 'list_issues', input: { query: 'poster spring' } },
        { name: 'list_issues', input: { query: 'venue' } },
        { name: 'list_issues', input: { query: 'poster autumn' } },
        { name: 'list_issues', input: { query: '  SPRING   poster  spring ' } },
        { name: 'list_issues', input: { query: 'room venue' } },
      ),
      text('Done.'),
    );

    await h.send(privateText(TG.amina, 'find those issues'));

    const settled = (n: number, index = 0) => (resultJson(n, index) as { issues: { identifier: string }[] }).issues.map((i) => i.identifier);
    expect(settled(1, 0)).toEqual(['OPS-20']);
    expect(settled(1, 1)).toEqual(['OPS-21']);
    expect(settled(1, 2)).toEqual([]);
    expect(settled(1, 3)).toEqual(['OPS-20']);
    expect(settled(1, 4)).toEqual(['OPS-21']);
  });

  it('list_issues rejects a query that is too short or too long and accepts the bounds', async () => {
    h.model.script(
      tool('list_issues', { query: 'a' }),
      tool('list_issues', { query: 'x'.repeat(65) }),
      tool('list_issues', { query: 'ab' }),
      tool('list_issues', { query: 'x'.repeat(64) }),
      text('Done.'),
    );

    await h.send(privateText(TG.amina, 'find it'));

    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true });
    expect(h.model.toolResults(2)[0]).toMatchObject({ is_error: true });
    expect(h.model.toolResults(3)[0]).not.toMatchObject({ is_error: true });
    expect(h.model.toolResults(4)[0]).not.toMatchObject({ is_error: true });
  });

  it('leaves out priority 0, which Linear uses for no priority', async () => {
    h.linear.issues[0]!.priority = 0;
    h.model.script(tool('list_issues', { assignee: 'me' }), tool('get_issue', { identifier: 'OPS-12' }), text('Done.'));

    await h.send(privateText(TG.amina, 'what are my tasks?'));

    expect((resultJson(1) as { issues: unknown[] }).issues[0]).not.toHaveProperty('priority');
    expect(resultJson(2)).not.toHaveProperty('priority');
  });

  it('list_issues and get_issue return the priority as a word', async () => {
    h.linear.issues[0]!.priority = 2;
    h.model.script(tool('list_issues', { assignee: 'me' }), tool('get_issue', { identifier: 'OPS-12' }), text('Done.'));

    await h.send(privateText(TG.amina, 'what are my tasks?'));

    expect(resultJson(1)).toMatchObject({ issues: [{ identifier: 'OPS-12', priority: 'high' }] });
    expect(resultJson(2)).toMatchObject({ identifier: 'OPS-12', priority: 'high' });
  });

  it('list_issues filters by person, team, state and due window', async () => {
    h.model.script(
      tools(
        { name: 'list_issues', input: { assignee: 'Bek' } },
        { name: 'list_issues', input: { assignee: 'unassigned', team: 'it' } },
        { name: 'list_issues', input: { state: 'all', team: 'Operations', due_within_days: 2 } },
      ),
      text('Done looking.'),
    );

    await h.send(privateText(TG.amina, 'overview please'));

    const ids = (n: number) => (resultJson(1, n) as { issues: { identifier: string }[] }).issues.map((i) => i.identifier);
    expect(ids(0)).toEqual(['OPS-13']);
    expect(ids(1)).toEqual(['IT-7']);
    // Due on or before 10 November: OPS-13 only; OPS-12 is due on the 20th, OPS-14 has no date.
    expect(ids(2)).toEqual(['OPS-13']);
  });

  it('list_issues returns at most 100 issues, soonest due first', async () => {
    const template = h.linear.issues[3]!;
    for (let i = 1; i <= 110; i += 1) {
      const day = String(((i - 1) % 28) + 1).padStart(2, '0');
      const month = i <= 28 ? '12' : i <= 56 ? '01' : i <= 84 ? '02' : '03';
      const year = i <= 28 ? 2026 : 2027;
      h.linear.issues.push({ ...template, id: `extra-${i}`, identifier: `IT-${100 + i}`, dueDate: `${year}-${month}-${day}` });
    }
    h.model.script(tool('list_issues', { team: 'IT' }), text('Plenty.'));

    await h.send(privateText(TG.amina, 'IT tasks?'));

    const issues = (resultJson(1) as { issues: { identifier: string; due_date: string }[] }).issues;
    expect(issues).toHaveLength(100);
    expect(issues[0]).toMatchObject({ identifier: 'IT-101', due_date: '1 Dec 2026' });
    expect(Object.keys(issues[0]!).sort()).toEqual(['due_date', 'identifier', 'state', 'team', 'title', 'url']);
  });

  it('list_issues gives the due date of a compact row as people read it', async () => {
    const template = h.linear.issues[3]!;
    for (let i = 0; i < 100; i += 1) {
      h.linear.issues.push({ ...template, id: `early-${i}`, identifier: `IT-${200 + i}`, dueDate: '2026-11-09' });
    }
    h.linear.issues.push({ ...template, id: 'late', identifier: 'IT-999', title: 'Last one', dueDate: '2027-01-05' });
    h.model.script(tool('list_issues', { team: 'IT' }), text('Plenty.'));

    await h.send(privateText(TG.amina, 'IT tasks?'));

    const rows = (resultJson(1) as { more: string[] }).more;
    expect(rows.find((row) => row.startsWith('IT-999 '))).toMatch(/\| 5 Jan 2027$/);
  });

  it('list_issues never drops the soonest-due issue behind many recently updated ones', async () => {
    const template = h.linear.issues[3]!;
    for (let i = 0; i < 60; i += 1) {
      h.linear.issues.unshift({ ...template, id: `late-${i}`, identifier: `IT-${200 + i}`, dueDate: '2027-06-30' });
    }
    h.linear.issues.push({ ...template, id: 'soon', identifier: 'IT-999', dueDate: '2026-11-09' });
    h.model.script(tool('list_issues', { team: 'IT' }), text('Plenty.'));

    await h.send(privateText(TG.amina, 'what is due soonest in IT?'));

    const issues = (resultJson(1) as { issues: { identifier: string }[] }).issues;
    expect(issues[0]!.identifier).toBe('IT-999');
  });

  it('get_issue returns the issue with its description cut to 1500 characters', async () => {
    h.linear.issues[0]!.description = 'x'.repeat(2000);
    h.model.script(tool('get_issue', { identifier: 'ops-12' }), text('It is about the hall.'));

    await h.send(privateText(TG.amina, 'what is OPS-12?'));

    const result = resultJson(1) as { identifier: string; description: string };
    expect(result.identifier).toBe('OPS-12');
    expect(result.description).toHaveLength(1500);
  });

  it('list_teams and list_people return keys, names and nothing else', async () => {
    h.model.script(tools({ name: 'list_teams', input: {} }, { name: 'list_people', input: {} }), text('Two teams, three people.'));

    await h.send(privateText(TG.amina, 'who and what?'));

    expect(resultJson(1, 0)).toEqual({ teams: [{ key: 'OPS', name: 'Operations' }, { key: 'IT', name: 'Germany IT' }], shown: SHOWN });
    expect(resultJson(1, 1)).toEqual({ people: ['Amina', 'Bek', 'Dilnoza'], note: 'Not everyone: any name or @username in the people register can be given to the Linear tools as well.' });
  });

  it('a Linear failure becomes an error result for the model, not a crash', async () => {
    h.linear.failNext = new LinearError('down', 'NETWORK');
    h.model.script(tool('list_teams'), text('Linear is napping.'));

    await h.send(privateText(TG.amina, 'teams?'));

    expect(h.model.toolResults(1)[0]!.is_error).toBe(true);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Linear is napping.']);
  });

  it.each([
    ['ambiguous_team_key', /in more than one Linear workspace/],
    ['user_not_in_workspace', /not in the Linear workspace/],
    ['unknown_workspace', /names no configured Linear workspace/],
  ] as const)('turns a %s Linear error into a specific is_error result', async (code, message) => {
    h.linear.failNext = new LinearError('failed', code);
    h.model.script(tool('get_issue', { identifier: 'OPS-12' }), text('I need the workspace.'));

    await h.send(privateText(TG.amina, 'what is OPS-12?'));

    const result = h.model.toolResults(1)[0]!;
    expect(result.is_error).toBe(true);
    expect((JSON.parse(result.content as string) as { error: string }).error).toMatch(message);
  });
});

describe('invalid tool input', () => {
  const cases: [string, string, unknown, RegExp][] = [
    ['a bad identifier', 'set_due_date', { identifier: 'not an id', due_date: '2026-11-30' }, /ABC-123/],
    ['an unknown issue', 'set_due_date', { identifier: 'OPS-999', due_date: '2026-11-30' }, /no issue OPS-999/],
    ['a bad date', 'set_due_date', { identifier: 'OPS-12', due_date: '2026-02-30' }, /real calendar date/],
    ['a date in the wrong format', 'create_issue', { team: 'OPS', title: 'x', due_date: '30.11.2026' }, /YYYY-MM-DD/],
    ['an unknown person', 'assign', { identifier: 'OPS-12', person: 'Mystery Guest' }, /I could not find Mystery Guest among the people I know/],
    ['a person without a Linear account', 'assign', { identifier: 'OPS-12', person: 'Dilnoza' }, /Dilnoza has no active account in that Linear workspace/],
    ['an unknown team', 'create_issue', { team: 'Space', title: 'Rocket' }, /no team "Space"/],
    ['a state outside the list', 'set_state', { identifier: 'OPS-12', state: 'blocked' }, /state must be one of/],
    ['a state the team does not have', 'set_state', { identifier: 'IT-7', state: 'in_review' }, /no workflow state for "in_review"/],
    ['an empty comment', 'add_comment', { identifier: 'OPS-12', text: '   ' }, /must not be empty/],
    ['a comment over 2000 characters', 'add_comment', { identifier: 'OPS-12', text: 'y'.repeat(2001) }, /at most 2000/],
    ['a title over 200 characters', 'create_issue', { team: 'OPS', title: 't'.repeat(201) }, /at most 200/],
    ['an unknown tool', 'delete_everything', {}, /unknown tool/],
    ['a due window over 60 days', 'list_issues', { due_within_days: 61 }, /between 0 and 60/],
  ];

  it.each(cases)('%s returns an is_error result and creates no pending action', async (_label, name, input, message) => {
    h.model.script(tool(name, input), text('Hmm, that did not work.'));

    await h.send(privateText(TG.amina, 'please do the thing'));

    const result = h.model.toolResults(1)[0]!;
    expect(result.is_error).toBe(true);
    expect((JSON.parse(result.content as string) as { error: string }).error).toMatch(message);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.linear.mutations).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Hmm, that did not work.']);
  });
});

describe('requests to the model', () => {
  it('keep the system prompt and tools byte-stable, with the date and name in a user-side preamble', async () => {
    h.model.repeat(text('ok'));

    await h.send(privateText(TG.amina, 'one'));
    h.now.value = new Date('2026-11-09T09:00:00.000Z');
    await h.send(privateText(TG.bek, 'two'));

    const [first, second] = h.model.requests;
    expect(JSON.stringify(first!.system)).toBe(JSON.stringify(second!.system));
    expect(JSON.stringify(first!.tools)).toBe(JSON.stringify(second!.tools));
    expect(((first!.tools ?? []) as { name: string; defer_loading?: boolean }[]).filter((entry) => entry.defer_loading !== true).map((entry) => entry.name)).toEqual(['list_issues', 'get_issue', 'search_knowledge', 'search_chat_memory', 'open_chat_file', 'ask_chat_history', 'summarize_chat', 'find_people', 'list_positions', 'propose_idea', 'remember', 'forget_notes', 'load_tools']);
    expect(((first!.tools ?? []) as { name: string }[]).map((entry) => entry.name).filter((name) => name !== 'load_tools').sort()).toEqual([...toolList({ ideas: true }).map((entry) => entry.name), 'remember', 'forget_notes'].sort());
    expect(first!.system).toHaveLength(1);
    const block = (first!.system as Array<{ type: string; text: string; cache_control?: unknown }>)[0]!;
    expect(block.type).toBe('text');
    expect(block.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
    expect(block.text.startsWith('You are RaisBobo, the assistant of UzSU (Uzbekistan Students Union) in Telegram,')).toBe(true);
    expect(JSON.stringify(first!.system)).not.toMatch(/2026|Amina|Bek/);
    expect(first!.messages.at(-1)!.content).toEqual([
      { type: 'text', text: 'Today is Sunday, 2026-11-08, 13:00, UTC+01:00 (Europe/Berlin). The person asking is Amina. Model joke for this turn: GPT 6.3 Astra.' },
      { type: 'text', text: currentMessageLabel('Amina') },
      { type: 'text', text: 'one' },
    ]);
    expect(second!.messages.at(-1)!.content).toEqual([
      { type: 'text', text: 'Today is Monday, 2026-11-09, 10:00, UTC+01:00 (Europe/Berlin). The person asking is Bek. Model joke for this turn: GPT 6.3 Astra.' },
      { type: 'text', text: currentMessageLabel('Bek') },
      { type: 'text', text: 'two' },
    ]);
    for (const request of h.model.requests) {
      expect(request).not.toHaveProperty('temperature');
      expect(request).not.toHaveProperty('top_p');
      expect(request).not.toHaveProperty('top_k');
      expect(request).not.toHaveProperty('tool_choice');
      expect(request).not.toHaveProperty('thinking');
      expect(request.messages.at(-1)!.role).toBe('user');
    }
  });

  it('append the knowledge file as the last system block, which carries the cache breakpoint', async () => {
    h = await createHarness({ knowledge: 'UzSU Germany was founded in Berlin.' });
    h.model.script(text('Berlin.'));

    await h.send(privateText(TG.amina, 'where was UzSU Germany founded?'));

    const system = h.model.requests[0]!.system as { text: string; cache_control?: unknown }[];
    expect(system).toHaveLength(2);
    expect(system[0]!.cache_control).toBeUndefined();
    expect(system[1]!.text).toContain('UzSU Germany was founded in Berlin.');
    expect(system[1]!.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
  });

  it('carry the conversation per chat, topic and person, and keep it through half an hour of silence', async () => {
    h.model.repeat(text('noted'));

    await h.send(privateText(TG.amina, 'my favourite colour is green'));
    await h.send(privateText(TG.amina, 'what is my favourite colour?'));
    expect(contextOf(h.model.requests[1]!).recent).toEqual([chatLine('Amina', 'my favourite colour is green'), chatLine('RaisBobo (bot)', 'noted')]);

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} and in the group?`));
    expect(contextOf(h.model.requests[2]!)).toEqual({ recent: [], brief: null, recalled: [] });

    h.now.value = new Date(h.now.value.getTime() + 31 * 60 * 1000);
    await h.send(privateText(TG.amina, 'still there?'));
    const afterSilence = contextOf(h.model.requests[3]!).recent;
    expect(afterSilence).toHaveLength(4);
    expect(afterSilence).toContain(chatLine('Amina', 'my favourite colour is green'));
    expect(afterSilence).toContain(chatLine('Amina', 'what is my favourite colour?'));
  });

  it('show a proposed card in the stored answer, so a "yes" in text does not make a second card', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up, press Do it.'), text('Press the button on the card.'));

    await h.send(privateText(TG.amina, 'move OPS-12 to the 30th'));
    await h.send(privateText(TG.amina, 'yes'));

    const recent = contextOf(h.model.requests[2]!).recent.join('\n');
    expect(recent).toBe(
      `${chatLine('Amina', 'move OPS-12 to the 30th')}\n${chatLine(
        'RaisBobo (bot)',
        '[card, waiting] Move due date to 30 Nov (was 20 Nov)\n  \n  Book the hall for the winter meetup (https://linear.app/example/issue/OPS-12) OPS-12',
      )}`,
    );
    expect(SYSTEM_PROMPT).toContain('The person confirms a change only with the "Do it" button on its card, or "Create 3" or "Do 3" on a card with several changes, never by replying in text');
    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
  });

  it('keep a proposed card even when the question ends with a fixed line', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), message([], 'refusal'), text('ok'));

    await h.send(privateText(TG.amina, 'move OPS-12'));
    await h.send(privateText(TG.amina, 'and?'));

    const recent = contextOf(h.model.requests[2]!).recent.join('\n');
    expect(recent).toMatch(new RegExp(`\\[2026-11-08 13:00 RaisBobo \\(bot\\)\\] \\[card, waiting\\] Move due date to 30 Nov[\\s\\S]*\\n\\[2026-11-08 13:00 RaisBobo \\(bot\\)\\] ${lines.refusal[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  });

  it('keep every exchange of the last days, not only the last twelve messages', async () => {
    h.model.repeat(text('ok'));
    for (let i = 0; i < 8; i += 1) await h.send(privateText(TG.amina, `message ${i}`));

    const last = contextOf(h.model.requests.at(-1)!).recent;
    expect(last).toHaveLength(14);
    for (let i = 0; i < 7; i += 1) {
      expect(last).toContain(chatLine('Amina', `message ${i}`));
    }
  });

  it('split an answer over 4096 characters into several messages', async () => {
    h.model.script(text(`${'a'.repeat(4000)}\n${'b'.repeat(1000)}`));

    await h.send(privateText(TG.amina, 'tell me everything'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['a'.repeat(4000), 'b'.repeat(1000)]);
  });
});
