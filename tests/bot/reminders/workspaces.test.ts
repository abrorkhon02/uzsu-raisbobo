import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createHarness,
  DEPARTMENTS_CONFIG,
  GROUP,
  groupText,
  NINE_BERLIN,
  PEOPLE_CONFIG,
  LINEAR_IDS,
  makeIssue,
  press,
  STATES,
  TEAMS,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
} from '../../helpers/reminderHarness';
import { parsePeople } from '../../../src/people';
import { LinearUsers } from '../../../src/reminders/dueReads';
import { unreachedNames } from '../../../src/reminders/morningBrief';
import { RETRY_DELAY_MS } from '../../../src/reminders/reminders';
import { FakeLinear } from '../../helpers/reminderLinear';

// RaisBobo reads several Linear workspaces as one. A person's work is the
// union over the workspaces by email, and Done moves an issue to the
// configured state of the issue's own team in its own workspace. The group
// belongs to one workspace, MAIN here unless a test says otherwise.

const TODAY = '2026-10-28';
const DESIGN_TEAM = { id: 'team-design', key: 'DES', name: 'Design' };
const REVIEW = { id: 'dx-review', name: 'In Review', type: 'started', position: 3 };
const PROGRESS = { id: 'dx-progress', name: 'Doing', type: 'started', position: 2 };

let h: Harness;
let design: FakeLinear;

beforeEach(async () => {
  design = new FakeLinear();
  design.addUser({ id: 'design-amina', name: 'Amina Karimova', email: 'amina.karimova@example.org' });
  design.teamStates.set(DESIGN_TEAM.id, [PROGRESS, REVIEW, { id: 'dx-done', name: 'Done', type: 'completed', position: 4 }]);
  h = await createHarness({ workspaces: { DESIGN: design } });
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

function inMain(id: string, over: Partial<Parameters<typeof makeIssue>[0]> = {}): void {
  h.linear.setIssue(makeIssue({ id, identifier: `OPS-${id}`, dueDate: TODAY, assigneeId: LINEAR_IDS.amina, ...over }));
}

function inDesign(id: string, over: Partial<Parameters<typeof makeIssue>[0]> = {}): void {
  design.setIssue({
    ...makeIssue({ id, identifier: `DES-${id}`, dueDate: TODAY, team: DESIGN_TEAM, state: PROGRESS, ...over }),
    assigneeId: 'design-amina',
    assigneeName: 'Amina Karimova',
    assigneeEmail: 'amina.karimova@example.org',
  });
}

/** The group of the DESIGN workspace. */
async function designGroup(): Promise<void> {
  h = await createHarness({ workspaces: { DESIGN: design }, departments: { ...DEPARTMENTS_CONFIG, workspace: 'DESIGN' } });
}

/** Amina has started the bot, so she is written to in private. */
async function aminaStarted(): Promise<void> {
  h = await createHarness({ workspaces: { DESIGN: design }, started: [TG.amina] });
}

const ops = (): string[] => h.tg.textsIn(GROUP.chatId, GROUP.opsTopic);

describe('reminders over two workspaces', () => {
  it('remind a person once for each task, in whichever workspace it lives', async () => {
    await aminaStarted();
    inMain('1');
    inDesign('1');

    expect(await h.app.reminders.run()).toMatchObject({ sent: 1, posted: 1, failures: 0 });

    const texts = h.tg.textsTo(TG.amina.id);
    expect(texts).toHaveLength(1);
    expect(texts[0]!.match(/(OPS|DES)-\d/g)!.sort()).toEqual(['DES-1', 'OPS-1']);
    // Only the workspace of the group is posted there.
    expect(ops()).toHaveLength(1);
    expect(ops()[0]).toContain('OPS-1');
  });

  it('keep a person of a workspace that cannot be read waiting, and send nothing for them', async () => {
    inMain('1');
    inDesign('1');
    design.failNext('listDueIssues');
    expect(await h.app.reminders.run()).toMatchObject({ waiting: 1, posted: 0, failures: 1 });
    expect(ops()).toEqual([]);
  });
});

describe('Done over two workspaces', () => {
  it('moves the issue to the done state of its own team in its own workspace, and comments there', async () => {
    await designGroup();
    inMain('9');
    inDesign('9');
    await h.app.reminders.run();
    const message = h.tg.latestIn(GROUP.chatId, GROUP.opsTopic);
    expect(message.buttons[0]!.data).toBe('d:DESIGN:9');

    await press(h, TG.amina, message, 'd:DESIGN:9');

    expect(design.writes).toEqual([
      { kind: 'state', issueId: '9', value: 'In Review' },
      { kind: 'comment', issueId: '9', value: 'Marked done from Telegram by Amina Karimova.' },
    ]);
    expect(design.issues.get('9')!.state.id).toBe('dx-review');
    expect(h.linear.writes).toEqual([]);
    expect(h.tg.message(message.chatId, message.messageId).text).toContain('done by Amina');
  });

  it('leaves the issue alone and says so when the issue\'s team has no state with the done name', async () => {
    await designGroup();
    design.teamStates.set(DESIGN_TEAM.id, [PROGRESS, { id: 'dx-done', name: 'Done', type: 'completed', position: 4 }]);
    inDesign('9');
    await h.app.reminders.run();
    const message = h.tg.latestIn(GROUP.chatId, GROUP.opsTopic);

    await press(h, TG.amina, message, 'd:DESIGN:9');

    expect(design.writes).toEqual([]);
    expect(h.tg.answers.at(-1)).toEqual({ text: 'The team Design has no state named In Review. Nothing was changed.', alert: true });
  });

  it('is decided per team: the same configured name works in one workspace and is refused in the other', async () => {
    await aminaStarted();
    await h.app.poll();
    h.linear.teamStates.set(TEAMS.ops.id, [STATES.todo, STATES.progress, STATES.done]);
    inMain('1');
    inDesign('9');
    await h.app.poll();
    const messages = h.tg.visible(TG.amina.id);

    await press(h, TG.amina, messages.find((m) => m.text.includes('OPS-1'))!, 'd:MAIN:1');
    await press(h, TG.amina, messages.find((m) => m.text.includes('DES-9'))!, 'd:DESIGN:9');

    expect(h.linear.writes).toEqual([]);
    expect(design.writes.map((w) => w.kind)).toEqual(['state', 'comment']);
    expect(h.tg.answers.map((a) => a.alert)).toEqual([true, false]);
  });
});

describe('boards and honks over two workspaces', () => {
  it('shows only tasks of the group\'s workspace on the board of the assignee\'s department', async () => {
    inMain('1', { state: STATES.progress });
    inDesign('9');
    await h.app.poll();
    const board = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic).find((c) => String(c.payload.text).includes('📋'))!;
    const text = h.tg.message(GROUP.chatId, board.messageId!).text;
    expect(text).toContain('1 open');
    expect(text).toContain('Task 1');
    expect(text).not.toContain('Task 9');
  });

  it('removes the group message of a task that closed in its workspace', async () => {
    await designGroup();
    inDesign('9');
    await h.app.reminders.run();
    const message = h.tg.latestIn(GROUP.chatId, GROUP.opsTopic);
    design.setIssue({ ...design.issues.get('9')!, state: { id: 'dx-done', name: 'Done', type: 'completed', position: 4 } });

    await h.app.honks.sweep();

    expect(h.tg.callsOf('deleteMessage').filter((c) => c.payload.chat_id === GROUP.chatId).map((c) => c.payload.message_id)).toEqual([message.messageId]);
  });
});

describe('new-task notices over two workspaces', () => {
  it('forget nothing of a workspace that answers empty for one poll, so its backlog is not announced again', async () => {
    inMain('1');
    inDesign('1');
    inDesign('2');
    await h.app.poll();
    h.tg.reset();
    const kept = [...design.issues.values()];
    design.issues.clear();

    await h.app.poll();
    for (const issue of kept) design.issues.set(issue.id, issue);
    await h.app.poll();

    expect(h.tg.callsOf('sendMessage')).toEqual([]);
  });

  it('still forgets a task that left a workspace which answered with other tasks', async () => {
    await aminaStarted();
    inMain('1');
    inDesign('1');
    inDesign('2');
    await h.app.poll();
    h.tg.reset();
    design.issues.delete('2');
    await h.app.poll();
    inDesign('2');

    await h.app.poll();

    expect(h.tg.textsTo(TG.amina.id).filter((t) => t.includes('DES-2'))).toHaveLength(1);
  });
});

describe('a task of another workspace than the group\'s, of someone who cannot be written to in private', () => {
  it('is left out of the group reminder, and the person is named as not reached', async () => {
    inMain('1');
    inDesign('9');

    expect(await h.app.reminders.runIfDue()).toMatchObject({ posted: 1, unreached: 1 });

    expect(ops()).toHaveLength(1);
    expect(ops()[0]).toContain('OPS-1');
    expect(await unreachedNames(h.store, parsePeople(JSON.stringify(PEOPLE_CONFIG)), h.now.value)).toEqual(['Amina Karimova']);
  });

  it('is not announced in the group as new, and counts as not reached', async () => {
    await h.app.newTasks.run();
    inDesign('9');

    expect(await h.app.newTasks.run()).toMatchObject({ posted: 0, unreached: 1 });

    expect(ops()).toEqual([]);
  });

  it('is not listed by /tasks in the group', async () => {
    inMain('1');
    inDesign('9');

    await h.send(groupText(TG.amina, GROUP.chatId, '/tasks', GROUP.opsTopic));

    expect(ops()).toHaveLength(1);
    expect(ops()[0]).toContain('OPS-1');
    expect(ops()[0]).not.toContain('DES-9');
  });
});

describe('a departments file without a known workspace', () => {
  it.each([
    ['no workspace', undefined],
    ['an unknown workspace', 'NOPE'],
  ])('posts nothing in the group with %s, and warns once', async (_name, workspace) => {
    h = await createHarness({ departments: { ...DEPARTMENTS_CONFIG, workspace } });
    inMain('1');

    await h.app.reminders.run();
    await h.app.poll();
    inMain('2');
    await h.app.poll();

    expect(h.tg.callsOf('sendMessage').filter((c) => c.payload.chat_id === GROUP.chatId)).toEqual([]);
    expect(h.logs.filter((line) => line.includes('group_posts_off'))).toHaveLength(1);
  });
});

describe('a workspace that stays silent in the morning', () => {
  const minutesAfterNine = (minutes: number): void => {
    h.now.value = new Date(NINE_BERLIN.getTime() + minutes * 60 * 1000);
  };

  it('holds a message back until 09:30, then what is known goes out with the line about it', async () => {
    h = await createHarness({ workspaces: { DESIGN: design }, started: [TG.amina, TG.bek] });
    inMain('1');
    inDesign('1');
    h.linear.setIssue(makeIssue({ id: '2', identifier: 'OPS-2', dueDate: TODAY, assigneeId: LINEAR_IDS.bek }));
    design.failNext('listDueIssues', 4);

    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1, waiting: 1 });
    expect(h.tg.textsTo(TG.bek.id)).toHaveLength(1);
    for (const minutes of [10, 20]) {
      minutesAfterNine(minutes);
      expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 0, waiting: 1 });
    }
    expect(h.tg.textsTo(TG.amina.id)).toEqual([]);

    expect(RETRY_DELAY_MS).toBe(10 * 60 * 1000);
    minutesAfterNine(30);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1, waiting: 0 });

    const [message, ...more] = h.tg.textsTo(TG.amina.id);
    expect(more).toEqual([]);
    expect(message).toContain('OPS-1');
    expect(message!.split('I could not read DESIGN today.')).toHaveLength(2);
  });

  it('keeps a person waiting past 09:30 when the silent workspace is the only one that knows them', async () => {
    const main = new FakeLinear();
    main.addUser({ id: LINEAR_IDS.bek, name: 'Bekzod Nurov', email: 'bekzod@example.org' });
    h = await createHarness({ linear: main, workspaces: { DESIGN: design }, started: [TG.amina] });
    inDesign('1');
    design.failNext('listDueIssues');
    minutesAfterNine(30);

    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 0, waiting: 1 });

    minutesAfterNine(40);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1, waiting: 0 });
  });
});

describe('lifting Done mutes in the morning run', () => {
  const lists = (fake: FakeLinear): number => fake.callsOf('listAssignedOpenIssues').length;

  it('reads each workspace once for ten people', async () => {
    const people = Array.from({ length: 10 }, (_, i) => ({ name: `Person ${i}`, telegramId: 8100 + i, telegramUsername: `person_${i}`, linearEmail: `p${i}@example.org` }));
    const main = new FakeLinear();
    const other = new FakeLinear();
    for (const [i, { name, linearEmail }] of people.entries()) {
      main.addUser({ id: `lu-p${i}`, name, email: linearEmail });
      main.setIssue({ ...makeIssue({ id: `p${i}`, dueDate: TODAY, assigneeId: `lu-p${i}` }), assigneeEmail: linearEmail });
    }
    h = await createHarness({ people, linear: main, workspaces: { DESIGN: other } });
    for (const [i, { linearEmail }] of people.entries()) {
      const { id } = await h.store.ensurePerson(linearEmail);
      await h.store.muteIssue(id, `MAIN:old${i}`, 'DONE', null);
    }

    expect(await h.app.reminders.run()).toMatchObject({ sent: 10 });

    expect([lists(main), lists(other)]).toEqual([1, 1]);
  });

  it('reads nothing for someone who is still waiting for a workspace', async () => {
    inMain('1');
    inDesign('1');
    const { id } = await h.store.ensurePerson('amina.karimova@example.org');
    await h.store.muteIssue(id, 'MAIN:old', 'DONE', null);
    design.failNext('listDueIssues');

    expect(await h.app.reminders.run()).toMatchObject({ waiting: 1 });

    expect(lists(h.linear)).toBe(0);
  });
});

describe('the list of Linear users', () => {
  it('is read once for two calls made while it is being read', async () => {
    const users = new LinearUsers([design], () => new Date(NINE_BERLIN));

    const [one, two] = await Promise.all([users.read(), users.read()]);

    expect(design.callsOf('listUsers')).toHaveLength(1);
    expect([one, two].map((list) => list.map((user) => user.id))).toEqual([['design-amina'], ['design-amina']]);
  });

  it('is used for less than an hour while it cannot be read again', async () => {
    let now = NINE_BERLIN.getTime();
    const users = new LinearUsers([design], () => new Date(now));
    await users.read();
    design.failNext('listUsers', 2);

    now += 60 * 60 * 1000 - 1;
    expect((await users.read()).map((user) => user.id)).toEqual(['design-amina']);
    now += 1;
    await expect(users.read()).rejects.toThrow();
    expect((await users.read()).map((user) => user.id)).toEqual(['design-amina']);
  });
});
