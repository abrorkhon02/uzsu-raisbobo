import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../../src/accessRegister';
import { text } from '../../helpers/fakeModel';
import {
  createHarness,
  groupText,
  GROUP,
  LINEAR_IDS,
  makeIssue,
  press,
  qid,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
} from '../../helpers/reminderHarness';
import { callback, privateText } from '../../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const TODAY = '2026-10-28';
const MINUTE = 60 * 1000;

/**
 * Amina and Bek are execs. Dilnoza is in people.json and a member of the
 * members group, but not an exec. The stranger is in nothing.
 */
const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP.chatId, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
};

async function registered(): Promise<Harness> {
  const h = await createHarness({ register: REGISTER });
  h.tg.setStatus(DE_MEMBERS, TG.dilnoza.id, 'member');
  h.tg.reset();
  return h;
}

/** The same people without config/access.json. */
async function unregistered(): Promise<Harness> {
  const h = await createHarness();
  h.tg.reset();
  return h;
}

/** Every membership lookup now fails, as a Telegram outage would, and the cached answers have run out. */
function failLookups(h: Harness): void {
  h.now.value = new Date(h.now.value.getTime() + MINUTE + 1);
  h.tg.onCall = (method) => {
    if (method === 'getChatMember') throw new Error('network down');
  };
}

function assign(h: Harness, spec: Parameters<typeof makeIssue>[0], to: string): void {
  h.linear.setIssue(makeIssue({ assigneeId: to, ...spec }));
}

/** What the bot sent to a chat, everything but the lookups. */
const sentTo = (h: Harness, chatId: number) => h.tg.calls.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === chatId);
const nothingSent = (h: Harness) => h.tg.calls.filter((c) => c.method !== 'getChatMember');

const PRIVATE_COMMANDS = ['/tasks', '/pause', '/resume', '/help'];

describe('private commands with the register (invariant 1)', () => {
  it('answer an exec as before, from the reminder features and not the model', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall' }, LINEAR_IDS.amina);

    await h.send(privateText(TG.amina, '/tasks'));

    expect(h.tg.textsTo(TG.amina.id)[0]).toContain('Book the hall');
    expect(h.model.requests).toEqual([]);
  });

  it.each(PRIVATE_COMMANDS)('%s from a member reaches member Q&A and touches neither Linear nor the reminder store', async (command) => {
    const h = await registered();
    h.model.script(text('A member answer.'));

    await h.send(privateText(TG.dilnoza, command));

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.dilnoza.id)).toEqual(['A member answer.']);
    expect(h.linear.calls).toEqual([]);
    expect(await h.store.listPeople()).toEqual([]);
  });

  it.each(PRIVATE_COMMANDS)('%s from a stranger gets silence, not even the polite line', async (command) => {
    const h = await registered();

    await h.send(privateText(TG.stranger, command));

    expect(nothingSent(h)).toEqual([]);
    expect(h.model.requests).toEqual([]);
    expect(h.linear.calls).toEqual([]);
  });

  it.each(PRIVATE_COMMANDS)('%s from an exec whose membership lookup fails is denied: no Linear, no reply, no model', async (command) => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall' }, LINEAR_IDS.amina);
    failLookups(h);

    await h.send(privateText(TG.amina, command));

    expect(h.linear.calls).toEqual([]);
    expect(nothingSent(h)).toEqual([]);
    expect(h.model.requests).toEqual([]);
    expect(await h.store.listPeople()).toEqual([]);
  });
});

describe('group commands with the register (invariant 1)', () => {
  const GROUP_COMMANDS = ['/pause', '/resume', '/tasks', '/board', '/help'];

  it('work for an exec, who is answered in the topic', async () => {
    const h = await registered();

    await h.send(groupText(TG.amina, GROUP.chatId, '/pause', GROUP.opsTopic));

    expect((await h.store.findPersonByEmail('amina.karimova@example.org'))?.pausedUntil).not.toBeNull();
    expect(sentTo(h, GROUP.chatId).length).toBeGreaterThan(0);
  });

  it.each(GROUP_COMMANDS)('%s from a person of people.json who is not an exec is ignored: command removed, no answer, no Linear, no change', async (command) => {
    const h = await registered();

    const update = groupText(TG.dilnoza, GROUP.chatId, command, GROUP.financeTopic);
    await h.send(update);

    expect(h.tg.calls.map((c) => c.method)).toEqual(['deleteMessage']);
    expect(h.tg.callsOf('deleteMessage').map((c) => c.payload.message_id)).toEqual([update.message!.message_id]);
    expect(h.linear.calls).toEqual([]);
    expect(await h.store.listPeople()).toEqual([]);
  });

  it.each(GROUP_COMMANDS)('%s from an exec whose membership lookup fails is ignored the same way', async (command) => {
    const h = await registered();
    failLookups(h);

    await h.send(groupText(TG.amina, GROUP.chatId, command, GROUP.opsTopic));

    expect(h.tg.calls.map((c) => c.method)).toEqual(['deleteMessage']);
    expect(h.linear.calls).toEqual([]);
    expect(await h.store.listPeople()).toEqual([]);
  });
});

describe('reminder buttons with the register (invariant 1)', () => {
  /** Dilnoza's reminder as the group shows it, after a run that cannot yet be told apart from the fallback. */
  async function remindedDilnoza(h: Harness) {
    assign(h, { id: 'f1', identifier: 'FIN-1', title: 'Print the flags', dueDate: TODAY }, LINEAR_IDS.dilnoza);
    await h.app.reminders.run();
    const message = h.tg.latestIn(GROUP.chatId, GROUP.financeTopic);
    h.tg.reset();
    return message;
  }

  async function remindedAmina(h: Harness) {
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY }, LINEAR_IDS.amina);
    await h.app.reminders.run();
    const message = h.tg.latestIn(GROUP.chatId, GROUP.opsTopic);
    h.tg.reset();
    return message;
  }

  it('Done from the assignee who is an exec still moves the task', async () => {
    const h = await registered();
    const message = await remindedAmina(h);

    await press(h, TG.amina, message, `d:${qid('a1')}`);

    expect(h.linear.writes.map((w) => w.kind)).toEqual(['state', 'comment']);
  });

  it.each(['d', 'g', 'z', 'm'])('%s from the assignee who is in people.json but not an exec gets an empty answer and no Linear read', async (code) => {
    const h = await registered();
    const message = await remindedDilnoza(h);
    const readsBefore = h.linear.calls.length;

    await press(h, TG.dilnoza, message, `${code}:${qid('f1')}`);

    expect(h.tg.answers).toEqual([{ text: undefined, alert: false }]);
    expect(h.linear.calls).toHaveLength(readsBefore);
    expect(h.linear.writes).toEqual([]);
    expect(h.tg.callsOf('editMessageText')).toEqual([]);
  });

  it.each(['d', 'g', 'z', 'm'])('%s from an exec whose membership lookup fails gets an empty answer and no Linear read', async (code) => {
    const h = await registered();
    const message = await remindedAmina(h);
    const readsBefore = h.linear.calls.length;
    failLookups(h);

    await press(h, TG.amina, message, `${code}:${qid('a1')}`);

    expect(h.tg.answers).toEqual([{ text: undefined, alert: false }]);
    expect(h.linear.calls).toHaveLength(readsBefore);
    expect(h.linear.writes).toEqual([]);
  });

  it('Done pressed in a chat that is not an exec chat gets an empty answer, not the stale toast, and no Linear read', async () => {
    const h = await registered();
    h.tg.setStatus(DE_MEMBERS, TG.amina.id, 'member');
    await remindedAmina(h);
    const readsBefore = h.linear.calls.length;

    await h.send(callback(TG.amina, DE_MEMBERS, `d:${qid('a1')}`, 4242));

    expect(h.tg.answers).toEqual([{ text: undefined, alert: false }]);
    expect(h.linear.calls).toHaveLength(readsBefore);
    expect(h.linear.writes).toEqual([]);
  });
});

describe('private pings with the register (invariant 1)', () => {
  it('go to an exec, and to nobody else: a non-exec is withheld and counted in noPing, the group post stays', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY }, LINEAR_IDS.amina);
    assign(h, { id: 'f1', identifier: 'FIN-1', title: 'Print the flags', dueDate: TODAY }, LINEAR_IDS.dilnoza);
    h.tg.reset();

    const summary = await h.app.reminders.run();

    expect(summary).toMatchObject({ sent: 2, pinged: 1, noPing: 1, failures: 0 });
    expect(sentTo(h, TG.amina.id)).toHaveLength(1);
    expect(sentTo(h, TG.dilnoza.id)).toEqual([]);
    expect(h.tg.textsIn(GROUP.chatId, GROUP.financeTopic)).toHaveLength(1);
  });

  it('are withheld from an exec whose membership lookup fails, and the group post stays', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY }, LINEAR_IDS.amina);
    failLookups(h);
    h.tg.reset();

    const summary = await h.app.reminders.run();

    expect(summary).toMatchObject({ sent: 1, pinged: 0, noPing: 1, failures: 0 });
    expect(sentTo(h, TG.amina.id)).toEqual([]);
    expect(h.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toHaveLength(1);
  });

  it('after a new-task notice follow the same rule: exec pinged, non-exec and failed lookup withheld', async () => {
    const h = await registered();
    assign(h, { id: 'old-a', identifier: 'OPS-1', title: 'Existing' }, LINEAR_IDS.amina);
    assign(h, { id: 'old-f', identifier: 'FIN-1', title: 'Existing' }, LINEAR_IDS.dilnoza);
    await h.app.poll();
    assign(h, { id: 'new-a', identifier: 'OPS-9', title: 'For Amina' }, LINEAR_IDS.amina);
    assign(h, { id: 'new-f', identifier: 'FIN-9', title: 'For Dilnoza' }, LINEAR_IDS.dilnoza);
    h.tg.reset();

    const summary = await h.app.newTasks.run();

    expect(summary).toMatchObject({ announced: 2, pinged: 1, noPing: 1, failures: 0 });
    expect(sentTo(h, TG.amina.id)).toHaveLength(1);
    expect(sentTo(h, TG.dilnoza.id)).toEqual([]);

    assign(h, { id: 'new-b', identifier: 'OPS-10', title: 'For Amina, lookup down' }, LINEAR_IDS.amina);
    failLookups(h);
    h.tg.reset();

    const failed = await h.app.newTasks.run();

    expect(failed).toMatchObject({ announced: 1, pinged: 0, noPing: 1, failures: 0 });
    expect(sentTo(h, TG.amina.id)).toEqual([]);
  });
});

describe('without the register (fallback, as before config/access.json)', () => {
  it('a person of people.json who is no exec of any register still uses /tasks in private, and is answered by the reminder features', async () => {
    const h = await unregistered();
    assign(h, { id: 'f1', identifier: 'FIN-1', title: 'Print the flags', dueDate: TODAY }, LINEAR_IDS.dilnoza);

    await h.send(privateText(TG.dilnoza, '/tasks'));

    expect(h.tg.textsTo(TG.dilnoza.id)[0]).toContain('Print the flags');
    expect(h.model.requests).toEqual([]);
    expect(h.linear.calls.length).toBeGreaterThan(0);
  });

  it('a stranger still gets the polite line for /tasks', async () => {
    const h = await unregistered();

    await h.send(privateText(TG.stranger, '/tasks'));

    expect(h.tg.textsTo(TG.stranger.id)).toEqual(['This bot is for UzSU Germany executives only.']);
    expect(h.linear.calls).toEqual([]);
  });

  it('a person of people.json still presses Done on her own reminder and gets the task moved, with the private ping sent', async () => {
    const h = await unregistered();
    assign(h, { id: 'f1', identifier: 'FIN-1', title: 'Print the flags', dueDate: TODAY }, LINEAR_IDS.dilnoza);

    const summary = await h.app.reminders.run();
    const message = h.tg.latestIn(GROUP.chatId, GROUP.financeTopic);
    await press(h, TG.dilnoza, message, `d:${qid('f1')}`);

    expect(summary).toMatchObject({ sent: 1, pinged: 1, noPing: 0 });
    expect(sentTo(h, TG.dilnoza.id)).toHaveLength(1);
    expect(h.linear.writes.map((w) => w.kind)).toEqual(['state', 'comment']);
  });

  it('a person of people.json who is no group member still uses the group commands', async () => {
    const h = await unregistered();

    await h.send(groupText(TG.dilnoza, GROUP.chatId, '/pause', GROUP.financeTopic));

    expect((await h.store.findPersonByEmail('dilnoza@example.org'))?.pausedUntil).not.toBeNull();
  });
});
