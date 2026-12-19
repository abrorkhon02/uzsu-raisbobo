import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { LinearError, type LinearIssue, type LinearUser } from '../../src/linear/types';
import { parseCallbackData } from '../../src/services/actions';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { FakeLinear, USERS } from '../helpers/fakeLinear';
import { BOT_MENTION, groupChat, groupText, privateText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DO_IT = '✅ Do it';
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
        '7 Linear changes',
        '',
        '1. Create in Operations: Homework for Ana, due 22 Dec',
        '2. Create in Operations: Homework for Bek, due 22 Dec',
        '3. Create in Operations: Homework for Cem, due 22 Dec',
        '4. Create in Operations: Homework for Dina, due 22 Dec',
        '5. Create in Operations: Homework for Eli, due 22 Dec',
        '6. Create in Operations: Homework for Fay, due 22 Dec',
        '7. Create in Operations: Homework for Gus, due 22 Dec',
      ].join('\n'),
    );
    expect(card.buttons.map((button) => button.text)).toEqual([DO_IT, 'Cancel']);
    expect(h.linear.mutations).toEqual([]);

    await h.press(TG.amina, card, DO_IT);

    expect(createdTitles(h)).toEqual(NAMES.map((name) => `Homework for ${name}`));
    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text).toBe(NAMES.map((name, index) => `Created OPS-${101 + index}: Homework for ${name}.`).join('\n'));
    expect(shown.buttons.map((button) => button.text)).toEqual(['Open OPS-101', 'Open OPS-102', 'Open OPS-103', 'Open OPS-104', 'Open OPS-105']);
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
      ['3 Linear changes', '', '1. Create in Operations: Print posters', '2. OPS-12: move due date to 22 Nov', '3. Comment on OPS-13:', 'Tea is ordered.'].join('\n'),
    );

    await h.press(TG.amina, card, DO_IT);

    expect(h.linear.mutations).toEqual([
      { method: 'createIssue', args: [{ teamId: 'team-ops', title: 'Print posters', description: 'Requested by Amina through RaisBobo.' }] },
      { method: 'addComment', args: ['issue-OPS-101', 'Log: Amina asked to create this issue. Done.'] },
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-22' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to update deadline from 2026-11-20 to 2026-11-22. Done.'] },
      { method: 'addComment', args: ['issue-OPS-13', 'RaisBobo, for Amina:\n\nTea is ordered.'] },
    ]);
    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text).toBe('Created OPS-101: Print posters.\nDue date of OPS-12 moved to 22 Nov.\nComment added to OPS-13.');
    expect(shown.buttons.map((button) => button.text)).toEqual(['Open OPS-101', 'Open OPS-12', 'Open OPS-13']);
  });

  it('keeps the steps that resolve on the card and names the one whose assignee is unknown', async () => {
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'create', team: 'OPS', title: 'Homework for Bek', assignee: 'Bek' },
          { action: 'create', team: 'OPS', title: 'Homework for Zorro', assignee: 'Zorro Nobody' },
          { action: 'create', team: 'OPS', title: 'Homework for Amina', assignee: 'Amina' },
        ],
      }),
      text('Written by the model.'),
    );
    await h.send(privateText(TG.amina, 'Homework for Bek, Zorro and Amina.'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toBe(
      ['2 Linear changes', '', '1. Create in Operations: Homework for Bek, Bek', '2. Create in Operations: Homework for Amina, Amina'].join('\n'),
    );
    expect(h.tg.textsTo(TG.amina.id)[1]).toBe('Not done: step 2 (create "Homework for Zorro"): no person "Zorro Nobody"; call list_people for the names');
    expect((JSON.parse(h.model.toolResults(1)[0]!.content as string) as { not_on_card: string[] }).not_on_card).toEqual(['Not done: step 2 (create "Homework for Zorro"): no person "Zorro Nobody"; call list_people for the names']);
  });

  it('creates every issue once when Do it is pressed twice', async () => {
    const steps = NAMES.slice(0, 3).map((name) => ({ action: 'create', team: 'OPS', title: `Homework for ${name}` }));
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Homework for three.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;

    await h.press(TG.amina, card, DO_IT);
    await h.press(TG.amina, card, DO_IT);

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

    await h.press(TG.amina, card, DO_IT);

    expect(createdTitles(h)).toEqual(['Homework for Ana', 'Homework for Bek']);
    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text).toBe(
      'Created OPS-101: Homework for Ana.\nHomework for Bek: ⚠️ Linear did not confirm. Check the issue before retrying.\nNot changed: Homework for Cem',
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
        '',
        '1. Create in Operations: Print posters, from the replied message',
        'A3, colour.',
        'Fifty copies & a proof first.',
        '2. Comment on OPS-13:',
        comment,
      ].join('\n'),
    );
    expect(comment.length).toBeGreaterThan(80);
    expect(JSON.stringify(card)).not.toContain('t.me');
  });

  it('refuses a batch whose full descriptions do not fit on one card, with no card and no Linear write', async () => {
    const description = 'd'.repeat(2500);
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'create', team: 'OPS', title: 'First', description },
          { action: 'create', team: 'OPS', title: 'Second', description },
        ],
      }),
      text('No card.'),
    );
    await h.send(privateText(TG.amina, 'Two long issues.'));

    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.model.toolResults(1)[0]!.is_error).toBe(true);
    expect(JSON.parse(h.model.toolResults(1)[0]!.content as string)).toEqual({
      error: 'These changes are too long for one card. Split them into smaller batches and propose each again. Nothing was proposed.',
    });
    expect(h.linear.mutations).toEqual([]);
  });

  it('puts ten of twelve steps on the card and says two remain', async () => {
    const steps = Array.from({ length: 12 }, (_, n) => ({ action: 'create', team: 'OPS', title: `Task ${n + 1}` }));
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Twelve tasks.'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text.split('\n')).toHaveLength(12);
    expect(card.text.startsWith('10 Linear changes\n\n1. Create in Operations: Task 1\n')).toBe(true);
    expect(card.text.endsWith('10. Create in Operations: Task 10')).toBe(true);
    expect(h.tg.textsTo(TG.amina.id)[1]).toBe('2 more steps are not on this card; send them in your next message.');
  });

  it('refuses a batch whose comments fit before the link rule but not after it, with no card and no Linear write', async () => {
    addIssue(h, 'OPS-12', 'Book the hall', null);
    addIssue(h, 'OPS-13', 'Order tea', null);
    const comment = Array.from({ length: 82 }, () => 'https://example.org/x').join(' ');
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'comment', identifier: 'OPS-12', text: comment },
          { action: 'comment', identifier: 'OPS-13', text: comment },
        ],
      }),
      text('No card.'),
    );
    await h.send(privateText(TG.amina, 'Post the two link lists.'));

    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.model.toolResults(1)[0]!.is_error).toBe(true);
    expect(JSON.parse(h.model.toolResults(1)[0]!.content as string)).toEqual({
      error: 'These changes are too long for one card. Split them into smaller batches and propose each again. Nothing was proposed.',
    });
    expect(h.linear.mutations).toEqual([]);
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

describe('linear_batch for an officer', () => {
  it('stops before the third step when access is revoked after the second, and says so on the card', async () => {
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

    await target.press(officer, card, DO_IT);

    expect(linear.mutations.filter((mutation) => mutation.method === 'createIssue').map((mutation) => (mutation.args[0] as { title: string }).title)).toEqual(['First', 'Second']);
    expect(target.tg.message(GROUP_ID, card.messageId).text).toBe('Created OPS-101: First.\nCreated OPS-102: Second.\nNot changed: Third');
    expect(await target.actionLog()).toEqual([
      { telegramUserId: officer.id, kind: 'linear_batch', linearIdentifier: 'OPS-101', outcome: 'done' },
      { telegramUserId: officer.id, kind: 'linear_batch', linearIdentifier: 'OPS-102', outcome: 'done' },
      { telegramUserId: officer.id, kind: 'linear_batch', linearIdentifier: null, outcome: 'interrupted' },
    ]);
  });
});
