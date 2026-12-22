import { describe, expect, it } from 'vitest';
import { LinearError } from '../../src/linear/types';
import type { Started } from '../helpers/chatWeb';
import { text, tool, type Call } from '../helpers/fakeModel';
import { GROUP_ID, MINUTE, TG } from '../helpers/harness';
import { privateText } from '../helpers/telegram';
import { AMINA, answered, ask, BEK, BOAT, call, failLookups, MEMBER, outcome, REFUSED, register, seed, start, started, TRIP } from '../helpers/webConversations';

// The cards the Mini App lists, and Do all: several cards confirmed or skipped in one call, over the HTTP routes the page calls.

interface Card {
  id: string;
  messageId: number;
  kind: string;
  title: string;
  lines: string[];
  state: string;
  doAll: boolean;
}

const DUE: Call = { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } };
const STATE: Call = { name: 'set_state', input: { identifier: 'OPS-13', state: 'done' } };
const ASSIGN: Call = { name: 'assign', input: { identifier: 'IT-7', person: 'Bek' } };
const COMMENT: Call = { name: 'add_comment', input: { identifier: 'OPS-14', text: 'The kites are packed.' } };

const DUE_MOVED = ['issue-OPS-12', { dueDate: '2026-11-30' }];
const STATE_MOVED = ['issue-OPS-13', { stateId: 'ops-done' }];
const ASSIGNED = ['issue-IT-7', { assigneeId: 'lu-bek' }];

const shown = async (s: Started, body: object = {}, userId = AMINA): Promise<{ cards?: Card[]; mark: string }> => {
  const [status, state] = outcome(await call(s, 'changes', body, userId));
  expect(status).toBe(200);
  return state as { cards?: Card[]; mark: string };
};

let sends = 0;
/** Asks for one card in the web chat and returns it as the page then lists it. */
async function card(s: Started, wanted: Call, body: object = {}, userId = AMINA): Promise<Card> {
  const before = new Set((await shown(s, body, userId)).cards?.map(({ id }) => id));
  s.h.model.script(tool(wanted.name, wanted.input), text('The card is ready.'));
  answered(await ask(s, `card ${(sends += 1)}${wanted.name === 'save_to_knowledge' ? `: ${JSON.stringify(wanted.input)}` : ''}`, { clientId: `client-${String(sends).padStart(4, '0')}`, ...body }, userId));
  const added = (await shown(s, body, userId)).cards?.filter(({ id }) => !before.has(id)) ?? [];
  if (added.length !== 1) throw new Error(`${added.length} new cards listed: ${JSON.stringify(s.h.model.toolResults(s.h.model.requests.length - 1))}`);
  return added[0]!;
}

const confirm = async (s: Started, body: object, userId = AMINA): Promise<[number, unknown]> => outcome(await call(s, 'confirm', body, userId));
const updates = ({ h }: Started): unknown[] => h.linear.mutations.filter(({ method }) => method === 'updateIssue').map(({ args }) => args);

/** Holds the next Linear change (or the one `nth` from now), its last access check passed, until the test lets it go on. */
function holdLinear({ h }: Started, nth = 1) {
  let calls = 0;
  let release!: () => void;
  let arrive!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  const updateIssue = h.linear.updateIssue.bind(h.linear);
  h.linear.updateIssue = (issueId, update, authorize) => {
    if ((calls += 1) !== nth) return updateIssue(issueId, update, authorize);
    return updateIssue(issueId, update, async () => {
      const allowed = authorize === undefined || (await authorize());
      arrive();
      await gate;
      return allowed;
    });
  };
  return { arrived, release };
}

/** Confirms while a card is held at work, and goes on once the server has taken the call up beside it. */
async function confirmBeside(s: Started, body: object): Promise<{ answer: Promise<[number, unknown]> }> {
  const checked = new Promise<void>((resolve) => {
    s.h.tg.onCall = (method) => {
      if (method === 'getChatMember') resolve();
    };
  });
  const answer = confirm(s, body);
  await checked;
  // A whole later call answered: the one before it is as far as it gets.
  await shown(s);
  return { answer };
}

describe('the cards of a conversation', () => {
  it('are listed with the text their chat message shows', async () => {
    const s = await start();
    await card(s, DUE);
    await card(s, COMMENT);

    const listed = (await shown(s)).cards;

    expect(listed).toEqual([
      { id: expect.any(String) as string, messageId: expect.any(Number) as number, kind: 'set_due_date', title: 'Move due date to 30 Nov', lines: ['Book the hall for the winter meetup OPS-12'], state: 'waiting', doAll: true },
      { id: expect.any(String) as string, messageId: expect.any(Number) as number, kind: 'add_comment', title: 'Comment', lines: ['Archive old photos OPS-14', '> The kites are packed.'], state: 'waiting', doAll: false },
    ]);
    expect((JSON.parse((await call(s, 'history', {})).body) as { cards: Card[] }).cards).toEqual(listed);
  });

  it('carry the id of their row in the history', async () => {
    const s = await start();
    await seed(s.h);
    const [due, comment] = [await card(s, DUE), await card(s, COMMENT)];

    const { rows } = JSON.parse((await call(s, 'history', {})).body) as { rows: { id: number; markdown: string; card?: true }[] };

    const rowOf = (listed: Card): string | undefined => rows.find(({ id, card: isCard }) => id === listed.messageId && isCard)?.markdown;
    expect(rowOf(due)).toContain('Move due date to 30 Nov');
    expect(rowOf(comment)).toContain('The kites are packed.');
  });

  it('are listed whole when the chat message shows them in pages', async () => {
    const s = await start();
    const steps = Array.from({ length: 40 }, (_, index) => ({ action: 'create', title: `Kite ${index + 1} ${'x'.repeat(80)}`, team: 'OPS' }));
    const listed = await card(s, { name: 'linear_batch', input: { steps } });

    expect(s.h.tg.cardsIn(AMINA).at(-1)!.buttons.map((button) => button.text)).toContain('Next ›');
    expect(listed.title).toBe('40 Linear changes');
    expect(listed.lines).toHaveLength(40);
    expect(listed.lines[39]).toBe(`40. Create in Operations: Kite 40 ${'x'.repeat(80)}`);
  });

  it('belong to the conversation that asked for them and to their asker alone', async () => {
    const s = await start();
    await seed(s.h);
    const { id } = await card(s, DUE, { conversation: TRIP });

    expect((await shown(s, { conversation: TRIP })).cards?.map((listed) => listed.id)).toEqual([id]);
    expect((await shown(s)).cards).toBeUndefined();
    expect((await shown(s, { conversation: BOAT })).cards).toBeUndefined();
    expect((await shown(s, {}, BEK)).cards).toBeUndefined();
  });

  it('are listed under a new chat that asked for one with its first question', async () => {
    const s = await start();
    s.h.model.script(tool(DUE.name, DUE.input), text('The card is ready.'));
    const { id } = await started(s, 'move the hall', { new: 'chat' });

    expect((await shown(s, { conversation: id })).cards?.map(({ title }) => title)).toEqual(['Move due date to 30 Nov']);
    expect((await shown(s)).cards).toBeUndefined();
  });

  it('change the mark of their conversation as one appears and as it ends', async () => {
    const s = await start();
    await seed(s.h);
    const { id } = await card(s, DUE, { conversation: TRIP });
    const waiting = (await shown(s, { conversation: TRIP })).mark;
    expect((await shown(s, { conversation: TRIP })).mark).toBe(waiting);

    await confirm(s, { cards: [id] });

    const ended = await shown(s, { conversation: TRIP });
    expect(ended.cards).toBeUndefined();
    expect(ended.mark).not.toBe(waiting);
    await card(s, STATE, { conversation: TRIP });
    expect((await shown(s, { conversation: TRIP })).mark).not.toBe(ended.mark);
  });

  it('are gone from the list at the minute they expire', async () => {
    const s = await start();
    await card(s, DUE);
    const asked = s.h.now.value.getTime();

    s.h.now.value = new Date(asked + 10 * MINUTE - 1);
    expect((await shown(s)).cards).toHaveLength(1);
    s.h.now.value = new Date(asked + 10 * MINUTE);
    expect((await shown(s)).cards).toBeUndefined();
  });

  it('are not shown on a remembered tier once their asker is no exec any more', async () => {
    const s = await start();
    await card(s, DUE);
    s.h.tg.setStatus(GROUP_ID, AMINA, 'left');
    s.h.tg.setStatus(-1001000000400, AMINA, 'member');

    expect((await shown(s)).cards).toBeUndefined();
  });

  it('answer busy when Telegram cannot say who may see them', async () => {
    const s = await start();
    await card(s, DUE);
    failLookups(s.h, GROUP_ID);

    expect((await call(s, 'changes', {})).status).toBe(503);
  });
});

describe('Do all', () => {
  it('runs the named cards in the order named', async () => {
    const s = await start();
    const [due, state, assign] = [await card(s, DUE), await card(s, STATE), await card(s, ASSIGN)];

    expect(await confirm(s, { cards: [assign.id, due.id, state.id] })).toEqual([200, { cards: [{ id: assign.id, state: 'done' }, { id: due.id, state: 'done' }, { id: state.id, state: 'done' }] }]);

    expect(updates(s)).toEqual([ASSIGNED, DUE_MOVED, STATE_MOVED]);
    expect((await shown(s)).cards).toBeUndefined();
  });

  it('goes on after a card that fails, and never runs that one again', async () => {
    const s = await start();
    const [due, state] = [await card(s, DUE), await card(s, STATE)];
    s.h.linear.failOn.updateIssue = new LinearError('no', 'INVALID_INPUT');

    expect(await confirm(s, { cards: [due.id, state.id] })).toEqual([200, { cards: [{ id: due.id, state: 'failed' }, { id: state.id, state: 'done' }] }]);
    expect(await confirm(s, { cards: [due.id] })).toEqual([200, { cards: [{ id: due.id, state: 'failed' }] }]);
    // The change Linear refused was sent once and not again.
    expect(updates(s)).toEqual([DUE_MOVED, STATE_MOVED]);
  });

  it('answers changed for a card replaced by a corrected one, and runs only the new one', async () => {
    const s = await start();
    const old = await card(s, DUE);
    s.h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-02' }), text('Corrected.'));
    answered(await ask(s, 'no, on 2 December instead', { clientId: 'client-fix1' }));
    const [current, ...others] = (await shown(s)).cards!;
    expect(others).toEqual([]);

    expect(await confirm(s, { cards: [old.id, current!.id] })).toEqual([200, { cards: [{ id: old.id, state: 'changed' }, { id: current!.id, state: 'done' }] }]);
    expect(updates(s)).toEqual([['issue-OPS-12', { dueDate: '2026-12-02' }]]);
  });

  it('answers changed for a card that expired, and does not run it', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    s.h.now.value = new Date(s.h.now.value.getTime() + 10 * MINUTE);

    expect(await confirm(s, { cards: [id] })).toEqual([200, { cards: [{ id, state: 'changed' }] }]);
    expect(updates(s)).toEqual([]);
  });

  it('refuses the cards of somebody else and leaves them waiting', async () => {
    const s = await start();
    const { id } = await card(s, DUE);

    expect(await confirm(s, { cards: [id] }, BEK)).toEqual([200, { cards: [{ id, state: 'refused' }] }]);
    expect(await confirm(s, { skip: [id] }, BEK)).toEqual([200, { cards: [{ id, state: 'refused' }] }]);
    expect((await shown(s)).cards?.map((listed) => [listed.id, listed.state])).toEqual([[id, 'waiting']]);
  });

  it('refuses a person without access', async () => {
    const s = await start();
    expect(await confirm(s, { cards: ['99999999-9999-4999-8999-999999999999'] }, TG.dilnoza.id)).toEqual(REFUSED);
  });

  it('takes 100 cards of an exec and not 101', async () => {
    const s = await start();
    expect(await sizes(s, AMINA, 100)).toEqual([200, 100]);
    expect(await sizes(s, AMINA, 101)).toEqual([400, 0]);
  });

  it('takes 10 cards of a member and not 11', async () => {
    const s = await start();
    expect(await sizes(s, MEMBER, 10)).toEqual([200, 10]);
    expect(await sizes(s, MEMBER, 11)).toEqual([400, 0]);
  });

  it('refuses a call that names no card, a card twice, or something else than a card', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    for (const body of [{}, { cards: [] }, { cards: [id, id] }, { cards: [id], skip: [id] }, { cards: null, skip: id }, { cards: id }, { cards: ['OPS-12'] }, { skip: [7] }]) expect((await confirm(s, body))[0]).toBe(400);
    expect(updates(s)).toEqual([]);
  });

  it('logs the call without what the cards say', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    await confirm(s, { cards: [id] });

    const logged = JSON.stringify(s.h.logs);
    expect(logged).toContain('\\"action\\":\\"confirm\\"');
    for (const words of ['winter meetup', 'Move due date', '30 Nov']) expect(logged).not.toContain(words);
  });
});

/** The status and the number of answers of a call that names `count` cards nobody has. */
async function sizes(s: Started, userId: number, count: number): Promise<[number, number]> {
  const ids = Array.from({ length: count }, (_, index) => `99999999-9999-4999-8999-${String(index).padStart(12, '0')}`);
  const [status, body] = await confirm(s, { cards: ids }, userId);
  return [status, (body as { cards?: unknown[] }).cards?.length ?? 0];
}

const NEWCOMER = 'newcomer@example.test';
const INVITE: Call = { name: 'linear_invite', input: { person: NEWCOMER, team: 'OPS' } };
const BATCH: Call = { name: 'linear_batch', input: { steps: [{ action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' }, { action: 'comment', identifier: 'OPS-13', text: 'Tea is ordered.' }] } };
const POLL: Call = { name: 'create_poll', input: { question: 'Kites or boats?', options: ['Kites', 'Boats'] } };

/** The card of an invite, which only a message typed in Telegram can ask for, as the page lists it in the main chat. */
async function invite(): Promise<[Started, Card]> {
  const s = await start({ register: { ...register, groups: register.groups.map((group) => (group.kind === 'exec' ? { ...group, linearTeams: ['OPS'] } : group)) } });
  await s.h.rawStore.insertRegisterPerson({ name: 'Newcomer Test', email: NEWCOMER, source: 'card', now: s.h.now.value });
  s.h.model.script(tool(INVITE.name, INVITE.input), text('The card is ready.'));
  await s.h.send(privateText(TG.amina, `invite ${NEWCOMER} to OPS`));
  return [s, (await shown(s)).cards![0]!];
}

describe('a card that keeps its own press', () => {
  it.each([
    ['a comment', COMMENT],
    ['a list of changes with a comment in it', BATCH],
    ['a poll', POLL],
  ])('%s is refused in Do all and still waits', async (_, wanted) => {
    const s = await start();
    await refusedInDoAll(s, await card(s, wanted));
  });

  it('an invite is refused in Do all and still waits', async () => {
    await refusedInDoAll(...(await invite()));
  });

  async function refusedInDoAll(s: Started, { id, doAll }: Card): Promise<void> {
    expect(doAll).toBe(false);

    expect(await confirm(s, { cards: [id] })).toEqual([200, { cards: [{ id, state: 'refused' }] }]);

    expect(s.h.linear.mutations).toEqual([]);
    expect((await shown(s)).cards?.map((listed) => listed.state)).toEqual(['waiting']);
  }
});

describe('a card pressed on its own', () => {
  const made = ({ h }: Started): unknown[] => h.linear.mutations.map(({ method, args }) => [method, args[0]]);

  it('comments on the issue', async () => {
    const s = await start();
    const { id } = await card(s, COMMENT);
    expect(await confirm(s, { own: id })).toEqual([200, { cards: [{ id, state: 'done' }] }]);
    expect(made(s)).toEqual([['addComment', 'issue-OPS-14']]);
    expect((await shown(s)).cards).toBeUndefined();
  });

  it('sends the invite', async () => {
    const [s, { id }] = await invite();
    expect(await confirm(s, { own: id })).toEqual([200, { cards: [{ id, state: 'done' }] }]);
    expect(made(s)).toEqual([['inviteToWorkspace', { email: NEWCOMER, role: 'member', teamId: 'team-ops' }]]);
  });

  it('makes every change of a list with a comment in it', async () => {
    const s = await start();
    const { id } = await card(s, BATCH);
    expect(await confirm(s, { own: id })).toEqual([200, { cards: [{ id, state: 'done' }] }]);
    // The second one is the note a changed issue gets about who asked for it.
    expect(made(s)).toEqual([['updateIssue', 'issue-OPS-12'], ['addComment', 'issue-OPS-12'], ['addComment', 'issue-OPS-13']]);
  });

  it('answers done for a posted poll whose row could not be stored', async () => {
    const s = await start();
    const { id } = await card(s, POLL);
    s.h.failStore('savePoll');
    expect(await confirm(s, { own: id })).toEqual([200, { cards: [{ id, state: 'done' }] }]);
    expect(s.h.tg.callsOf('sendPoll').map(({ payload }) => payload.question)).toEqual(['Kites or boats?']);
  });

  it('runs once for two devices', async () => {
    const s = await start();
    const { id } = await card(s, BATCH);
    const linear = holdLinear(s);
    const one = confirm(s, { own: id });
    await linear.arrived;
    const { answer: two } = await confirmBeside(s, { own: id });
    linear.release();

    const done = [200, { cards: [{ id, state: 'done' }] }];
    expect(await Promise.all([one, two])).toEqual([done, done]);
    expect(made(s)).toEqual([['updateIssue', 'issue-OPS-12'], ['addComment', 'issue-OPS-12'], ['addComment', 'issue-OPS-13']]);
  });

  it('is refused when it asks who may read a saved fact, and still waits', async () => {
    const s = await start();
    const { id } = await card(s, { name: 'save_to_knowledge', input: { text: 'The regatta starts at noon.' } });
    expect(await confirm(s, { own: id })).toEqual([200, { cards: [{ id, state: 'refused' }] }]);
    expect((await shown(s)).cards?.map((listed) => [listed.id, listed.state])).toEqual([[id, 'waiting']]);
  });

  it('is refused to somebody else, and still waits', async () => {
    const s = await start();
    const { id } = await card(s, COMMENT);
    expect(await confirm(s, { own: id }, BEK)).toEqual([200, { cards: [{ id, state: 'refused' }] }]);
    expect((await shown(s)).cards?.map((listed) => listed.state)).toEqual(['waiting']);
  });

  it('is named alone: a second card, a list or something else than a card is a bad request', async () => {
    const s = await start();
    const [comment, due] = [await card(s, COMMENT), await card(s, DUE)];
    for (const body of [{ own: [comment.id] }, { own: 'OPS-14' }, { own: null }, { own: comment.id, cards: [due.id] }, { own: comment.id, skip: [due.id] }, { own: comment.id, cards: [] }]) expect((await confirm(s, body))[0]).toBe(400);
    expect(s.h.linear.mutations).toEqual([]);
  });
});

describe('a skipped card', () => {
  it('is cancelled beside the ones that run, whatever its kind', async () => {
    const s = await start();
    const [due, comment] = [await card(s, DUE), await card(s, COMMENT)];
    const [, commentMessage] = s.h.tg.cardsIn(AMINA);

    expect(await confirm(s, { cards: [due.id], skip: [comment.id] })).toEqual([200, { cards: [{ id: due.id, state: 'done' }, { id: comment.id, state: 'skipped' }] }]);

    expect(updates(s)).toEqual([DUE_MOVED]);
    expect((await s.h.rawStore.getPending(comment.id))?.state).toBe('cancelled');
    expect(s.h.tg.message(AMINA, commentMessage!.messageId).buttons).not.toContainEqual(expect.objectContaining({ text: 'Cancel' }));
    expect(await confirm(s, { cards: [comment.id] })).toEqual([200, { cards: [{ id: comment.id, state: 'changed' }] }]);
  });

  it('that already ran answers done', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    await confirm(s, { cards: [id] });

    expect(await confirm(s, { skip: [id] })).toEqual([200, { cards: [{ id, state: 'done' }] }]);
  });
});

describe('Do all beside another press', () => {
  it('runs each card once for two devices, and both learn how it ended', async () => {
    const s = await start();
    const [due, state] = [await card(s, DUE), await card(s, STATE)];
    const linear = holdLinear(s);
    const both = { cards: [due.id, state.id] };
    const one = confirm(s, both);
    await linear.arrived;
    const { answer: two } = await confirmBeside(s, both);
    linear.release();

    const done = [200, { cards: [{ id: due.id, state: 'done' }, { id: state.id, state: 'done' }] }];
    expect(await Promise.all([one, two])).toEqual([done, done]);
    expect(updates(s)).toEqual([DUE_MOVED, STATE_MOVED]);
  });

  it('waits for a card pressed in Telegram and answers how that press ended', async () => {
    const s = await start();
    const [due, state] = [await card(s, DUE), await card(s, STATE)];
    const linear = holdLinear(s);
    const pressed = s.h.press(TG.amina, s.h.tg.cardsIn(AMINA)[0]!, '✅ Do it');
    await linear.arrived;
    expect((await shown(s)).cards?.map((listed) => listed.state)).toEqual(['running', 'waiting']);
    const { answer: all } = await confirmBeside(s, { cards: [due.id, state.id] });
    linear.release();
    await pressed;

    expect(await all).toEqual([200, { cards: [{ id: due.id, state: 'done' }, { id: state.id, state: 'done' }] }]);
    expect(updates(s)).toEqual([DUE_MOVED, STATE_MOVED]);
  });

  it('answers done for a change made before access was lost, and refuses the next card', async () => {
    const s = await start();
    const [due, state] = [await card(s, DUE), await card(s, STATE)];
    const linear = holdLinear(s);
    const all = confirm(s, { cards: [due.id, state.id] });
    await linear.arrived;
    s.h.tg.setStatus(GROUP_ID, AMINA, 'left');
    linear.release();

    expect(await all).toEqual([200, { cards: [{ id: due.id, state: 'done' }, { id: state.id, state: 'refused' }] }]);
    expect(updates(s)).toEqual([DUE_MOVED]);
  });

  it('answers refused for a card whose access was lost right before its change, and changes nothing', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    const getIssue = s.h.linear.getIssue.bind(s.h.linear);
    s.h.linear.getIssue = (issueId) => {
      s.h.tg.setStatus(GROUP_ID, AMINA, 'left');
      return getIssue(issueId);
    };

    expect(await confirm(s, { cards: [id] })).toEqual([200, { cards: [{ id, state: 'refused' }] }]);
    expect(updates(s)).toEqual([]);
  });

  it('answers done for a change that happened when the store and Telegram fail after it', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    s.h.failStore('finishPending');
    s.h.failStore('logAction');
    s.h.failStore('clearPayload');
    s.h.failStore('editChatMessage');
    s.h.tg.failNext('editMessageText', 500, 'Internal Server Error');

    expect(await confirm(s, { cards: [id] })).toEqual([200, { cards: [{ id, state: 'done' }] }]);
    expect(updates(s)).toEqual([DUE_MOVED]);
  });

  it('answers done for an officer list of changes that were all made when the last one could not be logged', async () => {
    const s = await start();
    s.h.tg.setStatus(GROUP_ID, MEMBER, 'member');
    await s.h.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: MEMBER, linearId: 'lu-bek', source: 'card', now: s.h.now.value });
    const steps = [{ action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' }, { action: 'update', identifier: 'OPS-13', state: 'done' }];
    const { id } = await card(s, { name: 'linear_batch', input: { steps } }, {}, MEMBER);
    const linear = holdLinear(s, 2);
    const all = confirm(s, { cards: [id] }, MEMBER);
    await linear.arrived;
    s.h.failStore('logAction');
    linear.release();

    expect(await all).toEqual([200, { cards: [{ id, state: 'done' }] }]);
    expect(updates(s)).toEqual([DUE_MOVED, STATE_MOVED]);
    expect((await s.h.rawStore.getPending(id))?.state).toBe('done');
  });

  it('finishes the card at work when the server stops, and leaves the next one waiting', async () => {
    const s = await start();
    const [due, state] = [await card(s, DUE), await card(s, STATE)];
    const linear = holdLinear(s);
    const all = confirm(s, { cards: [due.id, state.id] });
    await linear.arrived;
    const stopped = s.h.app.shutdown();
    linear.release();
    await stopped;

    expect((await s.h.rawStore.getPending(due.id))?.state).toBe('done');
    expect(await all).toEqual([200, { cards: [{ id: due.id, state: 'done' }, { id: state.id, state: 'failed', again: true }] }]);
    expect((await s.h.rawStore.getPending(state.id))?.state).toBe('pending');
    expect(updates(s)).toEqual([DUE_MOVED]);
  });
});
