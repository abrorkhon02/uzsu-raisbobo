import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { encryptForUser } from '../../src/calendar/crypto';
import { LinearError } from '../../src/linear/types';
import type { PendingKind } from '../../src/store/types';
import type { Started } from '../helpers/chatWeb';
import { ACCOUNT_EMAIL, ADMIN_ID, FakeGoogle, FULL_SCOPE, testSettings } from '../helpers/fakeGoogle';
import { text, tool, type Call } from '../helpers/fakeModel';
import { GROUP_ID, MINUTE, TG } from '../helpers/harness';
import { privateText, type ShownMessage } from '../helpers/telegram';
import { AMINA, answered, ask, BEK, call, exchange, failLookups, MAIN_ROW, MEMBER, MEMBERS, outcome, register, seed, start, textsIn } from '../helpers/webConversations';

// What the Mini App is told of a card that ended: one result per action, for the person who pressed it.

interface Listed {
  id: string;
  state: string;
  results?: Record<string, unknown>[];
}

const DATE = '2026-11-30';
const update = (identifier: string): object => ({ action: 'update', identifier, due_date: DATE });
const create = (title: string): object => ({ action: 'create', team: 'OPS', title });
const ASKER = { askerName: 'Amina' };
const ISSUE = { issueId: 'issue-OPS-12', identifier: 'OPS-12', title: 'Book the hall', url: 'https://linear.app/example/issue/OPS-12' };
const DUE = { kind: 'set_due_date' as const, ...ASKER, ...ISSUE, dueDate: DATE };

const cardsOf = async (s: Started, userId = AMINA): Promise<Listed[]> => (outcome(await call(s, 'changes', {}, userId))[1] as { cards?: Listed[] }).cards ?? [];

/** The one card Amina gets for this call in the web chat. */
async function proposed(s: Started, { name, input }: Call): Promise<string> {
  s.h.model.script(tool(name, input), text('The card is ready.'));
  answered(await ask(s, 'please prepare this', { clientId: 'client-0001' }));
  const cards = await cardsOf(s);
  expect(cards).toHaveLength(1);
  return cards[0]!.id;
}

const batch = (s: Started, steps: object[]): Promise<string> => proposed(s, { name: 'linear_batch', input: { steps } });

/** A waiting card with this payload in the main chat of `userId`, as it is stored; its message is open to those of `rank`. */
async function stored({ h }: Started, payload: { kind: PendingKind } & Record<string, unknown>, userId = AMINA, rank: 'exec' | 'officer' | 'member' = userId === AMINA ? 'exec' : 'officer'): Promise<string> {
  await exchange(h, null, MAIN_ROW, 'card', userId, { card: true, rank });
  const id = '99999999-9999-4999-8999-000000000001';
  await h.rawStore.createPending({ id, telegramUserId: userId, chatId: userId, kind: payload.kind, payload, createdAt: h.now.value, expiresAt: new Date(h.now.value.getTime() + 10 * MINUTE) });
  await h.rawStore.setCardMessage(id, MAIN_ROW + 1);
  return id;
}

/** Presses the card and returns it as the page then lists it. */
async function pressed(s: Started, id: string, without: object = {}): Promise<Listed> {
  await call(s, 'confirm', { own: id, ...without });
  const cards = await cardsOf(s);
  expect(cards.map((card) => card.id)).toEqual([id]);
  return cards[0]!;
}

/** Fails the `nth` due date change from now with this error. */
function failUpdate({ h }: Started, nth: number, error: LinearError): void {
  const updateIssue = h.linear.updateIssue.bind(h.linear);
  let calls = 0;
  h.linear.updateIssue = (...args) => ((calls += 1) === nth ? Promise.reject(error) : updateIssue(...args));
}

const task = (identifier: string, title: string): object => ({ what: 'Change a task in Linear', title, identifier });
const link = (identifier: string): { url: string } => ({ url: `https://linear.app/example/issue/${identifier}` });
const NOT_CONFIRMED = 'Linear did not confirm. Check the issue before retrying.';

describe('the results of a list of Linear changes', () => {
  it('name each created task with its key and its link', async () => {
    const s = await start();

    const card = await pressed(s, await batch(s, ['Order the tea', 'Rent the kites', 'Print the map'].map(create)));

    expect(card).toEqual({
      id: card.id,
      messageId: expect.any(Number) as number,
      kind: 'linear_batch',
      state: 'done',
      results: [
        { what: 'New task in Linear', title: 'Order the tea', identifier: 'OPS-101', ...link('OPS-101'), state: 'done' },
        { what: 'New task in Linear', title: 'Rent the kites', identifier: 'OPS-102', ...link('OPS-102'), state: 'done' },
        { what: 'New task in Linear', title: 'Print the map', identifier: 'OPS-103', ...link('OPS-103'), state: 'done' },
      ],
    });
  });

  it('say whose part each one is on a task for several people', async () => {
    const s = await start();
    const names = ['Nodira', 'Farrux'];
    names.forEach((name, index) => s.h.linear.users.push({ id: `lu-part-${index}`, name, email: `part${index}@uzsu.example` }));

    const { results } = await pressed(s, await batch(s, names.map((assignee) => ({ ...create('Prepare the hall'), assignee, due_date: DATE }))));

    expect(results!.map(({ person, identifier, state }) => [person, identifier, state])).toEqual([
      ['Nodira', 'OPS-102', 'done'],
      ['Farrux', 'OPS-103', 'done'],
    ]);
  });

  it('say of the one that failed why, without the words of the error', async () => {
    const s = await start();
    const id = await batch(s, ['OPS-12', 'OPS-13', 'OPS-14'].map(update));
    failUpdate(s, 3, new LinearError('secret detail of the service', 'INVALID_INPUT'));

    const card = await pressed(s, id);

    expect(card.state).toBe('partly');
    expect(card.results).toMatchObject([{ identifier: 'OPS-12', state: 'done' }, { identifier: 'OPS-13', state: 'done' }, { identifier: 'OPS-14', state: 'failed', sentence: NOT_CONFIRMED }]);
    expect(card.results!.map((result) => 'sentence' in result)).toEqual([false, false, true]);
    expect(JSON.stringify(card)).not.toContain('secret detail');
  });

  it('tell a change whose answer was lost from those the run stopped before', async () => {
    const s = await start();
    const id = await batch(s, ['OPS-12', 'OPS-13', 'OPS-14'].map(update));
    failUpdate(s, 2, new LinearError('lost', 'NETWORK', { mayHaveWritten: true }));

    const { results } = await pressed(s, id);

    expect(results!.map(({ identifier, state, sentence }) => [identifier, state, sentence])).toEqual([
      ['OPS-12', 'done', undefined],
      ['OPS-13', 'unconfirmed', 'Not confirmed, it may already be in Linear. Check before asking again.'],
      ['OPS-14', 'not_run', 'Not changed.'],
    ]);
    expect(results!.map((result) => 'url' in result)).toEqual([true, false, false]);
  });

  it('leave out the step the person left out', async () => {
    const s = await start();
    const id = await batch(s, ['OPS-12', 'OPS-13', 'OPS-14'].map(update));

    const card = await pressed(s, id, { without: { [id]: [2] } });

    expect(card.results!.map(({ identifier }) => identifier)).toEqual(['OPS-12', 'OPS-14']);
  });

  it('are kept beside the pages of a list too long for one message', async () => {
    const s = await start();
    const id = await batch(s, Array.from({ length: 60 }, (_, index) => create(`Kite ${index + 1} ${'long '.repeat(20)}`)));

    const { results } = await pressed(s, id);

    expect(results).toHaveLength(60);
    expect(results![59]).toMatchObject({ title: expect.stringMatching(/^Kite 60 long/) as string, identifier: 'OPS-160', state: 'done' });
    expect((await s.h.rawStore.getPending(id))?.payload).toMatchObject({ kind: 'batch_result' });
  });
});

describe('the result of a single action', () => {
  it('is one, with the link of the issue', async () => {
    const s = await start();

    const { results } = await pressed(s, await stored(s, DUE));

    expect(results).toEqual([{ ...task('OPS-12', 'Book the hall'), ...link('OPS-12'), state: 'done' }]);
  });

  it('has the reason and no link when it failed', async () => {
    const s = await start();
    const id = await stored(s, DUE);
    failUpdate(s, 1, new LinearError('no', 'INVALID_INPUT'));

    const { results } = await pressed(s, id);

    expect(results).toEqual([{ ...task('OPS-12', 'Book the hall'), state: 'failed', sentence: NOT_CONFIRMED }]);
  });

  it('that was possibly made says to check first, never to ask again', async () => {
    const s = await start();
    const id = await stored(s, { kind: 'chat_reminder', ...ASKER, text: 'Light the lamps', dueAt: '2026-11-20T10:00:00.000Z', repeat: 'none' });
    s.h.onStore('createChatReminder', () => Promise.reject(new Prisma.PrismaClientKnownRequestError('gone', { code: 'P1017', clientVersion: 'x' })));

    const { state, results } = await pressed(s, id);

    expect(state).toBe('unconfirmed');
    expect(results).toEqual([{ what: 'Set a reminder', title: 'Light the lamps', state: 'unconfirmed', sentence: 'Not confirmed, it may be done already. Check before asking again.' }]);
  });

  it('has the reason of a register change that came too late', async () => {
    const s = await start();
    const person = (await s.h.rawStore.insertRegisterPerson({ name: 'Bek', team: 'IT', source: 'card', now: s.h.now.value }))!;

    const { state, results } = await pressed(s, await stored(s, { kind: 'update_person', ...ASKER, personId: person.id, personName: 'Bek', changes: [{ field: 'team', before: 'Events', after: 'Media' }] }));

    expect(state).toBe('changed');
    expect(results).toEqual([{ what: 'Change in the people register', title: 'Bek', state: 'failed', sentence: 'Not saved: the entry changed after this card was posted. Ask again.' }]);
  });

  it('is told of a register change that was made', async () => {
    const s = await start();
    const person = (await s.h.rawStore.insertRegisterPerson({ name: 'Bek', team: 'IT', source: 'card', now: s.h.now.value }))!;

    const { results } = await pressed(s, await stored(s, { kind: 'update_person', ...ASKER, personId: person.id, personName: 'Bek', changes: [{ field: 'team', before: 'IT', after: 'Media' }] }));

    expect(results).toEqual([{ what: 'Change in the people register', title: 'Bek', state: 'done' }]);
  });
});

describe('the result of an action made only in part', () => {
  it('is failed and names what is missing, with the address in full', async () => {
    const s = await start();
    const id = await stored(s, { kind: 'linear_invite', ...ASKER, email: 'bek@example.test', userId: 'lu-bek', personLabel: 'bek@example.test', workspace: 'DE', teamId: 'team-ops', teamName: 'Operations', projectId: 'project-1', projectName: 'Regatta', role: 'member' });
    s.h.linear.failOn.addProjectMember = new LinearError('no', 'INVALID_INPUT');

    const { state, results } = await pressed(s, id);

    expect(state).toBe('partly');
    expect(results).toEqual([{ what: 'Add in Linear', title: 'bek@example.test', state: 'failed', sentence: 'Could not add bek@example.test to project Regatta.' }]);
  });
});

describe('the invited address in a result', () => {
  it('is shown in full and kept in the row for the page alone', async () => {
    const s = await start();
    const address = 'newcomer@example.test';
    const id = await stored(s, { kind: 'linear_invite', ...ASKER, email: address, userId: null, personLabel: address, workspace: 'DE', teamId: 'team-ops', teamName: 'Operations', projectId: null, projectName: null, role: 'member' });

    const { results } = await pressed(s, id);

    expect(results).toMatchObject([{ what: 'Invite to Linear', title: address, state: 'done' }]);
    expect(JSON.stringify((await s.h.rawStore.getPending(id))?.payload)).toContain(address);
  });
});

describe('what the results never say', () => {
  it('an address or a link that is not trusted in a title', async () => {
    const s = await start();
    const id = await stored(s, { ...DUE, title: 'Ask bek@example.test about https://evil.example/login' });

    const { results } = await pressed(s, id);

    const [{ title }] = results as [{ title: string }];
    expect(title).toMatch(/^Ask .* about /);
    expect(title).not.toContain('bek@');
    expect(title).not.toContain('https://evil.example');
    expect(JSON.stringify((await s.h.rawStore.getPending(id))?.payload)).not.toContain('bek@example.test');
  });

  it('a link to a page that is not trusted', async () => {
    const s = await start();

    const { results } = await pressed(s, await stored(s, { ...DUE, url: 'https://evil.example/OPS-12' }));

    expect(results).toEqual([{ ...task('OPS-12', 'Book the hall'), state: 'done' }]);
  });

  it('the guests of a meeting', async () => {
    const google = new FakeGoogle();
    const s = await withCalendar(google);
    const id = await stored(s, MEETING);

    const { state, results } = await pressed(s, id);

    expect(state).toBe('done');
    expect(results).toEqual([{ what: 'Schedule a meeting', title: 'Planning', url: expect.stringMatching(/^https:\/\/meet\.google\.com\//) as string, state: 'done' }]);
    expect(JSON.stringify((await s.h.rawStore.getPending(id))?.payload)).not.toMatch(/Olim|guest@example\.test/);
  });

  it('which message was forgotten', async () => {
    const s = await start();
    await seed(s.h);
    const id = await proposed(s, { name: 'forget_message', input: { ref: `${AMINA}:${MAIN_ROW}` } });

    const card = await pressed(s, id);

    expect(card).toEqual({ id, messageId: expect.any(Number) as number, kind: 'forget_message', state: 'done' });
    expect((await s.h.rawStore.getPending(id))?.payload).toEqual({ end: 'done' });
  });
});

const MEETING = { kind: 'meeting_create' as const, ...ASKER, title: 'Planning', description: null, startAt: '2026-11-09T09:00:00.000Z', durationMin: 60, invitees: ['guest@example.test'], inviteeLabels: ['Olim'] };

async function withCalendar(google: FakeGoogle): Promise<Started> {
  const settings = testSettings();
  const s = await start({ calendar: { settings, fetch: google.fetch, sleep: () => Promise.resolve() } });
  await s.h.rawStore.saveCalendarAccount({
    telegramUserId: ADMIN_ID,
    googleEmail: ACCOUNT_EMAIL,
    refreshTokenEnc: encryptForUser(settings.key, ADMIN_ID, 'refresh-seeded'),
    scopes: FULL_SCOPE,
    connectedAt: s.h.now.value,
    updatedAt: s.h.now.value,
  });
  return s;
}

/** Amina is no exec any more, only a member; the tier her call was read with is still remembered. */
function demote({ h }: Started): void {
  h.tg.setStatus(GROUP_ID, AMINA, 'left');
  h.tg.setStatus(MEMBERS, AMINA, 'member');
  h.now.value = new Date(h.now.value.getTime() + 30_001);
}

describe('a meeting card made for an exec who is only a member now', () => {
  const meeting = (start: string) => tool('create_meeting', { title: 'Planning', start, invitees: [] });
  const say = (s: Started, words: string, clientId: string, body: object = {}) => ask(s, words, { clientId, ...body });

  it('never reaches the model as the card a message changes', async () => {
    const s = await withCalendar(new FakeGoogle());
    const id = await stored(s, MEETING);
    demote(s);
    s.h.model.script(text('Which one?'));

    expect(answered(await say(s, 'at 11', 'client-0001', { change: id })).answer!.markdown).toBe('Which one?');

    expect(JSON.stringify(s.h.model.requests)).not.toContain('Planning');
  });

  it('hands its rank on to the new card that takes its place', async () => {
    const s = await withCalendar(new FakeGoogle());
    s.h.model.script(meeting('2026-11-20T10:00:00+01:00'), text('Card is up.'));
    answered(await say(s, 'schedule Planning', 'client-0001'));
    demote(s);
    s.h.model.script(meeting('2026-11-20T11:00:00+01:00'), text('Card is up.'));

    answered(await say(s, 'no, at 11', 'client-0002'));

    const rows = (includeExecRows: boolean) => s.h.rawStore.openCards(AMINA, null, new Date(0), { includeExecRows, includeOfficerRows: true });
    expect((await rows(true)).map(({ state, origins }) => [state, origins.rank])).toEqual([['cancelled', 'exec'], ['pending', 'exec']]);
    expect(await rows(false)).toEqual([]);
  });
});

describe('who is told the results', () => {
  it('not a person who may not press such a card any more, although its message is open to them: only how it ended', async () => {
    const s = await start();
    const id = await stored(s, DUE, AMINA, 'member');
    expect((await pressed(s, id)).results).toHaveLength(1);

    demote(s);

    expect(await cardsOf(s)).toEqual([{ id, messageId: MAIN_ROW + 1, kind: 'set_due_date', state: 'done' }]);
  });

  it('not a member of a card that an exec was shown, although members have cards of this kind', async () => {
    const s = await withCalendar(new FakeGoogle());
    const id = await stored(s, MEETING);
    expect((await pressed(s, id)).results).toHaveLength(1);

    demote(s);

    expect(await cardsOf(s)).toEqual([{ id, messageId: MAIN_ROW + 1, kind: 'meeting_create', state: 'done' }]);
  });

  it('nobody while Telegram cannot say who may see them', async () => {
    const s = await start();
    const id = await stored(s, DUE);
    await pressed(s, id);
    s.h.now.value = new Date(s.h.now.value.getTime() + 30_001);
    failLookups(s.h, GROUP_ID);

    expect(await cardsOf(s)).toEqual([{ id, messageId: MAIN_ROW + 1, kind: 'set_due_date', state: 'done' }]);
  });

  it.each([
    [10, 10],
    [11, undefined],
  ])('an officer of a list of %i changes: %s results', async (steps, told) => {
    const s = await start();
    s.h.tg.setStatus(GROUP_ID, MEMBER, 'member');
    await s.h.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: MEMBER, linearId: 'lu-bek', source: 'card', now: s.h.now.value });
    const id = await stored(s, { kind: 'linear_batch', ...ASKER, steps: [] }, MEMBER);
    // As an exec's run leaves the row: its results are fewer than its steps.
    const row = { end: 'done', steps, results: Array.from({ length: 10 }, () => ({ what: 'Change a task in Linear', title: 'Kite', state: 'done' as const })) };
    await s.h.rawStore.claimPending(id, s.h.now.value);
    await s.h.rawStore.finishWithResult(id, 'done', s.h.now.value, row);

    const [card] = await cardsOf(s, MEMBER);

    expect(card).toMatchObject({ id, state: 'done' });
    expect(card!.results?.length).toBe(told);
  });
});

describe('results that cannot be built', () => {
  const created = { kind: 'create_issue' as const, ...ASKER, teamId: 'team-ops', teamName: 'Operations', title: 'Buy kites', description: null, assigneeId: null, assigneeName: null, dueDate: null };
  const { kind: _kind, askerName: _asker, ...step } = created;

  it.each([
    ['a single action', created],
    ['a list of changes', { kind: 'linear_batch' as const, ...ASKER, steps: [{ action: 'create', ...step }, { action: 'create', ...step, title: 'Buy string' }] }],
    ['a list of several pages', { kind: 'linear_batch' as const, ...ASKER, steps: Array.from({ length: 40 }, (_, i) => ({ action: 'create', ...step, title: `Kite ${i} ${'x'.repeat(80)}` })) }],
  ])('cost the card its results and not its end: %s', async (_, payload) => {
    const s = await start();
    const id = await stored(s, payload);
    // For the last task Linear answers with a key that is no text, which no result can name and no row can hold: a row that is missing earlier stops the list.
    const createIssue = s.h.linear.createIssue.bind(s.h.linear);
    let left = 'steps' in payload ? payload.steps.length : 1;
    s.h.linear.createIssue = async (...args) => ({ ...(await createIssue(...args)), ...((left -= 1) === 0 ? { identifier: 4711 as unknown as string } : {}) });

    expect(outcome(await call(s, 'confirm', { own: id }))).toEqual([200, { cards: [{ id, state: 'done' }] }]);

    expect(await cardsOf(s)).toEqual([{ id, messageId: MAIN_ROW + 1, kind: payload.kind, state: 'done' }]);
    expect(s.h.logs.join('')).toContain('"msg":"card_results_failed"');
  });

  it('cost the card its results and not its end: a register change', async () => {
    const s = await start();
    const person = (await s.h.rawStore.insertRegisterPerson({ name: 'Bek', team: 'IT', source: 'card', now: s.h.now.value }))!;
    const id = await stored(s, { kind: 'update_person', ...ASKER, personId: person.id, personName: 'Bek', changes: [{ field: 'team', before: 'IT', after: 'Media' }] });
    // From the lookup of the asker after the claim until the change is written, no day can be told from the clock.
    let undated = false;
    class Unsteady extends Date {
      override valueOf(): number {
        if (undated) throw new RangeError('no day');
        return super.valueOf();
      }
    }
    s.h.now.value = new Unsteady(s.h.now.value);
    s.h.onStore('claimPending', () => ((s.h.tg.onCall = () => void (undated = true)), Promise.resolve()));
    s.h.onStore('applyRegisterChange', () => ((s.h.tg.onCall = null), (undated = false), Promise.resolve()));

    expect(outcome(await call(s, 'confirm', { own: id }))).toEqual([200, { cards: [{ id, state: 'done' }] }]);

    expect(await cardsOf(s)).toEqual([{ id, messageId: MAIN_ROW + 1, kind: 'update_person', state: 'done' }]);
    expect(s.h.logs.join('')).toContain('"msg":"card_results_failed"');
  });
});

describe('a restart', () => {
  it('in the middle of a run leaves only how the card ended', async () => {
    const s = await start();
    const id = await stored(s, DUE);
    await s.h.rawStore.claimPending(id, s.h.now.value);

    await s.h.app.recover();

    expect(await cardsOf(s)).toEqual([{ id, messageId: MAIN_ROW + 1, kind: 'set_due_date', state: 'unconfirmed' }]);
  });

  it('right after the run ended loses no result: they are stored before the card is edited', async () => {
    const s = await start();
    const id = await stored(s, DUE);
    let atEdit: Promise<unknown> | undefined;
    s.h.tg.onCall = (method) => {
      if (method === 'editMessageText') atEdit ??= s.h.rawStore.getPending(id);
    };

    await pressed(s, id);

    expect(await atEdit).toMatchObject({ state: 'done', payload: { end: 'done', results: [{ identifier: 'OPS-12', state: 'done' }] } });
  });
});

const LINEAR_REGISTER = { ...register, groups: register.groups.map((group) => (group.kind === 'exec' ? { ...group, linearTeams: ['OPS'] } : group)) };

/** Posts a private invite card for Amina with its address in full and presses it. */
async function finishedInvite(s: Started): Promise<{ card: ShownMessage; address: string }> {
  const address = 'newcomer@example.test';
  await s.h.rawStore.insertRegisterPerson({ name: 'Newcomer Test', email: address, source: 'card', now: s.h.now.value });
  s.h.model.script(tool('linear_invite', { person: address, team: 'OPS' }), text('The card is ready.'));
  await s.h.send(privateText(TG.amina, 'invite Newcomer Test to OPS'));
  const card = s.h.tg.cardsIn(AMINA)[0]!;
  await s.h.press(TG.amina, card, '✅ Do it');
  return { card, address };
}

describe('the address in the app', () => {
  it('shows a finished invite with its address in the card row and the result', async () => {
    const s = await start({ register: LINEAR_REGISTER });
    const { address } = await finishedInvite(s);

    expect(await textsIn(s, null)).toContain(`Invited Newcomer Test (${address}) to team Operations.`);
    expect((await cardsOf(s))[0]?.results).toEqual([{ what: 'Invite to Linear', title: `Newcomer Test (${address})`, state: 'done', did: 'invited' }]);
  });

  it('shows a waiting meeting card with its invitees\' addresses', async () => {
    const s = await withCalendar(new FakeGoogle());
    s.h.model.script(tool('create_meeting', { title: 'Planning', start: '2026-11-09T10:00:00+01:00', invitees: ['guest@example.test'] }), text('The card is ready.'));
    answered(await ask(s, 'schedule Planning with guest@example.test', { clientId: 'client-0001' }));

    const cards = (outcome(await call(s, 'changes', {}))[1] as { cards?: { lines: string[]; items: unknown[] }[] }).cards ?? [];
    expect(cards).toHaveLength(1);
    expect(cards[0]!.lines).toContain('Invitees: guest@example.test');
    expect(JSON.stringify(cards[0]!.items)).toContain('guest@example.test');
    const row = (await textsIn(s, null)).find((line) => line.startsWith('Schedule a meeting'));
    expect(row).toContain('Invitees: guest@example.test');
  });

  it('shows an interrupted list as its message does, without what only the memory keeps', async () => {
    const s = await start();
    const steps = ['Order № 5 … tea', 'Write to @bek_uz, bek@example.test'].map((title) => ({ action: 'create', team: 'OPS', title, no_due_date: true }));
    s.h.model.script(tool('linear_batch', { steps }), text('The card is ready.'));
    answered(await ask(s, 'make the tasks', { clientId: 'client-0001' }));
    const [row] = await s.h.rawStore.duePendingExpiries(new Date(s.h.now.value.getTime() + 60 * MINUTE));
    await s.h.rawStore.claimPending(row!.id, s.h.now.value);
    await s.h.app.recover();

    expect((await textsIn(s, null)).at(-1)).toBe('Interrupted: some of these changes may already be in Linear, check them: Order № 5 … tea, Write to @\u200dbek_uz, bek@example.test');
  });

  it('is never shown to another person on their page', async () => {
    const s = await start({ register: LINEAR_REGISTER });
    const { card, address } = await finishedInvite(s);

    expect(await textsIn(s, null, BEK)).not.toContain(address);
    expect(JSON.stringify(outcome(await call(s, 'changes', {}, BEK))[1])).not.toContain(address);
    expect(await s.h.rawStore.cardShownTexts(BEK, [card.messageId])).toEqual(new Map());
  });

  it('cleans an old card row without shown text and leaves a person\'s words alone', async () => {
    const s = await start();
    await exchange(s.h, null, MAIN_ROW, 'old invite', AMINA, { card: true, rank: 'exec', text: 'Invited Newcomer Test ([email]) to team Operations.' });
    await exchange(s.h, null, MAIN_ROW + 2, 'old meeting', AMINA, { card: true, rank: 'exec', text: 'Schedule a meeting\n\nPlanning\nInvitees: [email], [email]' });
    await s.h.rawStore.recordChatMessage({ chatId: AMINA, conversationId: null, threadId: null, messageId: MAIN_ROW + 4, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: s.h.now.value, text: 'A note: ([email]) and Invitees: [email], [email]' });

    const rows = await textsIn(s, null);
    expect(rows).toContain('Invited Newcomer Test to team Operations.');
    expect(rows).toContain('Schedule a meeting\n\nPlanning\n2 invitees');
    expect(rows).toContain('A note: ([email]) and Invitees: [email], [email]');
  });

  it.each([
    ['Invited [email] to team Operations.', 'Invited someone to team Operations.'],
    ['Planning\nInvitees: Anna, [email]', 'Planning\nInvitees: Anna, someone'],
  ])('leaves no placeholder in the old row %j', async (stored, shown) => {
    const s = await start();
    await exchange(s.h, null, MAIN_ROW, 'an old card', AMINA, { card: true, rank: 'exec', text: stored });
    expect(await textsIn(s, null)).toContain(shown);
  });

  it('shows what the row says now when an older build edited it without its shown text', async () => {
    const s = await start({ register: LINEAR_REGISTER });
    const { card, address } = await finishedInvite(s);
    await s.h.rawStore.editChatMessage(AMINA, null, card.messageId, 'Invited Newcomer Test ([email]) to team Operations.', `Invite to Linear\nNewcomer Test (${address})`);
    expect(await textsIn(s, null)).toContain('Invited Newcomer Test to team Operations.');
  });

  it.each([
    ['stands', 'Invited Newcomer Test ([email]) to team Operations.'],
    ['was cancelled between the press on Reply and the send', 'Invite to Linear\n\nCancelled.'],
  ])('stays out of the question when a card that %s is quoted, for the model and in the stored row', async (_, now) => {
    const s = await start({ register: LINEAR_REGISTER });
    const { card, address } = await finishedInvite(s);
    await s.h.rawStore.editChatMessage(AMINA, null, card.messageId, now);
    s.h.model.script(text('Yes.'));
    answered(await ask(s, 'did this work?', { clientId: 'client-0002', reply: { messageId: card.messageId, quote: `Invited Newcomer Test (${address}) to team Operations.` } }));

    const request = JSON.stringify(s.h.model.requests.at(-1));
    expect(request).toContain('Invited Newcomer Test to team Operations.');
    expect(request).not.toContain(address);
    const { rows } = outcome(await call(s, 'history', {}))[1] as { rows: { reply?: { quote?: string } }[] };
    expect(rows.flatMap((row) => row.reply?.quote ?? [])).toEqual(['Invited Newcomer Test to team Operations.']);
  });
});
