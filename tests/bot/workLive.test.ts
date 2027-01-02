import { describe, expect, it } from 'vitest';
import type { Started } from '../helpers/chatWeb';
import { text, tool, tools, type Call, type Step } from '../helpers/fakeModel';
import { privateText } from '../helpers/telegram';
import { testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { AMINA, answered, ask, BEK, BOAT, call, outcome, REFUSED, remove, seed, start, TRIP } from '../helpers/webConversations';

// What the Mini App learns of an answer still being made, over the HTTP routes the page calls.

interface Shown {
  answering?: true;
  mark?: string;
  work?: { verb: string; startedAt: string; tool?: true; steps?: { id: string; text: string; state: string; note?: string }[] };
}

const changes = async (s: Started, body: object = {}, userId = AMINA): Promise<Shown> => {
  const [status, shown] = outcome(await call(s, 'changes', body, userId));
  expect(status).toBe(200);
  return shown as Shown;
};
const states = ({ work }: Shown): unknown => work?.steps?.map(({ state }) => state);

/** A point a turn waits at until the test lets it go on. */
function held() {
  let release!: () => void;
  let arrive!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  return { arrived, release, wait: () => (arrive(), gate) };
}

/** A model call that waits, then answers. */
function heldStep(step: Exclude<Step, Error | ((...args: never[]) => unknown)>) {
  const at = held();
  return { ...at, step: () => at.wait().then(() => step) };
}

const LOOK: Call[] = [
  { name: 'list_teams', input: {} },
  { name: 'get_issue', input: { identifier: 'OPS-12' } },
  { name: 'list_people', input: {} },
];

describe('the work of a running answer', () => {
  it('is shown to its asker in that conversation and to nobody else', async () => {
    const s = await start();
    await seed(s.h);
    const last = heldStep(text('All is well.'));
    s.h.model.script(tools(...LOOK), last.step);
    const sent = ask(s, 'how is the secret regatta going?', { conversation: TRIP });
    await last.arrived;

    expect((await changes(s, { conversation: TRIP })).work).toEqual({
      verb: 'Raisonating...',
      startedAt: '2026-11-08T12:00:00.000Z',
      steps: [
        { id: '1', text: 'Look up Linear teams', state: 'done' },
        { id: '2', text: 'Read a Linear task', state: 'done' },
        { id: '3', text: 'Look up people in Linear', state: 'done' },
      ],
    });
    expect(JSON.parse((await call(s, 'history', { conversation: TRIP })).body)).toMatchObject({ answering: true, work: { steps: [{ id: '1' }, { id: '2' }, { id: '3' }] } });
    expect(await changes(s, { conversation: BOAT })).toEqual({ mark: expect.any(String) as string });
    expect(await changes(s)).toEqual({ mark: expect.any(String) as string });
    expect(await changes(s, {}, BEK)).toEqual({ mark: expect.any(String) as string });
    expect(outcome(await call(s, 'changes', { conversation: TRIP }, BEK))).toEqual(REFUSED);

    last.release();
    answered(await sent);
  });

  it('is not shown to another person in the main chat, which has the same name for everybody', async () => {
    const s = await start();
    const last = heldStep(text('All is well.'));
    s.h.model.script(last.step);
    const sent = ask(s, 'how is the secret regatta going?');
    await last.arrived;

    expect(await changes(s)).toMatchObject({ answering: true, work: { verb: 'Raisonating...' } });
    expect(await changes(s, {}, BEK)).toEqual({ mark: expect.any(String) as string });

    last.release();
    answered(await sent);
  });

  it('ends with the answer', async () => {
    const s = await start();
    const last = heldStep(text('All is well.'));
    s.h.model.script(tools(...LOOK), last.step);
    const sent = ask(s, 'how is it going?');
    await last.arrived;
    expect(states(await changes(s))).toEqual(['done', 'done', 'done']);

    last.release();
    answered(await sent);

    expect(await changes(s)).toEqual({ mark: expect.any(String) as string });
  });

  it('ends when the answer fails', async () => {
    const s = await start();
    const last = held();
    s.h.model.script(tools(...LOOK), () => last.wait().then(() => Promise.reject(new Error('the model broke'))));
    const sent = ask(s, 'how is it going?');
    await last.arrived;
    expect(states(await changes(s))).toEqual(['done', 'done', 'done']);

    last.release();
    await sent;

    expect(await changes(s)).toEqual({ mark: expect.any(String) as string });
  });

  it('is shown for as long as the answer takes, past two minutes', async () => {
    const s = await start();
    const last = heldStep(text('All is well.'));
    s.h.model.script(last.step);
    const sent = ask(s, 'how is it going?');
    await last.arrived;
    const begun = s.h.now.value.getTime();

    s.h.now.value = new Date(begun + 9 * 60_000);
    expect((await changes(s)).work).toMatchObject({ startedAt: '2026-11-08T12:00:00.000Z' });

    last.release();
    await sent;
    expect((await changes(s)).work).toBeUndefined();
  });

  it('lists steps from the third on, with the verb alone under it', async () => {
    const s = await start();
    const second = heldStep(tool('list_people'));
    const third = heldStep(text('All is well.'));
    s.h.model.script(tools(LOOK[0]!, LOOK[1]!), second.step, third.step);
    const sent = ask(s, 'how is it going?');

    await second.arrived;
    expect((await changes(s)).work).toEqual({ verb: 'Raisonating...', startedAt: '2026-11-08T12:00:00.000Z' });
    second.release();
    await third.arrived;
    expect(states(await changes(s))).toEqual(['done', 'done', 'done']);

    third.release();
    await sent;
  });

  it('shows a step as waiting, running, done, failed and waiting for the person as its tool goes', async () => {
    const s = await start();
    const reading = held();
    const getIssue = s.h.linear.getIssue.bind(s.h.linear);
    s.h.linear.getIssue = (id) => (id === 'OPS-999' ? reading.wait().then(() => getIssue(id)) : getIssue(id));
    const last = heldStep(text('Shall I go on?'));
    s.h.model.script(tools(LOOK[0]!, { name: 'get_issue', input: { identifier: 'OPS-999' } }, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } }), last.step);
    const sent = ask(s, 'move it');

    await reading.arrived;
    expect(states(await changes(s))).toEqual(['done', 'running', 'waiting']);
    reading.release();
    await last.arrived;
    expect((await changes(s)).work?.steps).toEqual([
      { id: '1', text: 'Look up Linear teams', state: 'done' },
      { id: '2', text: 'Read a Linear task', state: 'failed', note: 'This did not work. The answer goes on without it.' },
      { id: '3', text: 'Prepare a new due date', state: 'waiting_for_you' },
    ]);

    last.release();
    await sent;
  });

  it('says that a tool runs, also with no steps listed, and no longer once it has ended', async () => {
    const s = await start();
    const reading = held();
    const getIssue = s.h.linear.getIssue.bind(s.h.linear);
    s.h.linear.getIssue = (id) => reading.wait().then(() => getIssue(id));
    const last = heldStep(text('All is well.'));
    s.h.model.script(tool('get_issue', { identifier: 'OPS-12' }), last.step);
    const sent = ask(s, 'how is it going?');

    await reading.arrived;
    expect((await changes(s)).work?.tool).toBe(true);
    reading.release();
    await last.arrived;
    expect((await changes(s)).work?.tool).toBeUndefined();

    last.release();
    await sent;
  });

  const ISSUE = (identifier: string): Call => ({ name: 'get_issue', input: { identifier } });

  it('drops a failed step once a later call of its tool works, and keeps the numbers of the others', async () => {
    const s = await start();
    const last = heldStep(text('All is well.'));
    s.h.model.script(tools(LOOK[0]!, ISSUE('OPS-999')), tools(ISSUE('OPS-12'), LOOK[2]!), tools(LOOK[0]!), last.step);
    const sent = ask(s, 'how is it going?');
    await last.arrived;

    expect((await changes(s)).work?.steps).toEqual([
      { id: '1', text: 'Look up Linear teams', state: 'done' },
      { id: '3', text: 'Read a Linear task', state: 'done' },
      { id: '4', text: 'Look up people in Linear', state: 'done' },
      { id: '5', text: 'Look up Linear teams', state: 'done' },
    ]);
    last.release();
    await sent;
  });

  it('drops one failed step for each later call of its tool that works', async () => {
    const s = await start();
    const last = heldStep(text('One of them is there.'));
    s.h.model.script(tools(LOOK[0]!, ISSUE('OPS-998'), ISSUE('OPS-999')), tools(ISSUE('OPS-12')), last.step);
    const sent = ask(s, 'how is it going?');
    await last.arrived;

    expect(states(await changes(s))).toEqual(['done', 'failed', 'done']);
    last.release();
    await sent;
  });

  it('keeps a failed step when another call of the same round works', async () => {
    const s = await start();
    const last = heldStep(text('One of them is there.'));
    s.h.model.script(tools(LOOK[0]!, ISSUE('OPS-999'), ISSUE('OPS-12')), last.step);
    const sent = ask(s, 'how is it going?');
    await last.arrived;

    expect(states(await changes(s))).toEqual(['done', 'failed', 'done']);
    last.release();
    await sent;
  });

  it('drops a failed step once a later call of its tool posts a card', async () => {
    const s = await start();
    const last = heldStep(text('Shall I go on?'));
    const due = (identifier: string): Call => ({ name: 'set_due_date', input: { identifier, due_date: '2026-11-30' } });
    s.h.model.script(tools(LOOK[0]!, LOOK[2]!, due('OPS-999')), tools(due('OPS-12')), last.step);
    const sent = ask(s, 'move it');
    await last.arrived;

    expect(states(await changes(s))).toEqual(['done', 'done', 'waiting_for_you']);
    last.release();
    await sent;
  });

  it('keeps a failed step whose tool fails again', async () => {
    const s = await start();
    const last = heldStep(text('No such task.'));
    s.h.model.script(tools(LOOK[0]!, ISSUE('OPS-999')), tools(ISSUE('OPS-998')), last.step);
    const sent = ask(s, 'how is it going?');
    await last.arrived;

    expect(states(await changes(s))).toEqual(['done', 'failed', 'failed']);
    last.release();
    await sent;
  });

  it('shows no list when fewer than three steps remain', async () => {
    const s = await start();
    const last = heldStep(text('All is well.'));
    s.h.model.script(tools(LOOK[0]!, ISSUE('OPS-999')), tools(ISSUE('OPS-12')), last.step);
    const sent = ask(s, 'how is it going?');
    await last.arrived;

    expect((await changes(s)).work).toEqual({ verb: 'Raisonating...', startedAt: '2026-11-08T12:00:00.000Z' });
    last.release();
    await sent;
  });

  it('has no step for loading a group of tools', async () => {
    const s = await start();
    const last = heldStep(text('All is well.'));
    s.h.model.script(tool('load_tools', { group: 'meetings' }), tools(LOOK[0]!, { name: 'load_tools', input: { group: 'linear_changes' } }, LOOK[1]!), tools(LOOK[2]!), last.step);
    const sent = ask(s, 'how is it going?');
    await last.arrived;

    expect((await changes(s)).work?.steps?.map((step) => [step.id, step.text])).toEqual([
      ['1', 'Look up Linear teams'],
      ['2', 'Read a Linear task'],
      ['3', 'Look up people in Linear'],
    ]);

    last.release();
    await sent;
  });

  it('never names a tool nobody knows', async () => {
    const s = await start();
    const last = heldStep(text('All is well.'));
    s.h.model.script(tools(LOOK[0]!, LOOK[1]!, { name: 'read_diary_of_bek', input: {} }), last.step);
    const sent = ask(s, 'how is it going?');
    await last.arrived;

    expect((await changes(s)).work?.steps?.[2]).toEqual({ id: '3', text: 'Look something up', state: 'failed', note: 'This did not work. The answer goes on without it.' });

    last.release();
    await sent;
  });

  it('shows a question asked in the Telegram private chat in the main chat of the app', async () => {
    const s = await start();
    const last = heldStep(text('All is well.'));
    s.h.model.script(tools(...LOOK), last.step);
    const sent = s.h.send(privateText(TG.amina, 'how is it going?'));
    await last.arrived;

    expect(states(await changes(s))).toEqual(['done', 'done', 'done']);

    last.release();
    await sent;
    expect((await changes(s)).work).toBeUndefined();
  });

  it('is never logged', async () => {
    const s = await start();
    const last = heldStep(text('All is well.'));
    s.h.model.script(tools(...LOOK), last.step);
    const sent = ask(s, 'how is the secret regatta going?');
    await last.arrived;
    await changes(s);
    await call(s, 'history', {});
    last.release();
    await sent;

    const logged = JSON.stringify(s.h.logs);
    expect(logged).toContain('chat_request');
    for (const words of ['regatta', 'Raisonating', 'Read a Linear task', 'startedAt']) expect(logged).not.toContain(words);
  });
});

/** Every message row and answer record the store holds, as one text. */
async function storedRows(h: Harness): Promise<string> {
  const store = h.rawStore as MemoryStore;
  const rows = usingPrisma() ? await testPrisma().chatMessage.findMany() : [...store.chatMessages.values(), ...store.chatAnswers.values()];
  return JSON.stringify(rows, (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value));
}

describe('the steps the answer to a send brings', () => {
  const stepsOf = (body: string): unknown => (JSON.parse(body) as { steps?: unknown }).steps;

  it('are left out under three', async () => {
    const s = await start();
    s.h.model.script(tools(LOOK[0]!, LOOK[1]!), text('All is well.'));

    const res = await ask(s, 'how is it going?');

    expect(answered(res).answer?.markdown).toBe('All is well.');
    expect(Object.keys(JSON.parse(res.body) as object).sort()).toEqual(['answer', 'question']);
  });

  it('carry the state each of three or more ended in', async () => {
    const s = await start();
    s.h.model.script(tools(LOOK[0]!, { name: 'get_issue', input: { identifier: 'OPS-999' } }, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } }), text('Shall I go on?'));

    const res = await ask(s, 'move it');

    expect(res.status).toBe(200);
    expect(stepsOf(res.body)).toEqual([
      { id: '1', text: 'Look up Linear teams', state: 'done' },
      { id: '2', text: 'Read a Linear task', state: 'failed', note: 'This did not work. The answer goes on without it.' },
      { id: '3', text: 'Prepare a new due date', state: 'waiting_for_you' },
    ]);
  });

  it('come again with a retry of the same send, which runs nothing twice', async () => {
    const s = await start();
    s.h.model.script(tools(...LOOK), text('All is well.'));
    const first = await ask(s, 'how is it going?');

    const retry = await ask(s, 'how is it going?');

    const listed = [
      { id: '1', text: 'Look up Linear teams', state: 'done' },
      { id: '2', text: 'Read a Linear task', state: 'done' },
      { id: '3', text: 'Look up people in Linear', state: 'done' },
    ];
    expect([stepsOf(first.body), stepsOf(retry.body)]).toEqual([listed, listed]);
    expect(s.h.model.requests).toHaveLength(2);
  });

  it('are not part of a refusal', async () => {
    const s = await start();
    await seed(s.h);
    const last = heldStep(text('All is well.'));
    s.h.model.script(tools(...LOOK), last.step);
    const sent = ask(s, 'how is it going?', { conversation: TRIP });
    await last.arrived;
    await remove(s.h, TRIP);

    last.release();

    expect(outcome(await sent)).toEqual(REFUSED);
  });

  it('are kept in no row and no log line', async () => {
    const s = await start();
    s.h.model.script(tools(...LOOK), text('All is well.'));

    const res = await ask(s, 'how is it going?');

    expect(stepsOf(res.body)).toHaveLength(3);
    const kept = [await storedRows(s.h), JSON.stringify(s.h.logs), (await call(s, 'history', {})).body];
    expect(kept[0]).toContain('All is well.');
    expect(kept[1]).toContain('chat_request');
    for (const where of kept) for (const words of ['Read a Linear task', '"steps"']) expect(where).not.toContain(words);
  });
});

describe('the first answer of a new chat', () => {
  it('shows its work by the client id of its send while it runs, to its sender only', async () => {
    const s = await start();
    const last = heldStep(text('All is well.'));
    s.h.model.script(tools(...LOOK), last.step);
    const sent = ask(s, 'plan the regatta', { new: 'chat', clientId: 'client-0007' });
    await last.arrived;

    expect(await changes(s, { clientId: 'client-0007' })).toMatchObject({ answering: true, work: { steps: [{ state: 'done' }, { state: 'done' }, { state: 'done' }] }, mark: expect.any(String) as string });
    expect(await changes(s, { clientId: 'client-0007' }, BEK)).toEqual({});
    expect(await changes(s, { clientId: 'client-0008' })).toEqual({});

    last.release();
    answered(await sent);
    expect(await changes(s, { clientId: 'client-0007' })).toEqual({});
  });

  it('is asked about by a well-formed client id alone', async () => {
    const s = await start();
    for (const body of [{ clientId: 'short' }, { clientId: 7 }, { clientId: 'client-0007', conversation: TRIP }]) expect((await call(s, 'changes', body)).status).toBe(400);
  });

  it('is refused to a person without access', async () => {
    const s = await start();
    expect(outcome(await call(s, 'changes', { clientId: 'client-0007' }, TG.dilnoza.id))).toEqual(REFUSED);
  });
});
