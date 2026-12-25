import { afterAll, describe, expect, it } from 'vitest';
import type { AccessStatus } from '../../../src/access';
import type { AccessRegister } from '../../../src/accessRegister';
import { LinearError } from '../../../src/linear/types';
import { text } from '../../helpers/fakeModel';
import {
  createHarness,
  groupText,
  GROUP,
  jobStatus,
  LINEAR_IDS,
  makeIssue,
  PEOPLE_CONFIG,
  press,
  qid,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
} from '../../helpers/reminderHarness';
import { callback, privateText, type ShownMessage } from '../../helpers/telegram';
import { parsePeople } from '../../../src/people';
import { RETRY_DELAY_MS, runKey } from '../../../src/reminders/reminders';
import { loadRoster } from '../../../src/reminders/roster';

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
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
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

  it.each(['/tasks', '/help'])('%s from a member reaches member Q&A and touches neither Linear nor the reminder store', async (command) => {
    const h = await registered();
    h.model.script(text('A member answer.'));

    await h.send(privateText(TG.dilnoza, command));

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.dilnoza.id)).toEqual(['A member answer.']);
    expect(h.linear.calls).toEqual([]);
    expect(await h.store.listPeople()).toEqual([]);
  });

  it.each(['/pause', '/resume'])('%s from a member who is not in the register reaches member Q&A', async (command) => {
    const h = await registered();
    h.tg.setStatus(DE_MEMBERS, TG.stranger.id, 'member');
    h.model.script(text('A member answer.'));

    await h.send(privateText(TG.stranger, command));

    expect(h.tg.textsTo(TG.stranger.id)).toEqual(['A member answer.']);
    expect(h.linear.calls).toEqual([]);
    expect(await h.store.listPeople()).toEqual([]);
  });

  it.each(PRIVATE_COMMANDS)('%s from a stranger gets the greeting, not the polite line', async (command) => {
    const h = await registered();

    await h.send(privateText(TG.stranger, command));

    expect(h.tg.calls.filter((call) => call.method !== 'getChatMember').map((call) => call.method)).toEqual(['sendMessage']);
    expect(h.tg.textsTo(TG.stranger.id).map((sent) => sent.split('\n')[0])).toEqual(["Hey! I don't think we know each other yet."]);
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

  it.each(['/tasks', '/board', '/help'])('%s from a person of people.json who is not an exec is ignored: command removed, no answer, no Linear, no change', async (command) => {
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
  /**
   * A reminder of Dilnoza's still shown in the group from before the
   * register: with the register on, the runs no longer post one for her.
   */
  function remindedDilnoza(h: Harness): ShownMessage {
    assign(h, { id: 'f1', identifier: 'FIN-1', title: 'Print the flags', dueDate: TODAY }, LINEAR_IDS.dilnoza);
    return { chatId: GROUP.chatId, messageId: 4343, threadId: GROUP.financeTopic, text: 'Print the flags', html: 'Print the flags', buttons: [] };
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

  it.each(['d', 'g', 'z', 'm'])('%s from the assignee whose access ended gets an empty answer and no Linear read', async (code) => {
    const h = await registered();
    const message = remindedDilnoza(h);
    h.tg.setStatus(DE_MEMBERS, TG.dilnoza.id, 'left');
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

  it('Done pressed in a chat that is not an exec chat is out of date: no Linear read', async () => {
    const h = await registered();
    h.tg.setStatus(DE_MEMBERS, TG.amina.id, 'member');
    await remindedAmina(h);
    const readsBefore = h.linear.calls.length;

    await h.send(callback(TG.amina, DE_MEMBERS, `d:${qid('a1')}`, 4242));

    expect(h.tg.answers).toEqual([{ text: 'This button is out of date.', alert: false }]);
    expect(h.linear.calls).toHaveLength(readsBefore);
    expect(h.linear.writes).toEqual([]);
  });
});

/** The Linear reads made for one person, by their email or Linear id. */
const readsFor = (h: Harness, email: string, linearId: string) =>
  h.linear.calls.filter((c) => {
    const args = JSON.stringify(c.args);
    return args.includes(email) || args.includes(linearId);
  });

describe('scheduled reminders and new-task notices with the register (invariant 1)', () => {
  it('write to a member who is no exec in private, where only she reads it, with the due tasks read once for everybody', async () => {
    const h = await registered();
    h.tg.notStarted.delete(TG.dilnoza.id);
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY }, LINEAR_IDS.amina);
    assign(h, { id: 'f1', identifier: 'FIN-1', title: 'Print the flags', dueDate: TODAY }, LINEAR_IDS.dilnoza);
    h.tg.reset();

    const summary = await h.app.reminders.run();

    expect(summary).toMatchObject({ people: 2, sent: 1, posted: 1, withheld: 0, failures: 0 });
    expect(h.tg.textsTo(TG.dilnoza.id)).toHaveLength(1);
    expect(h.tg.textsTo(TG.dilnoza.id)[0]).toContain('FIN-1 Print the flags');
    expect(h.tg.textsIn(GROUP.chatId, GROUP.financeTopic)).toEqual([]);
    expect(h.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toHaveLength(1);
  });

  it('withhold the group post from a member who is no exec and has not started the bot', async () => {
    const h = await registered();
    assign(h, { id: 'f1', identifier: 'FIN-1', title: 'Print the flags', dueDate: TODAY }, LINEAR_IDS.dilnoza);
    h.tg.reset();

    const summary = await h.app.reminders.run();

    expect(summary).toMatchObject({ people: 1, sent: 0, posted: 0, withheld: 1, failures: 0 });
    expect(sentTo(h, GROUP.chatId)).toEqual([]);
  });

  it('send nothing to someone in none of the groups, in private or in the group', async () => {
    const h = await registered();
    h.tg.notStarted.delete(TG.dilnoza.id);
    h.tg.setStatus(DE_MEMBERS, TG.dilnoza.id, 'left');
    assign(h, { id: 'f1', identifier: 'FIN-1', title: 'Print the flags', dueDate: TODAY }, LINEAR_IDS.dilnoza);
    h.tg.reset();

    const summary = await h.app.reminders.run();

    expect(summary).toMatchObject({ people: 0, withheld: 1, failures: 0 });
    expect(nothingSent(h)).toEqual([]);
    expect(await h.store.findPersonByEmail('dilnoza@example.org')).toBeNull();
  });

  it('skip a person whose membership lookup fails for this run and count it as a failure, not as withheld', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY }, LINEAR_IDS.amina);
    failLookups(h);
    h.tg.reset();

    const summary = await h.app.reminders.run();

    // Only somebody with a task due is looked up.
    expect(summary).toMatchObject({ people: 0, withheld: 0, posted: 0, failures: 1 });
    expect(nothingSent(h)).toEqual([]);
  });

  it('leave the day\'s run failed when a lookup fails, and send on a later tick once lookups work again', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY }, LINEAR_IDS.amina);
    failLookups(h);
    h.tg.reset();

    expect(await h.app.reminders.runIfDue()).toMatchObject({ posted: 0, failures: 1 });
    expect(await jobStatus(h, runKey(TODAY))).toBe('failed');
    expect(nothingSent(h)).toEqual([]);

    h.tg.onCall = null;
    h.now.value = new Date(h.now.value.getTime() + RETRY_DELAY_MS);

    expect(await h.app.reminders.runIfDue()).toMatchObject({ posted: 1, withheld: 0, failures: 0 });
    expect(await jobStatus(h, runKey(TODAY))).toBe('finished');
    expect(h.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toHaveLength(1);
  });

  it('try again when one group refuses the check and another one could not be asked', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY }, LINEAR_IDS.amina);
    for (let i = 0; i < 20; i += 1) {
      h.tg.failNext('getChatMember', 400, 'Bad Request: chat not found', GROUP.chatId);
      h.tg.failNext('getChatMember', 500, 'Internal Server Error', DE_MEMBERS);
    }
    h.tg.reset();

    expect(await h.app.reminders.runIfDue()).toMatchObject({ posted: 0, withheld: 0, failures: 1 });
    expect(await jobStatus(h, runKey(TODAY))).toBe('failed');
  });

  it('finish the day without a person whose account Telegram no longer knows, instead of asking again every ten minutes', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY }, LINEAR_IDS.amina);
    for (let i = 0; i < 20; i += 1) h.tg.failNext('getChatMember', 400, 'Bad Request: PARTICIPANT_ID_INVALID');
    h.tg.reset();

    expect(await h.app.reminders.runIfDue()).toMatchObject({ posted: 0, withheld: 1, failures: 0 });
    expect(await jobStatus(h, runKey(TODAY))).toBe('finished');
    expect(nothingSent(h)).toEqual([]);
  });

  it('finish the day when the person may use Rais but the bot cannot see the exec group of the task', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY }, LINEAR_IDS.amina);
    h.tg.setStatus(DE_MEMBERS, TG.amina.id, 'member');
    for (let i = 0; i < 20; i += 1) h.tg.failNext('getChatMember', 400, 'Bad Request: chat not found', GROUP.chatId);
    h.tg.reset();

    expect(await h.app.reminders.runIfDue()).toMatchObject({ posted: 0, failures: 0 });
    expect(await jobStatus(h, runKey(TODAY))).toBe('finished');
    expect(sentTo(h, GROUP.chatId)).toEqual([]);
  });

  it('post before the private attempt, so a lookup that fails after it costs nothing, and the post is not repeated', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY }, LINEAR_IDS.amina);
    h.tg.reset();
    h.tg.onCall = (method) => {
      if (method === 'sendMessage') failLookups(h);
    };

    expect(await h.app.reminders.run()).toMatchObject({ posted: 1, withheld: 0, failures: 0 });
    expect(sentTo(h, GROUP.chatId)).toHaveLength(1);

    h.tg.onCall = null;
    expect(await h.app.reminders.run()).toMatchObject({ posted: 0, duplicates: 1, failures: 0 });
    expect(h.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toHaveLength(1);
  });

  it('use the reminders group itself: an exec of another exec group is not posted in a group the register does not mark exec', async () => {
    const OTHER_EXEC = -1001000000500;
    const h = await createHarness({
      register: {
        ...REGISTER,
        groups: [
          { key: 'reminders', chatId: GROUP.chatId, country: 'DE', kind: 'members' },
          { key: 'board', chatId: OTHER_EXEC, country: 'DE', kind: 'exec' },
        ],
      },
    });
    h.tg.setStatus(OTHER_EXEC, TG.amina.id, 'member');
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY }, LINEAR_IDS.amina);
    h.tg.reset();

    const summary = await h.app.reminders.run();

    expect(summary).toMatchObject({ people: 1, withheld: 1, posted: 0 });
    expect(sentTo(h, GROUP.chatId)).toEqual([]);
  });

  it('count an exec check that throws as a failure and leave the person out, so the run is tried again', async () => {
    const h = await registered();
    const people = parsePeople(JSON.stringify(PEOPLE_CONFIG));
    const execGate = (userId: number): Promise<AccessStatus> =>
      userId === TG.amina.id ? Promise.reject(new Error('register down')) : Promise.resolve(userId === TG.bek.id ? 'allowed' : 'denied');

    const roster = await loadRoster({ store: h.store, people, logger: h.logger, gate: { execGate, chatId: GROUP.chatId } });

    expect(roster.members.map((m) => m.entry.telegramId)).toEqual([TG.bek.id]);
    expect(roster).toMatchObject({ failures: 1, withheld: 1 });
    expect(h.logs.join('')).toContain('roster_person_failed');
    expect(await h.store.findPersonByEmail('amina.karimova@example.org')).toBeNull();
  });

  it('count a failed lookup as a failure and a denial as withheld, and create stored state for neither', async () => {
    const h = await registered();
    const people = parsePeople(JSON.stringify(PEOPLE_CONFIG));
    const statuses = new Map<number, AccessStatus>([
      [TG.amina.id, 'unknown'],
      [TG.bek.id, 'allowed'],
      [TG.dilnoza.id, 'denied'],
    ]);
    const execGate = (userId: number): Promise<AccessStatus> => Promise.resolve(statuses.get(userId) ?? 'denied');

    const roster = await loadRoster({ store: h.store, people, logger: h.logger, gate: { execGate, chatId: GROUP.chatId } });

    expect(roster.members.map((m) => m.entry.telegramId)).toEqual([TG.bek.id]);
    expect(roster).toMatchObject({ failures: 1, withheld: 1 });
    expect(await h.store.findPersonByEmail('amina.karimova@example.org')).toBeNull();
    expect(await h.store.findPersonByEmail('dilnoza@example.org')).toBeNull();
  });

  it('announce new tasks only for execs: a non-exec is neither read nor seeded nor announced, a failed lookup skips the exec', async () => {
    const h = await registered();
    assign(h, { id: 'old-a', identifier: 'OPS-1', title: 'Existing' }, LINEAR_IDS.amina);
    assign(h, { id: 'old-f', identifier: 'FIN-1', title: 'Existing' }, LINEAR_IDS.dilnoza);
    await h.app.poll();
    assign(h, { id: 'new-a', identifier: 'OPS-9', title: 'For Amina' }, LINEAR_IDS.amina);
    assign(h, { id: 'new-f', identifier: 'FIN-9', title: 'For Dilnoza' }, LINEAR_IDS.dilnoza);
    h.tg.reset();

    const summary = await h.app.newTasks.run();

    expect(summary).toMatchObject({ withheld: 1, posted: 1, failures: 0 });
    expect(h.tg.textsIn(GROUP.chatId, GROUP.opsTopic).filter((t) => t.includes('OPS-9 For Amina'))).toHaveLength(1);
    expect(sentTo(h, TG.dilnoza.id)).toEqual([]);
    expect(h.tg.textsIn(GROUP.chatId, GROUP.financeTopic)).toEqual([]);
    expect(readsFor(h, 'dilnoza@example.org', LINEAR_IDS.dilnoza)).toEqual([]);
    expect(await h.store.findPersonByEmail('dilnoza@example.org')).toBeNull();

    assign(h, { id: 'new-b', identifier: 'OPS-10', title: 'For Amina, lookup down' }, LINEAR_IDS.amina);
    failLookups(h);
    h.linear.calls.length = 0;
    h.tg.reset();

    const failed = await h.app.newTasks.run();

    expect(failed).toMatchObject({ people: 0, withheld: 1, posted: 0, failures: 2 });
    expect(h.linear.calls).toEqual([]);
    expect(nothingSent(h)).toEqual([]);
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

    expect(h.tg.textsTo(TG.stranger.id)).toEqual(['This bot is for UzSU executives only.']);
    expect(h.linear.calls).toEqual([]);
  });

  it('a person of people.json still presses Done on her own reminder and gets the task moved', async () => {
    const h = await unregistered();
    assign(h, { id: 'f1', identifier: 'FIN-1', title: 'Print the flags', dueDate: TODAY }, LINEAR_IDS.dilnoza);

    const summary = await h.app.reminders.run();
    const message = h.tg.latestIn(GROUP.chatId, GROUP.financeTopic);
    await press(h, TG.dilnoza, message, `d:${qid('f1')}`);

    expect(summary).toMatchObject({ posted: 1 });
    expect(h.linear.writes.map((w) => w.kind)).toEqual(['state', 'comment']);
  });

  it('a person of people.json who is no group member still uses the group commands', async () => {
    const h = await unregistered();

    await h.send(groupText(TG.dilnoza, GROUP.chatId, '/pause', GROUP.financeTopic));

    expect((await h.store.findPersonByEmail('dilnoza@example.org'))?.pausedUntil).not.toBeNull();
  });
});

describe('the Done button asks the exec rule again right before the write', () => {
  it('changes nothing in Linear when the presser leaves the exec group while the task is read', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY }, LINEAR_IDS.amina);
    const read = h.linear.listTeamStates.bind(h.linear);
    h.linear.listTeamStates = (teamId) => {
      h.tg.setStatus(GROUP.chatId, TG.amina.id, 'left');
      return read(teamId);
    };

    await h.send(callback(TG.amina, GROUP.chatId, `d:${qid('a1')}`, 77));

    expect(h.linear.calls.map((call) => call.method)).toContain('listTeamStates');
    expect(h.linear.writes).toEqual([]);
    expect(h.tg.answers.at(-1)!.text).toBeUndefined();
  });
});

describe('the Done button when the fresh exec check cannot be made', () => {
  it('says that nothing was changed, and changes nothing in Linear', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY }, LINEAR_IDS.amina);
    const read = h.linear.listTeamStates.bind(h.linear);
    h.linear.listTeamStates = (teamId) => {
      failLookups(h);
      return read(teamId);
    };

    await h.send(callback(TG.amina, GROUP.chatId, `d:${qid('a1')}`, 77));

    expect(h.linear.writes).toEqual([]);
    expect(h.tg.answers.map((answer) => answer.text)).toEqual(['Something went wrong. Nothing was changed. Please try again later.']);
  });
});

describe('the Done button when the answer of Linear is lost', () => {
  it('says to check the task first, and does not claim that nothing was changed', async () => {
    const h = await registered();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY }, LINEAR_IDS.amina);
    h.linear.updateIssue = () => Promise.reject(new LinearError('Linear could not be reached', 'NETWORK', { mayHaveWritten: true }));

    await h.send(callback(TG.amina, GROUP.chatId, `d:${qid('a1')}`, 77));

    expect(h.tg.answers.map((answer) => answer.text)).toEqual(['Linear did not answer. Check the task in Linear before pressing again.']);
  });
});
