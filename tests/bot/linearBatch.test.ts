import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { LinearError, type LinearIssue, type LinearUser } from '../../src/linear/types';
import { toast } from '../../src/copy';
import { parseCallbackData } from '../../src/services/actions';
import { executeAction, payloadSchema } from '../../src/tools/actions';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { bareTools, text, tool, type ScriptedModel } from '../helpers/fakeModel';
import { FakeLinear, TEAMS, USERS } from '../helpers/fakeLinear';
import { BOT_MENTION, callback, groupChat, groupText, privateText, confirmLabel } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const NAMES = ['Ana', 'Bek', 'Cem', 'Dina', 'Eli', 'Fay', 'Gus'] as const;

/** Adds an issue to the fake Operations team so a test can use its own identifier. */
function addIssue(target: Harness, identifier: string, title: string, dueDate: string | null): void {
  const team = target.linear.teams[0]!;
  const state = target.linear.states['team-ops']!.find((candidate) => candidate.id === 'ops-todo')!;
  const issue: LinearIssue = {
    id: `issue-${identifier}`,
    identifier,
    title,
    url: `https://linear.app/example/issue/${identifier}`,
    dueDate,
    updatedAt: '2026-11-01T10:00:00.000Z',
    team,
    state,
    assigneeId: 'lu-amina',
    assigneeName: 'Amina K.',
    assigneeEmail: 'amina@uzsu.example',
    description: null,
  };
  target.linear.issues.push(issue);
}

function createdTitles(target: Harness): string[] {
  return target.linear.mutations.flatMap((mutation) => (mutation.method === 'createIssue' ? [(mutation.args[0] as { title: string }).title] : []));
}

describe('linear_batch for an exec', () => {
  it('posts seven create steps as one card with seven lines, creates seven issues on one press, and shows seven results', async () => {
    h.linear.users.push({ id: 'lu-ana', name: 'Ana', email: 'ana@uzsu.example' });
    const steps = NAMES.map((name) => ({ action: 'create', team: 'OPS', title: `Homework for ${name}`, due_date: '2026-12-22' }));
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Create the homework issues for the seven circle members.'));

    const cards = h.tg.cardsIn(TG.amina.id);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card.text).toBe(
      [
        '7 new tasks',
        'Operations · column Todo',
        '1. Homework for Ana',
        'Tue 22 Dec',
        '2. Homework for Bek',
        'Tue 22 Dec',
        '3. Homework for Cem',
        'Tue 22 Dec',
        '4. Homework for Dina',
        'Tue 22 Dec',
        '5. Homework for Eli',
        'Tue 22 Dec',
        '6. Homework for Fay',
        'Tue 22 Dec',
        '7. Homework for Gus',
        'Tue 22 Dec',
      ].join('\n'),
    );
    expect(card.buttons.map((button) => button.text)).toEqual(['✅ Create 7', 'Cancel']);
    expect(h.linear.mutations).toEqual([]);

    await h.press(TG.amina, card, confirmLabel(card));

    expect(createdTitles(h)).toEqual(NAMES.map((name) => `Homework for ${name}`));
    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text).toBe(NAMES.map((name, index) => `Created OPS-${101 + index}: Homework for ${name}.`).join('\n'));
    expect(shown.buttons.map((button) => button.text)).toEqual(['Open OPS-101', 'Open OPS-102', 'Open OPS-103', 'Open OPS-104', 'Open OPS-105']);
  });

  it('says on the card of seven steps what is not on it, sends no other message, and still says it once done', async () => {
    const steps = NAMES.map((name) => ({ action: 'create', team: 'OPS', title: `Homework for ${name}`, due_date: '2026-12-22' }));
    h.model.script(
      tool('linear_batch', { steps, not_included: 'adding Hana to Linear, she was invited yesterday' }),
      text('Not done: adding Hana to Linear, she was invited yesterday.'),
    );
    await h.send(privateText(TG.amina, 'Create the homework issues for the seven circle members and add Hana to Linear.'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(h.tg.textsTo(TG.amina.id)).toEqual([card.text]);
    expect(card.text.split('\n').slice(-2)).toEqual(['Tue 22 Dec', 'Not included: adding Hana to Linear, she was invited yesterday']);

    await h.press(TG.amina, card, confirmLabel(card));

    expect(h.tg.message(TG.amina.id, card.messageId).text.split('\n').slice(-2)).toEqual(['Created OPS-107: Homework for Gus.', 'Not included: adding Hana to Linear, she was invited yesterday']);
  });

  it('sends nothing beside the card when the only call that failed was made again and went through', async () => {
    const steps = ['Tea', 'Hall'].map((title) => ({ action: 'create', team: 'OPS', title, no_due_date: true }));
    h.model.script(tool('linear_batch', { steps, not_included: 'n'.repeat(301) }), tool('linear_batch', { steps, not_included: 'the budget' }), text('Not done: the budget.'));
    await h.send(privateText(TG.amina, 'Tea, hall and the budget.'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([h.tg.cardsIn(TG.amina.id)[0]!.text]);
  });

  it('shows the note on what is not on the card without its address, its link not to be opened and its markup as text', async () => {
    const steps = ['Tea', 'Hall'].map((title) => ({ action: 'create', team: 'OPS', title, no_due_date: true }));
    h.model.script(tool('linear_batch', { steps, not_included: 'the invite of guest@example.test,\nsee <b>https://a.bc</b>' }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Tea, hall and the invite.'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text.split('\n').at(-1)).toBe('Not included: the invite of [redacted email] see <b>https[:]//a[.]bc</b>');
    expect(card.html.split('\n').at(-1)).toBe('Not included: the invite of [redacted email] see &lt;b&gt;https[:]//a[.]bc&lt;/b&gt;');
  });

  it('takes a note of 300 characters on what is not on the card and posts no card for one of 301', async () => {
    const steps = ['Tea', 'Hall'].map((title) => ({ action: 'create', team: 'OPS', title, no_due_date: true }));
    h.model.script(tool('linear_batch', { steps, not_included: 'n'.repeat(301) }), tool('linear_batch', { steps, not_included: 'm'.repeat(300) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Tea, hall and the rest.'));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text.split('\n').at(-1))).toEqual([`Not included: ${'m'.repeat(300)}`]);
  });

  it('runs a create, an update and a comment from one card in order', async () => {
    addIssue(h, 'OPS-12', 'Book the hall', '2026-11-10');
    addIssue(h, 'OPS-13', 'Order tea', null);
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'create', team: 'OPS', title: 'Print posters' },
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-22' },
          { action: 'comment', identifier: 'OPS-13', text: 'Tea is ordered.' },
        ],
      }),
      text('Card is waiting.'),
    );
    await h.send(privateText(TG.amina, 'Create the poster task, move the hall to the 22nd, and tell OPS-13 the tea is ordered.'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toBe(
      [
        '3 Linear changes',
        '1. Create Print posters',
        'no date · Operations · column Todo',
        '2. Change OPS-12 Book the hall for the winter meetup',
        'Move due date to 22 Nov (was 20 Nov)',
        '3. Comment on OPS-13 Order tea for the meetup (assigned to Bek)',
        'Tea is ordered.',
      ].join('\n'),
    );
    expect(card.html).toBe(
      [
        '3 Linear changes',
        '1. Create <b>Print posters</b>',
        'no date · Operations · column Todo',
        '2. Change <a href="https://linear.app/example/issue/OPS-12">OPS-12</a> <b>Book the hall for the winter meetup</b>',
        'Move due date to 22 Nov (was 20 Nov)',
        '3. Comment on <a href="https://linear.app/example/issue/OPS-13">OPS-13</a> <b>Order tea for the meetup</b> (assigned to Bek)',
        '<blockquote expandable>Tea is ordered.</blockquote>',
      ].join('\n'),
    );
    expect(card.buttons.map((button) => button.text)).toEqual(['✅ Do 3', 'Cancel']);

    await h.press(TG.amina, card, confirmLabel(card));

    expect(h.linear.mutations).toEqual([
      { method: 'createIssue', args: [{ teamId: 'team-ops', title: 'Print posters', description: 'Requested by Amina through RaisBobo.', stateId: 'ops-todo' }] },
      { method: 'addComment', args: ['issue-OPS-101', 'Log: Amina asked to create this issue. Done.'] },
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-22' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to update deadline from 2026-11-20 to 2026-11-22. Done.'] },
      { method: 'addComment', args: ['issue-OPS-13', 'RaisBobo, for Amina:\n\nTea is ordered.'] },
    ]);
    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text).toBe('Created OPS-101: Print posters.\nDue date of OPS-12 moved to 22 Nov.\nComment added to OPS-13.');
    expect(shown.buttons.map((button) => button.text)).toEqual(['Open OPS-101', 'Open OPS-12', 'Open OPS-13']);
  });

  it('keeps the steps that resolve on the card and names by its words the one whose team is unknown', async () => {
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'create', team: 'OPS', title: 'Homework for Bek', assignee: 'Bek', no_due_date: true },
          { action: 'create', team: 'Space', title: 'Homework for Zorro', no_due_date: true },
          { action: 'create', team: 'OPS', title: 'Homework for Amina', assignee: 'Amina', no_due_date: true },
        ],
      }),
      text('Written by the model.'),
    );
    await h.send(privateText(TG.amina, 'Homework for Bek, Zorro and Amina.'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toBe(
      ['2 new tasks', 'Operations · column Todo', '1. Homework for Bek', 'Bek · no date', '2. Homework for Amina', 'Amina · no date'].join('\n'),
    );
    expect(h.tg.textsTo(TG.amina.id)[1]).toBe('Not done: create "Homework for Zorro": no team "Space"');
    expect(JSON.parse(h.model.toolResults(1)[0]!.content as string)).toMatchObject({
      not_on_card: ['Not done: create "Homework for Zorro": no team "Space"'],
      hints: ['call list_teams for the keys'],
    });
  });

  it('creates every issue once when Do it is pressed twice', async () => {
    const steps = NAMES.slice(0, 3).map((name) => ({ action: 'create', team: 'OPS', title: `Homework for ${name}` }));
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Homework for three.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;

    await h.press(TG.amina, card, confirmLabel(card));
    await h.press(TG.amina, card, confirmLabel(card));

    expect(createdTitles(h)).toEqual(['Homework for Ana', 'Homework for Bek', 'Homework for Cem']);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Created OPS-101: Homework for Ana.\nCreated OPS-102: Homework for Bek.\nCreated OPS-103: Homework for Cem.');
  });

  it('stops at a network error on step 2 of 3: step 3 is not run, the card ends interrupted, and every step has an audit row', async () => {
    const steps = NAMES.slice(0, 3).map((name) => ({ action: 'create', team: 'OPS', title: `Homework for ${name}` }));
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Homework for three.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const create = h.linear.createIssue.bind(h.linear);
    h.linear.createIssue = async (input) => {
      if (input.title === 'Homework for Bek') {
        h.linear.mutations.push({ method: 'createIssue', args: [input] });
        throw new LinearError('socket hang up', 'NETWORK');
      }
      return create(input);
    };

    await h.press(TG.amina, card, confirmLabel(card));

    expect(createdTitles(h)).toEqual(['Homework for Ana', 'Homework for Bek']);
    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text).toBe(
      'Homework for Bek: ⚠️ Linear did not confirm. Check the issue before retrying.\nCreated OPS-101: Homework for Ana.\nNot changed: Homework for Cem',
    );
    expect(shown.buttons).toEqual([{ text: 'Open OPS-101', url: 'https://linear.app/example/issue/OPS-101' }]);
    const id = parseCallbackData(card.buttons[0]!.data!)!.id;
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect(await h.actionLog()).toEqual([
      { telegramUserId: TG.amina.id, kind: 'linear_batch', linearIdentifier: 'OPS-101', outcome: 'done' },
      { telegramUserId: TG.amina.id, kind: 'linear_batch', linearIdentifier: null, outcome: 'failed' },
      { telegramUserId: TG.amina.id, kind: 'linear_batch', linearIdentifier: null, outcome: 'interrupted' },
    ]);
  });

  it('shows each create description and each comment in full on the pending card, and the replied-message line', async () => {
    addIssue(h, 'OPS-13', 'Order tea', null);
    const comment = `The tea for the evening is ordered from the shop on the corner, ${'and it arrives on Friday morning '.repeat(3).trim()}. <b>Bring cups</b>.`;
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'create', team: 'OPS', title: 'Print posters', description: 'A3, colour.\nFifty copies & a proof first.', from_reply: true },
          { action: 'comment', identifier: 'OPS-13', text: comment },
        ],
      }),
      text('Card is waiting.'),
    );
    const reply = { message_id: 311, date: 1_700_000_000, chat: groupChat(GROUP_ID), from: TG.bek, text: 'Posters and tea' };
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} do these`, { reply_to_message: reply }));

    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    expect(card.text).toBe(
      [
        '2 Linear changes',
        '1. Create Print posters',
        'no date · Operations · column Todo · from the replied message',
        'A3, colour.',
        'Fifty copies & a proof first.',
        '2. Comment on OPS-13 Order tea for the meetup (assigned to Bek)',
        comment,
      ].join('\n'),
    );
    expect(comment.length).toBeGreaterThan(80);
    expect(JSON.stringify(card)).not.toContain('t.me');
  });

  it('rejects an invite step in a batch without a card or a Linear write', async () => {
    h.linear.users.push({ id: 'lu-malika', name: 'Malika Linear', email: 'malika@example.test' });
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'create', team: 'OPS', title: 'Homework' },
          { action: 'invite', person: 'malika@example.test', team: 'OPS' },
        ],
      }),
      text('No card.'),
    );
    await h.send(privateText(TG.amina, 'Create the homework issue and invite Malika.'));

    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.model.toolResults(1)[0]!.is_error).toBe(true);
    expect(h.linear.mutations).toEqual([]);
  });
});

/** A harness whose exec group has TG.member as an officer linked to Linear user Olim, a member of the Operations team. */
async function officerHarness(): Promise<{ target: Harness; linear: FakeLinear; officer: typeof TG.member }> {
  const officer = TG.member;
  const olim: LinearUser = { id: 'lu-olim', name: 'Olim Linear', email: 'olim@uzsu.example' };
  const register: AccessRegister = {
    on: true,
    groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 200, maxAnswerTokens: 400 },
  };
  const linear = new FakeLinear({ users: [...USERS, olim], members: { 'team-ops': ['lu-amina', 'lu-olim'], 'team-it': ['lu-bek', 'lu-bot'] } });
  const target = await createHarness({ register, linearClient: linear });
  await target.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: officer.id, linearId: olim.id, source: 'card', now: target.now.value });
  return { target, linear, officer };
}

describe('a new task with an owner and no due date', () => {
  const task = { team: 'OPS', title: 'Print posters', assignee: 'Bek' };
  const askedOnce = async (name: string, input: unknown) => {
    h.model.script(tool(name, input), text('By when?'));
    await h.send(privateText(TG.amina, 'please'));
    return h.model.toolResults(1)[0]!;
  };

  it('posts no card and tells the model to ask by when', async () => {
    const result = await askedOnce('create_issue', task);

    expect(result.is_error).toBeFalsy();
    const body = JSON.parse(result.content as string) as { status: string; note: string };
    expect(body.status).toBe('not_proposed');
    expect(body.note).toContain('"By when?"');
    expect(body.note).toContain('without a date nobody is reminded');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.linear.mutations).toEqual([]);
  });

  it('posts the card when the asker has no date', async () => {
    await askedOnce('create_issue', { ...task, no_due_date: true });

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([expect.stringContaining('Print posters')]);
  });

  it('asks one question for a batch and posts no card, not even for its dated step', async () => {
    const result = await askedOnce('linear_batch', {
      steps: [
        { action: 'create', ...task },
        { action: 'create', ...task, title: 'Book the room' },
        { action: 'create', ...task, title: 'Order food', due_date: '2026-12-22' },
      ],
    });

    expect(JSON.parse(result.content as string)).toMatchObject({ status: 'not_proposed' });
    expect(h.model.toolResults(1)).toHaveLength(1);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });
});

describe('linear_batch for an officer', () => {
  it('stops before the third step when access is revoked after the second, and says so on the card', async () => {
    const { target, linear, officer } = await officerHarness();
    const create = linear.createIssue.bind(linear);
    linear.createIssue = async (input) => {
      const created = await create(input);
      if (input.title === 'Second') target.revoke(officer);
      return created;
    };
    target.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'create', team: 'OPS', title: 'First' },
          { action: 'create', team: 'OPS', title: 'Second' },
          { action: 'create', team: 'OPS', title: 'Third' },
        ],
      }),
      text('Done.'),
    );
    await target.send(groupText(officer, GROUP_ID, `${BOT_MENTION} please`));
    const card = target.tg.cardsIn(GROUP_ID)[0]!;

    await target.press(officer, card, confirmLabel(card));

    expect(linear.mutations.filter((mutation) => mutation.method === 'createIssue').map((mutation) => (mutation.args[0] as { title: string }).title)).toEqual(['First', 'Second']);
    expect(target.tg.message(GROUP_ID, card.messageId).text).toBe('Created OPS-101: First.\nCreated OPS-102: Second.\nNot changed: Third');
    expect(await target.actionLog()).toEqual([
      { telegramUserId: officer.id, kind: 'linear_batch', linearIdentifier: 'OPS-101', outcome: 'done' },
      { telegramUserId: officer.id, kind: 'linear_batch', linearIdentifier: 'OPS-102', outcome: 'done' },
      { telegramUserId: officer.id, kind: 'linear_batch', linearIdentifier: null, outcome: 'interrupted' },
    ]);
  });
});

describe('one task for several people', () => {
  const PEOPLE = ['Nodira', 'Farrux'];
  const step = (assignee: string) => ({ action: 'create', team: 'OPS', title: 'Prepare the hall', description: 'Chairs and sound.', due_date: '2026-12-22', priority: 'high', assignee });

  /** Puts the two people into Linear, asks for the task for these names and returns the card, when one was posted. */
  async function asked(names: readonly string[] = PEOPLE, extra: Record<string, unknown> = {}) {
    for (const [index, name] of PEOPLE.entries()) h.linear.users.push({ id: `lu-part-${index}`, name, email: `part${index}@uzsu.example` });
    h.model.script(tool('linear_batch', { steps: names.map((name) => ({ ...step(name), ...extra })) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Nodira and Farrux, prepare the hall by 22 December.'));
    return h.tg.cardsIn(TG.amina.id)[0]!;
  }

  /** What each create sent: title, assignee, parent and whether it held a priority. */
  const sent = () =>
    h.linear.mutations.flatMap((mutation) => {
      if (mutation.method !== 'createIssue') return [];
      const { title, assigneeId, parentId, dueDate, priority } = mutation.args[0] as { title: string; assigneeId?: string; parentId?: string; dueDate?: string; priority?: number };
      return [{ title, assigneeId: assigneeId ?? null, parentId: parentId ?? null, dueDate, priority: priority ?? null }];
    });
  const main = { title: 'Prepare the hall', assigneeId: null, parentId: null, dueDate: '2026-12-22', priority: 2 };
  const part = (index: number) => ({ title: 'Prepare the hall', assigneeId: `lu-part-${index}`, parentId: 'issue-OPS-101', dueDate: '2026-12-22', priority: null });

  it('makes a main task for nobody first, then one part per person below it', async () => {
    const card = await asked();

    await h.press(TG.amina, card, '✅ Do it');

    expect(sent()).toEqual([main, part(0), part(1)]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Task created for Nodira and Farrux.\nOPS-101: Prepare the hall.');
  });

  it.each([
    [['Nodira', 'Farrux', 'Sevara'], 'Task created for Nodira, Farrux and Sevara.'],
    [['Nodira', 'Farrux', 'Sevara', 'Jasur'], 'Task created for Nodira, Farrux and 2 more.'],
  ])('names everyone on the result up to three people, and above that the first two and how many more: %j', async (names, said) => {
    names.forEach((name, index) => h.linear.users.push({ id: `lu-many-${index}`, name, email: `many${index}@uzsu.example` }));
    h.model.script(tool('linear_batch', { steps: names.map(step) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Prepare the hall by 22 December.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;

    await h.press(TG.amina, card, '✅ Do it');

    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`${said}\nOPS-101: Prepare the hall.`);
  });

  it('gives every part the labels of the main task, so that a task for leadership stays one on each', async () => {
    const labelled = new FakeLinear({ labels: { 'team-ops': [{ id: 'label-leadership', name: 'Leadership' }] } });
    h = { ...(await createHarness({ linearClient: labelled })), linear: labelled };
    const card = await asked(PEOPLE, { labels: ['Leadership'] });

    await h.press(TG.amina, card, '✅ Do it');

    expect(h.linear.mutations.flatMap((mutation) => (mutation.method === 'createIssue' ? [(mutation.args[0] as { labelIds?: string[] }).labelIds] : []))).toEqual([['label-leadership'], ['label-leadership'], ['label-leadership']]);
  });

  it('keeps the card waiting when a part fails, and Try again makes only that one below the same main task', async () => {
    const card = await asked();
    const create = h.linear.createIssue.bind(h.linear);
    let refuse = true;
    h.linear.createIssue = (input, authorize) => {
      if (refuse && input.assigneeId === 'lu-part-0') h.linear.failOn.createIssue = new LinearError('issueCreate was not successful', 'REJECTED', { notLanded: true });
      return create(input, authorize);
    };

    const messages = h.tg.callsOf('sendMessage').length;
    await h.press(TG.amina, card, '✅ Do it');
    await h.app.idle();

    const waiting = h.tg.message(TG.amina.id, card.messageId);
    expect(waiting.text).toBe('Not everyone has OPS-101\nPrepare the hall\nOperations · due Tue 22 Dec\nMissing: Nodira');
    // The card says it all: no message beside it.
    expect(h.tg.callsOf('sendMessage')).toHaveLength(messages);
    expect(waiting.buttons.map((button) => button.text)).toEqual(['Try again', 'Cancel']);
    expect(sent()).toHaveLength(3);
    // The main task is noted as one for several people, and this card still owes it a part.
    expect(await h.rawStore.getSharedTask('issue-OPS-101')).toMatchObject({ askerId: TG.amina.id, identifier: 'OPS-101', title: 'Prepare the hall', chatId: null });
    expect(await h.rawStore.partsCardOpen(TG.amina.id, 'issue-OPS-101', h.now.value)).toBe(true);

    refuse = false;
    const before = h.linear.sentIds.length;
    await h.press(TG.amina, waiting, 'Try again');

    // One create is sent, not the ones already made under their old ids.
    expect(h.linear.sentIds.slice(before)).toHaveLength(1);
    expect(sent().slice(3)).toEqual([part(0)]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Task created for Nodira and Farrux.\nOPS-101: Prepare the hall.');
    expect(await h.rawStore.partsCardOpen(TG.amina.id, 'issue-OPS-101', h.now.value)).toBe(false);
  });

  it('finds the write of a part again after a card was cut off while the part was on its way', async () => {
    const card = await asked();
    const keys: string[] = [];
    const openWriteId = h.rawStore.openWriteId.bind(h.rawStore);
    h.rawStore.openWriteId = (query) => {
      keys.push(query.writeKey);
      return openWriteId(query);
    };
    const create = h.linear.createIssue.bind(h.linear);
    let partId: string | undefined;
    let landed!: () => void;
    const sent = new Promise<void>((resolve) => (landed = resolve));
    h.linear.createIssue = async (input, authorize) => {
      const made = await create(input, authorize);
      if (input.assigneeId !== 'lu-part-0') return made;
      partId = input.id;
      landed();
      // The process stops here: no answer ever comes.
      return new Promise(() => undefined);
    };
    void h.press(TG.amina, card, '✅ Do it');
    await sent;
    // What the run asked the store for: the main task, then the first part.
    const [, partKey] = keys;

    const restarted = await createHarness({ store: h.rawStore, linearClient: h.linear, clock: h.now });
    await restarted.app.recover();

    expect(await h.rawStore.openWriteId({ telegramUserId: TG.amina.id, writeKey: partKey!, since: new Date(0) })).toBe(partId);
  });

  it.each([
    ['on the way to the second part', 'Farrux', 'Task created for Nodira and Farrux.\nOPS-101: Prepare the hall.'],
    ['before the row of the task was written', 'Nodira, Farrux', 'Task created for Nodira and Farrux.\nOPS-101: Prepare the hall.'],
  ])('waits again when the process died below the main task %s, and Try again makes only what is missing', async (where, missing, done) => {
    const card = await asked();
    const create = h.linear.createIssue.bind(h.linear);
    const note = h.rawStore.addSharedTask.bind(h.rawStore);
    let reached!: () => void;
    const stopped = new Promise<void>((resolve) => (reached = resolve));
    // The process stops here: no answer ever comes.
    const never = (): Promise<never> => {
      reached();
      return new Promise(() => undefined);
    };
    if (where === 'before the row of the task was written') h.rawStore.addSharedTask = never;
    else h.linear.createIssue = (input, authorize) => (input.assigneeId === 'lu-part-1' ? never() : create(input, authorize));
    void h.press(TG.amina, card, '✅ Do it');
    await stopped;
    h.linear.createIssue = create;
    h.rawStore.addSharedTask = note;

    const restarted = await createHarness({ store: h.rawStore, linearClient: h.linear, clock: h.now, world: h.tg.world });
    await restarted.app.recover();

    const waiting = restarted.tg.message(TG.amina.id, card.messageId);
    expect(waiting.text).toBe(`Not everyone has OPS-101\nPrepare the hall\nOperations · due Tue 22 Dec\nMissing: ${missing}`);
    expect(waiting.buttons.map((button) => button.text)).toEqual(['Try again', 'Cancel']);

    await restarted.press(TG.amina, waiting, 'Try again');

    expect(sent()).toEqual([main, part(0), part(1)]);
    expect(restarted.tg.message(TG.amina.id, card.messageId).text).toBe(done);
    expect(await h.rawStore.getSharedTask('issue-OPS-101')).toMatchObject({ askerId: TG.amina.id, identifier: 'OPS-101', title: 'Prepare the hall' });
  });

  it('does not replace a half-made card for a typed change, and says that Try again makes the rest', async () => {
    const card = await asked();
    const create = h.linear.createIssue.bind(h.linear);
    let refuse = true;
    h.linear.createIssue = (input, authorize) => {
      if (refuse && input.assigneeId === 'lu-part-0') h.linear.failOn.createIssue = new LinearError('issueCreate was not successful', 'REJECTED', { notLanded: true });
      return create(input, authorize);
    };
    await h.press(TG.amina, card, '✅ Do it');
    refuse = false;
    h.model.script(tool('linear_batch', { steps: PEOPLE.map((name) => ({ ...step(name), due_date: '2026-12-23' })) }), text('OPS-101 exists, Try again makes the rest.'));

    await h.send(privateText(TG.amina, 'No, make it 23 December.'));

    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
    expect(h.model.toolResults(h.model.requests.length - 1).at(-1)!.content).toContain('No new card was made. OPS-101 exists in Linear');
    const waiting = h.tg.message(TG.amina.id, card.messageId);
    expect(waiting.buttons.map((button) => button.text)).toEqual(['Try again', 'Cancel']);

    await h.press(TG.amina, waiting, 'Try again');

    expect(sent().filter(({ assigneeId }) => assigneeId === null)).toEqual([main]);
  });

  it('makes no part when the main task fails, and all of it at Try again, which is not offered once its row could not be stored', async () => {
    const card = await asked();
    const create = h.linear.createIssue.bind(h.linear);
    let refuse = true;
    h.linear.createIssue = (input, authorize) => {
      if (refuse) h.linear.failOn.createIssue = new LinearError('issueCreate was not successful', 'REJECTED', { notLanded: true });
      return create(input, authorize);
    };

    await h.press(TG.amina, card, '✅ Do it');

    expect(sent()).toEqual([main]);
    const waiting = h.tg.message(TG.amina.id, card.messageId);
    expect(waiting.text).toBe('The task was not made\nPrepare the hall\nOperations · due Tue 22 Dec\nMissing: Nodira, Farrux');

    refuse = false;
    await h.press(TG.amina, waiting, 'Try again');

    expect(sent().slice(1)).toEqual([main, part(0), part(1)]);

    // Not offered again once the row of the main task could not be stored.
    h = await createHarness();
    const unstored = await asked();
    h.rawStore.addSharedTask = () => Promise.reject(new Error('the store is away'));
    h.failStore('logAction', 1);

    await h.press(TG.amina, unstored, '✅ Do it');

    const ended = h.tg.message(TG.amina.id, unstored.messageId);
    expect(ended.text).toContain('OPS-101');
    expect(ended.buttons.map((button) => button.text)).not.toContain('Try again');
    expect(sent()).toEqual([main]);
  });

  it('makes the main task once when its answer was lost and the card is pressed again, with no part while it lies where the asker may not see it', async () => {
    const card = await asked();
    h.linear.loseNextAnswer = true;

    await h.press(TG.amina, card, '✅ Do it');
    await h.press(TG.amina, h.tg.message(TG.amina.id, card.messageId), 'Try again');
    await h.press(TG.amina, card, '✅ Do it');

    expect(sent()).toEqual([main, part(0), part(1)]);
    expect(new Set(h.linear.sentIds).size).toBe(3);

    const { target, linear, officer } = await officerHarness();
    const ask = async () => {
      target.model.script(tool('linear_batch', { steps: ['Olim Linear', 'Amina'].map(step) }), text('Card is waiting.'));
      await target.send(privateText(officer, 'prepare the hall'));
      return target.tg.cardsIn(officer.id).at(-1)!;
    };
    const shown = (messageId: number) => target.tg.message(officer.id, messageId);
    const creates = () => linear.mutations.filter(({ method }) => method === 'createIssue').length;
    const first = await ask();
    linear.loseNextAnswer = true;
    await target.press(officer, first, '✅ Do it');
    const issue = linear.made.get('issue-OPS-101')!;
    const { team } = issue;
    issue.team = linear.teams[1]!;
    await target.press(officer, shown(first.messageId), 'Try again');

    expect(shown(first.messageId).text).toContain('is not one of your Linear teams now');
    expect(JSON.stringify(shown(first.messageId))).not.toContain('OPS-101');
    expect(creates()).toBe(1);

    // Back in the team, the same request finds it and makes the parts.
    issue.team = team;
    const second = await ask();
    await target.press(officer, second, '✅ Do it');
    expect(shown(second.messageId).text).toContain('OPS-101: Prepare the hall.');
    expect(creates()).toBe(3);
  });

  it('names somebody without a Linear account on the card and gives them no part', async () => {
    h = await createHarness({ people: [{ name: 'Temur', telegramId: 4242, linearEmail: 'temur@uzsu.example' }] });

    const card = await asked([...PEOPLE, 'Temur']);

    expect(card.text.split('\n').at(-1)).toBe('Not included: Temur has no Linear account here');
    await h.press(TG.amina, card, '✅ Do it');
    expect(sent()).toEqual([main, part(0), part(1)]);
  });

  it('refuses the whole task of an officer when one person is outside their team, and writes nothing', async () => {
    const { target, linear, officer } = await officerHarness();
    target.model.script(tool('linear_batch', { steps: ['Olim Linear', 'Amina', 'Bek'].map(step) }), text('Bek is not in your team.'));

    await target.send(groupText(officer, GROUP_ID, `${BOT_MENTION} prepare the hall`));

    expect(target.model.toolResults(1)[0]!.content).toContain('Bek is not a member of team Operations');
    expect(target.tg.cardsIn(GROUP_ID)).toEqual([]);
    expect(linear.mutations).toEqual([]);
  });

  it('writes nothing for an officer when one person left their team before the press', async () => {
    const { target, linear, officer } = await officerHarness();
    target.model.script(tool('linear_batch', { steps: ['Olim Linear', 'Amina'].map(step) }), text('Card is waiting.'));
    await target.send(groupText(officer, GROUP_ID, `${BOT_MENTION} prepare the hall`));
    const card = target.tg.cardsIn(GROUP_ID)[0]!;
    linear.members['team-ops'] = ['lu-olim'];

    await target.press(officer, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
  });

  it('runs a card stored without a main task as separate tasks', async () => {
    const card = await asked();
    const row = (await h.rawStore.getPendingByCardMessage(TG.amina.id, card.messageId))!;
    const { main: _main, ...stored } = row.payload as Record<string, unknown>;
    await h.rawStore.claimPending(row.id, h.now.value, stored);
    await h.rawStore.releasePending(row.id);

    await h.press(TG.amina, card, '✅ Do it');

    expect(sent().map(({ assigneeId, parentId }) => ({ assigneeId, parentId }))).toEqual([
      { assigneeId: 'lu-part-0', parentId: null },
      { assigneeId: 'lu-part-1', parentId: null },
    ]);
  });
});

/** A line every paged step carries, so a few dozen steps fill more than one Telegram message. */
const DETAIL = 'Collect the signed forms from every circle member and file them in the shared folder before the meeting starts.';

function tasks(count: number, description?: string): { action: 'create'; team: string; title: string; description?: string }[] {
  return Array.from({ length: count }, (_, index) => ({ action: 'create', team: 'OPS', title: `Task ${index + 1}`, ...(description === undefined ? {} : { description }) }));
}

/** The step numbers a card page lists, from its "N. " line starts. */
function stepNumbers(pageText: string): number[] {
  return pageText.split('\n').flatMap((line) => {
    const match = /^(\d+)\. /.exec(line);
    return match ? [Number(match[1])] : [];
  });
}

/** Presses Next on the card until its last page, returning the text of every page in order. */
async function readPages(target: Harness, who: (typeof TG)[keyof typeof TG], first: { chatId: number; messageId: number }): Promise<string[]> {
  const pages: string[] = [];
  for (;;) {
    const shown = target.tg.message(first.chatId, first.messageId);
    pages.push(shown.text);
    if (!shown.buttons.some((button) => button.text === 'Next ›')) return pages;
    await target.press(who, shown, 'Next ›');
  }
}

describe('linear_batch card limit by tier', () => {
  it('puts 100 of 120 steps on an exec card, says 20 wait, and creates 100 issues on one press', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(120) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'A hundred and twenty tasks.'));

    const cards = h.tg.cardsIn(TG.amina.id);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.text.startsWith('100 new tasks')).toBe(true);
    expect(h.tg.textsTo(TG.amina.id)[1]).toBe('20 more changes are not on this card; send them in your next message.');

    await h.press(TG.amina, cards[0]!, confirmLabel(cards[0]!));

    expect(createdTitles(h)).toEqual(Array.from({ length: 100 }, (_, index) => `Task ${index + 1}`));
  });

  it('says once how many steps wait when the answer repeats it, and keeps the rest of the answer', async () => {
    const { target, officer } = await officerHarness();
    target.model.script(tool('linear_batch', { steps: tasks(14) }), text('The card holds 10 tasks because you are a member, so 4 tasks are not on it.\n\nThe festival is on 14 March.'));
    await target.send(groupText(officer, GROUP_ID, `${BOT_MENTION} please`));

    expect(target.tg.textsTo(GROUP_ID).at(-1)).toBe('4 more changes are not on this card; send them in your next message.\nThe festival is on 14 March.');
  });

  it.each([
    'Not done: OPS-5, the label "Events" does not fit that task.',
    'Not done: Schritt 3, der Status passt nicht zum Team.',
    'Задача «Забронировать зал»: исполнитель не местный.',
    'Not done: 3-qadam, nomi 200 belgiga sig‘madi.',
    'Tasks 11 to 14 did not fit on the card.',
    'Not done: 4 tasks are not on the card, they have no team.',
  ])('keeps a line that says something does not fit beside the note on the steps left: %s', async (line) => {
    const { target, officer } = await officerHarness();
    target.model.script(tool('linear_batch', { steps: tasks(14) }), text(`${line}\n\nThe festival is on 14 March.`));
    await target.send(groupText(officer, GROUP_ID, `${BOT_MENTION} please`));

    // A "Not done:" line may go out alone, without the text beside it.
    expect(target.tg.textsTo(GROUP_ID).at(-1)!.split('\n').slice(0, 2)).toEqual(['4 more changes are not on this card; send them in your next message.', line]);
  });

  it('tells the model that the bot adds the note on the steps left and that the answer must not mention them', async () => {
    const { target, officer } = await officerHarness();
    target.model.script(tool('linear_batch', { steps: tasks(14) }), text(''));
    await target.send(groupText(officer, GROUP_ID, `${BOT_MENTION} please`));

    expect(JSON.parse(target.model.toolResults(1)[0]!.content as string)).toEqual({
      status: 'awaiting_confirmation',
      not_on_card: ['4 more changes are not on this card; send them in your next message.'],
      note: 'The lines in not_on_card are added in front of your answer by the bot. Do not mention them: write nothing about steps that are not on the card, did not fit or were not done, how many they are, or how many steps a card holds. Something you did not put in the call yourself is said on the card when you gave it in not_included; when you did not, it gets its own "Not done:" line.',
    });
  });

  it('tells an officer the card limit without naming a group of people anywhere in the request', async () => {
    const { target, officer } = await officerHarness();
    target.model.script(text('Ready.'));
    await target.send(groupText(officer, GROUP_ID, `${BOT_MENTION} please`));

    const request = JSON.stringify(target.model.requests[0]);
    expect(request).toContain('The card holds the first 10 steps; the reply names any step');
    expect(request).toContain('You are talking with a UzSU officer');
    expect(request).toContain('Tell a limit as the limit itself, without saying what kind of person or account this is.');
    expect(request).not.toMatch(/for anyone else|ordinary UzSU member|is a member of UzSU|the member asking/);
  });

  it.each([
    'Not done: OPS-3 is not on the card, you have no access.',
    'Not done: 3 tasks are not on the card, they have no team.',
    'Task 3 is not on the card because it has no title.',
    'I left OPS-3 off the card: you have no access.',
  ])('keeps a reason that only shares the number of steps that wait: %s', async (line) => {
    const { target, officer } = await officerHarness();
    target.model.script(tool('linear_batch', { steps: tasks(13) }), text(`${line}\n\nThe other 3 are not on the card.`));
    await target.send(groupText(officer, GROUP_ID, `${BOT_MENTION} please`));

    expect(target.tg.textsTo(GROUP_ID).at(-1)).toBe(`3 more changes are not on this card; send them in your next message.\n${line}`);
  });

  it('says that 1 change waits in the singular', async () => {
    const { target, officer } = await officerHarness();
    target.model.script(tool('linear_batch', { steps: tasks(11) }), text('Card is waiting.'));

    await target.send(groupText(officer, GROUP_ID, `${BOT_MENTION} please`));

    expect(target.tg.textsTo(GROUP_ID).at(-1)).toBe('1 more change is not on this card; send it in your next message.');
  });

  it('puts 10 of 100 steps on an officer card and says 90 wait', async () => {
    const { target, linear, officer } = await officerHarness();
    target.model.script(tool('linear_batch', { steps: tasks(100) }), text('Card is waiting.'));
    await target.send(groupText(officer, GROUP_ID, `${BOT_MENTION} please`));

    const card = target.tg.cardsIn(GROUP_ID)[0]!;
    expect(card.text.startsWith('10 new tasks\nOperations · column Todo\n1. Task 1\nno date\n')).toBe(true);
    expect(card.text.endsWith('10. Task 10\nno date')).toBe(true);
    expect(card.buttons.map((button) => button.text)).toEqual(['✅ Create 10', 'Cancel']);
    expect(target.tg.textsTo(GROUP_ID).at(-1)).toBe('90 more changes are not on this card; send them in your next message.');

    await target.press(officer, card, confirmLabel(card));

    expect(linear.mutations.filter((mutation) => mutation.method === 'createIssue').map((mutation) => (mutation.args[0] as { title: string }).title)).toEqual(
      Array.from({ length: 10 }, (_, index) => `Task ${index + 1}`),
    );
  });

  it('gives a ten-step exec card no page buttons and no page line', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(10) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Ten tasks.'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text.split('\n')[0]).toBe('10 new tasks');
    expect(card.buttons.map((button) => button.text)).toEqual(['✅ Create 10', 'Cancel']);
  });
});

describe('linear_batch card pages', () => {
  it('shows page 1 with a Next button, shows page 2 on Next, and runs all 30 steps on Do it', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(30, DETAIL), not_included: 'the budget, it has no team' }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text.split('\n')[0]).toBe('30 new tasks · page 1 of 2');
    expect(card.text.split('\n').at(-1)).toBe('Not included: the budget, it has no team');
    expect(card.buttons.map((button) => button.text)).toEqual(['Next ›', '✅ Create 30', 'Cancel']);
    const first = stepNumbers(card.text);
    expect(first[0]).toBe(1);
    expect(first.length).toBeLessThan(30);

    await h.press(TG.amina, card, 'Next ›');

    const second = h.tg.message(TG.amina.id, card.messageId);
    expect(second.text.split('\n')[0]).toBe('30 new tasks · page 2 of 2');
    expect(stepNumbers(second.text)).toEqual(Array.from({ length: 30 - first.length }, (_, index) => first.length + index + 1));
    expect(second.text).toContain(DETAIL);
    expect(second.text.split('\n').at(-1)).toBe('Not included: the budget, it has no team');
    expect(second.buttons.map((button) => button.text)).toEqual(['‹ Previous', '✅ Create 30', 'Cancel']);
    expect(h.linear.mutations).toEqual([]);

    await h.press(TG.amina, second, confirmLabel(second));

    expect(createdTitles(h)).toEqual(Array.from({ length: 30 }, (_, index) => `Task ${index + 1}`));
    const done = h.tg.message(TG.amina.id, card.messageId);
    expect(done.text.split('\n').slice(0, 2)).toEqual(['Page 1 of 2', 'Created OPS-101: Task 1.']);
    expect(done.buttons.map((button) => button.text)).toEqual(['Next ›', 'Open OPS-101', 'Open OPS-102', 'Open OPS-103', 'Open OPS-104', 'Open OPS-105']);

    await h.press(TG.amina, done, 'Next ›');

    const last = h.tg.message(TG.amina.id, card.messageId);
    expect(last.text.split('\n')[0]).toBe('Page 2 of 2');
    expect(last.text.endsWith('Created OPS-130: Task 30.\nNot included: the budget, it has no team')).toBe(true);
    expect(last.buttons[0]!.text).toBe('‹ Previous');
  });

  it('stores the result of a long card in the row of the card in the main chat', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(30, DETAIL) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;

    await h.press(TG.amina, card, confirmLabel(card));

    expect((await h.rawStore.getChatMessage(TG.amina.id, null, card.messageId))?.text).toContain('Created OPS-101');
  });

  it('keeps every page of a card of link-heavy comments inside the message limit after the link rule, and lists every step once', async () => {
    addIssue(h, 'OPS-13', 'Order tea', null);
    const links = 'https://a.bc '.repeat(130).trim();
    const steps = Array.from({ length: 8 }, (_, index) => ({ action: 'comment', identifier: 'OPS-13', text: `Note ${index + 1} ${links}` }));
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Eight link notes.'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const pages = await readPages(h, TG.amina, card);

    expect(pages).toHaveLength(8);
    expect(pages.every((page) => page.length <= 4096)).toBe(true);
    expect(pages.flatMap((page) => stepNumbers(page))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(pages[0]).toContain('https[:]//a[.]bc');
  });

  it('keeps the pages of a run that stopped at step 47 of 60: steps 48 to 60 get interrupted audit rows and no issue or comment text stays stored', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(60, DETAIL) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Sixty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const create = h.linear.createIssue.bind(h.linear);
    h.linear.createIssue = async (input) => {
      if (input.title === 'Task 47') {
        h.linear.mutations.push({ method: 'createIssue', args: [input] });
        throw new LinearError('socket hang up', 'NETWORK');
      }
      return create(input);
    };

    await h.press(TG.amina, card, confirmLabel(card));

    expect(createdTitles(h)).toEqual(Array.from({ length: 47 }, (_, index) => `Task ${index + 1}`));
    const log = await h.actionLog();
    expect(log).toHaveLength(60);
    expect(log.filter((entry) => entry.outcome === 'done')).toHaveLength(46);
    expect(log.filter((entry) => entry.outcome === 'failed')).toEqual([{ telegramUserId: TG.amina.id, kind: 'linear_batch', linearIdentifier: null, outcome: 'failed' }]);
    expect(log.filter((entry) => entry.outcome === 'interrupted')).toHaveLength(13);
    const pages = await readPages(h, TG.amina, card);
    const shown = pages.join('\n');
    expect(shown).toContain('Task 47: ⚠️ Linear did not confirm. Check the issue before retrying.');
    expect(shown).toContain('Not changed: Task 48, Task 49');
    expect(shown.endsWith('Task 59, Task 60')).toBe(true);
    const id = parseCallbackData(card.buttons.find((button) => button.text === confirmLabel(card))!.data!)!.id;
    const row = await h.store.getPending(id);
    expect(row?.state).toBe('interrupted');
    expect(JSON.stringify(row?.payload)).not.toContain(DETAIL);
  });

  it('reports progress about every 10 steps of a long run, and no more often than every 2 seconds', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(60, DETAIL) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Sixty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const create = h.linear.createIssue.bind(h.linear);
    h.linear.createIssue = async (input) => {
      h.now.value = new Date(h.now.value.getTime() + 100);
      return create(input);
    };

    await h.press(TG.amina, card, confirmLabel(card));

    const edits = h.tg
      .callsOf('editMessageText')
      .filter((call) => call.payload.message_id === card.messageId)
      .map((call) => String(call.payload.text).replace(/<[^>]+>/g, ''));
    expect(edits.slice(0, 3)).toEqual(['60 Linear changes\n\nRunning: 10 of 60', '60 Linear changes\n\nRunning: 30 of 60', '60 Linear changes\n\nRunning: 50 of 60']);
    expect(edits).toHaveLength(4);
    expect(edits[3]!.split('\n').slice(0, 2)).toEqual(['Page 1 of 3', 'Created OPS-101: Task 1.']);
  });

  it('lets only the asker turn the pages of a card', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(30, DETAIL) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const next = card.buttons.find((button) => button.text === 'Next ›')!;

    await h.send(callback(TG.bek, TG.amina.id, next.data!, card.messageId));

    expect(h.tg.toasts.at(-1)).toBe(toast.notYours);
    expect(h.tg.message(TG.amina.id, card.messageId).text.split('\n')[0]).toBe('30 new tasks · page 1 of 2');
    expect(await h.actionLog()).toEqual([]);
  });
});

/** The access register of the exec group, with `exec` as its exec list. */
function execGroupRegister(exec: number[]): AccessRegister {
  return {
    on: true,
    groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
    exec,
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 200, maxAnswerTokens: 400 },
  };
}

describe('linear_batch access at the press', () => {
  it('cancels a 30-step card pressed by someone who is only an officer by then, and writes nothing to Linear', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(30) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text.startsWith('30 new tasks')).toBe(true);
    // The bot restarts with a register that no longer lists Amina as an exec; she is still in the exec group, so an officer.
    const linear = new FakeLinear({ users: USERS, members: { 'team-ops': ['lu-amina'] } });
    const after = await createHarness({ register: execGroupRegister([TG.bek.id]), store: h.rawStore, clock: h.now, world: h.tg.world, linearClient: linear });
    await after.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, linearId: 'lu-amina', source: 'card', now: after.now.value });

    await after.press(TG.amina, card, confirmLabel(card));

    expect(linear.mutations).toEqual([]);
    expect(after.tg.message(TG.amina.id, card.messageId).text).toBe('Cancelled.');
    const id = parseCallbackData(card.buttons.find((button) => button.text === confirmLabel(card))!.data!)!.id;
    expect((await after.store.getPending(id))?.state).toBe('cancelled');
    expect(await after.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'linear_batch', linearIdentifier: null, outcome: 'cancelled' }]);
  });

  it('shows no page of a waiting 30-step card to someone who is only an officer by then', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(30, DETAIL) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const linear = new FakeLinear({ users: USERS, members: { 'team-ops': ['lu-amina'] } });
    const after = await createHarness({ register: execGroupRegister([TG.bek.id]), store: h.rawStore, clock: h.now, world: h.tg.world, linearClient: linear });

    await after.press(TG.amina, card, 'Next ›');

    expect(after.tg.toasts.at(-1)).toBe(toast.stale);
    expect(after.tg.message(TG.amina.id, card.messageId).text.split('\n')[0]).toBe('30 new tasks · page 1 of 2');
  });

  it('stops before the write of the next step when the exec loses access while that step reads its issue', async () => {
    addIssue(h, 'OPS-13', 'Order tea', '2026-11-20');
    addIssue(h, 'OPS-14', 'Book hall', '2026-11-20');
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-14', due_date: '2026-11-30' },
        ],
      }),
      text('Card is waiting.'),
    );
    await h.send(privateText(TG.amina, 'Move three deadlines.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const read = h.linear.getIssue.bind(h.linear);
    h.linear.getIssue = async (issueId) => {
      if (issueId === 'issue-OPS-13') h.revoke(TG.amina);
      return read(issueId);
    };

    await h.press(TG.amina, card, confirmLabel(card));

    expect(h.linear.mutations.filter((mutation) => mutation.method === 'updateIssue').map((mutation) => mutation.args[0])).toEqual(['issue-OPS-12']);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Due date of OPS-12 moved to 30 Nov.\nNot changed: OPS-13, OPS-14');
    expect((await h.actionLog()).map((entry) => entry.outcome)).toEqual(['done', 'interrupted', 'interrupted']);
  });
});

describe('linear_batch step whose answer was lost', () => {
  /** A create of the title that is sent and then fails the way a lost answer does. */
  function loseAnswerOf(title: string): void {
    const create = h.linear.createIssue.bind(h.linear);
    h.linear.createIssue = async (input, authorize) => {
      if (input.title !== title) return create(input, authorize);
      h.linear.mutations.push({ method: 'createIssue', args: [input] });
      throw new LinearError('socket hang up', 'NETWORK', { mayHaveWritten: true });
    };
  }

  const THREE = [
    { action: 'create', team: 'OPS', title: 'First' },
    { action: 'create', team: 'OPS', title: 'Second' },
    { action: 'create', team: 'OPS', title: 'Third' },
  ];

  it('reports the create as not confirmed by its title, runs no later step, and never sends it again, even on another press', async () => {
    h.model.script(tool('linear_batch', { steps: THREE }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Three issues.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    loseAnswerOf('Second');

    const doData = card.buttons.find((button) => button.text === confirmLabel(card))!.data!;

    await h.press(TG.amina, card, confirmLabel(card));

    expect(createdTitles(h)).toEqual(['First', 'Second']);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(
      ['Second: not confirmed, it may already be in Linear. Check before asking again.', 'Created OPS-101: First.', 'Not changed: Third'].join('\n'),
    );
    const sentBefore = h.linear.mutations.length;

    await h.send(callback(TG.amina, card.chatId, doData, card.messageId));

    expect(h.tg.toasts.at(-1)).toBe(toast.handled);
    expect(h.linear.mutations).toHaveLength(sentBefore);
  });

  it('still reports a create refused with an explicit failure as failed, not as unknown', async () => {
    h.model.script(tool('linear_batch', { steps: THREE }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Three issues.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const create = h.linear.createIssue.bind(h.linear);
    h.linear.createIssue = async (input, authorize) => {
      if (input.title !== 'Second') return create(input, authorize);
      h.linear.mutations.push({ method: 'createIssue', args: [input] });
      throw new LinearError('issueCreate was not successful', 'REJECTED');
    };

    await h.press(TG.amina, card, confirmLabel(card));

    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(
      ['Second: ⚠️ Linear did not confirm. Check the issue before retrying.', 'Created OPS-101: First.', 'Not changed: Third'].join('\n'),
    );
  });
});

describe('linear_batch result pages stored with the finished row', () => {
  it('keeps the pages with the finished row, so Next works on the result of a run', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(30, DETAIL) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;

    await h.press(TG.amina, card, confirmLabel(card));

    const id = parseCallbackData(card.buttons.find((button) => button.text === confirmLabel(card))!.data!)!.id;
    const row = await h.store.getPending(id);
    expect(row?.state).toBe('done');
    expect(row?.payload).toMatchObject({ kind: 'batch_result' });
    expect(JSON.stringify(row?.payload)).not.toContain(DETAIL);
  });

  it('finishes the row and shows the first page without buttons when the combined result write fails', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(30, DETAIL) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    h.failStore('finishWithResult');

    await h.press(TG.amina, card, confirmLabel(card));

    const id = parseCallbackData(card.buttons.find((button) => button.text === confirmLabel(card))!.data!)!.id;
    expect(await h.store.getPending(id)).toMatchObject({ state: 'done', payload: {} });
    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text.split('\n').slice(0, 2)).toEqual(['Page 1 of 2', 'Created OPS-101: Task 1.']);
    expect(shown.buttons.map((button) => button.text)).toEqual(['Open OPS-101', 'Open OPS-102', 'Open OPS-103', 'Open OPS-104', 'Open OPS-105']);
  });

  it('names a not-confirmed step of a later page first on the first page when the combined result write fails', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(30, DETAIL) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const create = h.linear.createIssue.bind(h.linear);
    h.linear.createIssue = async (input, authorize) => {
      if (input.title !== 'Task 28') return create(input, authorize);
      h.linear.mutations.push({ method: 'createIssue', args: [input] });
      throw new LinearError('socket hang up', 'NETWORK', { mayHaveWritten: true });
    };
    h.failStore('finishWithResult');

    await h.press(TG.amina, card, confirmLabel(card));

    const shown = h.tg.message(TG.amina.id, card.messageId);
    const lines = shown.text.split('\n');
    expect(lines[0]).toBe('Page 1 of 2');
    expect(lines.filter((line) => line.startsWith('Created ')).length).toBe(27);
    expect(lines[1]).toBe('Task 28: not confirmed, it may already be in Linear. Check before asking again.');
    expect(shown.text.length).toBeLessThanOrEqual(4096);
  });

  it('binds the message sent when the card cannot be edited, so its page buttons keep working', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(30, DETAIL) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    h.tg.markGone(card.chatId, card.messageId);

    await h.press(TG.amina, card, confirmLabel(card));

    const resent = h.tg.cardsIn(TG.amina.id).at(-1)!;
    expect(resent.messageId).not.toBe(card.messageId);
    expect(resent.text.split('\n').slice(0, 2)).toEqual(['Page 1 of 2', 'Created OPS-101: Task 1.']);

    await h.press(TG.amina, resent, 'Next ›');

    const last = h.tg.message(TG.amina.id, resent.messageId);
    expect(last.text.split('\n')[0]).toBe('Page 2 of 2');
    expect(last.text.endsWith('Created OPS-130: Task 30.')).toBe(true);
  });
});

describe('linear_batch pages after the asker lost the exec tier', () => {
  it('shows no kept result page of a 30-step run to someone who is only an officer by then', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(30, DETAIL) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    await h.press(TG.amina, card, confirmLabel(card));
    const done = h.tg.message(TG.amina.id, card.messageId);
    expect(done.text.split('\n')[0]).toBe('Page 1 of 2');
    const linear = new FakeLinear({ users: USERS, members: { 'team-ops': ['lu-amina'] } });
    const after = await createHarness({ register: execGroupRegister([TG.bek.id]), store: h.rawStore, clock: h.now, world: h.tg.world, linearClient: linear });

    await after.press(TG.amina, done, 'Next ›');

    expect(after.tg.toasts.at(-1)).toBe(toast.stale);
    expect(after.tg.message(TG.amina.id, card.messageId).text.split('\n')[0]).toBe('Page 1 of 2');
  });

  it('answers a page press on a waiting 30-step card past its expiry as expired and leaves the card as it is', async () => {
    h.model.script(tool('linear_batch', { steps: tasks(30, DETAIL) }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    h.now.value = new Date(h.now.value.getTime() + 61 * 60 * 1000);

    await h.press(TG.amina, card, 'Next ›');

    expect(h.tg.toasts.at(-1)).toBe(toast.expired);
    expect(h.tg.message(TG.amina.id, card.messageId).text.split('\n')[0]).toBe('30 new tasks · page 1 of 2');
  });
});

describe('who a task is given to', () => {
  /** A person the register holds, with their account in Linear. The name there is another one, so only the e-mail or the register can find it. */
  async function known(name: string, id: string, telegramUsername?: string): Promise<void> {
    const email = `${id}@uzsu.example`;
    await h.rawStore.insertRegisterPerson({ name, email, ...(telegramUsername === undefined ? {} : { telegramUsername }), source: 'card', now: h.now.value });
    h.linear.users.push({ id: `lu-${id}`, name: id, email });
  }

  const toolError = (): string => (JSON.parse(h.model.toolResults(1)[0]!.content as string) as { error: string }).error;

  it.each([
    ['a full name, for a people.json entry that holds the first name only', 'Amina Karimova', 'lu-amina', true],
    ['a name only the register holds', 'Zarina Yusupova', 'lu-zed', false],
    ['the @username of a person only the register holds', '@zarina_y', 'lu-zed', false],
  ])('finds the account by %s', async (_, person, assigneeId, readsNames) => {
    await known('Zarina Yusupova', 'zed', 'zarina_y');
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters', assignee: person, no_due_date: true }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'a task please'));

    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id)[0]!, confirmLabel(h.tg.cardsIn(TG.amina.id)[0]!));

    expect(h.linear.mutations[0]).toMatchObject({ method: 'createIssue', args: [{ assigneeId }] });
    // The names in Linear are a read of every workspace, so they wait until the register has no account to give.
    expect(h.linear.reads.includes('listUsers')).toBe(readsNames);
  });

  it('refuses a name two people could carry and names both, without an address', async () => {
    await known('Samira Sabirova', 'samira-s');
    await known('Samira Kadyrova', 'samira-k');
    h.model.script(tool('assign', { identifier: 'OPS-12', person: 'Samira' }), text('Which Samira?'));

    await h.send(privateText(TG.amina, 'give OPS-12 to Samira'));

    expect(toolError()).toBe('Samira could be Samira Kadyrova or Samira Sabirova; find_people looks up names and @usernames');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('asks which one when a first name of people.json is also that of someone who could get the task, and only then', async () => {
    await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, source: 'people', now: h.now.value });
    await h.rawStore.insertRegisterPerson({ name: 'Bek Karimov', email: 'bek.k@uzsu.example', source: 'card', now: h.now.value });
    await h.rawStore.insertRegisterPerson({ name: 'Amina Sabirova', email: 'amina.s@uzsu.example', source: 'card', now: h.now.value });
    h.linear.users.push({ id: 'lu-amina-s', name: 'Amina Sabirova', email: 'amina.s@uzsu.example' });
    h.model.script(tool('assign', { identifier: 'OPS-12', person: 'Amina' }), text('Which Amina?'));
    await h.send(privateText(TG.amina, 'give OPS-12 to Amina'));

    expect(toolError()).toBe('Amina could be Amina (@aminak) or Amina Sabirova; find_people looks up names and @usernames');

    // The other Bek has no account in Linear.
    h.model.script(tool('assign', { identifier: 'OPS-13', person: 'Bek' }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'give OPS-13 to Bek'));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([expect.stringContaining('Assign to Bek')]);
  });

  it('says on a card with owners which task has nobody', async () => {
    const steps = [
      { action: 'create', team: 'OPS', title: 'Order badges', assignee: 'Bek', no_due_date: true },
      { action: 'create', team: 'OPS', title: 'Order tea', no_due_date: true },
    ];
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));

    await h.send(privateText(TG.amina, 'two tasks'));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual(['2 new tasks\nOperations · column Todo\n1. Order badges\nBek · no date\n2. Order tea\nnobody assigned · no date']);
  });

  it('never takes the account of a namesake with another surname', async () => {
    h.linear.users[0] = { id: 'lu-amina', name: 'Amina Sabirova', email: 'amina@uzsu.example' };
    h.model.script(tool('assign', { identifier: 'OPS-13', person: 'Amina Karimova' }), text('Not found.'));

    await h.send(privateText(TG.amina, 'give OPS-13 to Amina Karimova'));

    expect(toolError()).toBe('I could not find Amina Karimova among the people I know; find_people looks up names and @usernames');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('names the person on the card by the register name when Linear calls the account by its address', async () => {
    await known('Zarina Yusupova', 'zed');
    h.linear.users.at(-1)!.name = 'zed@uzsu.example';
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters', assignee: 'Zarina Yusupova', no_due_date: true }), text('Card is waiting.'));

    await h.send(privateText(TG.amina, 'a task please'));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual(['Create issue in Operations\n\nPrint posters\nZarina Yusupova\nColumn: Todo']);
  });

  /** Register names, Linear users and what comes of a written name: the name on the card, or the refusal. */
  type Case = [string, { register?: { name: string; email?: string; source?: 'telegram'; telegramId?: number; telegramUsername?: string }[]; linear?: { name: string; email: string }[]; written: string; given?: string; refused?: string }];
  const cases: Case[] = [
    ['someone only Linear knows', { linear: [{ name: 'Jasur Tursunov', email: 'j@x.example' }], written: 'Jasur Tursunov', given: 'jasur tursunov j@x.example' }],
    ['a name the register spells another way than Linear', { register: [{ name: 'Oyatulloh Rahimov', email: 'o@x.example' }], linear: [{ name: 'Oyatullo Rahimov', email: 'o@x.example' }], written: 'Oyatullo Rahimov', given: 'oyatulloh rahimov o@x.example' }],
    ['a person held under another address than in Linear', { register: [{ name: 'Umid Karimov', email: 'private@x.example' }], linear: [{ name: 'Umid Karimov', email: 'umid@x.example' }], written: 'Umid Karimov', given: 'umid karimov umid@x.example' }],
    ['the only one known by that first name', { register: [{ name: 'Umid', email: 'umid@x.example' }], linear: [{ name: 'Umid', email: 'umid@x.example' }], written: 'Umid Karimov', given: 'umid umid@x.example' }],
    ['a first name in Linear alone, when somebody else is known by it', { register: [{ name: 'Jasur Karimov' }], linear: [{ name: 'Jasur', email: 'j@x.example' }], written: 'Jasur', refused: 'Jasur could be Jasur or Jasur Karimov' }],
    ['a full name whose person has no account, never the account of a namesake', { register: [{ name: 'Jasur Karimov' }], linear: [{ name: 'Jasur', email: 'j@x.example' }], written: 'Jasur Karimov', refused: 'Jasur Karimov has no active account in that Linear workspace' }],
    ['a one-word name of the register, beside a longer one without an account', { register: [{ name: 'Jasur', email: 'j@x.example' }, { name: 'Jasur Karimov' }], linear: [{ name: 'Jasur', email: 'j@x.example' }], written: 'Jasur', given: 'jasur j@x.example' }],
    ['a @username whose person Linear holds under another address', { register: [{ name: 'Umid Karimov', telegramId: 5, telegramUsername: 'umid_a' }], linear: [{ name: 'Umid Karimov', email: 'umid@x.example' }], written: '@umid_a', given: 'umid karimov umid@x.example' }],
    ['a @username whose person has no account, never the account of somebody else of that name', { register: [{ name: 'Umid Karimov', telegramId: 5, telegramUsername: 'umid_a' }, { name: 'Umid Karimov Aliyevich', telegramId: 6, telegramUsername: 'umid_b', email: 'umid@x.example' }], linear: [{ name: 'Umid Karimov', email: 'umid@x.example' }], written: '@umid_a', refused: 'Umid Karimov has no active account in that Linear workspace' }],
    ['a @username whose person has no account, never one that a namesake with another Telegram account may hold', { register: [{ name: 'Umid Karimov', telegramId: 5, telegramUsername: 'umid_a' }, { name: 'Karimov Umid', telegramId: 6, telegramUsername: 'umid_b' }], linear: [{ name: 'Umid Karimov', email: 'umid@x.example' }], written: '@umid_a', refused: 'Umid Karimov has no active account in that Linear workspace' }],
    ['a @username whose person has no account, beside a longer name in Linear', { register: [{ name: 'Umid Karimov', telegramId: 5, telegramUsername: 'umid_a' }], linear: [{ name: 'Umid Karimov Aliyevich', email: 'umid@x.example' }], written: '@umid_a', refused: 'Umid Karimov has no active account in that Linear workspace' }],
    ['two people of one full name with their own Telegram accounts, one of them in Linear', { register: [{ name: 'Umid Karimov', telegramId: 5 }, { name: 'Karimov Umid', telegramId: 6, email: 'umid@x.example' }], linear: [{ name: 'Umid Karimov', email: 'umid@x.example' }], written: 'Umid Karimov', refused: 'Umid Karimov could be Karimov Umid or Umid Karimov' }],
    ['a name with an initial, which another full name could be', { register: [{ name: 'Jasur N.' }, { name: 'Jasur Nazarov', email: 'j@x.example' }], linear: [{ name: 'Jasur Nazarov', email: 'j@x.example' }], written: 'Jasur N', refused: 'Jasur N could be Jasur Nazarov or Jasur N.' }],
    ['a full name of which only Linear knows the first', { linear: [{ name: 'Jasur', email: 'j@x.example' }], written: 'Jasur Karimov', refused: 'Jasur Karimov could be Jasur' }],
    ['two Linear users of one name', { linear: [{ name: 'Jasur Tursunov', email: 'j@x.example' }, { name: 'Jasur Karimov', email: 'k@x.example' }], written: 'Jasur', refused: 'Jasur could be Jasur Tursunov or Jasur Karimov' }],
    ['a name somebody only gave their own Telegram profile', { register: [{ name: 'Jasur Tursunov', source: 'telegram' }], written: 'Jasur Tursunov', refused: 'I could not find Jasur Tursunov among the people I know' }],
    ['an address, which is not said again', { linear: [{ name: 'Jasur Tursunov', email: 'j@x.example' }], written: 'jasur@x.example', refused: 'I could not find that address among the people I know' }],
  ];
  it.each(cases)('settles %s', async (_, { register = [], linear = [], written, given, refused }) => {
    for (const entry of register) expect(await h.rawStore.insertRegisterPerson({ source: 'card', ...entry, now: h.now.value })).not.toBeNull();
    for (const user of linear) h.linear.users.push({ id: `lu ${user.email}`, ...user });
    h.model.script(tool('assign', { identifier: 'OPS-12', person: written }), text('Fine.'));

    await h.send(privateText(TG.amina, 'give it away'));

    const card = h.tg.cardsIn(TG.amina.id)[0];
    if (refused !== undefined) {
      expect(toolError().split(';')[0]).toBe(refused);
      expect(card).toBeUndefined();
      return;
    }
    await h.press(TG.amina, card!, confirmLabel(card!));
    const { args } = h.linear.mutations[0]!;
    expect(`${/Assign to (.*?)(?: \(|\n)/.exec(`${card!.text}\n`)![1]!.toLowerCase()} ${(args[1] as { assigneeId: string }).assigneeId.slice(3)}`).toBe(given);
  });

  it('never gives a task asked for by @username to an entry of people.json with the same name and another Telegram account', async () => {
    const other = { name: 'Umid Karimov', telegramId: 6, linearEmail: 'umid@x.example' };
    const target = await createHarness({ people: [other] });
    target.linear.users.push({ id: 'lu-umid', name: other.name, email: other.linearEmail });
    await target.rawStore.insertRegisterPerson({ name: other.name, telegramId: 5, telegramUsername: 'umid_a', source: 'card', now: target.now.value });
    target.model.script(tool('assign', { identifier: 'OPS-12', person: '@umid_a' }), text('No account.'));

    await target.send(privateText(TG.amina, 'give it away'));

    expect(target.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(JSON.parse(target.model.toolResults(1)[0]!.content as string)).toMatchObject({ error: 'Umid Karimov has no active account in that Linear workspace' });
  });

  it('puts six people named in full on one card with six owners', async () => {
    const people = ['Zarina Yusupova', 'Otabek Rahimov', 'Madina Saidova', 'Jasur Tursunov', 'Nilufar Ergasheva', 'Timur Aliyev'];
    for (const [index, name] of people.entries()) await known(name, `p${index}`);
    const steps = people.map((assignee, index) => ({ action: 'create', team: 'OPS', title: `Desk ${index + 1}`, assignee, no_due_date: true }));
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));

    await h.send(privateText(TG.amina, 'a desk for each'));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([
      [
        '6 new tasks',
        'Operations · column Todo',
        '1. Desk 1',
        'Zarina Yusupova · no date',
        '2. Desk 2',
        'Otabek Rahimov · no date',
        '3. Desk 3',
        'Madina Saidova · no date',
        '4. Desk 4',
        'Jasur Tursunov · no date',
        '5. Desk 5',
        'Nilufar Ergasheva · no date',
        '6. Desk 6',
        'Timur Aliyev · no date',
      ].join('\n'),
    ]);
  });

  it('posts no card when a person is not found, and names everyone missing in one sentence', async () => {
    const steps = [...['Bek', 'Zorro Nobody', 'Nadia Nowhere', 'Amina'].map((assignee) => ({ action: 'create', team: 'OPS', title: `Task for ${assignee}`, assignee, no_due_date: true })), { action: 'comment', identifier: 'OPS-999', text: 'Done.' }];
    h.model.script(tool('linear_batch', { steps }), text('Who are they?'));

    await h.send(privateText(TG.amina, 'four tasks'));

    expect(toolError()).toBe(
      'No card yet: I could not find Zorro Nobody or Nadia Nowhere among the people I know. Not done: comment on OPS-999: no issue OPS-999 in Linear. Correct the names, find_people helps, and call again now with every step. Ask the person only when that does not settle it, and never leave an owner out on your own.',
    );
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('names in one note, by their words, the changes left off for one reason', async () => {
    const steps = [
      { action: 'create', team: 'OPS', title: 'Order badges' },
      { action: 'create', team: 'Space', title: 'Poster' },
      { action: 'create', team: 'Space', title: 'Flyer' },
      { action: 'create', team: 'OPS', title: 'Order tea' },
    ];
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));

    await h.send(privateText(TG.amina, 'four tasks'));

    expect(h.tg.textsTo(TG.amina.id)[1]).toBe('Not done: create "Poster" and create "Flyer": no team "Space"');
  });

  it('posts no card when more than half of the changes cannot be resolved', async () => {
    const steps = [
      { action: 'create', team: 'OPS', title: 'Order badges' },
      { action: 'update', identifier: 'OPS-999', due_date: '2026-11-30' },
      { action: 'comment', identifier: 'OPS-999', text: 'Done.' },
    ];
    h.model.script(tool('linear_batch', { steps }), text('Which issue?'));

    await h.send(privateText(TG.amina, 'three changes'));

    expect(toolError()).toBe('Only a few changes could be resolved, so no card was posted. Not done: change OPS-999 and comment on OPS-999: no issue OPS-999 in Linear');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });
});

describe('the Telegram card of several new tasks', () => {
  const task = { action: 'create', team: 'OPS', title: 'Fill in the feedback page', description: 'Open the page and write two lines.', due_date: '2026-12-27', priority: 'high' };

  /** Puts people into Linear and proposes one card of these steps; returns the card. */
  async function proposed(people: readonly string[], steps: readonly object[]) {
    for (const [index, name] of people.entries()) h.linear.users.push({ id: `lu-card-${index}`, name, email: `card${index}@uzsu.example` });
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'these tasks please'));
    return h.tg.cardsIn(TG.amina.id)[0]!;
  }

  it('shows the same new task for five people once, with their names, under one button', async () => {
    const people = ['Nodira', 'Farrux', 'Laylo', 'Sardor', 'Kamila'];

    const card = await proposed(people, people.map((assignee) => ({ ...task, assignee })));

    expect(card.html).toBe(
      [
        'New task for 5 people',
        '<b>Fill in the feedback page</b>',
        'Operations · due Sun 27 Dec · column Todo · priority High',
        'Nodira, Farrux, Laylo, Sardor, Kamila',
        '<blockquote expandable>Open the page and write two lines.</blockquote>',
      ].join('\n'),
    );
    expect(card.buttons.map((button) => button.text)).toEqual(['✅ Do it', 'Cancel']);

    await h.press(TG.amina, card, '✅ Do it');

    // The main task and five parts.
    expect(createdTitles(h)).toHaveLength(6);
  });

  it('counts the named people in the heading, says how many tasks have nobody, and counts every task on the button', async () => {
    const people = ['Nodira', 'Farrux', 'Laylo', 'Sardor'];

    const card = await proposed(people, [...people.map((assignee) => ({ ...task, assignee })), task]);

    expect(card.html).toBe(
      [
        'New task for 4 people',
        '<b>Fill in the feedback page</b>',
        'Operations · due Sun 27 Dec · column Todo · priority High',
        'Nodira, Farrux, Laylo, Sardor',
        '⚠️ 1 task has nobody assigned',
        '<blockquote expandable>Open the page and write two lines.</blockquote>',
      ].join('\n'),
    );
    expect(card.buttons.map((button) => button.text)).toEqual(['✅ Create 5', 'Cancel']);
  });

  it('shows the same new task on two boards once, with one line of names for each board', async () => {
    const people = ['Nodira', 'Farrux', 'Laylo', 'Sardor'];
    const teams = ['OPS', 'IT', 'OPS', 'IT'];

    const card = await proposed(people, people.map((assignee, index) => ({ action: 'create', team: teams[index], title: 'Test task', assignee, no_due_date: true })));

    expect(card.html).toBe(['New task for 4 people', '<b>Test task</b>', 'no date · column Todo', '', '<b>Operations:</b> Nodira, Laylo', '<b>Germany IT:</b> Farrux, Sardor'].join('\n'));
    expect(card.buttons.map((button) => button.text)).toEqual(['✅ Create 4', 'Cancel']);
  });

  it.each([
    ['two boards', ['OPS', 'IT'], [undefined, undefined], ['New task for 2 people', '<b>Test task</b>', 'no date', '', '<b>Operations:</b> Nodira · column Todo', '<b>Germany IT:</b> Farrux · column Request']],
    ['one board', ['OPS', 'OPS'], [undefined, 'backlog'], ['2 new tasks', 'Operations', '1. <b>Test task</b>', 'Nodira · no date · column Todo', '2. <b>Test task</b>', 'Farrux · no date · column Backlog']],
  ])('keeps the columns of one task for several people apart on %s', async (_what, teams, states, lines) => {
    const people = ['Nodira', 'Farrux'];
    const linear = new FakeLinear({
      users: [...USERS, ...people.map((name, index) => ({ id: `lu-card-${index}`, name, email: `card${index}@uzsu.example` }))],
      states: {
        'team-ops': [{ id: 'ops-backlog', name: 'Backlog', type: 'backlog', position: 0 }, { id: 'ops-todo', name: 'Todo', type: 'unstarted', position: 1 }],
        'team-it': [{ id: 'it-request', name: 'Request', type: 'unstarted', position: 0 }],
      },
    });
    h = await createHarness({ linearClient: linear });

    const card = await proposed([], people.map((assignee, index) => ({ action: 'create', team: teams[index], title: 'Test task', assignee, no_due_date: true, state: states[index] })));

    expect(card.html).toBe(lines.join('\n'));
  });

  it('numbers different new tasks with owner and day under each title, the shared team once', async () => {
    const card = await proposed(
      ['Nodira', 'Farrux'],
      [
        { action: 'create', team: 'OPS', title: 'Book the room', assignee: 'Nodira', due_date: '2026-12-25', description: 'Room 2 on the ground floor.' },
        { action: 'create', team: 'OPS', title: 'Print the badges', assignee: 'Farrux', no_due_date: true },
        { action: 'create', team: 'OPS', title: 'Buy the tea', due_date: '2027-01-02', priority: 'urgent' },
      ],
    );

    expect(card.html).toBe(
      [
        '3 new tasks',
        'Operations · column Todo',
        '1. <b>Book the room</b>',
        'Nodira · Fri 25 Dec',
        '<blockquote expandable>Room 2 on the ground floor.</blockquote>',
        '2. <b>Print the badges</b>',
        'Farrux · no date',
        '3. <b>Buy the tea</b>',
        'nobody assigned · Sat 2 Jan 2027 · priority Urgent',
      ].join('\n'),
    );
    expect(card.buttons.map((button) => button.text)).toEqual(['✅ Create 3', 'Cancel']);
  });

  it('numbers the same task instead of merging it when one person has it twice', async () => {
    const card = await proposed(['Nodira'], [{ ...task, assignee: 'Nodira' }, { ...task, assignee: 'Nodira' }]);

    expect(card.text.split('\n').slice(0, 3)).toEqual(['2 new tasks', 'Operations · column Todo · priority High', '1. Fill in the feedback page']);
  });

  it('says "1 new task" and "Create 1" when only one step is left on the card', async () => {
    const card = await proposed([], [{ action: 'create', team: 'OPS', title: 'Book the room' }, { action: 'create', team: 'Space', title: 'Fly a kite' }]);

    expect(card.html).toBe(['1 new task', 'Operations · column Todo', '1. <b>Book the room</b>', 'no date'].join('\n'));
    expect(card.buttons.map((button) => button.text)).toEqual(['✅ Create 1', 'Cancel']);
  });

  it('keeps the one task for forty people on every page, with the counts of the whole card', async () => {
    const people = ['Nodira', 'Farrux', 'Laylo', 'Sardor', 'Kamila', 'Jahon', 'Malika', 'Temur'].flatMap((first) => ['Aliyeva', 'Karimov', 'Saidova', 'Tursunov', 'Yusupov'].map((last) => `${first} ${last}`));
    const title = 'Collect the signed forms from every circle member and file them in the shared folder before the meeting starts';

    const card = await proposed(people, people.map((assignee) => ({ action: 'create', team: 'OPS', title, assignee, no_due_date: true })));
    await h.press(TG.amina, card, 'Next ›');
    const second = h.tg.message(TG.amina.id, card.messageId);

    const [first, last] = [card.text.split('\n'), second.text.split('\n')];
    expect(first.slice(0, 3)).toEqual(['New task for 40 people · page 1 of 2', title, 'Operations · no date · column Todo']);
    expect(last.slice(0, 3)).toEqual(['New task for 40 people · page 2 of 2', title, 'Operations · no date · column Todo']);
    expect(`${first[3]!}, ${last[3]!}`).toBe(people.join(', '));
    expect(card.buttons.map((button) => button.text)).toEqual(['Next ›', '✅ Do it', 'Cancel']);
    expect(second.buttons.map((button) => button.text)).toEqual(['‹ Previous', '✅ Do it', 'Cancel']);
  });
});

describe('a new task comes with its column, priority and labels', () => {
  const COLUMNS = [
    { id: 'ops-backlog', name: 'Backlog', type: 'backlog', position: 0 },
    { id: 'ops-todo', name: 'Todo', type: 'unstarted', position: 1 },
    { id: 'ops-progress', name: 'In Progress', type: 'started', position: 2 },
  ];
  const OPS = TEAMS[0]!;

  /** The first tool result the model was given, as its text. */
  const toolResult = (model: ScriptedModel): string => (model.requests[1]!.messages.at(-1)!.content as { content: string }[])[0]!.content;

  /** A team whose new issues go to its backlog, with that many open tasks in the backlog and in progress. */
  async function team(waiting: number, running: number): Promise<{ target: Harness; linear: FakeLinear }> {
    const issues = [...Array.from({ length: waiting }, () => COLUMNS[0]!), ...Array.from({ length: running }, () => COLUMNS[2]!)].map((state, index): LinearIssue => ({
      id: `issue-OPS-${index + 1}`, identifier: `OPS-${index + 1}`, title: `Old ${index + 1}`, url: `https://linear.app/example/issue/OPS-${index + 1}`,
      dueDate: null, updatedAt: '2026-11-01T10:00:00.000Z', team: OPS, state, assigneeId: null, assigneeName: null, assigneeEmail: null, description: null,
    }));
    const linear = new FakeLinear({ states: { 'team-ops': COLUMNS }, defaultStates: { 'team-ops': 'ops-backlog' }, issues });
    return { target: await createHarness({ linearClient: linear }), linear };
  }

  async function createdWith({ target, linear }: { target: Harness; linear: FakeLinear }, input: Record<string, unknown>): Promise<{ card: string; stateId: unknown }> {
    target.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters', ...input }), text(''));
    await target.send(privateText(TG.amina, 'a task: print posters'));
    const card = target.tg.cardsIn(TG.amina.id)[0]!;
    await target.press(TG.amina, card, '✅ Do it');
    const create = linear.mutations.find((mutation) => mutation.method === 'createIssue')!;
    return { card: card.text, stateId: (create.args[0] as { stateId?: string }).stateId };
  }

  it.each([
    ['nine tasks in its backlog of nine open', 9, 0, 'ops-todo'],
    ['ten in its backlog, half of twenty open', 10, 10, 'ops-backlog'],
    ['ten in its backlog, under half of twenty-one open', 10, 11, 'ops-todo'],
  ])('creates it where a team with %s works', async (_what, waiting, running, column) => {
    expect((await createdWith(await team(waiting, running), {})).stateId).toBe(column);
  });

  it('puts it in the column the person named', async () => {
    const created = await createdWith(await team(0, 0), { state: 'backlog' });

    expect(created).toEqual({ card: 'Create issue in Operations\n\nPrint posters\nColumn: Backlog', stateId: 'ops-backlog' });
  });

  it('refuses a column the team does not have, naming those it has', async () => {
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters', state: 'Ideas' }), text('No such column.'));

    await h.send(privateText(TG.amina, 'put it in Ideas'));

    expect(toolResult(h.model)).toContain('team Operations has no column \\"Ideas\\"; it has: Backlog, Todo, In Progress, In Review, Done, Canceled');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('sends a task without priority and labels back once with the labels of the team, and takes the next call', async () => {
    const labels = [
      { id: 'label-event', name: 'Event' },
      { id: 'label-blocked', name: 'Blocked' },
      { id: 'label-feature', name: 'Feature', retired: true as const },
      { id: 'label-merge', name: 'merge-order-1' },
      { id: 'label-red', name: 'Red', group: { id: 'group-flag', name: 'Flag' } },
      { id: 'label-web', name: 'Web', group: { id: 'group-area', name: 'Area', single: true as const } },
      { id: 'label-finance', name: 'Finance', group: { id: 'group-department', name: 'Department' } },
    ];
    const target = await createHarness({ linearClient: new FakeLinear({ labels: { 'team-ops': labels } }) });
    const task = { team: 'OPS', title: 'Print posters' };
    target.model.script(bareTools({ name: 'create_issue', input: task }), bareTools({ name: 'create_issue', input: task }), text(''));

    await target.send(privateText(TG.amina, 'a task: print posters'));

    expect(JSON.parse(toolResult(target.model))).toEqual({
      status: 'not_proposed',
      note: 'No card yet. Choose these yourself from the subject and call again now with every step; do not ask the person. priority is missing: urgent, high, medium or low; none only when the person said they want none. labels are missing: one to three that clearly fit, or no_labels true when none fits or the person wants none. Labels of Operations: Event, Finance (group Department), Web (group Area, one of it).',
    });
    expect(target.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual(['Create issue in Operations\n\nPrint posters\nColumn: Todo']);
  });

  it('sends a list back in one answer that names what each step lacks and the labels once', async () => {
    const steps = [
      { action: 'create', team: 'OPS', title: 'Print posters', labels: ['Event'] },
      { action: 'create', team: 'OPS', title: 'Order tea', priority: 'low' },
      { action: 'create', team: 'OPS', title: 'Book the room' },
    ];
    h.model.script(bareTools({ name: 'linear_batch', input: { steps } }), text(''));

    await h.send(privateText(TG.amina, 'three tasks'));

    expect((JSON.parse(toolResult(h.model)) as { note: string }).note).toBe(
      'No card yet. Choose these yourself from the subject and call again now with every step; do not ask the person. priority is missing on step 1, 3: urgent, high, medium or low; none only when the person said they want none. labels are missing on step 2, 3: one to three that clearly fit, or no_labels true when none fits or the person wants none. Labels of Operations: design, Event, High Prio.',
    );
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('uses the to-do column when the team default cannot be read', async () => {
    const { target, linear } = await team(10, 0);
    linear.teamDefaultStateId = () => Promise.reject(new LinearError('Linear could not be reached', 'NETWORK'));

    expect((await createdWith({ target, linear }, {})).stateId).toBe('ops-todo');
  });

  it.each([
    ['has no priority or labels', {}],
    ['has a label the team does not have', { priority: 'low', labels: ['Marketing'] }],
  ])('lets an officer whose create after the last round %s still make the card', async (_what, input) => {
    const { target, officer } = await officerHarness();
    const task = { team: 'OPS', title: 'Print posters', ...input };
    target.model.script(tool('list_teams'), tool('list_issues'), bareTools({ name: 'create_issue', input: task }), tool('create_issue', task), text(''));

    await target.send(groupText(officer, GROUP_ID, `${BOT_MENTION} a task: print posters`));

    expect(target.tg.cardsIn(GROUP_ID).map((card) => card.text.split('\n').slice(0, 4).join('\n'))).toEqual(['Create issue in Operations\n\nPrint posters\nColumn: Todo']);
  });

  it('runs a card stored before cards carried a column', async () => {
    const stored = payloadSchema.parse({ kind: 'create_issue', askerName: 'Amina', teamId: 'team-ops', teamName: 'Operations', title: 'Print posters', description: null, assigneeId: null, assigneeName: null, dueDate: null });
    const linear = new FakeLinear();

    await executeAction(linear, stored);

    expect(linear.mutations[0]).toEqual({ method: 'createIssue', args: [{ teamId: 'team-ops', title: 'Print posters', description: 'Requested by Amina through RaisBobo.' }] });
  });

  it('puts two labels of a group that takes several on the card', async () => {
    const group = { id: 'group-department', name: 'Department' };
    const target = await createHarness({ linearClient: new FakeLinear({ labels: { 'team-ops': [{ id: 'label-finance', name: 'Finance', group }, { id: 'label-coop', name: 'Cooperation', group }] } }) });
    target.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters', priority: 'low', labels: ['Finance', 'Cooperation'] }), text(''));

    await target.send(privateText(TG.amina, 'a task'));

    expect(target.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual(['Create issue in Operations\n\nPrint posters\nColumn: Todo\nPriority: Low\nLabels: Finance, Cooperation']);
  });

  const AREA = { id: 'group-area', name: 'Area', single: true as const };
  const TEAM_LABELS = [
    { id: 'label-web', name: 'Web', group: AREA },
    { id: 'label-hall', name: 'Hall', group: AREA },
    { id: 'label-feature', name: 'Feature', retired: true as const },
  ];

  it.each([
    ['two of a group that takes one', 'a task', ['Web', 'Hall'], '"Web" and "Hall" are both in the group "Area", which takes one', ['Web'], []],
    ['two of a group, both written by the asker', 'a task for Web and Hall', ['Web', 'Hall'], '"Web" and "Hall" are both in the group "Area", which takes one', ['Web'], ['"Print posters" takes only one label of the group "Area": "Web" is on it, "Hall" is not.']],
    ['two of a group, the second written by the asker', 'a Hall task', ['Web', 'Hall'], '"Web" and "Hall" are both in the group "Area", which takes one', ['Hall'], []],
    ['one the team does not have', 'a task', ['Marketing', 'Web'], '"Marketing" does not exist in Operations', ['Web'], []],
    ['a retired one the asker wrote', 'a Feature task', ['Feature'], '"Feature" does not exist in Operations', [], ['No label "Feature" exists in team Operations, so "Print posters" has it left off.']],
  ])('asks once about labels that are %s, then opens the card without what does not fit', async (_what, typed, labels, why, kept, said) => {
    const target = await createHarness({ linearClient: new FakeLinear({ labels: { 'team-ops': TEAM_LABELS } }) });
    const call = { name: 'create_issue', input: { team: 'OPS', title: 'Print posters', priority: 'low', labels } };
    target.model.script(bareTools(call), bareTools(call), text('Card is waiting.'));

    await target.send(privateText(TG.amina, typed));

    expect((JSON.parse(toolResult(target.model)) as { note: string }).note).toContain(`labels cannot be used: ${why}. They count as missing: give names from the list, or no_labels true. Labels of Operations: Hall (group Area, one of it), Web (group Area, one of it).`);
    expect(target.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([['Create issue in Operations', '', 'Print posters', 'Column: Todo', 'Priority: Low', ...(kept.length === 0 ? [] : [`Labels: ${kept.join(', ')}`])].join('\n')]);
    // Beside the card only the lines the code adds are sent.
    expect(target.tg.textsTo(TG.amina.id).slice(1)).toEqual(said);
  });

  it('keeps a task of a list on the card when its label does not exist', async () => {
    const steps = [
      { action: 'create', team: 'OPS', title: 'Print posters', priority: 'low', labels: ['Marketing'] },
      { action: 'create', team: 'OPS', title: 'Order tea', priority: 'low', labels: ['Event'] },
    ];
    const call = { name: 'linear_batch', input: { steps } };
    h.model.script(bareTools(call), bareTools(call), text('Card is waiting.'));

    await h.send(privateText(TG.amina, 'two tasks'));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual(['2 new tasks\nOperations · column Todo · priority Low\n1. Print posters\nno date\n2. Order tea\nno date · label Event']);
  });
});
