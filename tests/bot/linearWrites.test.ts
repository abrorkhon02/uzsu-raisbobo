import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { linearStatus } from '../../src/copy';
import { LinearError, type LinearUser } from '../../src/linear/types';
import { parseCallbackData } from '../../src/services/actions';
import { OFFICER_DAILY_LIMIT } from '../../src/tools/runner';
import { FakeLinear, USERS } from '../helpers/fakeLinear';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText, type ShownMessage } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DO_IT = '✅ Do it';
const UNCONFIRMED = 'not confirmed, it may already be in Linear. Check before asking again.';
const OFFICER = TG.member;
const OLIM: LinearUser = { id: 'lu-olim', name: 'Olim Linear', email: 'olim@uzsu.example' };

const cardId = (card: ShownMessage): string => parseCallbackData(card.buttons.find((button) => button.text === DO_IT)!.data!)!.id;

/** TG.member is an officer linked to a member of the Operations team. */
async function officer(): Promise<{ h: Harness; linear: FakeLinear; propose: (name: string, input: unknown) => Promise<ShownMessage> }> {
  const register: AccessRegister = {
    on: true,
    groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 200, maxAnswerTokens: 400 },
  };
  const linear = new FakeLinear({ users: [...USERS, OLIM], members: { 'team-ops': ['lu-amina', 'lu-olim'], 'team-it': ['lu-bek', 'lu-bot'] } });
  const h = await createHarness({ register, linearClient: linear });
  await h.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: OFFICER.id, linearId: OLIM.id, source: 'card', now: h.now.value });
  const propose = async (name: string, input: unknown): Promise<ShownMessage> => {
    h.model.script(tool(name, input), text('Done.'));
    await h.send(groupText(OFFICER, GROUP_ID, `${BOT_MENTION} please`));
    return h.tg.cardsIn(GROUP_ID).at(-1)!;
  };
  return { h, linear, propose };
}

/** The officer leaves Operations once the change of `issueId` has started, right before the client would send it. */
function leaveTeamBeforeUpdateOf(linear: FakeLinear, issueId: string): void {
  const update = linear.updateIssue.bind(linear);
  linear.updateIssue = (id, change, authorize) => {
    linear.members['team-ops'] = id === issueId ? ['lu-amina'] : ['lu-amina', 'lu-olim'];
    return update(id, change, authorize);
  };
}

describe("an officer's scope is read again right before each write", () => {
  it('writes nothing on a single card when the officer leaves the team after the change started', async () => {
    const { h, linear, propose } = await officer();
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    leaveTeamBeforeUpdateOf(linear, 'issue-OPS-12');

    await h.press(OFFICER, card, DO_IT);

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe(`OPS-12: ${linearStatus.rejected.team}`);
    expect((await h.actionLog()).map((row) => row.outcome)).toEqual(['failed']);
  });

  it('writes nothing for the batch step during which the officer leaves the team', async () => {
    const { h, linear, propose } = await officer();
    const card = await propose('linear_batch', {
      steps: [
        { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
        { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
      ],
    });
    leaveTeamBeforeUpdateOf(linear, 'issue-OPS-13');

    await h.press(OFFICER, card, DO_IT);

    expect(linear.mutations.filter((mutation) => mutation.method === 'updateIssue').map((mutation) => mutation.args[0])).toEqual(['issue-OPS-12']);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe(`OPS-13: ${linearStatus.rejected.team}\nDue date of OPS-12 moved to 30 Nov.`);
  });
});

describe("an officer's single card refused right before the send", () => {
  /** Runs `change` once the card's write has started, right before the client asks whether it may send. */
  function beforeSend(linear: FakeLinear, change: () => Promise<void> | void): void {
    const update = linear.updateIssue.bind(linear);
    linear.updateIssue = async (id, input, authorize) => {
      await change();
      return update(id, input, authorize);
    };
  }

  it('says the account is no longer linked when their Linear user is gone', async () => {
    const { h, linear, propose } = await officer();
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    beforeSend(linear, () => void linear.users.splice(linear.users.findIndex((user) => user.id === OLIM.id), 1));

    await h.press(OFFICER, card, DO_IT);

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe('OPS-12: ⚠️ Not changed: your account is no longer linked to Linear.');
  });

  it('says the daily limit is reached when the 20th change of the day was recorded meanwhile', async () => {
    const { h, linear, propose } = await officer();
    const change = () => h.rawStore.logAction({ at: h.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-13', outcome: 'done' });
    for (let i = 0; i < 19; i += 1) await change();
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    beforeSend(linear, change);

    await h.press(OFFICER, card, DO_IT);

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe('OPS-12: ⚠️ Not changed: daily limit of 20 Linear changes reached.');
  });

  it('says the new assignee is not in the team when they left it', async () => {
    const { h, linear, propose } = await officer();
    const card = await propose('assign', { identifier: 'OPS-13', person: 'Amina K.' });
    beforeSend(linear, () => {
      linear.members['team-ops'] = ['lu-olim'];
    });

    await h.press(OFFICER, card, DO_IT);

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe("OPS-13: ⚠️ Not changed: the new assignee is not a member of the issue's team.");
  });
});

describe('the audit row is there before the card is edited', () => {
  /** The audit rows as they were at each edit of a card. */
  function rowsAtEdits(h: Harness): string[][] {
    const seen: string[][] = [];
    h.tg.onCall = async (method) => {
      if (method === 'editMessageText') seen.push((await h.auditIds()).map((row) => row.outcome));
    };
    return seen;
  }

  it('after a single card whose answer was lost', async () => {
    const h = await createHarness();
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters' }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'please'));
    h.linear.loseNextAnswer = true;
    const seen = rowsAtEdits(h);

    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id)[0]!, DO_IT);

    expect(seen).toEqual([['unconfirmed']]);
  });

  it('when recovery ends a card', async () => {
    const h = await createHarness();
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters' }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'please'));
    await h.store.claimPending(cardId(h.tg.cardsIn(TG.amina.id)[0]!), h.now.value);
    const seen = rowsAtEdits(h);

    await h.app.recover();

    expect(seen).toEqual([['interrupted']]);
  });
});

describe('a write whose answer was lost', () => {
  it('is shown and recorded as unconfirmed on a single card and counts toward the daily limit of an officer', async () => {
    const { h, linear, propose } = await officer();
    for (let i = 0; i < 19; i += 1) {
      await h.rawStore.logAction({ at: h.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-13', outcome: 'done' });
    }
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    linear.updateIssue = () => Promise.reject(new LinearError('Linear could not be reached', 'NETWORK', { mayHaveWritten: true }));

    await h.press(OFFICER, card, DO_IT);

    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe(`OPS-12: ⚠️ Not confirmed, it may already be in Linear. Check before asking again.`);
    expect((await h.actionLog()).at(-1)).toEqual({ telegramUserId: OFFICER.id, kind: 'set_due_date', linearIdentifier: 'OPS-12', outcome: 'unconfirmed' });

    await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-01' });
    expect(h.model.toolResults(3)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: OFFICER_DAILY_LIMIT }) });
  });

  it('counts toward the limit of an officer even when its audit row could not be stored', async () => {
    const { h, linear, propose } = await officer();
    for (let i = 0; i < 19; i += 1) {
      await h.rawStore.logAction({ at: h.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-13', outcome: 'done' });
    }
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    linear.updateIssue = () => Promise.reject(new LinearError('Linear could not be reached', 'NETWORK', { mayHaveWritten: true }));
    h.failStore('logAction');

    await h.press(OFFICER, card, DO_IT);

    await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-01' });
    expect(h.model.toolResults(3)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: OFFICER_DAILY_LIMIT }) });
  });
});

describe('a new issue or comment asked for again', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });

  async function run(name: string, input: unknown): Promise<string> {
    h.model.script(tool(name, input), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'please'));
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;
    await h.press(TG.amina, card, DO_IT);
    return h.tg.message(TG.amina.id, card.messageId).text;
  }

  const created = (): number => h.linear.mutations.filter((mutation) => mutation.method === 'createIssue').length;

  it('finds the issue whose answer was lost instead of creating a second one, and creates a new one after that', async () => {
    const issue = { team: 'OPS', title: 'Print posters' };
    h.linear.loseNextAnswer = true;
    expect(await run('create_issue', issue)).toBe('Print posters: ⚠️ Not confirmed, it may already be in Linear. Check before asking again.');

    // The repeat comes as a step of a batch card this time: the content decides, not the card.
    const repeat = await run('linear_batch', { steps: [{ action: 'create', ...issue }, { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' }] });
    expect(repeat).toBe('OPS-101: Already in Linear from your earlier request.\nDue date of OPS-12 moved to 30 Nov.');
    expect(created()).toBe(1);
    expect(h.linear.sentIds[1]).toBe(h.linear.sentIds[0]);

    expect(await run('create_issue', issue)).toBe('Created OPS-102.');
    expect(created()).toBe(2);
  });

  it('adds a comment whose answer was lost only once', async () => {
    const comment = { identifier: 'OPS-12', text: 'The hall is booked.' };
    h.linear.loseNextAnswer = true;
    expect(await run('add_comment', comment)).toContain('⚠️ Not confirmed');

    expect(await run('add_comment', comment)).toBe('Comment on OPS-12: Already in Linear from your earlier request.');

    expect(h.linear.mutations.filter((mutation) => mutation.method === 'addComment')).toHaveLength(1);
  });

  it('sends a request with other content under another id', async () => {
    h.linear.loseNextAnswer = true;
    await run('create_issue', { team: 'OPS', title: 'Print posters' });

    expect(await run('create_issue', { team: 'OPS', title: 'Print flyers' })).toBe('Created OPS-102.');
    expect(created()).toBe(2);
  });

  it('finds an issue created right before the process stopped, by the id in the audit row of the recovery', async () => {
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters' }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'please'));
    const id = cardId(h.tg.cardsIn(TG.amina.id)[0]!);
    await h.store.claimPending(id, h.now.value);
    const writeId = ((await h.store.getPending(id))!.payload as { writeId: string }).writeId;
    await h.linear.createIssue({ id: writeId, teamId: 'team-ops', title: 'Print posters' });

    await h.app.recover();

    expect(await h.auditIds()).toEqual([{ actionId: id, step: null, writeId, outcome: 'interrupted' }]);
    expect(await run('create_issue', { team: 'OPS', title: 'Print posters' })).toBe('OPS-101: Already in Linear from your earlier request.');
    expect(created()).toBe(1);
  });

  const POSTERS = { team: 'OPS', title: 'Print posters' };
  const LOST = 'Print posters: ⚠️ Not confirmed, it may already be in Linear. Check before asking again.';
  const comments = (): unknown[] => h.linear.mutations.filter((mutation) => mutation.method === 'addComment').map((mutation) => mutation.args[0]);

  it('writes no log comment to an issue it finds, on a single card', async () => {
    h.linear.loseNextAnswer = true;
    await run('create_issue', POSTERS);

    expect(await run('create_issue', POSTERS)).toBe('OPS-101: Already in Linear from your earlier request.');
    expect(comments()).toEqual([]);

    await run('create_issue', POSTERS);
    expect(comments()).toEqual(['issue-OPS-102']);
  });

  it('writes no log comment to an issue it finds, in a batch', async () => {
    h.linear.loseNextAnswer = true;
    await run('create_issue', POSTERS);

    await run('linear_batch', { steps: [{ action: 'create', ...POSTERS }, { action: 'create', team: 'OPS', title: 'Print flyers' }] });

    expect(comments()).toEqual(['issue-OPS-102']);
  });

  it('says in a batch that a comment was there already', async () => {
    const comment = { identifier: 'OPS-12', text: 'The hall is booked.' };
    h.linear.loseNextAnswer = true;
    await run('add_comment', comment);

    expect(await run('linear_batch', { steps: [{ action: 'comment', ...comment }, { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' }] })).toBe(
      'Comment on OPS-12: Already in Linear from your earlier request.\nDue date of OPS-13 moved to 30 Nov.',
    );
  });

  it('calls an issue created when the lookup of its own first send finds it', async () => {
    const create = h.linear.createIssue.bind(h.linear);
    h.linear.createIssue = async (issue, authorize) => ({ ...(await create(issue, authorize)), found: true });

    expect(await run('create_issue', POSTERS)).toBe('Created OPS-101.');
  });

  it('closes the id of an issue deleted since, so the request after the refusal creates a new one', async () => {
    h.linear.loseNextAnswer = true;
    expect(await run('create_issue', POSTERS)).toBe(LOST);
    h.linear.deletedIssues.add('OPS-101');

    expect(await run('create_issue', POSTERS)).toBe('Print posters: ⚠️ Linear did not confirm. Check the issue before retrying.');
    expect(await run('create_issue', POSTERS)).toBe('Created OPS-102.');

    const [first, second, third] = h.linear.sentIds;
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it('closes the id of a deleted issue when a batch step is refused', async () => {
    const steps = [{ action: 'create', ...POSTERS }, { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' }];
    h.linear.loseNextAnswer = true;
    await run('create_issue', POSTERS);
    h.linear.deletedIssues.add('OPS-101');

    expect(await run('linear_batch', { steps })).toContain('Print posters: ⚠️ Linear did not confirm.');
    expect(await run('linear_batch', { steps })).toBe('Created OPS-102: Print posters.\nDue date of OPS-12 moved to 30 Nov.');
  });

  it.each([
    ['a single card', 'create_issue', POSTERS],
    ['a batch', 'linear_batch', { steps: [{ action: 'create', ...POSTERS }, { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' }] }],
  ])('keeps the id open when a repeat on %s fails without proof that the issue is absent', async (_name, kind, input) => {
    h.linear.loseNextAnswer = true;
    await run('create_issue', POSTERS);
    const create = h.linear.createIssue.bind(h.linear);
    h.linear.createIssue = () => Promise.reject(new LinearError('rate limited by Linear', 'RATE_LIMITED'));
    expect(await run(kind, input)).toContain('Print posters: ⚠️ Linear did not confirm.');
    h.linear.createIssue = create;

    expect(await run('create_issue', POSTERS)).toBe('OPS-101: Already in Linear from your earlier request.');
    expect(created()).toBe(1);
  });

  it('finds the issue when asked again exactly 24 hours later', async () => {
    h.linear.loseNextAnswer = true;
    await run('create_issue', POSTERS);
    await h.advance(24 * 60 * 60 * 1000);

    expect(await run('create_issue', POSTERS)).toBe('OPS-101: Already in Linear from your earlier request.');
  });

  it('creates a new issue when asked again one millisecond after 24 hours', async () => {
    h.linear.loseNextAnswer = true;
    await run('create_issue', POSTERS);
    await h.advance(24 * 60 * 60 * 1000 + 1);

    expect(await run('create_issue', POSTERS)).toBe('Created OPS-102.');
  });
});

describe('audit rows name their card and step', () => {
  const STEPS = [
    { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' },
    { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' },
    { action: 'update', identifier: 'OPS-14', due_date: '2026-11-30' },
  ];

  async function card(): Promise<{ h: Harness; shown: ShownMessage; id: string }> {
    const h = await createHarness();
    h.model.script(tool('linear_batch', { steps: STEPS }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'please'));
    const shown = h.tg.cardsIn(TG.amina.id)[0]!;
    return { h, shown, id: cardId(shown) };
  }

  it('when crash recovery ends a batch card', async () => {
    const { h, id } = await card();
    await h.store.claimPending(id, h.now.value);

    await h.app.recover();

    expect(await h.auditIds()).toEqual([1, 2, 3].map((step) => ({ actionId: id, step, writeId: null, outcome: 'interrupted' })));
  });

  it('when a run stops at a step whose answer was lost', async () => {
    const { h, shown, id } = await card();
    const update = h.linear.updateIssue.bind(h.linear);
    h.linear.updateIssue = (issueId, change, authorize) =>
      issueId === 'issue-OPS-13' ? Promise.reject(new LinearError('Linear could not be reached', 'NETWORK', { mayHaveWritten: true })) : update(issueId, change, authorize);

    await h.press(TG.amina, shown, DO_IT);

    expect(await h.auditIds()).toEqual([
      { actionId: id, step: 1, writeId: null, outcome: 'done' },
      { actionId: id, step: 2, writeId: null, outcome: 'unconfirmed' },
      { actionId: id, step: 3, writeId: null, outcome: 'interrupted' },
    ]);
  });
});

describe('steps that did not go through are never out of sight', () => {
  it('names a step of a later page first on the first page of the result', async () => {
    const h = await createHarness();
    const description = 'Collect the signed forms from every circle member and file them in the shared folder before the meeting starts.';
    const steps = Array.from({ length: 30 }, (_, index) => ({ action: 'create', team: 'OPS', title: `Task ${index + 1}`, description }));
    h.model.script(tool('linear_batch', { steps }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Thirty tasks.'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const create = h.linear.createIssue.bind(h.linear);
    h.linear.createIssue = (issue, authorize) => {
      if (issue.title === 'Task 28') h.linear.loseNextAnswer = true;
      return create(issue, authorize);
    };

    await h.press(TG.amina, card, DO_IT);

    const first = h.tg.message(TG.amina.id, card.messageId);
    expect(first.text.split('\n').slice(0, 3)).toEqual(['Page 1 of 2', `Task 28: ${UNCONFIRMED}`, 'Created OPS-101: Task 1.']);
    expect(first.buttons[0]!.text).toBe('Next ›');
  });

  it('keeps the first page of an officer inside the message limit by counting the failed steps that do not fit', async () => {
    const { h, linear, propose } = await officer();
    const long = (start: string, length: number): string => start.padEnd(length, 'x');
    const added = [1, 2, 3, 4, 5].map((n) => ({ id: `label-a${n}`, name: long(`Added ${n} `, 64) }));
    const removed = [1, 2, 3].map((n) => ({ id: `label-r${n}`, name: long(`Removed ${n} `, 64) }));
    linear.labels['team-ops'] = [...added, ...removed];
    const base = linear.issues.find((issue) => issue.identifier === 'OPS-12')!;
    const updated = [21, 22, 23, 24].map((n) => `OPS-${n}`);
    for (const identifier of updated) {
      linear.issues.push({ ...base, id: `issue-${identifier}`, identifier, title: 'Old', labels: removed.map((label) => label.name), labelIds: removed.map((label) => label.id) });
    }
    const names = (labels: { name: string }[]): string[] => labels.map((label) => label.name);
    const steps = [
      ...updated.map((identifier) => ({ action: 'update', identifier, title: long(`New ${identifier} `, 200), add_labels: names(added), remove_labels: names(removed) })),
      ...[5, 6, 7, 8, 9, 10].map((n) => ({ action: 'create', team: 'OPS', title: long(`Task ${n} `, 200) })),
    ];
    const card = await propose('linear_batch', { steps });
    const comment = linear.addComment.bind(linear);
    linear.addComment = async (issueId, ...rest) => {
      const outcome = await comment(issueId, ...rest);
      if (issueId === 'issue-OPS-24') linear.members['team-ops'] = ['lu-amina'];
      return outcome;
    };

    await h.press(OFFICER, card, DO_IT);

    const first = h.tg.message(GROUP_ID, card.messageId);
    const starts = (page: ShownMessage): string[] => page.text.split('\n').map((line) => line.split(' x')[0]!);
    expect(starts(first)).toEqual([
      'Page 1 of 2',
      'Task 5',
      'Task 6',
      'Task 7',
      'Task 8',
      '2 more steps did not succeed.',
      ...updated.map((identifier) => `${identifier} renamed to New ${identifier}`),
    ]);
    await h.press(OFFICER, first, 'Next ›');
    expect(starts(h.tg.message(GROUP_ID, card.messageId))).toEqual(['Page 2 of 2', 'Task 8', 'Task 9', 'Task 10']);
  });

  it('names every step left off the card of an officer, past the 1200 characters their details may have', async () => {
    const { h, propose } = await officer();
    const title = (n: number): string => `Collect the signed membership forms of circle number ${n} before Friday`;
    const steps = Array.from({ length: 10 }, (_, index) => ({ action: 'create', team: 'OPS', title: title(index + 1), ...(index === 0 ? {} : { assignee: `The volunteer who looked after the winter meetup desk ${index + 1}` }) }));

    await propose('linear_batch', { steps });

    const reply = h.tg.textsTo(GROUP_ID).slice(-2).join('\n');
    const named = reply.split('\n').flatMap((line) => /^Not done: step (\d+) \(/.exec(line)?.[1] ?? []);
    expect(named).toEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10']);
    expect(reply.length).toBeGreaterThan(1200);
  });
});
