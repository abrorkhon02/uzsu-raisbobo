import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { MULTIPLE_LINEAR_CHANGES_REFUSAL, SEPARATE_LINEAR_MESSAGE_REFUSAL } from '../../src/assistant';
import { linearStatus, updateIssuesStatus } from '../../src/copy';
import { LinearError, type LinearIssue, type LinearUser } from '../../src/linear/types';
import { parseCallbackData } from '../../src/services/actions';
import { memberToolList } from '../../src/tools/definitions';
import { MEMBER_TOOL_REFUSAL, OFFICER_DAILY_LIMIT } from '../../src/tools/runner';
import { createHarness, GROUP_ID, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { contextOf } from '../helpers/context';
import { text, tool, tools } from '../helpers/fakeModel';
import { FakeLinear, STATES, USERS } from '../helpers/fakeLinear';
import { BOT_MENTION, callback, groupText, privateText, confirmLabel } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** Adds an issue to the fake Operations team so a test can use its own identifier. */
function addIssue(target: Harness, identifier: string, title: string, stateId: string, dueDate: string | null): void {
  const team = target.linear.teams[0]!;
  const state = target.linear.states['team-ops']!.find((candidate) => candidate.id === stateId)!;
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

function addOwnerIssues(): void {
  addIssue(h, 'UZSP-112', 'Finish the report', 'ops-todo', null);
  addIssue(h, 'UZSP-91', 'Book the hall', 'ops-todo', '2026-11-10');
  addIssue(h, 'UZSP-92', 'Send the invites', 'ops-todo', '2026-11-15');
}

const OWNER_ITEMS = [
  { action: 'update', identifier: 'UZSP-112', state: 'done' },
  { action: 'update', identifier: 'UZSP-91', due_date: '2026-11-22' },
  { action: 'update', identifier: 'UZSP-92', due_date: '2026-11-22' },
];

describe('linear_batch', () => {
  it("posts one card for the owner's three changes, applies all three on Do it, and resolves to three lines with three Open buttons", async () => {
    addOwnerIssues();
    h.model.script(tool('linear_batch', { steps: OWNER_ITEMS }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Move 112 to done, 91-92 are not finished yet. Move due date to in 2 weeks from now.'));

    const cards = h.tg.cardsIn(TG.amina.id);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card.text).toBe(
      [
        '3 Linear changes',
        '1. Change UZSP-112 Finish the report',
        'Move to Done (was Todo)',
        '2. Change UZSP-91 Book the hall',
        'Move due date to 22 Nov (was 10 Nov)',
        '3. Change UZSP-92 Send the invites',
        'Move due date to 22 Nov (was 15 Nov)',
      ].join('\n'),
    );
    expect(card.buttons.map((button) => button.text)).toEqual(['✅ Do 3', 'Cancel']);
    expect(h.linear.mutations).toEqual([]);

    await h.press(TG.amina, card, confirmLabel(card));

    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-UZSP-112', { stateId: 'ops-done' }] },
      { method: 'addComment', args: ['issue-UZSP-112', 'Log: Amina asked to move the status from Todo to Done. Done.'] },
      { method: 'updateIssue', args: ['issue-UZSP-91', { dueDate: '2026-11-22' }] },
      { method: 'addComment', args: ['issue-UZSP-91', 'Log: Amina asked to update deadline from 2026-11-10 to 2026-11-22. Done.'] },
      { method: 'updateIssue', args: ['issue-UZSP-92', { dueDate: '2026-11-22' }] },
      { method: 'addComment', args: ['issue-UZSP-92', 'Log: Amina asked to update deadline from 2026-11-15 to 2026-11-22. Done.'] },
    ]);
    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text).toBe('UZSP-112 moved to Done.\nDue date of UZSP-91 moved to 22 Nov.\nDue date of UZSP-92 moved to 22 Nov.');
    expect(shown.buttons).toEqual([
      { text: 'Open UZSP-112', url: 'https://linear.app/example/issue/UZSP-112' },
      { text: 'Open UZSP-91', url: 'https://linear.app/example/issue/UZSP-91' },
      { text: 'Open UZSP-92', url: 'https://linear.app/example/issue/UZSP-92' },
    ]);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);

    h.model.script(text('ok'));
    await h.send(privateText(TG.amina, 'and now?'));
    const history = contextOf(h.model.requests.at(-1)!).recent.join('\n');
    expect(history).toContain('[card, done] UZSP-112 moved to Done.\n  Due date of UZSP-91 moved to 22 Nov.\n  Due date of UZSP-92 moved to 22 Nov.');
  });

  it('refuses every Linear write when one model response holds several, and the follow-up linear_batch card posts', async () => {
    addOwnerIssues();
    h.model.script(
      tools(
        { name: 'set_state', input: { identifier: 'UZSP-112', state: 'done' } },
        { name: 'set_due_date', input: { identifier: 'UZSP-91', due_date: '2026-11-22' } },
        { name: 'set_due_date', input: { identifier: 'UZSP-92', due_date: '2026-11-22' } },
      ),
      () => {
        expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
        return tool('linear_batch', { steps: OWNER_ITEMS });
      },
      text('Card is waiting.'),
    );
    await h.send(privateText(TG.amina, 'Move 112 to done, 91-92 are not finished yet. Move due date to in 2 weeks from now.'));

    const results = h.model.toolResults(1);
    expect(results).toHaveLength(3);
    for (const result of results) {
      expect(result.is_error).toBe(true);
      expect(JSON.parse(result.content as string)).toEqual({ error: MULTIPLE_LINEAR_CHANGES_REFUSAL });
    }
    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
    expect(h.linear.mutations).toEqual([]);
  });

  it('refuses a second Linear card-writing call in a later round of the same turn', async () => {
    addOwnerIssues();
    h.model.script(
      tool('update_issue', { identifier: 'UZSP-112', state: 'done' }),
      tool('set_due_date', { identifier: 'UZSP-91', due_date: '2026-11-22' }),
      text('The second change was refused.'),
    );
    await h.send(privateText(TG.amina, 'Move 112 to done and 91 to the 22nd.'));

    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
    expect(h.model.toolResults(1)[0]!.is_error).toBeUndefined();
    expect(h.model.toolResults(2)[0]).toMatchObject({
      is_error: true,
      content: JSON.stringify({ error: MULTIPLE_LINEAR_CHANGES_REFUSAL }),
    });
    expect(h.linear.mutations).toEqual([]);
  });

  it('stops the remaining items when one fails at Linear with an unknown outcome, and shows its failure line', async () => {
    addOwnerIssues();
    const update = h.linear.updateIssue.bind(h.linear);
    h.linear.updateIssue = async (issueId, change) => {
      if (issueId === 'issue-UZSP-91') {
        h.linear.mutations.push({ method: 'updateIssue', args: [issueId, change] });
        throw new LinearError('nope', 'REJECTED');
      }
      return update(issueId, change);
    };
    h.model.script(tool('linear_batch', { steps: OWNER_ITEMS }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'The three changes.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;

    await h.press(TG.amina, card, confirmLabel(card));

    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-UZSP-112', { stateId: 'ops-done' }] },
      { method: 'addComment', args: ['issue-UZSP-112', 'Log: Amina asked to move the status from Todo to Done. Done.'] },
      { method: 'updateIssue', args: ['issue-UZSP-91', { dueDate: '2026-11-22' }] },
    ]);
    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text).toBe(
      `UZSP-91: ⚠️ Linear did not confirm. Check the issue before retrying.\nUZSP-112 moved to Done.\n${updateIssuesStatus.notChanged} UZSP-92`,
    );
    expect(shown.buttons).toEqual([
      { text: 'Open UZSP-112', url: 'https://linear.app/example/issue/UZSP-112' },
    ]);
    expect(await h.actionLog()).toEqual([
      { telegramUserId: TG.amina.id, kind: 'linear_batch', linearIdentifier: 'UZSP-112', outcome: 'done' },
      { telegramUserId: TG.amina.id, kind: 'linear_batch', linearIdentifier: 'UZSP-91', outcome: 'failed' },
      { telegramUserId: TG.amina.id, kind: 'linear_batch', linearIdentifier: 'UZSP-92', outcome: 'interrupted' },
    ]);
  });

  it('shows at most five Open buttons when more than five issues succeed', async () => {
    for (let i = 1; i <= 6; i += 1) addIssue(h, `UZSP-${i}`, `Task ${i}`, 'ops-todo', '2026-11-10');
    h.model.script(
      tool('linear_batch', {
        steps: [1, 2, 3, 4, 5, 6].map((i) => ({ action: 'update', identifier: `UZSP-${i}`, due_date: '2026-11-22' })),
      }),
      text('Card is waiting.'),
    );
    await h.send(privateText(TG.amina, 'Move all six to the 22nd.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;

    await h.press(TG.amina, card, confirmLabel(card));

    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text.split('\n')).toHaveLength(6);
    expect(shown.buttons.map((button) => button.text)).toEqual(['Open UZSP-1', 'Open UZSP-2', 'Open UZSP-3', 'Open UZSP-4', 'Open UZSP-5']);
  });

  it('rejects a duplicate identifier', async () => {
    addOwnerIssues();
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'update', identifier: 'UZSP-112', state: 'done' },
          { action: 'update', identifier: 'uzsp-112', due_date: '2026-11-22' },
        ],
      }),
      text('No card.'),
    );
    await h.send(privateText(TG.amina, 'change UZSP-112 twice'));

    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.model.toolResults(1)[0]!.is_error).toBe(true);
    expect(h.model.toolResults(1)[0]!.content as string).toContain('duplicate identifier UZSP-112: put every change to one issue in one update step');
  });

  it('rejects an item with no changes', async () => {
    addOwnerIssues();
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'update', identifier: 'UZSP-112', state: 'done' },
          { action: 'update', identifier: 'UZSP-91' },
        ],
      }),
      text('No card.'),
    );
    await h.send(privateText(TG.amina, 'change both'));

    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.model.toolResults(1)[0]!.is_error).toBe(true);
    expect(h.model.toolResults(1)[0]!.content as string).toContain('each update step must give at least one of title, state, due_date, person, priority, add_labels or remove_labels');
  });

  it('applies an item with a new assignee and one with a priority change', async () => {
    addOwnerIssues();
    h.linear.issues.find((issue) => issue.identifier === 'UZSP-91')!.priority = 3;
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'update', identifier: 'UZSP-112', person: 'Bek' },
          { action: 'update', identifier: 'UZSP-91', priority: 'high' },
        ],
      }),
      text('Card is waiting.'),
    );
    await h.send(privateText(TG.amina, 'Give 112 to Bek and make 91 high priority.'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toBe(
      [
        '2 Linear changes',
        '1. Change UZSP-112 Finish the report',
        'Assign to Bek (was Amina)',
        '2. Change UZSP-91 Book the hall',
        'Priority: Medium → High',
      ].join('\n'),
    );

    await h.press(TG.amina, card, confirmLabel(card));

    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-UZSP-112', { assigneeId: 'lu-bek' }] },
      { method: 'addComment', args: ['issue-UZSP-112', 'Log: Amina asked to reassign from Amina K. to Bek. Done.'] },
      { method: 'updateIssue', args: ['issue-UZSP-91', { priority: 2 }] },
      { method: 'addComment', args: ['issue-UZSP-91', 'Log: Amina asked to change the priority from Medium to High. Done.'] },
    ]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('UZSP-112 assigned to Bek.\nPriority of UZSP-91 set to High.');
    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toEqual([
      { text: 'Open UZSP-112', url: 'https://linear.app/example/issue/UZSP-112' },
      { text: 'Open UZSP-91', url: 'https://linear.app/example/issue/UZSP-91' },
    ]);
    expect(await h.actionLog()).toEqual([
      { telegramUserId: TG.amina.id, kind: 'linear_batch', linearIdentifier: 'UZSP-112', outcome: 'done' },
      { telegramUserId: TG.amina.id, kind: 'linear_batch', linearIdentifier: 'UZSP-91', outcome: 'done' },
    ]);
  });

  it('pages a ten-step update card whose lines do not fit one message, and shows every page when it runs', async () => {
    const identifiers = Array.from({ length: 10 }, (_, index) => `UZSP-${200 + index}`);
    for (const identifier of identifiers) {
      addIssue(h, identifier, 't', 'ops-todo', null);
      h.linear.issues.find((issue) => issue.identifier === identifier)!.labelIds = ['label-event'];
    }
    const title = 'y'.repeat(200);
    const steps = identifiers.map((identifier) => ({ action: 'update', identifier, title, state: 'done', due_date: '2026-12-31', person: 'Bek', priority: 'urgent', add_labels: ['design', 'High Prio'], remove_labels: ['Event'] }));
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'change all ten'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text.split('\n')[0]).toBe('10 Linear changes · page 1 of 2');
    expect(card.buttons.map((button) => button.text)).toEqual(['Next ›', '✅ Do 10', 'Cancel']);

    await h.press(TG.amina, card, confirmLabel(card));

    const first = h.tg.message(TG.amina.id, card.messageId);
    expect(first.text.split('\n')[0]).toBe('Page 1 of 2');
    expect(first.text.length).toBeLessThanOrEqual(4096);
    await h.press(TG.amina, first, 'Next ›');
    const second = h.tg.message(TG.amina.id, card.messageId);
    expect(second.text.split('\n')[0]).toBe('Page 2 of 2');
    expect(second.text.endsWith('Priority of UZSP-209 set to Urgent.')).toBe(true);
  });

  it('shows at most 20 team labels when one is unknown and appends the count left out', async () => {
    addOwnerIssues();
    h.linear.labels['team-ops'] = Array.from({ length: 24 }, (_, index) => ({ id: `label-extra-${index}`, name: `label ${String(index).padStart(2, '0')}` }));
    h.model.script(tool('update_issue', { identifier: 'UZSP-112', add_labels: ['Missing'] }), text('No card.'));

    await h.send(privateText(TG.amina, 'label it'));

    const result = h.model.toolResults(1)[0]!;
    expect(result.is_error).toBe(true);
    const content = result.content as string;
    expect(content).toContain('design');
    expect(content).toContain('label 18');
    expect(content).not.toContain('label 19');
    expect(content).toContain('(+5 more)');
  });

  it('is cancelled by Cancel without touching Linear', async () => {
    addOwnerIssues();
    h.model.script(tool('linear_batch', { steps: OWNER_ITEMS }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'The three changes.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;

    await h.press(TG.amina, card, 'Cancel');

    expect(h.linear.mutations).toEqual([]);
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: 'Cancelled.', buttons: [] });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['cancelled']);
  });

  it('expires after an hour as one line that counts its changes, without touching Linear', async () => {
    addOwnerIssues();
    h.model.script(tool('linear_batch', { steps: OWNER_ITEMS }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'The three changes.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;

    await h.advance(60 * MINUTE);

    expect(h.linear.mutations).toEqual([]);
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({
      text: '⏳ Not confirmed in time. 3 changes were not made. Ask me again for a new card.',
      buttons: [],
    });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['expired']);
  });

  it('reports a Linear failure for one item as the standard tool failure, with no card', async () => {
    addOwnerIssues();
    const getIssue = h.linear.getIssue.bind(h.linear);
    h.linear.getIssue = async (idOrIdentifier) => {
      if (idOrIdentifier.toUpperCase() === 'UZSP-91') throw new LinearError('Linear is down', 'INTERNAL');
      return getIssue(idOrIdentifier);
    };
    h.model.script(tool('linear_batch', { steps: OWNER_ITEMS }), text('No card.'));

    await h.send(privateText(TG.amina, 'The three changes.'));

    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.model.toolResults(1)[0]).toMatchObject({
      is_error: true,
      content: JSON.stringify({ error: 'The tool failed, probably because Linear could not be reached. Tell the person to try again later.' }),
    });
    expect(h.logs.some((entry) => entry.includes('tool_failed'))).toBe(true);
  });

  it('asks for a separate message when the refused calls include creating an issue or adding a comment', async () => {
    addOwnerIssues();
    h.model.script(
      tools(
        { name: 'add_comment', input: { identifier: 'UZSP-112', text: 'Done tomorrow.' } },
        { name: 'set_state', input: { identifier: 'UZSP-112', state: 'done' } },
      ),
      text('No card.'),
    );

    await h.send(privateText(TG.amina, 'Comment and mark 112 done.'));

    for (const result of h.model.toolResults(1)) {
      expect(result).toMatchObject({ is_error: true, content: JSON.stringify({ error: SEPARATE_LINEAR_MESSAGE_REFUSAL }) });
    }
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.linear.mutations).toEqual([]);
  });

  it('shows the refusal line after a posted card when a second action is refused', async () => {
    h.model.script(
      tool('update_issue', { identifier: 'OPS-12', state: 'done' }),
      tool('add_comment', { identifier: 'OPS-12', text: 'Done tomorrow.' }),
      text(SEPARATE_LINEAR_MESSAGE_REFUSAL),
    );

    await h.send(privateText(TG.amina, 'Mark OPS-12 done and add the comment.'));

    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
    expect(h.model.toolResults(2)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: SEPARATE_LINEAR_MESSAGE_REFUSAL }) });
    expect(h.tg.textsTo(TG.amina.id)).toContain(SEPARATE_LINEAR_MESSAGE_REFUSAL);
    expect(h.linear.mutations).toEqual([]);
  });
});

const OFFICER = TG.member;
const OFFICER_USER: LinearUser = { id: 'lu-olim', name: 'Olim Linear', email: 'olim@uzsu.example' };

function officerRegister(): AccessRegister {
  return {
    on: true,
    groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 200, maxAnswerTokens: 400 },
  };
}

/** The officer is in OPS with Amina; IT holds Bek and the bot. */
async function officerHarness(linear?: FakeLinear): Promise<{ h: Harness; linear: FakeLinear }> {
  const client =
    linear ??
    new FakeLinear({
      users: [...USERS, OFFICER_USER],
      members: { 'team-ops': ['lu-amina', 'lu-olim'], 'team-it': ['lu-bek', 'lu-bot'] },
    });
  const target = await createHarness({ register: officerRegister(), linearClient: client });
  await target.rawStore.insertRegisterPerson({
    name: 'Olim',
    telegramId: OFFICER.id,
    linearId: OFFICER_USER.id,
    source: 'card',
    now: target.now.value,
  });
  return { h: target, linear: client };
}

async function askOfficer(target: Harness, ...calls: { name: string; input: unknown }[]): Promise<void> {
  target.model.script(...calls.map((call) => tool(call.name, call.input)), text('Done.'));
  await target.send(groupText(OFFICER, GROUP_ID, `${BOT_MENTION} please`));
}

/** Holds every Linear mutation of a fake until the returned release is called. */
function holdMutations(fake: FakeLinear): () => void {
  let release: () => void = () => undefined;
  fake.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => release();
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

function cardId(card: { buttons: { data?: string }[] }): string {
  return parseCallbackData(card.buttons[0]!.data!)!.id;
}

describe('linear_batch for an officer', () => {
  it('leaves a step outside their teams off the card, names it in the tool result, and applies the rest', async () => {
    const { h: target, linear } = await officerHarness();
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', state: 'done' },
          { action: 'update', identifier: 'IT-7', due_date: '2026-11-22' },
        ],
      },
    });

    const cards = target.tg.cardsIn(GROUP_ID);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.text).toBe('1 Linear change\n1. Change OPS-12 Book the hall for the winter meetup (assigned to Amina)\nMove to Done (was Todo)');
    expect(JSON.parse(target.model.toolResults(1)[0]!.content as string)).toMatchObject({
      status: 'awaiting_confirmation',
      not_on_card: ['Not done: change IT-7: issue IT-7 cannot be seen with your Linear access'],
    });
    expect(linear.mutations).toEqual([]);
  });

  it('proposes nothing when every step is outside their teams, and names each reason', async () => {
    const { h: target, linear } = await officerHarness();
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'IT-7', due_date: '2026-11-22' },
          { action: 'comment', identifier: 'IT-8', text: 'Hello.' },
        ],
      },
    });

    expect(target.tg.cardsIn(GROUP_ID)).toEqual([]);
    expect(target.model.toolResults(1)[0]).toMatchObject({
      is_error: true,
      content: JSON.stringify({ error: 'Nothing could be resolved, so no card was posted. Not done: change IT-7: issue IT-7 cannot be seen with your Linear access Not done: comment on IT-8: issue IT-8 cannot be seen with your Linear access' }),
    });
    expect(linear.mutations).toEqual([]);
  });

  it('refuses a batch whose items would pass the daily cap at proposal', async () => {
    const { h: target } = await officerHarness();
    for (let i = 0; i < 19; i += 1) {
      await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-13', outcome: 'done' });
    }
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
        ],
      },
    });

    expect(target.tg.cardsIn(GROUP_ID)).toEqual([]);
    expect(target.model.toolResults(1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: OFFICER_DAILY_LIMIT }) });
  });

  it('counts each item against the daily cap at the press and at later proposals', async () => {
    const { h: target, linear } = await officerHarness();
    for (let i = 0; i < 18; i += 1) {
      await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-13', outcome: 'done' });
    }
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
        ],
      },
    });
    expect(target.tg.cardsIn(GROUP_ID)).toHaveLength(1);
    const card = target.tg.cardsIn(GROUP_ID)[0]!;
    // One more change elsewhere takes the day to 19 before the press: only the first item still fits.
    await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'add_comment', linearIdentifier: 'OPS-13', outcome: 'done' });

    await target.press(OFFICER, card, confirmLabel(card));

    expect(linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Olim asked to update deadline from 2026-11-20 to 2026-11-30. Done.'] },
    ]);
    const shown = target.tg.message(GROUP_ID, card.messageId);
    expect(shown.text).toBe(`OPS-13: ${linearStatus.rejected.limit}\nDue date of OPS-12 moved to 30 Nov.`);
    expect(shown.buttons).toEqual([{ text: 'Open OPS-12', url: 'https://linear.app/example/issue/OPS-12' }]);

    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-12-01' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-12-01' },
        ],
      },
    });
    expect(target.model.toolResults(3)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: OFFICER_DAILY_LIMIT }) });
  });

  it('fails only the item whose team the officer lost after the card was posted, and applies the others', async () => {
    const { h: target, linear } = await officerHarness();
    // The officer is also in IT when the card is proposed.
    linear.members['team-it'] = [...(linear.members['team-it'] ?? []), OFFICER_USER.id];
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'IT-7', due_date: '2026-11-30' },
        ],
      },
    });
    const card = target.tg.cardsIn(GROUP_ID)[0]!;
    // Membership in IT is gone before the press.
    linear.members['team-it'] = ['lu-bek', 'lu-bot'];

    await target.press(OFFICER, card, confirmLabel(card));

    expect(linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Olim asked to update deadline from 2026-11-20 to 2026-11-30. Done.'] },
    ]);
    expect(target.tg.message(GROUP_ID, card.messageId).text).toBe(
      `IT-7: ${linearStatus.rejected.team}\nDue date of OPS-12 moved to 30 Nov.`,
    );
    expect(target.tg.message(GROUP_ID, card.messageId).buttons).toEqual([
      { text: 'Open OPS-12', url: 'https://linear.app/example/issue/OPS-12' },
    ]);
    expect(await target.actionLog()).toEqual([
      { telegramUserId: OFFICER.id, kind: 'linear_batch', linearIdentifier: 'OPS-12', outcome: 'done' },
      { telegramUserId: OFFICER.id, kind: 'linear_batch', linearIdentifier: 'IT-7', outcome: 'failed' },
    ]);
  });

  it('shows the interrupted line with identifiers and counts already applied items toward the cap after a restart sweep', async () => {
    const { h: target, linear } = await officerHarness();
    for (let i = 0; i < 18; i += 1) {
      await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-13', outcome: 'done' });
    }
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
        ],
      },
    });
    const card = target.tg.cardsIn(GROUP_ID)[0]!;
    const id = parseCallbackData(card.buttons[0]!.data!)!.id;
    // The process claimed the card and applied the first item, then stopped.
    expect(await target.store.claimPending(id, target.now.value)).toBe(true);
    await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'linear_batch', linearIdentifier: 'OPS-12', outcome: 'done', actionId: id, step: 1 });

    await target.app.recover();

    expect(target.tg.message(GROUP_ID, card.messageId)).toMatchObject({
      text: `${updateIssuesStatus.interrupted} OPS-12, OPS-13`,
      buttons: [
        { text: 'Open OPS-12', url: 'https://linear.app/example/issue/OPS-12' },
        { text: 'Open OPS-13', url: 'https://linear.app/example/issue/OPS-13' },
      ],
    });
    expect(await target.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    const ofCard = (await target.auditIds()).filter((entry) => entry.actionId === id);
    expect(ofCard.map((entry) => [entry.step, entry.outcome])).toEqual([[1, 'done'], [2, 'unconfirmed']]);

    // 18 done before the card, the 1 applied before the stop and the 1 possibly sent leave room for no change today.
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-12-01' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-12-01' },
        ],
      },
    });
    expect(target.model.toolResults(3)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: OFFICER_DAILY_LIMIT }) });
    expect(linear.mutations).toEqual([]);
  });
  it('escapes HTML in state and assignee names on the card', async () => {
    const states = structuredClone(STATES);
    states['team-ops']!.find((state) => state.id === 'ops-done')!.name = 'A & <b>B</b>';
    const users = [...USERS, OFFICER_USER, { id: 'lu-html', name: 'A <B> & Co', email: 'html@uzsu.example' }];
    const linear = new FakeLinear({
      users,
      states,
      members: { 'team-ops': ['lu-amina', 'lu-olim', 'lu-html'], 'team-it': ['lu-bek', 'lu-bot'] },
    });
    const { h: target } = await officerHarness(linear);
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', state: 'done' },
          { action: 'update', identifier: 'OPS-13', person: 'A <B> & Co' },
        ],
      },
    });

    const card = target.tg.cardsIn(GROUP_ID)[0]!;
    expect(card.html).toContain('</a> <b>Book the hall for the winter meetup</b> (assigned to Amina)\nMove to A &amp; &lt;b&gt;B&lt;/b&gt;');
    expect(card.html).toContain('</a> <b>Order tea for the meetup</b> (assigned to Bek)\nAssign to A &lt;B&gt; &amp; Co');
    expect(card.text).toContain('OPS-12 Book the hall for the winter meetup (assigned to Amina)\nMove to A & <b>B</b>');
    expect(card.text).toContain('OPS-13 Order tea for the meetup (assigned to Bek)\nAssign to A <B> & Co');
  });

  it('stops the remaining items when an officer audit row cannot be written, keeping the result already obtained', async () => {
    const { h: target, linear } = await officerHarness();
    for (let i = 0; i < 17; i += 1) {
      await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-14', outcome: 'done' });
    }
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-14', due_date: '2026-11-30' },
        ],
      },
    });
    const card = target.tg.cardsIn(GROUP_ID)[0]!;
    for (let i = 0; i < 2; i += 1) {
      await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-14', outcome: 'done' });
    }
    target.failStore('logAction', 1);

    await target.press(OFFICER, card, confirmLabel(card));

    expect(linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Olim asked to update deadline from 2026-11-20 to 2026-11-30. Done.'] },
    ]);
    expect(target.tg.message(GROUP_ID, card.messageId).text).toBe(
      `Due date of OPS-12 moved to 30 Nov.\n${updateIssuesStatus.notChanged} OPS-13, OPS-14`,
    );
    expect(target.tg.message(GROUP_ID, card.messageId).buttons).toEqual([
      { text: 'Open OPS-12', url: 'https://linear.app/example/issue/OPS-12' },
    ]);
    const id = parseCallbackData(card.buttons[0]!.data!)!.id;
    expect(await target.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
  });

  const TWO_STEPS = {
    name: 'linear_batch',
    input: { steps: [{ action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' }, { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' }] },
  };

  it('logs step 1 as interrupted and leaves the daily limit alone when the last read before the first step fails', async () => {
    const { h: target, linear } = await officerHarness();
    for (let i = 0; i < 18; i += 1) {
      await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-14', outcome: 'done' });
    }
    await askOfficer(target, TWO_STEPS);
    const card = target.tg.cardsIn(GROUP_ID)[0]!;
    const id = cardId(card);
    // The run reads its row twice: on its own, then inside the officer lock. The second read fails.
    let reads = 0;
    target.onStore('getPending', async () => {
      if ((await target.rawStore.getPending(id))?.state !== 'running') return;
      reads += 1;
      if (reads === 2) throw new Error('store down');
    });
    await target.press(OFFICER, card, confirmLabel(card));
    target.onStore('getPending', null);
    expect(await target.store.getPending(id)).toMatchObject({ state: 'running' });

    await target.advance(5 * MINUTE);

    expect(linear.mutations).toEqual([]);
    const audit = (await target.auditIds()).filter((entry) => entry.actionId === id);
    expect(audit.map(({ step, outcome }) => ({ step, outcome })).sort((a, b) => a.step! - b.step!)).toEqual([
      { step: 1, outcome: 'interrupted' },
      { step: 2, outcome: 'interrupted' },
    ]);
    // 18 changes today: two more fit only when the interrupted card used none.
    await askOfficer(target, TWO_STEPS);
    expect(target.tg.cardsIn(GROUP_ID)).toHaveLength(2);
  });

  it('logs step 1 as unconfirmed when it was sent but neither its audit row nor the end of the card could be stored', async () => {
    const { h: target, linear } = await officerHarness();
    await askOfficer(target, TWO_STEPS);
    const card = target.tg.cardsIn(GROUP_ID)[0]!;
    const id = cardId(card);
    target.failStore('logAction', 2);
    target.failStore('finishWithResult', 1);
    target.failStore('interruptPending', 1);
    target.failStore('clearPayload', 1);
    await target.press(OFFICER, card, confirmLabel(card));
    expect(linear.mutations.filter((m) => m.method === 'updateIssue')).toEqual([{ method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] }]);
    expect(await target.store.getPending(id)).toMatchObject({ state: 'running' });

    await target.advance(5 * MINUTE);

    const audit = (await target.auditIds()).filter((entry) => entry.actionId === id);
    expect(audit.map(({ step, outcome }) => ({ step, outcome })).sort((a, b) => a.step! - b.step!)).toEqual([
      { step: 1, outcome: 'unconfirmed' },
      { step: 2, outcome: 'interrupted' },
    ]);
  });

  it('serialises two cards pressed at once for one officer, so only one change applies at 19/20', async () => {
    const { h: target, linear } = await officerHarness();
    for (let i = 0; i < 18; i += 1) {
      await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-14', outcome: 'done' });
    }
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
        ],
      },
    });
    await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-14', outcome: 'done' });
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-14', due_date: '2026-11-30' } });
    const cards = target.tg.cardsIn(GROUP_ID);
    expect(cards).toHaveLength(2);
    const multi = cards.find((card) => card.text.startsWith('2 Linear changes'))!;
    const single = cards.find((card) => card !== multi)!;
    target.onStore('countChanges', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });

    await Promise.all([target.press(OFFICER, multi, confirmLabel(multi)), target.press(OFFICER, single, confirmLabel(single))]);

    expect(linear.mutations.filter((mutation) => mutation.method === 'updateIssue')).toHaveLength(1);
  });

  it('rechecks fresh access before each item and interrupts with the results already obtained', async () => {
    const { h: target, linear } = await officerHarness();
    const updateIssue = linear.updateIssue.bind(linear);
    linear.updateIssue = async (issueId, update) => {
      await updateIssue(issueId, update);
      if (issueId === 'issue-OPS-12') target.revoke(OFFICER);
    };
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-14', due_date: '2026-11-30' },
        ],
      },
    });
    const card = target.tg.cardsIn(GROUP_ID)[0]!;

    await target.press(OFFICER, card, confirmLabel(card));

    expect(linear.mutations).toEqual([
      // The log comment after the change is a write too: the officer was revoked by then, so it is not sent.
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
    ]);
    const shown = target.tg.message(GROUP_ID, card.messageId);
    expect(shown.text).toBe(`Due date of OPS-12 moved to 30 Nov.\n${updateIssuesStatus.notChanged} OPS-13, OPS-14`);
    expect(shown.buttons).toEqual([
      { text: 'Open OPS-12', url: 'https://linear.app/example/issue/OPS-12' },
    ]);
    const id = parseCallbackData(card.buttons[0]!.data!)!.id;
    expect(await target.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
  });

  it('checks the officer teams fresh when proposing linear_batch, so a removed officer sees no title of the lost team', async () => {
    const { h: target, linear } = await officerHarness();
    linear.members['team-it'] = [...(linear.members['team-it'] ?? []), OFFICER_USER.id];
    await askOfficer(target, { name: 'list_issues', input: {} });
    linear.members['team-it'] = ['lu-bek', 'lu-bot'];
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'IT-7', due_date: '2026-11-30' },
        ],
      },
    });

    const cards = target.tg.cardsIn(GROUP_ID);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.text).toBe('1 Linear change\n1. Change OPS-12 Book the hall for the winter meetup (assigned to Amina)\nMove due date to 30 Nov (was 20 Nov)');
    expect(JSON.parse(target.model.toolResults(3)[0]!.content as string)).toMatchObject({ not_on_card: ['Not done: change IT-7: issue IT-7 cannot be seen with your Linear access'] });
    expect(JSON.stringify(target.tg.messagesTo(GROUP_ID))).not.toContain('Renew the domain');
    expect(JSON.stringify(target.model.toolResults(3))).not.toContain('Renew the domain');
  });

  it('applies the first of two single cards pressed at once for one officer and refuses the second at 19/20', async () => {
    const { h: target, linear } = await officerHarness();
    for (let i = 0; i < 19; i += 1) {
      await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-14', outcome: 'done' });
    }
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-13', due_date: '2026-11-30' } });
    const cards = target.tg.cardsIn(GROUP_ID);
    expect(cards).toHaveLength(2);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const firstInLock = new Promise<void>((resolve) => {
      entered = resolve;
    });
    target.onStore('countChanges', async () => {
      entered();
      await gate;
    });

    const first = target.press(OFFICER, cards[0]!, confirmLabel(cards[0]!));
    await firstInLock;
    const second = target.press(OFFICER, cards[1]!, confirmLabel(cards[1]!));
    await new Promise((resolve) => setTimeout(resolve, 20));
    target.onStore('countChanges', null);
    release();
    await Promise.all([first, second]);

    expect(linear.mutations.filter((mutation) => mutation.method === 'updateIssue')).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
    ]);
    expect(target.tg.message(GROUP_ID, cards[0]!.messageId).text).toBe('Due date of OPS-12 moved to 30 Nov.');
    expect(target.tg.message(GROUP_ID, cards[1]!.messageId).text).toBe(`OPS-13: ${linearStatus.rejected.limit}`);
    const outcomes = (await target.actionLog()).filter((entry) => entry.kind === 'set_due_date');
    expect(outcomes).toEqual([
      { telegramUserId: OFFICER.id, kind: 'set_due_date', linearIdentifier: 'OPS-12', outcome: 'done' },
      { telegramUserId: OFFICER.id, kind: 'set_due_date', linearIdentifier: 'OPS-13', outcome: 'failed' },
    ]);
  });

  it('changes no issue and leaves a single officer card as it was when the officer loses access while the issue is read', async () => {
    const { h: target, linear } = await officerHarness();
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });
    const card = target.tg.cardsIn(GROUP_ID)[0]!;
    const read = linear.getIssue.bind(linear);
    linear.getIssue = async (issueId) => {
      target.revoke(OFFICER);
      return read(issueId);
    };

    await target.press(OFFICER, card, confirmLabel(card));

    expect(linear.mutations).toEqual([]);
    expect(target.tg.message(GROUP_ID, card.messageId)).toEqual(card);
    expect(await target.actionLog()).toEqual([{ telegramUserId: OFFICER.id, kind: 'set_due_date', linearIdentifier: 'OPS-12', outcome: 'cancelled' }]);
  });

  it('drops a queued card silently as cancelled when its officer leaves the group while it waits', async () => {
    const { h: target, linear } = await officerHarness();
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-13', due_date: '2026-11-30' } });
    const [first, second] = target.tg.cardsIn(GROUP_ID) as [ReturnType<typeof target.tg.cardsIn>[number], ReturnType<typeof target.tg.cardsIn>[number]];
    const release = holdMutations(linear);
    await target.deliver(callback(OFFICER, GROUP_ID, first.buttons[0]!.data!, first.messageId));
    await expect.poll(() => linear.mutations.length).toBe(1);
    await target.deliver(callback(OFFICER, GROUP_ID, second.buttons[0]!.data!, second.messageId));
    await tick();
    target.revoke(OFFICER);
    release();
    await target.app.idle();

    expect(linear.mutations.filter((mutation) => mutation.method === 'updateIssue')).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
    ]);
    expect(target.tg.message(GROUP_ID, second.messageId)).toEqual(second);
    expect(await target.store.getPending(cardId(second))).toMatchObject({ state: 'cancelled', payload: {} });
    expect(await target.actionLog()).toEqual([
      { telegramUserId: OFFICER.id, kind: 'set_due_date', linearIdentifier: 'OPS-12', outcome: 'done' },
      { telegramUserId: OFFICER.id, kind: 'set_due_date', linearIdentifier: 'OPS-13', outcome: 'cancelled' },
    ]);
  });

  it('finishes a queued linear_batch card silently as cancelled when access is lost before any item', async () => {
    const { h: target, linear } = await officerHarness();
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-14', due_date: '2026-11-30' } });
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
        ],
      },
    });
    const [first, second] = target.tg.cardsIn(GROUP_ID) as [ReturnType<typeof target.tg.cardsIn>[number], ReturnType<typeof target.tg.cardsIn>[number]];
    const release = holdMutations(linear);
    await target.deliver(callback(OFFICER, GROUP_ID, first.buttons[0]!.data!, first.messageId));
    await expect.poll(() => linear.mutations.length).toBe(1);
    await target.deliver(callback(OFFICER, GROUP_ID, second.buttons[0]!.data!, second.messageId));
    await tick();
    target.revoke(OFFICER);
    release();
    await target.app.idle();

    expect(linear.mutations.filter((mutation) => mutation.method === 'updateIssue')).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-14', { dueDate: '2026-11-30' }] },
    ]);
    expect(target.tg.message(GROUP_ID, second.messageId)).toEqual(second);
    expect(await target.store.getPending(cardId(second))).toMatchObject({ state: 'cancelled', payload: {} });
    expect(await target.actionLog()).toEqual([
      { telegramUserId: OFFICER.id, kind: 'set_due_date', linearIdentifier: 'OPS-14', outcome: 'done' },
      { telegramUserId: OFFICER.id, kind: 'linear_batch', linearIdentifier: null, outcome: 'cancelled' },
    ]);
  });

  it('drops a queued card that stopped running before its lock turn, with no Linear write', async () => {
    const { h: target, linear } = await officerHarness();
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-13', due_date: '2026-11-30' } });
    const [first, second] = target.tg.cardsIn(GROUP_ID) as [ReturnType<typeof target.tg.cardsIn>[number], ReturnType<typeof target.tg.cardsIn>[number]];
    const release = holdMutations(linear);
    await target.deliver(callback(OFFICER, GROUP_ID, first.buttons[0]!.data!, first.messageId));
    await expect.poll(() => linear.mutations.length).toBe(1);
    await target.deliver(callback(OFFICER, GROUP_ID, second.buttons[0]!.data!, second.messageId));
    await tick();
    await target.rawStore.interruptPending(cardId(second), target.now.value);
    release();
    await target.app.idle();

    expect(linear.mutations.filter((mutation) => mutation.method === 'updateIssue')).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
    ]);
    expect(await target.store.getPending(cardId(second))).toMatchObject({ state: 'interrupted', payload: {} });
    expect(target.tg.message(GROUP_ID, second.messageId)).toEqual(second);
    expect(await target.actionLog()).toEqual([
      { telegramUserId: OFFICER.id, kind: 'set_due_date', linearIdentifier: 'OPS-12', outcome: 'done' },
    ]);
  });

  it('drops a queued linear_batch card that stopped running before its lock turn, with no Linear write', async () => {
    const { h: target, linear } = await officerHarness();
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-14', due_date: '2026-11-30' } });
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
        ],
      },
    });
    const [first, second] = target.tg.cardsIn(GROUP_ID) as [ReturnType<typeof target.tg.cardsIn>[number], ReturnType<typeof target.tg.cardsIn>[number]];
    const release = holdMutations(linear);
    await target.deliver(callback(OFFICER, GROUP_ID, first.buttons[0]!.data!, first.messageId));
    await expect.poll(() => linear.mutations.length).toBe(1);
    await target.deliver(callback(OFFICER, GROUP_ID, second.buttons[0]!.data!, second.messageId));
    await tick();
    await target.rawStore.interruptPending(cardId(second), target.now.value);
    release();
    await target.app.idle();

    expect(linear.mutations.filter((mutation) => mutation.method === 'updateIssue')).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-14', { dueDate: '2026-11-30' }] },
    ]);
    expect(await target.store.getPending(cardId(second))).toMatchObject({ state: 'interrupted', payload: {} });
    expect(target.tg.message(GROUP_ID, second.messageId)).toEqual(second);
    expect(await target.actionLog()).toEqual([
      { telegramUserId: OFFICER.id, kind: 'set_due_date', linearIdentifier: 'OPS-14', outcome: 'done' },
    ]);
  });

  it('runs a queued card older than the stranded threshold once, neither interrupted nor run twice', async () => {
    const { h: target, linear } = await officerHarness();
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-13', due_date: '2026-11-30' } });
    const [first, second] = target.tg.cardsIn(GROUP_ID) as [ReturnType<typeof target.tg.cardsIn>[number], ReturnType<typeof target.tg.cardsIn>[number]];
    const release = holdMutations(linear);
    await target.deliver(callback(OFFICER, GROUP_ID, first.buttons[0]!.data!, first.messageId));
    await expect.poll(() => linear.mutations.length).toBe(1);
    await target.deliver(callback(OFFICER, GROUP_ID, second.buttons[0]!.data!, second.messageId));
    await tick();
    await target.advance(6 * MINUTE);
    expect(await target.store.getPending(cardId(first))).toMatchObject({ state: 'running' });
    expect(await target.store.getPending(cardId(second))).toMatchObject({ state: 'running' });
    release();
    await target.app.idle();

    expect(linear.mutations.filter((mutation) => mutation.method === 'updateIssue')).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
      { method: 'updateIssue', args: ['issue-OPS-13', { dueDate: '2026-11-30' }] },
    ]);
    expect(target.tg.message(GROUP_ID, first.messageId).text).toBe('Due date of OPS-12 moved to 30 Nov.');
    expect(target.tg.message(GROUP_ID, second.messageId).text).toBe('Due date of OPS-13 moved to 30 Nov.');
    expect((await target.actionLog()).filter((entry) => entry.outcome === 'interrupted')).toEqual([]);
    expect((await target.actionLog()).filter((entry) => entry.outcome === 'done')).toHaveLength(2);
  });

  it('counts a successful write with a failed audit row toward the cap, refusing the next card', async () => {
    const { h: target, linear } = await officerHarness();
    for (let i = 0; i < 19; i += 1) {
      await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-14', outcome: 'done' });
    }
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });
    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-13', due_date: '2026-11-30' } });
    const [first, second] = target.tg.cardsIn(GROUP_ID) as [ReturnType<typeof target.tg.cardsIn>[number], ReturnType<typeof target.tg.cardsIn>[number]];
    target.failStore('logAction', 1);

    await target.press(OFFICER, first, confirmLabel(first));
    expect(linear.mutations.filter((mutation) => mutation.method === 'updateIssue')).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
    ]);

    await target.press(OFFICER, second, confirmLabel(second));
    expect(linear.mutations.filter((mutation) => mutation.method === 'updateIssue')).toHaveLength(1);
    expect(target.tg.message(GROUP_ID, second.messageId).text).toBe(`OPS-13: ${linearStatus.rejected.limit}`);

    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-12-01' } });
    expect(target.model.toolResults(5)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: OFFICER_DAILY_LIMIT }) });
    expect(target.tg.cardsIn(GROUP_ID)).toHaveLength(2);
  });

  it('counts an linear_batch item whose audit row failed toward the cap, refusing the next card', async () => {
    const { h: target, linear } = await officerHarness();
    for (let i = 0; i < 18; i += 1) {
      await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-14', outcome: 'done' });
    }
    await askOfficer(target, {
      name: 'linear_batch',
      input: {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
        ],
      },
    });
    const card = target.tg.cardsIn(GROUP_ID)[0]!;
    await target.rawStore.logAction({ at: target.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-14', outcome: 'done' });
    target.failStore('logAction', 1);

    await target.press(OFFICER, card, confirmLabel(card));

    expect(linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Olim asked to update deadline from 2026-11-20 to 2026-11-30. Done.'] },
    ]);
    expect(target.tg.message(GROUP_ID, card.messageId).text).toBe(
      `Due date of OPS-12 moved to 30 Nov.\n${updateIssuesStatus.notChanged} OPS-13`,
    );
    expect(await target.store.getPending(cardId(card))).toMatchObject({ state: 'interrupted', payload: {} });

    await askOfficer(target, { name: 'set_due_date', input: { identifier: 'OPS-14', due_date: '2026-11-30' } });
    expect(target.model.toolResults(3)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: OFFICER_DAILY_LIMIT }) });
    expect(target.tg.cardsIn(GROUP_ID)).toHaveLength(1);
  });

  it('gives a guard-refused round no round cost and withholds the restatement after linear_batch', async () => {
    const { h: target, linear } = await officerHarness();
    target.model.script(
      tool('list_issues', {}),
      tools(
        { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } },
        { name: 'set_due_date', input: { identifier: 'OPS-13', due_date: '2026-11-30' } },
      ),
      tool('linear_batch', {
        steps: [
          { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
          { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
        ],
      }),
      text('Card is ready.'),
    );

    await target.send(groupText(OFFICER, GROUP_ID, `${BOT_MENTION} change both due dates`));

    expect(target.tg.cardsIn(GROUP_ID)).toHaveLength(1);
    for (const result of target.model.toolResults(2)) {
      expect(result).toMatchObject({ is_error: true, content: JSON.stringify({ error: MULTIPLE_LINEAR_CHANGES_REFUSAL }) });
    }
    expect(target.model.toolResults(3)[0]).toMatchObject({ content: JSON.stringify({ status: 'awaiting_confirmation' }) });
    expect(target.tg.textsTo(GROUP_ID)).not.toContain('Card is ready.');
    expect(linear.mutations).toEqual([]);
  });
});

describe('linear_batch for a member', () => {
  const MEMBERS_GROUP = -1001000000400;

  function memberRegister(): AccessRegister {
    return {
      on: true,
      groups: [
        { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
        { key: 'de-members', chatId: MEMBERS_GROUP, country: 'DE', kind: 'members' },
      ],
      exec: [TG.amina.id, TG.bek.id],
      brief: [],
      mail: new Map(),
      owner: TG.amina.id,
      members: { dailyRequests: 200, maxAnswerTokens: 400 },
    };
  }

  it('offers no linear_batch tool and refuses a call for it', async () => {
    const target = await createHarness({ register: memberRegister() });
    target.tg.setStatus(MEMBERS_GROUP, TG.member.id, 'member');
    target.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'update', identifier: 'OPS-12', state: 'done' },
          { action: 'update', identifier: 'OPS-13', state: 'done' },
        ],
      }),
      text('No.'),
    );

    await target.send(groupText(TG.member, MEMBERS_GROUP, `${BOT_MENTION} change two issues`));

    const offered = ((target.model.requests[0]!.tools ?? []) as { name?: string }[]).map((entry) => entry.name ?? '');
    expect(offered).not.toContain('linear_batch');
    expect(memberToolList({ knowledge: true }).map((t) => t.name)).not.toContain('linear_batch');
    expect(target.model.toolResults(1)[0]).toMatchObject({
      is_error: true,
      content: JSON.stringify({ error: MEMBER_TOOL_REFUSAL }),
    });
    expect(target.tg.cardsIn(MEMBERS_GROUP)).toEqual([]);
    expect(target.linear.mutations).toEqual([]);
  });

  it('refuses Linear writes for a member before the guard, logging each member_tool_refused', async () => {
    const target = await createHarness({ register: memberRegister() });
    target.tg.setStatus(MEMBERS_GROUP, TG.member.id, 'member');
    target.model.script(
      tools(
        { name: 'set_state', input: { identifier: 'OPS-12', state: 'done' } },
        { name: 'set_due_date', input: { identifier: 'OPS-13', due_date: '2026-11-30' } },
      ),
      text('No.'),
    );

    await target.send(groupText(TG.member, MEMBERS_GROUP, `${BOT_MENTION} change two issues`));

    for (const result of target.model.toolResults(1)) {
      expect(result).toMatchObject({ is_error: true, content: JSON.stringify({ error: MEMBER_TOOL_REFUSAL }) });
    }
    expect(target.logs.filter((entry) => entry.includes('member_tool_refused'))).toHaveLength(2);
    expect(target.tg.cardsIn(MEMBERS_GROUP)).toEqual([]);
  });
});
