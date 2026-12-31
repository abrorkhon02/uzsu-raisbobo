import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { SAVE_FOR_EXECS_BUTTON } from '../../src/copy';
import { LinearError } from '../../src/linear/types';
import type { Started } from '../helpers/chatWeb';
import { text, tool, tools, type Call } from '../helpers/fakeModel';
import { FakeNotion, knowledgePage, notionPage } from '../helpers/fakeNotion';
import { ACCOUNT_EMAIL, ADMIN_ID, FakeGoogle, FULL_SCOPE, testSettings } from '../helpers/fakeGoogle';
import { encryptForUser } from '../../src/calendar/crypto';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { NotionError, NotionPartialWriteError } from '../../src/notion/types';
import type { ChatServerOptions } from '../helpers/chatWeb';
import type { PendingKind } from '../../src/store/types';
import { GROUP_ID, MINUTE, TG } from '../helpers/harness';
import { privateText } from '../helpers/telegram';
import { AMINA, answered, ask, BEK, BOAT, call, exchange, failLookups, MAIN_ROW, MEMBER, MEMBERS, outcome, REFUSED, register, seed, start, started, TRIP } from '../helpers/webConversations';

// The cards the Mini App lists, and Do all: several cards confirmed or skipped in one call, over the HTTP routes the page calls.

interface Card {
  id: string;
  /** On an ended card that a corrected one took the place of. */
  replaced?: true;
  messageId: number;
  kind: string;
  title: string;
  lines: string[];
  items: { what: string; title: string; text?: string; facts: { label: string; value: string; before?: string }[]; leftOut?: true }[];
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

const listedIn = async (s: Started): Promise<unknown[]> => ((await shown(s)).cards ?? []).map(({ id, state }) => [id, state]);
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
      { id: expect.any(String) as string, messageId: expect.any(Number) as number, kind: 'set_due_date', title: 'Move due date to 30 Nov (was 20 Nov)', lines: ['Book the hall for the winter meetup OPS-12'],
        items: [{ what: 'Change a task in Linear', title: 'Book the hall for the winter meetup', facts: [{ label: 'Task', value: 'OPS-12' }, { label: 'Due', value: '30 Nov', before: '20 Nov' }] }], state: 'waiting', doAll: true },
      { id: expect.any(String) as string, messageId: expect.any(Number) as number, kind: 'add_comment', title: 'Comment', lines: ['Archive old photos OPS-14', '> The kites are packed.'],
        items: [{ what: 'Comment in Linear', title: 'Archive old photos', text: 'The kites are packed.', facts: [{ label: 'Task', value: 'OPS-14' }] }], state: 'waiting', doAll: false },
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
    expect(listed.lines[39]).toBe(`40. Create in Operations: Kite 40 ${'x'.repeat(80)}, column Todo`);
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

    expect((await shown(s, { conversation: id })).cards?.map(({ title }) => title)).toEqual(['Move due date to 30 Nov (was 20 Nov)']);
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
    expect(ended.cards).toMatchObject([{ id, state: 'done' }]);
    expect(ended.mark).not.toBe(waiting);
    await card(s, STATE, { conversation: TRIP });
    expect((await shown(s, { conversation: TRIP })).mark).not.toBe(ended.mark);
  });

  it('read as one line in the history once a list expired, without what the model reads of it', async () => {
    const s = await start();
    const { messageId } = await card(s, { name: 'linear_batch', input: { steps: [{ action: 'create', team: 'OPS', title: 'Order the tea' }, { action: 'create', team: 'OPS', title: 'Book a van' }] } });
    await s.h.advance(60 * MINUTE);

    const { rows } = JSON.parse((await call(s, 'history', {})).body) as { rows: { id: number; markdown: string }[] };
    expect(rows.find((row) => row.id === messageId)!.markdown).toBe('⏳ Not confirmed in time. 2 tasks were not created. Ask me again for a new card.');
  });

  it('read as expired at the minute their time is over, before the sweep has ended them', async () => {
    const s = await start();
    const { id, messageId } = await card(s, DUE);
    const asked = s.h.now.value.getTime();

    s.h.now.value = new Date(asked + 60 * MINUTE - 1);
    expect(await listedIn(s)).toEqual([[id, 'waiting']]);
    s.h.now.value = new Date(asked + 60 * MINUTE);
    expect((await shown(s)).cards).toEqual([{ id, messageId, kind: 'set_due_date', state: 'expired' }]);
    expect((await s.h.rawStore.getPending(id))?.state).toBe('pending');
  });

  it('are told as ended for half an hour and no longer', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    await confirm(s, { cards: [id] });
    const ended = s.h.now.value.getTime();

    s.h.now.value = new Date(ended + 30 * MINUTE - 1);
    const last = await shown(s);
    expect(last.cards?.map(({ state }) => state)).toEqual(['done']);
    s.h.now.value = new Date(ended + 30 * MINUTE);
    expect(await shown(s)).toEqual({ mark: last.mark });
  });

  it('say how each ended: pressed or cancelled in Telegram, or failed', async () => {
    const s = await start();
    const [due, state, assign] = [await card(s, DUE), await card(s, STATE), await card(s, ASSIGN)];
    const [, inTelegram, cancelled] = s.h.tg.cardsIn(AMINA);
    s.h.linear.failOn.updateIssue = new LinearError('no', 'INVALID_INPUT');
    await confirm(s, { cards: [due.id] });
    await s.h.press(TG.amina, inTelegram!, '✅ Do it');
    await s.h.press(TG.amina, cancelled!, 'Cancel');

    expect(await listedIn(s)).toEqual([[due.id, 'failed'], [state.id, 'done'], [assign.id, 'skipped']]);
  });

  it('are told as ended without asking Telegram who may see them when none has results', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    await confirm(s, { skip: [id] });
    await shown(s);
    const before = s.h.tg.calls.filter(({ method }) => method === 'getChatMember').length;
    // Past the 30 seconds a card that waits may be shown on an earlier answer.
    s.h.now.value = new Date(s.h.now.value.getTime() + 31_000);

    expect(await listedIn(s)).toEqual([[id, 'skipped']]);
    expect(s.h.tg.calls.filter(({ method }) => method === 'getChatMember')).toHaveLength(before);
  });

  it('are not shown on a remembered tier once their asker is no exec any more', async () => {
    const s = await start();
    await card(s, DUE);
    s.h.tg.setStatus(GROUP_ID, AMINA, 'left');
    s.h.tg.setStatus(-1001000000400, AMINA, 'member');
    s.h.now.value = new Date(s.h.now.value.getTime() + 30_001);

    expect((await shown(s)).cards).toBeUndefined();
  });

  it('answer busy when Telegram cannot say who may see them', async () => {
    const s = await start();
    await card(s, DUE);
    s.h.now.value = new Date(s.h.now.value.getTime() + 30_001);
    failLookups(s.h, GROUP_ID);
    // The tier of the call is still remembered; who may see the cards is asked again and not answered.
    expect(outcome(await call(s, 'changes', {}))).toEqual([200, { cardsUnknown: true, mark: expect.any(String) as string }]);

    let lookups = 0;
    s.h.tg.onCall = (method) => {
      // The first lookup is the tier of the call, those after it ask who may see the cards.
      if (method === 'getChatMember' && (lookups += 1) > 1) s.h.tg.failNext('getChatMember', 500, 'Internal Server Error', GROUP_ID);
    };

    expect((await call(s, 'history', {})).status).toBe(503);
  });

  it('are shown on an answer of 30 seconds ago and on none older', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    const asked = s.h.now.value.getTime();
    failLookups(s.h, GROUP_ID);

    s.h.now.value = new Date(asked + 30_000);
    expect((await shown(s)).cards?.map((listed) => listed.id)).toEqual([id]);
    s.h.now.value = new Date(asked + 30_001);
    expect(await shown(s)).toEqual({ cardsUnknown: true, mark: expect.any(String) as string });
  });

  it('are left out without waiting when Telegram limits the lookup, the running work still shown', async () => {
    const s = await start();
    await card(s, DUE);
    let arrive!: () => void;
    let release!: () => void;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    s.h.model.script(tools({ name: 'list_teams', input: {} }, { name: 'list_people', input: {} }, { name: 'get_issue', input: { identifier: 'OPS-12' } }), () => (arrive(), gate.then(() => text('All is well.'))));
    const sent = ask(s, 'how is it going?', { clientId: 'client-slow' });
    await arrived;
    s.h.now.value = new Date(s.h.now.value.getTime() + 30_001);
    s.h.tg.rateLimitNext('getChatMember', 5);

    const state = await shown(s);

    expect(state).toEqual({ answering: true, work: expect.objectContaining({ startedAt: '2026-11-08T12:00:00.000Z' }) as object, cardsUnknown: true, mark: expect.any(String) as string });
    expect(s.h.sleeps).toEqual([]);
    release();
    answered(await sent);
  });

  it('show a meeting to an officer, who may schedule one', async () => {
    const { s } = await calendarWorld();
    s.h.tg.setStatus(GROUP_ID, MEMBER, 'member');
    const id = await stored(s, { kind: 'meeting_create', ...ASKER, title: 'Planning', ...AT, description: null, invitees: [] }, { userId: MEMBER });

    expect((await shown(s, {}, MEMBER)).cards?.map((listed) => listed.id)).toEqual([id]);
  });

  it('need no lookup of their own when Rais is not in one of the groups of the execs', async () => {
    const GONE = -1001000000999;
    const s = await start({ register: { ...register, groups: [{ key: 'gone', chatId: GONE, country: 'DE', kind: 'exec' } as never, ...register.groups] } });
    let lookups = 0;
    s.h.tg.onCall = (method) => {
      if (method !== 'getChatMember') return;
      lookups += 1;
      s.h.tg.failNext('getChatMember', 400, 'Bad Request: chat not found', GONE);
    };
    s.h.tg.failNext('getChatMember', 400, 'Bad Request: chat not found', GONE);
    for (let made = 0; made < 3; made += 1) await stored(s, { kind: 'set_due_date', ...ASKER, ...ISSUE, dueDate: '2026-11-30' });
    await shown(s);
    lookups = 0;

    expect((await shown(s)).cards).toHaveLength(3);
    expect(lookups).toBe(0);
  });

  it('answer busy without waiting when Telegram limits the lookup of the tier itself', async () => {
    const s = await start();
    await shown(s);
    s.h.now.value = new Date(s.h.now.value.getTime() + 60_001);
    s.h.tg.rateLimitNext('getChatMember', 5);

    expect((await call(s, 'changes', {})).status).toBe(503);
    expect(s.h.sleeps).toEqual([]);
  });

  it.each([
    ['an exec', AMINA],
    ['an officer', MEMBER],
  ])('posted at a higher rank are not shown to %s who dropped to member', async (_, userId) => {
    const s = await start();
    s.h.tg.setStatus(GROUP_ID, userId, 'member');
    const { kind } = await card(s, { name: 'propose_idea', input: { title: 'A regatta', summary: 'Boats on the river in June.' } }, {}, userId);
    expect(kind).toBe('send_idea');
    s.h.tg.setStatus(GROUP_ID, userId, 'left');
    s.h.tg.setStatus(MEMBERS, userId, 'member');
    s.h.now.value = new Date(s.h.now.value.getTime() + 30_001);

    expect((await shown(s, {}, userId)).cards).toBeUndefined();
    expect((JSON.parse((await call(s, 'history', {}, userId)).body) as { cards?: Card[] }).cards).toBeUndefined();
  });
});

describe('a waiting card about a team its asker has left', () => {
  const leaveOps = ({ h }: Started): void => {
    h.linear.members['team-ops'] = ['lu-amina'];
    h.now.value = new Date(h.now.value.getTime() + MINUTE);
  };

  it('is not listed any more, and confirming it writes nothing', async () => {
    const s = await start();
    const { id } = await card(s, DUE, {}, BEK);
    const other = await card(s, ASSIGN, {}, BEK);
    leaveOps(s);

    expect((await shown(s, {}, BEK)).cards!.map((listed) => listed.id)).toEqual([other.id]);
    await confirm(s, { cards: [id] }, BEK);
    expect(updates(s)).toEqual([]);
  });

  it('turns no page', async () => {
    const s = await start();
    const steps = Array.from({ length: 40 }, (_, index) => ({ action: 'create', title: `Kite ${index + 1} ${'x'.repeat(80)}`, team: 'OPS' }));
    await card(s, { name: 'linear_batch', input: { steps } }, {}, BEK);
    const first = s.h.tg.cardsIn(BEK).at(-1)!;
    leaveOps(s);

    await s.h.press(TG.bek, first, 'Next ›');

    expect(s.h.tg.toasts.at(-1)).toBe('This button no longer works.');
    expect(s.h.tg.latestShown(BEK).text).toBe(first.text);
  });

  it('is not told to the model as the card a message changes', async () => {
    const s = await start();
    const { id, messageId } = await card(s, DUE, {}, BEK);
    leaveOps(s);
    s.h.model.script(text('Which task?'));

    answered(await ask(s, 'make it a day later', { clientId: 'client-left', change: id, reply: { messageId } }, BEK));

    const told = JSON.stringify(s.h.model.requests.at(-1)!.messages);
    expect(/<card>.*<\/card>/.exec(told)![0]).toBe('<card>\\nA card that cannot be shown to this person now\\n</card>');
  });

  it('is replaced by a corrected one without its words told again', async () => {
    const s = await start();
    const old = await card(s, { name: 'create_issue', input: { team: 'OPS', title: 'Rent kites' } }, {}, BEK);
    leaveOps(s);
    s.h.model.script(tool('create_issue', { team: 'IT', title: 'Rent kites', new_card: 'corrected_version' }), text('Changed.'));

    answered(await ask(s, 'no, for IT', { clientId: 'client-gone', reply: { messageId: old.messageId } }, BEK));

    expect((await shown(s, {}, BEK)).cards!.map(({ id, state }) => [id === old.id, state])).toEqual([[true, 'changed'], [false, 'waiting']]);
    const [result] = s.h.model.toolResults(s.h.model.requests.length - 1);
    expect(JSON.parse(result!.content as string)).toMatchObject({ replaced: ['A card that cannot be shown to this person now'] });
  });
});

describe('Do all', () => {
  it('runs the named cards in the order named', async () => {
    const s = await start();
    const [due, state, assign] = [await card(s, DUE), await card(s, STATE), await card(s, ASSIGN)];

    expect(await confirm(s, { cards: [assign.id, due.id, state.id] })).toEqual([200, { cards: [{ id: assign.id, state: 'done' }, { id: due.id, state: 'done' }, { id: state.id, state: 'done' }] }]);

    expect(updates(s)).toEqual([ASSIGNED, DUE_MOVED, STATE_MOVED]);
    expect(await listedIn(s)).toEqual([[due.id, 'done'], [state.id, 'done'], [assign.id, 'done']]);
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
    const [first, current, ...others] = (await shown(s)).cards!;
    expect([first, others]).toEqual([{ id: old.id, messageId: old.messageId, kind: 'set_due_date', state: 'changed', replaced: true, replacedBy: current!.id }, []]);

    expect(await confirm(s, { cards: [old.id, current!.id] })).toEqual([200, { cards: [{ id: old.id, state: 'changed' }, { id: current!.id, state: 'done' }] }]);
    expect(updates(s)).toEqual([['issue-OPS-12', { dueDate: '2026-12-02' }]]);
  });

  it('answers expired for a card that expired, and does not run it', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    s.h.now.value = new Date(s.h.now.value.getTime() + 60 * MINUTE);

    expect(await confirm(s, { cards: [id] })).toEqual([200, { cards: [{ id, state: 'expired' }] }]);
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
    expect(await listedIn(s)).toEqual([[id, 'done']]);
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
    expect(await confirm(s, { cards: [comment.id] })).toEqual([200, { cards: [{ id: comment.id, state: 'skipped' }] }]);
  });

  it('that already ran answers done', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    await confirm(s, { cards: [id] });

    expect(await confirm(s, { skip: [id] })).toEqual([200, { cards: [{ id, state: 'done' }] }]);
  });
});

describe('Do all beside another press', () => {
  it('runs the cards of a second call of the person after all of the first', async () => {
    const s = await start();
    const [due, state, assign] = [await card(s, DUE), await card(s, STATE), await card(s, ASSIGN)];
    const held = holdLinear(s);
    const first = confirm(s, { cards: [due.id, assign.id] });
    await held.arrived;
    const { answer } = await confirmBeside(s, { cards: [state.id] });

    held.release();

    expect(await first).toEqual([200, { cards: [{ id: due.id, state: 'done' }, { id: assign.id, state: 'done' }] }]);
    expect(await answer).toEqual([200, { cards: [{ id: state.id, state: 'done' }] }]);
    expect(updates(s)).toEqual([DUE_MOVED, ASSIGNED, STATE_MOVED]);
  });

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
    s.h.failStore('finishWithResult');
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

describe('a lookup that fails while a card is confirmed', () => {
  it.each([
    [1, 'the tier of the call', [503, { state: 'busy' }], 'pending'],
    [2, 'the tier of the press', [200, { cards: [{ id: 'CARD', state: 'failed', again: true }] }], 'pending'],
    [3, 'the role of the press', [200, { cards: [{ id: 'CARD', state: 'failed', again: true }] }], 'pending'],
    [4, 'the role of the run', [200, { cards: [{ id: 'CARD', state: 'failed' }] }], 'cancelled'],
    [5, 'the check before the change', [200, { cards: [{ id: 'CARD', state: 'failed' }] }], 'cancelled'],
    [6, 'the check at the change', [200, { cards: [{ id: 'CARD', state: 'failed' }] }], 'cancelled'],
  ])('lookup %i, %s, is never answered as a refusal and changes nothing', async (nth, _, expected, left) => {
    const s = await start();
    const { id } = await card(s, DUE);
    let calls = 0;
    s.h.tg.onCall = (method) => {
      if (method === 'getChatMember' && (calls += 1) === nth) s.h.tg.failNext('getChatMember', 500, 'Internal Server Error', GROUP_ID);
    };

    expect(await confirm(s, { cards: [id] })).toEqual(JSON.parse(JSON.stringify(expected).replace('CARD', id)));

    expect((await s.h.rawStore.getPending(id))?.state).toBe(left);
    expect(updates(s)).toEqual([]);
  });
});

describe('a card whose source message could not be looked up', () => {
  const FORGET: Call = { name: 'forget_message', input: { ref: `${AMINA}:${MAIN_ROW}` } };
  const kept = async ({ h }: Started): Promise<boolean> => (await h.rawStore.getChatMessage(AMINA, null, MAIN_ROW)) !== null;

  async function forget(): Promise<[Started, Card]> {
    const s = await start();
    await seed(s.h);
    return [s, await card(s, FORGET)];
  }

  async function waitsThenForgets(s: Started, id: string): Promise<void> {
    expect(await confirm(s, { own: id })).toEqual([200, { cards: [{ id, state: 'failed', again: true }] }]);
    expect((await shown(s)).cards?.map((listed) => [listed.id, listed.state])).toEqual([[id, 'waiting']]);
    expect(await kept(s)).toBe(true);

    expect(await confirm(s, { own: id })).toEqual([200, { cards: [{ id, state: 'done' }] }]);
    expect(await kept(s)).toBe(false);
  }

  it('waits when Telegram did not answer for the source', async () => {
    const [s, { id }] = await forget();
    let claimed = false;
    let calls = 0;
    s.h.onStore('claimPending', () => void (claimed = true));
    s.h.tg.onCall = (method) => {
      // The first lookup after the claim is the run's own check of the asker, the second the one of the source.
      if (claimed && method === 'getChatMember' && (calls += 1) === 2) s.h.tg.failNext('getChatMember', 500, 'Internal Server Error', GROUP_ID);
    };

    await waitsThenForgets(s, id);
  });

  it('waits when the store did not give the source', async () => {
    const [s, { id }] = await forget();
    s.h.failStore('getChatMessage');

    await waitsThenForgets(s, id);
  });

  it('keeps its buttons in Telegram and runs on the next press', async () => {
    const [s, { id }] = await forget();
    const [posted] = s.h.tg.cardsIn(AMINA);
    s.h.failStore('getChatMessage');

    await s.h.press(TG.amina, posted!, '✅ Do it');

    expect((await s.h.rawStore.getPending(id))?.state).toBe('pending');
    expect(s.h.tg.message(AMINA, posted!.messageId).buttons.map((button) => button.text)).toEqual(['✅ Do it', 'Cancel']);
    await s.h.press(TG.amina, posted!, '✅ Do it');
    expect(await kept(s)).toBe(false);
  });

  it('keeps a save card and its choices until the source can be read', async () => {
    const s = await start();
    const { id } = await card(s, { name: 'save_to_knowledge', input: { text: 'The regatta starts at noon.' } });
    const [posted] = s.h.tg.cardsIn(AMINA);
    s.h.failStore('getChatMessage');

    await s.h.press(TG.amina, posted!, SAVE_FOR_EXECS_BUTTON);

    expect((await s.h.rawStore.getPending(id))?.state).toBe('pending');
    expect(s.h.tg.message(AMINA, posted!.messageId).buttons).toHaveLength(3);
    await s.h.press(TG.amina, posted!, SAVE_FOR_EXECS_BUTTON);
    expect((await s.h.rawStore.searchSavedFacts({ terms: ['regatta'], membersOnly: false, limit: 5, match: 'all' })).map((fact) => fact.text)).toEqual(['The regatta starts at noon.']);
  });
});

const NOTION_PAGES = [knowledgePage({ id: 'page-de', title: 'Spring event', text: 'The spring event is on 20 March.' }), knowledgePage({ id: 'row-de', title: 'Poster', text: 'Poster row.' })];

/** The server with a German Notion workspace: a page to append to and a row with a status. */
async function notionWorld(): Promise<{ s: Started; notion: FakeNotion; index: KnowledgeIndex }> {
  const notion = new FakeNotion();
  notion.pages = [notionPage('page-de', '2026-11-01T10:00:00.000Z', 'Spring event'), notionPage('row-de', '2026-11-01T10:00:00.000Z', 'Poster')];
  notion.properties.set('row-de', [{ name: 'Status', type: 'status', current: 'Doing', options: ['Doing', 'Done'] }]);
  const index = new KnowledgeIndex(['DE', 'UK']);
  index.load(NOTION_PAGES);
  const s = await start({ notion: true, knowledgeIndex: index, notionSources: [{ workspace: 'DE', notion }] });
  for (const page of NOTION_PAGES) await s.h.rawStore.upsertKnowledgePage(page);
  return { s, notion, index };
}

/** The server with a connected Google calendar. */
async function calendarWorld(): Promise<{ s: Started; google: FakeGoogle }> {
  const google = new FakeGoogle();
  const settings = testSettings();
  const calendar: ChatServerOptions['calendar'] = { settings, fetch: google.fetch, sleep: () => Promise.resolve() };
  const s = await start({ calendar });
  await s.h.rawStore.saveCalendarAccount({
    telegramUserId: ADMIN_ID,
    googleEmail: ACCOUNT_EMAIL,
    refreshTokenEnc: encryptForUser(settings.key, ADMIN_ID, 'refresh-seeded'),
    scopes: FULL_SCOPE,
    connectedAt: s.h.now.value,
    updatedAt: s.h.now.value,
  });
  return { s, google };
}

const MEETING: Call = { name: 'create_meeting', input: { title: 'Planning', start: '2026-11-09T10:00:00+01:00' } };
const APPEND: Call = { name: 'notion_append', input: { page: 'page-de', text: 'Bring kites.' } };
const STATUS: Call = { name: 'notion_update_property', input: { page: 'row-de', property: 'Status', value: 'Done' } };
const THREE_DATES: Call = { name: 'linear_batch', input: { steps: ['OPS-12', 'OPS-13', 'OPS-14'].map((identifier) => ({ action: 'update', identifier, due_date: '2026-11-30' })) } };

/** Fails the `nth` change of an issue with this error. */
function failUpdate({ h }: Started, nth: number, error: LinearError): void {
  let calls = 0;
  const updateIssue = h.linear.updateIssue.bind(h.linear);
  h.linear.updateIssue = (issueId, update, authorize) => {
    if ((calls += 1) === nth) h.linear.failOn.updateIssue = error;
    return updateIssue(issueId, update, authorize);
  };
}

/** A card of the given call, and the call of `confirm` that presses it. */
type Arranged = [Started, string, 'own' | 'cards'];

const pressed = async (s: Started, wanted: Call, how: 'own' | 'cards' = 'cards'): Promise<Arranged> => [s, (await card(s, wanted)).id, how];

/** Creates a meeting and asks to cancel it: the card that cancels. */
async function cancelling(): Promise<{ s: Started; google: FakeGoogle; cancel: Arranged }> {
  const { s, google } = await calendarWorld();
  const [, made] = await pressed(s, MEETING);
  await confirm(s, { cards: [made] });
  return { s, google, cancel: await pressed(s, { name: 'cancel_meeting', input: { meeting: 'Planning' } }, 'own') };
}

describe('a card given back while its source is looked up', () => {
  const FORGET: Call = { name: 'forget_message', input: { ref: `${AMINA}:${MAIN_ROW}` } };
  const RELEASED = 'I could not check the message just now. Press again in a moment.';

  const said = ({ h }: Started): unknown[] => h.tg.callsOf('sendMessage').map(({ payload }) => payload.text);

  /** A press in Telegram on a forget card, held at the lookup of its source, which fails once released. */
  async function held(): Promise<{ s: Started; id: string; end: () => Promise<void> }> {
    const s = await start();
    await seed(s.h);
    const { id } = await card(s, FORGET);
    let arrive!: () => void;
    let release!: () => void;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    s.h.onStore('getChatMessage', async () => {
      s.h.onStore('getChatMessage', null);
      arrive();
      await gate;
      throw new Error('store unavailable');
    });
    const press = s.h.press(TG.amina, s.h.tg.cardsIn(AMINA)[0]!, '✅ Do it');
    await arrived;
    return {
      s,
      id,
      end: async () => {
        release();
        await press;
        await s.h.app.idle();
      },
    };
  }

  it('can be pressed again for a call that waited beside that press', async () => {
    const { s, id, end } = await held();
    const { answer } = await confirmBeside(s, { own: id });
    await end();

    expect(await answer).toEqual([200, { cards: [{ id, state: 'failed', again: true }] }]);
  });

  it('is cancelled by a skip that waited beside that press', async () => {
    const { s, id, end } = await held();
    const { answer } = await confirmBeside(s, { skip: [id] });
    await end();

    expect(await answer).toEqual([200, { cards: [{ id, state: 'skipped' }] }]);
    expect((await s.h.rawStore.getPending(id))?.state).toBe('cancelled');
  });

  it('says in Telegram that it can be pressed again', async () => {
    const { s, end } = await held();
    await end();

    expect(said(s).at(-1)).toBe(RELEASED);
  });

  it('ends as replaced when a newer card corrected it meanwhile', async () => {
    const { s, id, end } = await held();
    const messageId = s.h.tg.cardsIn(AMINA)[0]!.messageId;
    s.h.model.script(tool(FORGET.name, FORGET.input), text('Corrected.'));
    answered(await ask(s, 'no, forget that one instead', { clientId: 'client-corrected' }));
    await end();

    const listed = (await shown(s)).cards ?? [];
    expect(listed.map(({ id: listedId, state, replaced }) => [listedId === id, state, replaced])).toEqual([[true, 'changed', true], [false, 'waiting', undefined]]);
    expect(s.h.tg.message(AMINA, messageId).text).toContain('Replaced by the card below.');
    expect(s.h.tg.message(AMINA, messageId).buttons).toEqual([]);
    expect(await confirm(s, { own: id })).toEqual([200, { cards: [{ id, state: 'changed' }] }]);
  });

  it('waits again beside the card for another message that a reply to it asked for meanwhile', async () => {
    const { s, id, end } = await held();
    await exchange(s.h, null, 900_011, 'Where are the kites?');
    s.h.model.script(tool(FORGET.name, { ref: `${AMINA}:900011` }), text('Ready.'));
    answered(await ask(s, 'the kites message please', { clientId: 'client-kites', reply: { messageId: s.h.tg.cardsIn(AMINA)[0]!.messageId } }));
    await end();

    expect((await shown(s)).cards?.map(({ id: listedId, state }) => [listedId === id, state])).toEqual([[true, 'waiting'], [false, 'waiting']]);
  });

  it('stays interrupted when recovery ended it meanwhile', async () => {
    const { s, id, end } = await held();
    await s.h.advance(6 * MINUTE);
    await end();

    expect((await s.h.rawStore.getPending(id))?.state).toBe('interrupted');
    expect(said(s)).not.toContain(RELEASED);
    expect(await confirm(s, { own: id })).toEqual([200, { cards: [{ id, state: 'unconfirmed' }] }]);
  });

  it('is pressed in Telegram while nobody can be looked up: a toast says to press again', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    s.h.now.value = new Date(s.h.now.value.getTime() + 2 * MINUTE);
    failLookups(s.h, GROUP_ID);

    await s.h.press(TG.amina, s.h.tg.cardsIn(AMINA)[0]!, '✅ Do it');

    expect(s.h.tg.toasts.at(-1)).toBe(RELEASED);
    expect((await s.h.rawStore.getPending(id))?.state).toBe('pending');
  });
});

describe('the answer of a pressed card', () => {
  const rows: [string, string, () => Promise<Arranged>][] = [
    ['done', 'a change that was made', async () => pressed(await start(), DUE)],
    ['done', 'a list whose changes were all made', async () => pressed(await start(), THREE_DATES)],
    [
      'partly',
      'a list with one change Linear refused',
      async () => {
        const s = await start();
        const arranged = await pressed(s, THREE_DATES);
        failUpdate(s, 2, new LinearError('no', 'INVALID_INPUT'));
        return arranged;
      },
    ],
    [
      'partly',
      'a Notion text written in part',
      async () => {
        const { s, notion } = await notionWorld();
        notion.partialErrors.set('page-de', new NotionPartialWriteError('the second part failed', null, 500));
        return pressed(s, APPEND);
      },
    ],
    [
      'partly',
      'an invite that added the person to the team and not to the project',
      async () => {
        const s = await start({ register: { ...register, groups: register.groups.map((group) => (group.kind === 'exec' ? { ...group, linearTeams: ['OPS'] } : group)) } });
        s.h.linear.projects.push({ id: 'project-gala', name: 'Gala', teamIds: ['team-ops'] } as never);
        s.h.linear.members['team-ops'] = [];
        s.h.model.script(tool('linear_invite', { person: 'bek@uzsu.example', team: 'OPS', project: 'Gala' }), text('The card is ready.'));
        await s.h.send(privateText(TG.amina, 'add bek@uzsu.example to OPS and Gala'));
        s.h.linear.failOn.addProjectMember = new LinearError('no', 'INVALID_INPUT');
        const listed = (await shown(s)).cards;
        if (listed === undefined) throw new Error(JSON.stringify(s.h.model.toolResults(s.h.model.requests.length - 1)));
        return [s, listed[0]!.id, 'own'];
      },
    ],
    [
      'unconfirmed',
      'a change whose answer Linear lost',
      async () => {
        const s = await start();
        const arranged = await pressed(s, DUE);
        s.h.linear.failOn.updateIssue = new LinearError('lost', 'TIMEOUT', { mayHaveWritten: true });
        return arranged;
      },
    ],
    [
      'unconfirmed',
      'a poll Telegram did not answer for',
      async () => {
        const s = await start();
        const arranged = await pressed(s, POLL, 'own');
        s.h.tg.failNext('sendPoll', 500, 'Internal Server Error');
        return arranged;
      },
    ],
    [
      'unconfirmed',
      'a Notion write that ended in a server error',
      async () => {
        const { s, notion } = await notionWorld();
        notion.writeErrors.set('page-de', new NotionError('Notion answered HTTP 502', 502));
        return pressed(s, APPEND);
      },
    ],
    [
      'unconfirmed',
      'a meeting whose answer Google lost',
      async () => {
        const { s, google } = await calendarWorld();
        google.loseNextInsertAnswer = true;
        return pressed(s, MEETING);
      },
    ],
    [
      'unconfirmed',
      'a card interrupted by a stop of the server',
      async () => {
        const s = await start();
        const arranged = await pressed(s, DUE);
        await s.h.rawStore.claimPending(arranged[1], s.h.now.value);
        await s.h.rawStore.interruptPending(arranged[1], s.h.now.value);
        return arranged;
      },
    ],
    [
      'unconfirmed',
      'a failed card that no longer says why',
      async () => {
        const s = await start();
        const arranged = await pressed(s, DUE);
        await s.h.rawStore.claimPending(arranged[1], s.h.now.value);
        await s.h.rawStore.finishPending(arranged[1], 'failed', s.h.now.value);
        return arranged;
      },
    ],
    [
      'unconfirmed',
      'an invite whose every target Linear lost the answer of',
      async () => {
        const s = await start();
        s.h.linear.members['team-ops'] = [];
        s.h.linear.addTeamMember = () => Promise.reject(new LinearError('lost', 'TIMEOUT', { mayHaveWritten: true }));
        return [s, await stored(s, { ...WORKSPACE_INVITE, email: 'bek@uzsu.example', userId: 'lu-bek', personLabel: 'Bek' }), 'own'];
      },
    ],
    ...[
      new Prisma.PrismaClientKnownRequestError('Server has closed the connection.', { code: 'P1017', clientVersion: '6' }),
      new Prisma.PrismaClientUnknownRequestError('The answer could not be read.', { clientVersion: '6' }),
    ].map((lost): [string, string, () => Promise<Arranged>] => [
      'unconfirmed',
      `a reminder that was stored when the database broke off with ${lost.name}`,
      async () => {
        const s = await start();
        const create = s.h.rawStore.createChatReminder.bind(s.h.rawStore);
        s.h.rawStore.createChatReminder = async (reminder) => {
          await create(reminder);
          throw lost;
        };
        return [s, await stored(s, { kind: 'chat_reminder', ...ASKER, text: 'Pack the kites', dueAt: '2026-11-09T09:00:00.000Z', repeat: 'none' }), 'cards'];
      },
    ]),
    [
      'unconfirmed',
      'a meeting that is in the calendar and could be neither activated nor removed',
      async () => {
        const { s } = await calendarWorld();
        const arranged = await pressed(s, MEETING);
        s.h.failStore('activateCalendarMeeting');
        s.h.failStore('claimCalendarMeetingDiscard');
        return arranged;
      },
    ],
    [
      'unconfirmed',
      'a meeting whose row cleanup took and whose event could not be removed',
      async () => {
        const { s, google } = await calendarWorld();
        const arranged = await pressed(s, MEETING);
        s.h.rawStore.activateCalendarMeeting = () => Promise.resolve(false);
        google.failDeleteWith = 403;
        return arranged;
      },
    ],
    [
      'failed',
      'a meeting that was removed again when its row could not be activated',
      async () => {
        const { s } = await calendarWorld();
        const arranged = await pressed(s, MEETING);
        s.h.rawStore.activateCalendarMeeting = () => Promise.reject(new Prisma.PrismaClientKnownRequestError('No connection.', { code: 'P1001', clientVersion: '6' }));
        return arranged;
      },
    ],
    [
      'failed',
      'a list that stopped at its first change, which Linear refused',
      async () => {
        const s = await start();
        const arranged = await pressed(s, THREE_DATES);
        failUpdate(s, 1, new LinearError('no', 'INVALID_INPUT'));
        return arranged;
      },
    ],
    [
      'partly',
      'a list of 100 changes, shown in pages, that stopped at the 60th',
      async () => {
        const s = await start();
        failUpdate(s, 60, new LinearError('no', 'INVALID_INPUT'));
        return [s, await stored(s, { kind: 'linear_batch', ...ASKER, steps: Array.from({ length: 100 }, () => DUE_STEP) }), 'cards'];
      },
    ],
    [
      'changed',
      'an invite of an address that has an account by now',
      async () => {
        const s = await start();
        const id = await stored(s, WORKSPACE_INVITE);
        s.h.linear.users.push({ id: 'lu-new', name: 'New', email: 'newcomer@example.test' });
        return [s, id, 'own'];
      },
    ],
    [
      'changed',
      'an invite of an address that has an open invite by now',
      async () => {
        const s = await start();
        s.h.linear.pendingInvites.push('newcomer@example.test');
        return [s, await stored(s, WORKSPACE_INVITE), 'own'];
      },
    ],
    [
      'failed',
      'a change Linear refused',
      async () => {
        const s = await start();
        const arranged = await pressed(s, DUE);
        s.h.linear.failOn.updateIssue = new LinearError('no', 'INVALID_INPUT');
        return arranged;
      },
    ],
    [
      'expired',
      'a card that expired',
      async () => {
        const s = await start();
        const arranged = await pressed(s, DUE);
        s.h.now.value = new Date(s.h.now.value.getTime() + 60 * MINUTE);
        return arranged;
      },
    ],
    [
      'changed',
      'a message to forget that is already gone',
      async () => {
        const s = await start();
        await seed(s.h);
        const arranged = await pressed(s, { name: 'forget_message', input: { ref: `${AMINA}:${MAIN_ROW}` } }, 'own');
        await s.h.rawStore.deleteChatMessage(AMINA, null, MAIN_ROW);
        return arranged;
      },
    ],
    [
      'changed',
      'a Notion field that holds another value now',
      async () => {
        const { s, notion } = await notionWorld();
        const arranged = await pressed(s, STATUS);
        notion.properties.set('row-de', [{ name: 'Status', type: 'status', current: 'Done', options: ['Doing', 'Done'] }]);
        return arranged;
      },
    ],
    [
      'changed',
      'a Notion page that left the knowledge index',
      async () => {
        const { s, index } = await notionWorld();
        const arranged = await pressed(s, APPEND);
        index.load([]);
        return arranged;
      },
    ],
    [
      'changed',
      'a poll that was closed meanwhile',
      async () => {
        const s = await start();
        const [, poll] = await pressed(s, POLL);
        await confirm(s, { own: poll });
        const arranged = await pressed(s, { name: 'close_poll', input: {} }, 'own');
        s.h.tg.failNext('stopPoll', 400, 'Bad Request: poll has already been closed');
        return arranged;
      },
    ],
    [
      'changed',
      'a meeting another card changed',
      async () => {
        const { s, cancel } = await cancelling();
        const [meeting] = await s.h.rawStore.listCalendarMeetings({ endsAfter: new Date(0) });
        await s.h.rawStore.claimCalendarMeeting(meeting!.id, meeting!.revision);
        return cancel;
      },
    ],
    [
      'changed',
      'a meeting that is gone from the calendar',
      async () => {
        const { s, cancel } = await cancelling();
        const [meeting] = await s.h.rawStore.listCalendarMeetings({ endsAfter: new Date(0) });
        await s.h.rawStore.cancelCalendarMeeting(meeting!.id, s.h.now.value);
        return cancel;
      },
    ],
    [
      'refused',
      'a card whose asker lost the right before the change',
      async () => {
        const s = await start();
        s.h.tg.setStatus(MEMBERS, AMINA, 'member');
        const arranged = await pressed(s, DUE);
        const getIssue = s.h.linear.getIssue.bind(s.h.linear);
        s.h.linear.getIssue = (issueId) => {
          s.h.tg.setStatus(GROUP_ID, AMINA, 'left');
          return getIssue(issueId);
        };
        return arranged;
      },
    ],
  ];

  it.each(rows)('is %s for %s, the second time too', async (state, _, arrange) => {
    const [s, id, how] = await arrange();
    const body = how === 'own' ? { own: id } : { cards: [id] };
    const answer = [200, { cards: [{ id, state }] }];

    expect(await confirm(s, body)).toEqual(answer);
    expect(await confirm(s, body)).toEqual(answer);
  });

  it('is unconfirmed when the run broke off and the card cannot be read back', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    const claim = s.h.rawStore.claimPending.bind(s.h.rawStore);
    s.h.rawStore.claimPending = async (cardId, now) => {
      await claim(cardId, now);
      s.h.failStore('getPending', 9);
      throw new Error('the answer was lost');
    };

    expect(await confirm(s, { cards: [id] })).toEqual([200, { cards: [{ id, state: 'unconfirmed' }] }]);
  });

  it('is running while the press that claimed the card is still at work', async () => {
    const s = await start();
    const { id } = await card(s, DUE);
    const claim = s.h.rawStore.claimPending.bind(s.h.rawStore);
    let taken!: () => void;
    let release!: () => void;
    const claimed = new Promise<void>((resolve) => (taken = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    s.h.rawStore.claimPending = async (cardId, now) => {
      const won = await claim(cardId, now);
      taken();
      await gate;
      return won;
    };
    const press = s.h.press(TG.amina, s.h.tg.cardsIn(AMINA)[0]!, '✅ Do it');
    await claimed;

    expect(await confirm(s, { cards: [id] })).toEqual([200, { cards: [{ id, state: 'running' }] }]);

    release();
    await press;
    await s.h.app.idle();
    expect(await confirm(s, { cards: [id] })).toEqual([200, { cards: [{ id, state: 'done' }] }]);
  });
});

const ASKER = { askerName: 'Amina' };
const WORKSPACE_INVITE = { kind: 'linear_invite' as const, ...ASKER, email: 'newcomer@example.test', userId: null, personLabel: 'Newcomer', workspace: null, teamId: 'team-ops', teamName: 'Operations', projectId: null, projectName: null, role: 'member' };
const ISSUE = { issueId: 'issue-OPS-12', identifier: 'OPS-12', title: 'Book the hall' };
const NEW_ISSUE = { teamId: 'team-ops', teamName: 'Operations', title: 'Buy kites', description: null, assigneeId: null, assigneeName: null, dueDate: null };
const TARGET = { workspace: 'DE', targetId: 'page-de', targetTitle: 'Spring event', targetUrl: 'https://www.notion.so/page-de' };
const DUE_STEP = { action: 'update', ...ISSUE, dueDate: '2026-11-30' };
const AT = { startAt: '2026-11-09T09:00:00.000Z', durationMin: 60 };
const MEETING_REF = { meetingId: 'meeting-1', title: 'Planning', ...AT, revision: 0, addInvitees: [], removeInvitees: [] };

/** A waiting card with this payload as the chat stores it: its row in the chat and its pending action. */
async function stored({ h }: Started, payload: { kind: PendingKind } & Record<string, unknown>, at: { userId?: number; chatId?: number } = {}): Promise<string> {
  const { userId = AMINA, chatId = userId } = at;
  const row = MAIN_ROW + 100 + 2 * (inserted += 1);
  await exchange(h, null, row, 'card', userId, { card: true, ...(userId === AMINA ? {} : { rank: 'officer' as const }) });
  const id = `99999999-9999-4999-8999-${String(inserted).padStart(12, '0')}`;
  const createdAt = h.now.value;
  await h.rawStore.createPending({ id, telegramUserId: userId, chatId, kind: payload.kind, payload, createdAt, expiresAt: new Date(createdAt.getTime() + 60 * MINUTE) });
  await h.rawStore.setCardMessage(id, row + 1);
  return id;
}
let inserted = 0;

describe('which cards Do all may run', () => {
  const kinds: [string, boolean, { kind: PendingKind } & Record<string, unknown>][] = [
    ['set_due_date', true, { kind: 'set_due_date', ...ASKER, ...ISSUE, dueDate: '2026-11-30' }],
    ['set_state', true, { kind: 'set_state', ...ASKER, ...ISSUE, stateId: 'ops-done', stateName: 'Done' }],
    ['assign', true, { kind: 'assign', ...ASKER, ...ISSUE, assigneeId: 'lu-bek', assigneeName: 'Bek' }],
    ['update_issue', true, { kind: 'update_issue', ...ASKER, ...ISSUE, newTitle: 'Book the big hall' }],
    ['create_issue', true, { kind: 'create_issue', ...ASKER, ...NEW_ISSUE }],
    ['update_person', true, { kind: 'update_person', ...ASKER, personId: null, personName: 'Olim', changes: [{ field: 'name', before: null, after: 'Olim' }] }],
    ['notion_create_page', true, { kind: 'notion_create_page', ...ASKER, ...TARGET, title: 'Kites', text: '' }],
    ['notion_append', true, { kind: 'notion_append', ...ASKER, ...TARGET, text: 'Bring kites.' }],
    ['notion_change_text', true, { kind: 'notion_change_text', ...ASKER, ...TARGET, block: { id: 'b-1', type: 'paragraph', text: 'Bring kites.', parent: null, below: false }, old: 'kites', new: 'boats', after: 'Bring boats.' }],
    ['notion_change_text of a whole line', false, { kind: 'notion_change_text', ...ASKER, ...TARGET, block: { id: 'b-1', type: 'paragraph', text: 'Bring kites.', parent: null, below: false }, old: 'Bring kites', new: 'Bring boats', after: 'Bring boats.' }],
    ['notion_remove_text', false, { kind: 'notion_remove_text', ...ASKER, ...TARGET, blocks: [{ id: 'b-1', type: 'paragraph', text: 'Bring kites.', parent: null, below: false }] }],
    ['notion_update_property', true, { kind: 'notion_update_property', ...ASKER, ...TARGET, property: 'Status', propertyType: 'status', value: 'Done', before: 'Doing', after: 'Done' }],
    ['chat_reminder', true, { kind: 'chat_reminder', ...ASKER, text: 'Pack the kites', dueAt: '2026-11-09T09:00:00.000Z', repeat: 'none' }],
    ['save_routine', true, { kind: 'save_routine', ...ASKER, of: 'own', routineId: null, skill: null, title: 'Kite recap', text: 'List the kites', days: [1], minuteOfDay: 540, quiet: false }],
    ['linear_batch without a comment', true, { kind: 'linear_batch', ...ASKER, steps: [DUE_STEP, { action: 'create', ...NEW_ISSUE }] }],
    ['meeting_create without invitees', true, { kind: 'meeting_create', ...ASKER, title: 'Planning', description: null, ...AT, invitees: [] }],
    ['linear_batch with a comment', false, { kind: 'linear_batch', ...ASKER, steps: [DUE_STEP, { action: 'comment', ...ISSUE, body: 'Tea is ordered.' }] }],
    ['meeting_create with an invitee', false, { kind: 'meeting_create', ...ASKER, title: 'Planning', description: null, ...AT, invitees: ['anna@example.com'] }],
    ['add_comment', false, { kind: 'add_comment', ...ASKER, ...ISSUE, body: 'The kites are packed.' }],
    ['linear_invite', false, { kind: 'linear_invite', ...ASKER, email: 'newcomer@example.test', userId: null, personLabel: 'Newcomer', workspace: null, teamId: 'team-ops', teamName: 'Operations', projectId: null, projectName: null, role: 'member' }],
    ['linear_remove', false, { kind: 'linear_remove', ...ASKER, email: 'newcomer@example.test', personName: 'Newcomer', personLabel: 'Newcomer', places: [{ do: 'remove', workspace: 'DE_OPS', person: 'Newcomer', accountId: 'DE_OPS:lu-1', membershipId: 'DE_OPS:m-1', teamId: 'DE_OPS:team-ops', teamName: 'Operations', tasks: { count: 0, titles: [] } }] }],
    ['linear_suspend', false, { kind: 'linear_suspend', ...ASKER, email: 'newcomer@example.test', personName: 'Newcomer', personLabel: 'Newcomer', places: [{ do: 'suspend', workspace: 'DE_OPS', person: 'Newcomer', accountId: 'DE_OPS:lu-1', tasks: { count: 0, titles: [] } }] }],
    ['linear_reactivate', false, { kind: 'linear_reactivate', ...ASKER, email: 'newcomer@example.test', personName: 'Newcomer', personLabel: 'Newcomer', places: [{ do: 'reactivate', workspace: 'DE_OPS', person: 'Newcomer', accountId: 'DE_OPS:lu-1', teamNames: [] }] }],
    ['linear_cancel_invite', false, { kind: 'linear_cancel_invite', ...ASKER, email: 'newcomer@example.test', personName: 'Newcomer', personLabel: 'Newcomer', places: [{ do: 'cancel_invite', workspace: 'DE_OPS', inviteId: 'DE_OPS:invite-1' }] }],
    ['save_fact', false, { kind: 'save_fact', ...ASKER, text: 'The regatta starts at noon.', sourceChatId: AMINA, sourceChatTitle: null, sourceConversationId: null, sourceMessageId: MAIN_ROW, sourceRevision: 0, sourceDate: '2026-11-08T11:00:00.000Z' }],
    ['forget_message', false, { kind: 'forget_message', ...ASKER, chatId: AMINA, conversationId: null, messageId: MAIN_ROW, chatTitle: null, senderName: 'Amina', sentAt: '2026-11-08T11:00:00.000Z' }],
    ['create_poll', false, { kind: 'create_poll', ...ASKER, question: 'Kites or boats?', options: ['Kites', 'Boats'], anonymous: false, multiple: false }],
    ['close_poll', false, { kind: 'close_poll', ...ASKER, pollId: 'poll-1', question: 'Kites or boats?' }],
    ['pin_message', false, { kind: 'pin_message', ...ASKER, messageId: 5, pollQuestion: null }],
    ['unpin_message', false, { kind: 'unpin_message', ...ASKER, messageId: 5, pollQuestion: null }],
    ['send_idea', false, { kind: 'send_idea', title: 'A regatta', summary: 'Boats on the river.', tier: 'exec' }],
    ['meeting_update', false, { kind: 'meeting_update', ...ASKER, ...MEETING_REF, newTitle: 'Plans' }],
    ['meeting_cancel', false, { kind: 'meeting_cancel', ...ASKER, meetingId: 'meeting-1', title: 'Planning', ...AT, revision: 0, invitees: [] }],
  ];

  it.each(kinds)('%s: %s', async (_, doAll, payload) => {
    const s = await start();
    const id = await stored(s, payload);

    expect((await shown(s)).cards?.map((listed) => [listed.id, listed.kind, listed.doAll])).toEqual([[id, payload.kind, doAll]]);
    if (doAll) return;
    expect(await confirm(s, { cards: [id] })).toEqual([200, { cards: [{ id, state: 'refused' }] }]);
    expect((await s.h.rawStore.getPending(id))?.state).toBe('pending');
  });

  it('none of a group chat', async () => {
    const s = await start();
    const id = await stored(s, { kind: 'set_due_date', ...ASKER, ...ISSUE, dueDate: '2026-11-30' }, { chatId: GROUP_ID });

    expect(await confirm(s, { cards: [id] })).toEqual([200, { cards: [{ id, state: 'refused' }] }]);
    expect(await confirm(s, { skip: [id] })).toEqual([200, { cards: [{ id, state: 'refused' }] }]);
    expect((await s.h.rawStore.getPending(id))?.state).toBe('pending');
    expect(updates(s)).toEqual([]);
  });

  it('a list of 10 changes for an officer and not one of 11', async () => {
    const s = await start();
    s.h.tg.setStatus(GROUP_ID, MEMBER, 'member');
    await s.h.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: MEMBER, linearId: 'lu-bek', source: 'card', now: s.h.now.value });
    const list = (count: number) => ({ kind: 'linear_batch' as const, askerName: 'Olim', steps: Array.from({ length: count }, (_, index) => ({ action: 'create', ...NEW_ISSUE, title: `Kite ${index + 1}` })) });
    const ten = await stored(s, list(10), { userId: MEMBER });
    const eleven = await stored(s, list(11), { userId: MEMBER });

    expect((await shown(s, {}, MEMBER)).cards?.map((listed) => listed.id)).toEqual([ten]);
    expect(await confirm(s, { cards: [eleven, ten] }, MEMBER)).toEqual([200, { cards: [{ id: eleven, state: 'refused' }, { id: ten, state: 'done' }] }]);
    expect(s.h.linear.mutations.filter(({ method }) => method === 'createIssue')).toHaveLength(10);
  });
});
