import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { lines } from '../../src/copy';
import { LinearError } from '../../src/linear/types';
import { SYSTEM_PROMPT } from '../../src/model/prompt';
import { MEMORY_TOOLS, TOOLS } from '../../src/tools/definitions';
import { createHarness, GROUP_ID, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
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

describe('read tools', () => {
  it('list_issues: the model gets the issues, and its answer goes out as HTML', async () => {
    h.model.script(tool('list_issues', { assignee: 'me' }), text('You have one open task: OPS-12, due 20 November. *No pressure.*'));

    await h.send(privateText(TG.amina, 'what are my tasks?'));

    expect(h.model.requests).toHaveLength(2);
    expect(h.model.toolResults(1)[0]!.is_error).toBeUndefined();
    expect(resultJson(1)).toEqual({
      issues: [
        {
          identifier: 'OPS-12',
          title: 'Book the hall for the winter meetup',
          team: 'Operations',
          workspace: null,
          state: 'Todo',
          assignee: 'Amina',
          due_date: '2026-11-20',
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

  it('list_issues returns at most 25 issues, soonest due first', async () => {
    const template = h.linear.issues[3]!;
    for (let i = 1; i <= 30; i += 1) {
      const day = String(i).padStart(2, '0');
      h.linear.issues.push({ ...template, id: `extra-${i}`, identifier: `IT-${100 + i}`, dueDate: `2026-12-${day}` });
    }
    h.model.script(tool('list_issues', { team: 'IT' }), text('Plenty.'));

    await h.send(privateText(TG.amina, 'IT tasks?'));

    const issues = (resultJson(1) as { issues: { identifier: string; due_date: string }[] }).issues;
    expect(issues).toHaveLength(25);
    expect(issues[0]).toMatchObject({ identifier: 'IT-101', due_date: '2026-12-01' });
    expect(Object.keys(issues[0]!).sort()).toEqual(['assignee', 'due_date', 'identifier', 'state', 'team', 'title', 'url', 'workspace']);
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

    expect(resultJson(1, 0)).toEqual({ teams: [{ key: 'OPS', name: 'Operations' }, { key: 'IT', name: 'Germany IT' }] });
    expect(resultJson(1, 1)).toEqual({ people: ['Amina', 'Bek', 'Dilnoza'] });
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
    ['an unknown person', 'assign', { identifier: 'OPS-12', person: 'Mystery Guest' }, /no person "Mystery Guest"/],
    ['a person without a Linear account', 'assign', { identifier: 'OPS-12', person: 'Dilnoza' }, /is not in that Linear workspace/],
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
    expect(first!.tools).toEqual([...TOOLS, ...MEMORY_TOOLS]);
    expect(first!.system).toHaveLength(1);
    const block = (first!.system as Array<{ type: string; text: string; cache_control?: unknown }>)[0]!;
    expect(block.type).toBe('text');
    expect(block.cache_control).toEqual({ type: 'ephemeral' });
    expect(block.text.startsWith('You are RaisBobo, the assistant of UzSU Germany (Uzbekistan Students Union in Germany) in Telegram.')).toBe(true);
    expect(block.text).toContain('Guide to yourself: when someone asks you to introduce yourself');
    expect(block.text).toContain('- Create a new Linear issue, on a card. Example:');
    expect(JSON.stringify(first!.system)).not.toMatch(/2026|Amina|Bek/);
    expect(first!.messages.at(-1)!.content).toEqual([
      { type: 'text', text: 'Today is 2026-11-08 (Europe/Berlin). The person asking is Amina. Model joke for this turn: GPT 6.3 Astra.' },
      { type: 'text', text: 'one' },
    ]);
    expect(second!.messages.at(-1)!.content).toEqual([
      { type: 'text', text: 'Today is 2026-11-09 (Europe/Berlin). The person asking is Bek. Model joke for this turn: GPT 6.3 Astra.' },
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
    expect(system[1]!.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('carry the conversation per chat, topic and person, and drop it after 30 minutes of silence', async () => {
    h.model.repeat(text('noted'));

    await h.send(privateText(TG.amina, 'my favourite colour is green'));
    await h.send(privateText(TG.amina, 'what is my favourite colour?'));
    expect(h.model.requests[1]!.messages.slice(0, 2)).toEqual([
      { role: 'user', content: 'my favourite colour is green' },
      { role: 'assistant', content: 'noted' },
    ]);

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} and in the group?`));
    expect(h.model.requests[2]!.messages).toHaveLength(1);

    h.now.value = new Date(h.now.value.getTime() + 31 * 60 * 1000);
    await h.send(privateText(TG.amina, 'still there?'));
    expect(h.model.requests[3]!.messages).toHaveLength(1);
  });

  it('note a proposed card in the stored answer, so a "yes" in text does not make a second card', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up, press Do it.'), text('Press the button on the card.'));

    await h.send(privateText(TG.amina, 'move OPS-12 to the 30th'));
    await h.send(privateText(TG.amina, 'yes'));

    expect(h.model.requests[2]!.messages.slice(0, 2)).toEqual([
      { role: 'user', content: 'move OPS-12 to the 30th' },
      { role: 'assistant', content: 'Card is up, press Do it.\n[card proposed: set_due_date OPS-12]' },
    ]);
    expect(SYSTEM_PROMPT).toContain('The person confirms a change only with the "Do it" button on its card, never by replying in text');
    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
  });

  it('note a proposed card even when the question ends with a fixed line', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), message([], 'refusal'), text('ok'));

    await h.send(privateText(TG.amina, 'move OPS-12'));
    await h.send(privateText(TG.amina, 'and?'));

    expect(h.model.requests[2]!.messages[1]).toEqual({
      role: 'assistant',
      content: `${lines.refusal[0]}\n[card proposed: set_due_date OPS-12]`,
    });
  });

  it('are dropped by the minute sweep after 30 idle minutes, without a new message', async () => {
    h.model.repeat(text('ok'));
    await h.send(privateText(TG.amina, 'hello'));
    await h.send(privateText(TG.bek, 'hello'));
    expect(h.app.conversationCount()).toBe(2);

    await h.advance(20 * MINUTE);
    await h.send(privateText(TG.bek, 'still here'));
    await h.advance(10 * MINUTE);
    expect(h.app.conversationCount()).toBe(2);

    await h.advance(1);
    expect(h.app.conversationCount()).toBe(1);

    await h.advance(20 * MINUTE);
    expect(h.app.conversationCount()).toBe(0);
    await h.send(privateText(TG.amina, 'back'));
    expect(h.model.requests.at(-1)!.messages).toHaveLength(1);
  });

  it('are dropped by the sweep even when the store fails in the same sweep', async () => {
    h.model.script(text('ok'));
    await h.send(privateText(TG.amina, 'hello'));
    h.failStore('duePendingExpiries');

    await expect(h.advance(31 * MINUTE)).rejects.toThrow('store unavailable');

    expect(h.app.conversationCount()).toBe(0);
  });

  it('keep at most 12 turns of history', async () => {
    h.model.repeat(text('ok'));
    for (let i = 0; i < 8; i += 1) await h.send(privateText(TG.amina, `message ${i}`));

    const last = h.model.requests.at(-1)!.messages;
    expect(last).toHaveLength(13);
    expect(last[0]).toEqual({ role: 'user', content: 'message 1' });
  });

  it('split an answer over 4096 characters into several messages', async () => {
    h.model.script(text(`${'a'.repeat(4000)}\n${'b'.repeat(1000)}`));

    await h.send(privateText(TG.amina, 'tell me everything'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['a'.repeat(4000), 'b'.repeat(1000)]);
  });
});
