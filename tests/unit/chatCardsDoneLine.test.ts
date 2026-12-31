import { describe, expect, it, vi } from 'vitest';
import { cardItems, cardResults, type ActionPayload, type InvitePayload, type InvitePlaceResult, type TargetResult } from '../../src/tools/actions';
import type { PeoplePlaceResult } from '../../src/tools/peopleCards';
import type { PeoplePayload, PeoplePlaceStep } from '../../src/tools/peopleSchemas';
import type { FakeElement } from '../helpers/fakeDom';
import { answerButton, lines, question } from '../helpers/linkQuestion';
import { card, checked, fakeClock, item, open, settled, world, type Card, type CardPage, type Outcome } from '../helpers/cardWorld';

fakeClock();

const made = (title: string, extra: Partial<Outcome> = {}): Outcome => ({ what: 'New task in Linear', title, state: 'done', ...extra });
const batch = () => card('b', 3, { kind: 'linear_batch', title: '3 tasks in Linear', items: [item('Pay the deposit'), item('Print posters'), item('Send the call')] });

interface End {
  id: string;
  state: string;
  results?: Outcome[];
}

/** The page shows the cards waiting, then all of them end elsewhere and the line of their end is drawn. */
async function ended(cards: Card[], ends: End[]): Promise<CardPage> {
  const server = world(cards);
  const page = await open(server);
  for (const { id, state, results } of ends) server.end(id, state, results === undefined ? {} : { results });
  await checked();
  await settled();
  return page;
}

/** The mark and the words of the one closing line. */
const line = (page: CardPage): [string | null, string | null] => {
  const head = page.kard().querySelector('.phead') ?? page.kard().querySelector('.line');
  return [head?.querySelector('svg')?.getAttribute('class') ?? null, head?.querySelector('.sum')?.textContent ?? null];
};

async function openResults(page: CardPage): Promise<FakeElement[]> {
  await page.click(page.kard().querySelector('.phead')!);
  return page.kard().querySelectorAll('.done-list li');
}

describe('the closing line of ended cards', () => {
  it('counts the new tasks when every action is one', async () => {
    const page = await ended([card('one', 3), card('two', 4)], [{ id: 'one', state: 'done' }, { id: 'two', state: 'done' }]);

    expect(line(page)).toEqual(['done', '2 tasks created in Linear']);
  });

  it.each([
    [['Malika', 'Rustam', 'Timur'], 'Task created for Malika, Rustam and Timur'],
    [['Malika', 'Rustam', 'Timur', 'Dilnoza'], 'Task created for Malika, Rustam and 2 more'],
  ])('says that one task was made, and for whom, for the parts of one task: %j', async (people, words) => {
    const results = people.map((person) => made('Prepare the hall', { person }));

    const page = await ended([card('shared', 3, { kind: 'linear_batch', items: [item('Prepare the hall')] })], [{ id: 'shared', state: 'done', results }]);

    expect(line(page)).toEqual(['done', words]);
  });

  it('counts a task for several people once beside another new task', async () => {
    const results = ['Malika', 'Rustam'].map((person) => made('Prepare the hall', { person }));
    const shared = card('shared', 3, { kind: 'linear_batch', items: [item('Prepare the hall')] });

    const page = await ended([shared, card('one', 4)], [{ id: 'shared', state: 'done', results }, { id: 'one', state: 'done' }]);

    expect(line(page)).toEqual(['done', '2 tasks created in Linear']);
  });

  it('says what the one action of another kind did', async () => {
    const due = card('due', 3, { kind: 'set_due_date', items: [item('Move the date', { what: 'Due date in Linear' })] });

    const page = await ended([due], [{ id: 'due', state: 'done' }]);

    expect(line(page)).toEqual(['done', 'Due date moved in Linear']);
  });

  it.each([
    ['Send this idea to the developer', 'Idea sent to the developer'],
    ['Send this fault to the developer', 'Fault sent to the developer'],
    ['Send this report to the developer', 'Report sent to the developer'],
  ])('says what was sent: %s', async (what, words) => {
    const sent = card('s', 3, { kind: 'send_idea', items: [item('Sign-in stops', { what })] });

    const page = await ended([sent], [{ id: 's', state: 'done' }]);

    expect(line(page)).toEqual(['done', words]);
  });

  it('says partly done for one action that was made in part', async () => {
    const removal = card('r', 3, { kind: 'notion_remove_text', items: [item('Spring event', { what: 'Remove from a Notion page' })] });

    const page = await ended([removal], [{ id: 'r', state: 'partly', results: [{ what: 'Remove from a Notion page', title: 'Spring event', state: 'failed', sentence: 'Only part was removed.' }] }]);

    expect(line(page)).toEqual(['failed', 'Partly done in Notion']);
  });

  it('counts actions when the kinds are mixed', async () => {
    const poll = card('poll', 4, { kind: 'create_poll', items: [item('Post the poll', { what: 'Post a poll' })] });

    const page = await ended([card('one', 3), poll], [{ id: 'one', state: 'done' }, { id: 'poll', state: 'done' }]);

    expect(line(page)).toEqual(['done', '2 actions done']);
  });

  it('says how many of a part were made, with the cross', async () => {
    const results = [made('Pay the deposit'), made('Print posters', { state: 'failed' }), made('Send the call')];

    const page = await ended([batch()], [{ id: 'b', state: 'partly', results }]);

    expect(line(page)).toEqual(['failed', '2 of 3 tasks created in Linear']);
  });

  it('says that an unconfirmed action is not confirmed, and where', async () => {
    const page = await ended([card('one', 3)], [{ id: 'one', state: 'unconfirmed', results: [made('Create one', { state: 'unconfirmed' })] }]);

    expect(line(page)).toEqual(['alert', 'Not confirmed in Linear']);
  });

  it('is one line for the several cards of one message', async () => {
    const page = await ended([card('one', 3), card('two', 4), card('three', 5)], [{ id: 'one', state: 'done' }, { id: 'two', state: 'done' }, { id: 'three', state: 'done' }]);

    expect([page.decks().length, line(page)[1]]).toEqual([1, '3 tasks created in Linear']);
  });

  it('comes by itself for a card made in part whose results are told', async () => {
    const results = [made('Pay the deposit'), made('Print posters', { state: 'failed' }), made('Send the call')];

    const page = await ended([batch()], [{ id: 'b', state: 'partly', results }]);

    expect([page.kard().querySelectorAll('.btns button').length, line(page)[1]]).toEqual([0, '2 of 3 tasks created in Linear']);
  });

  it('comes by itself for a card not confirmed whose results are told', async () => {
    const page = await ended([card('one', 3)], [{ id: 'one', state: 'unconfirmed', results: [made('Create one', { state: 'unconfirmed' })] }]);

    expect([page.kard().querySelectorAll('h3').length, line(page)[1]]).toEqual([0, 'Not confirmed in Linear']);
  });

  it('is not a button where no results are told', async () => {
    const page = await ended([card('one', 3)], [{ id: 'one', state: 'done' }]);

    expect([page.kard().querySelectorAll('button').length, line(page)[1]]).toEqual([0, '1 task created in Linear']);
  });
});

describe('the results under the closing line', () => {
  it('open a made one as a link, which asks before it opens a site that is not known', async () => {
    const results = [made('Pay the deposit', { url: 'https://tasks.example.com/OPS-1' })];
    const page = await ended([card('one', 3)], [{ id: 'one', state: 'done', results }]);
    const openLink = vi.fn();
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openLink });

    const [first] = await openResults(page);
    await page.click(first!.querySelector('a')!);
    const asked = [lines(question(page.doc.body))?.[0], openLink.mock.calls.length];
    await page.click(answerButton(page.doc.body, 'Open'));
    await settled();

    expect(asked).toEqual(['tasks.example.com', 0]);
    expect(openLink.mock.calls).toEqual([['https://tasks.example.com/OPS-1']]);
  });

  it('say why one failed or was not run, as text and never as markup, with no link', async () => {
    const results = [
      made('<img src=x>', { state: 'failed', sentence: '<img src=x> is not a member', url: 'https://linear.app/x' }),
      made('Print posters', { state: 'refused', sentence: 'It cannot be run here' }),
    ];
    const page = await ended([batch()], [{ id: 'b', state: 'partly', results }]);

    const rows = await openResults(page);

    expect(rows.map((row) => [row.querySelector('.tx span')!.textContent, row.querySelector('small')?.textContent])).toEqual([
      ['<img src=x>', '<img src=x> is not a member'],
      ['Print posters', 'It cannot be run here'],
    ]);
    expect([page.kard().querySelectorAll('img').length, page.kard().querySelectorAll('a').length]).toEqual([0, 0]);
  });

  it('say how much of a deleted task came back, on the row that is not a failed one', async () => {
    const results = [made('Hall', { sentence: 'Restored, but not every part (Lola)' })];
    const page = await ended([card('d', 3, { kind: 'delete_tasks' })], [{ id: 'd', state: 'done', results }]);

    const [row] = await openResults(page);

    expect([row!.getAttribute('data-st'), row!.querySelector('small')?.textContent]).toEqual(['done', 'Restored, but not every part (Lola)']);
  });
});

describe('a card about the Linear access of a person', () => {
  const TODAY = '2026-03-10';
  const tasks = { count: 0, titles: [] };
  const access = (kind: PeoplePayload['kind'], places: PeoplePlaceStep[], notes?: string[]): PeoplePayload => ({
    kind,
    askerName: 'Jahon',
    email: 'anna@example.org',
    personName: 'Anna Weber',
    personLabel: 'Anna Weber (anna@example.org)',
    places,
    ...(notes === undefined ? {} : { notes }),
  });
  const person = 'Anna Weber';
  const suspend = (workspace: string): PeoplePlaceStep => ({ do: 'suspend', workspace, accountId: `${workspace}-a`, person, tasks });
  const remove = (workspace: string, teamName: string): PeoplePlaceStep => ({ do: 'remove', workspace, accountId: `${workspace}-a`, person, membershipId: `${teamName}-m`, teamId: `${teamName}-t`, teamName, tasks });
  const reactivate = (workspace: string): PeoplePlaceStep => ({ do: 'reactivate', workspace, accountId: `${workspace}-a`, person, teamNames: [] });
  const cancel = (workspace: string): PeoplePlaceStep => ({ do: 'cancel_invite', workspace, inviteId: `${workspace}-i` });
  const done = (name: string, extra: Partial<PeoplePlaceResult> = {}): PeoplePlaceResult => ({ target: 'place', name, outcome: 'done', ...extra });
  const refused = (name: string): PeoplePlaceResult => ({ target: 'place', name, outcome: 'failed', reason: 'not_allowed' });

  /** The card as the server sends it to the page, and its end as the server words it. */
  const asCard = (payload: ActionPayload): Card => card('a', 3, { kind: payload.kind, doAll: false, items: cardItems(payload, TODAY) });
  const endedAs = (payload: ActionPayload, end: 'done' | 'partly' | 'failed', targets: TargetResult[]): End => ({
    id: 'a',
    state: end,
    results: cardResults(payload, { end, outcome: end === 'done' ? 'done' : 'failed', targets }, TODAY)!,
  });
  /** Each line as its workspace and what stands at it. */
  const lines = (node: FakeElement): string[][] => {
    const values = node.querySelectorAll('.facts dd');
    return node.querySelectorAll('.facts dt').map((label, index) => [label.textContent, values[index]!.textContent]);
  };
  const underLine = async (payload: PeoplePayload, end: 'done' | 'partly', targets: PeoplePlaceResult[]) => {
    const page = await ended([asCard(payload)], [endedAs(payload, end, targets)]);
    const said = line(page)[1];
    const [result] = await openResults(page);
    return [said, lines(result!)];
  };

  /** What stands at each workspace right after the press, before the server told a line. */
  const pressed = async (payload: PeoplePayload, button: string) => {
    const page = await open(world([asCard(payload)]));
    await page.tap(button);
    return lines(page.shown());
  };

  it.each([
    ['linear_remove', remove('DE_IT', 'Design'), 'Remove', 'Removed'],
    ['linear_suspend', suspend('DE_IT'), 'Suspend', 'Suspended'],
    ['linear_reactivate', reactivate('DE_IT'), 'Let back in', 'Back in'],
    ['linear_cancel_invite', cancel('DE_IT'), 'Cancel invite', 'Invite canceled'],
  ] as const)('says after %s what was done, in the closing line, and by a word at its workspace where no line is told', async (kind, place, button, word) => {
    const closing = line(await ended([asCard(access(kind, [place]))], [{ id: 'a', state: 'done' }]))[1];

    expect([closing, await pressed(access(kind, [place]), button)]).toEqual([word, [['DE_EXEC_IT', word]]]);
  });

  it('says at each workspace of a card done whole how many tasks are still with the person, and below how to undo it', async () => {
    const payload = access('linear_suspend', [suspend('DE_IT'), suspend('DE_OPS')]);

    const told = await underLine(payload, 'done', [done('DE_IT', { tasksLeft: 1 }), done('DE_OPS', { tasksLeft: 3 })]);

    expect(told).toEqual([
      'Suspended',
      [
        ['DE_EXEC_IT', 'Suspended. 1 open task in your teams is still with them.'],
        ['DE_OPS_INFOCOM', 'Suspended. 3 open tasks in your teams are still with them.'],
        ['Note', 'Letting them back in undoes the suspension.'],
      ],
    ]);
  });

  it('keeps the name in the register as it stands above the workspaces of a card done whole', async () => {
    const payload: PeoplePayload = { ...access('linear_suspend', [suspend('DE_IT')]), registerName: 'Anna M. Weber' };

    const [, told] = await underLine(payload, 'done', [done('DE_IT')]);

    expect(told).toEqual([
      ['In the register', 'Anna M. Weber'],
      ['DE_EXEC_IT', 'Suspended.'],
      ['Note', 'Letting them back in undoes the suspension.'],
    ]);
  });

  it.each([
    ['linear_remove', remove('DE_IT', 'Design'), remove('DE_OPS', 'Events'), 'Out of team Design.'],
    ['linear_suspend', suspend('DE_IT'), suspend('DE_OPS'), 'Suspended.'],
    ['linear_reactivate', reactivate('DE_IT'), reactivate('DE_OPS'), 'Has access again.'],
    ['linear_cancel_invite', cancel('DE_IT'), cancel('DE_OPS'), 'The invite is canceled.'],
  ] as const)('says partly done for %s, with the reason at the refused workspace', async (kind, first, second, made) => {
    const [said, told] = await underLine(access(kind, [first, second]), 'partly', [done('DE_IT'), refused('DE_OPS')]);

    expect(said).toBe('Partly done in Linear');
    expect((told as string[][]).slice(0, 2)).toEqual([
      ['DE_EXEC_IT', made],
      ['DE_OPS_INFOCOM', 'Not done, only the top leadership of Germany can do this.'],
    ]);
  });

  it('keeps each of two teams of one workspace apart, a refusal by Linear and the way back included', async () => {
    const payload = access('linear_remove', [remove('DE_IT', 'Design'), remove('DE_IT', 'Events'), suspend('DE_OPS')]);

    const [, told] = await underLine(payload, 'partly', [done('DE_IT'), { target: 'place', name: 'DE_IT', outcome: 'failed', reason: 'by_linear' }, done('DE_OPS', { tasksLeft: 2 })]);

    expect(told).toEqual([
      ['DE_EXEC_IT', 'Out of team Design.'],
      ['DE_EXEC_IT', 'Linear refused this. Nothing changed.'],
      ['DE_OPS_INFOCOM', 'Suspended. 2 open tasks in your teams are still with them.'],
      ['Note', 'Letting them back in undoes the suspension.'],
    ]);
  });

  it('says Suspended for the workspace whose last team a removal was to leave', async () => {
    const last: PeoplePlaceStep = { do: 'suspend', workspace: 'DE_OPS', accountId: 'o', person, tasks, lastTeams: [{ id: 't', name: 'Events' }] };

    const told = await pressed(access('linear_remove', [remove('DE_IT', 'Design'), last]), 'Remove');

    expect(told).toEqual([
      ['DE_EXEC_IT', 'Removed'],
      ['DE_OPS_INFOCOM', 'Suspended'],
    ]);
  });

  it('puts the reason at each workspace of the card in view when nothing was done', async () => {
    const payload = access('linear_suspend', [suspend('DE_IT'), suspend('DE_OPS')], ['Not included: UK OPS, only the top leadership of the UK can do this.']);

    const page = await ended([asCard(payload)], [endedAs(payload, 'failed', [refused('DE_IT'), { target: 'place', name: 'DE_OPS', outcome: 'failed', reason: 'higher_rank' }])]);

    expect([page.shown().querySelector('.outcome b')!.textContent, lines(page.shown())]).toEqual([
      'Not done',
      [
        ['DE_EXEC_IT', 'Not done, only the top leadership of Germany can do this.'],
        ['DE_OPS_INFOCOM', 'Not done, only the owner of Rais can do this for them.'],
        ['Note', 'Not included: UK OPS, only the top leadership of the UK can do this.'],
      ],
    ]);
  });

  it('gives the reason at each workspace under the row of a card that stands in a list', async () => {
    const payload = access('linear_suspend', [suspend('DE_IT'), suspend('DE_OPS')]);
    const server = world([asCard(payload), card('one', 4)]);
    const page = await open(server);
    const end = endedAs(payload, 'failed', [refused('DE_IT'), refused('DE_OPS')]);
    server.end('a', end.state, { results: end.results! });
    await checked();

    await page.click(page.kard().querySelector('.rtx')!);

    expect(lines(page.kard().querySelector('.whyt')!)).toEqual([
      ['DE_EXEC_IT', 'Not done, only the top leadership of Germany can do this.'],
      ['DE_OPS_INFOCOM', 'Not done, only the top leadership of Germany can do this.'],
    ]);
  });

  it('runs a card in view whose action the page cannot read', async () => {
    const server = world([card('a', 3, { kind: 'linear_suspend', title: 'Suspend in Linear', doAll: false, items: [] })]);
    const page = await open(server);

    await page.tap('Suspend');

    expect(page.shown().querySelector('.outcome b')!.textContent).toBe('Suspended');
  });

  const invite = (userId: string | null): ActionPayload => ({
    kind: 'linear_invite',
    askerName: 'Jahon',
    email: 'anna@example.org',
    personLabel: 'Anna Weber (anna@example.org)',
    userId,
    workspace: 'DE_IT',
    teamId: 't-design',
    teamName: 'Design',
    projectId: null,
    projectName: null,
    role: 'member',
    further: [{ userId, workspace: 'DE_OPS', teamId: 't-events', teamName: 'Events', projectId: null, projectName: null, role: 'member' }],
  });
  const added = (name: string, team: string): InvitePlaceResult => ({ ...done(name), targets: [{ target: 'team', name: team, outcome: 'added' }] });

  it.each([
    ['Invited', null, [done('DE_IT'), done('DE_OPS')], ['Invited to team Design.', 'Invited to team Events.']],
    ['Added', 'lu-anna', [added('DE_IT', 'Design'), added('DE_OPS', 'Events')], ['Added to team Design.', 'Added to team Events.']],
  ] as const)('closes an invite for several as %s, and names neither the person nor the address at a workspace', async (word, userId, results, said) => {
    const payload = invite(userId);

    const page = await ended([asCard(payload)], [endedAs(payload, 'done', [...results])]);
    const closing = line(page)[1];
    const [result] = await openResults(page);

    expect([closing, lines(result!)]).toEqual([
      word,
      [
        ['DE_EXEC_IT', said[0]],
        ['DE_OPS_INFOCOM', said[1]],
      ],
    ]);
  });

  /** The invite for one place alone. */
  const single = (userId: string | null): ActionPayload => ({ ...(invite(userId) as InvitePayload), further: undefined });

  it.each([
    ['Invited', null],
    ['Added', 'lu-anna'],
  ])('closes an invite for one place as %s before its result is told', async (word, userId) => {
    const page = await ended([asCard(single(userId))], [{ id: 'a', state: 'done' }]);

    expect(line(page)).toEqual(['done', word]);
  });

  const had = (name: string, note: 'pending' | 'existing'): InvitePlaceResult => ({ target: 'place', name, outcome: 'already', note });
  /** An invite in one workspace and an add to a team in the other, where the person has an account. */
  const mixed: ActionPayload = { ...(invite(null) as InvitePayload), further: [{ userId: 'lu-anna', workspace: 'DE_OPS', teamId: 't-events', teamName: 'Events', projectId: null, projectName: null, role: 'member' }] };

  it.each<[string, string, ActionPayload, { note?: 'already'; targets?: TargetResult[] }]>([
    ['the person is in the team by now', 'Nothing changed', single('lu-anna'), { note: 'already' }],
    ['every place had it', 'Nothing changed', invite(null), { targets: [had('DE_IT', 'pending'), had('DE_OPS', 'existing')] }],
    ['one place had it and the account was added at the other', 'Added', mixed, { targets: [had('DE_IT', 'pending'), added('DE_OPS', 'Events')] }],
  ])('closes a card where %s as "%s"', async (_what, word, payload, run) => {
    const results = cardResults(payload, { end: 'done', outcome: 'done', ...run }, TODAY)!;

    const page = await ended([asCard(payload)], [{ id: 'a', state: 'done', results }]);

    expect(line(page)).toEqual(['done', word]);
  });

  it('closes an invite that found one pending already as "Nothing changed" at once', async () => {
    const payload = single(null);
    const results = cardResults(payload, { end: 'changed', outcome: 'done', note: 'pending' }, TODAY)!;
    const server = world([asCard(payload)]);
    const page = await open(server);
    server.end('a', 'changed', { results });
    await checked();
    const outcome = page.shown().querySelector('.outcome')!.textContent;
    await settled();

    expect([outcome, line(page)]).toEqual(['Nothing changed', ['changed', 'Nothing changed']]);
  });

  it.each([
    [{ note: 'pending', outcome: 'already' }, 'Already has a pending Linear invite. Nothing changed.'],
    [{ note: 'existing', outcome: 'already' }, 'Already has a Linear account. Nothing changed.'],
    [{ note: 'already', outcome: 'already' }, 'Already in team Events. Nothing changed.'],
    [{ note: 'invited_as_member', outcome: 'done' }, 'Invited to team Events as a member. The workspace is no longer on the free plan.'],
    [{ note: 'refused', outcome: 'failed' }, 'Linear refused this. Nothing changed.'],
    [{ outcome: 'failed' }, 'Linear did not confirm. Check the team or project before retrying.'],
    [{ outcome: 'unconfirmed' }, 'Not confirmed, it may already be in Linear. Check before asking again.'],
  ] as const)('says of a place of an invite for several %o without a name', (result, said) => {
    const payload = invite(null);

    const [told] = cardResults(payload, { end: 'partly', outcome: 'failed', targets: [done('DE_IT'), { target: 'place', name: 'DE_OPS', ...result }] }, TODAY)!;

    expect(told!.sentence!.split('\n')[1]!.replace('⚠️ ', '')).toBe(`DE_OPS_INFOCOM: ${said}`);
  });
});
