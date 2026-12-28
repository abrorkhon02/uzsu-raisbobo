import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../../src/accessRegister';
import { homeTeam, parseDepartments, placeOf } from '../../../src/reminders/departments';
import { postKey } from '../../../src/reminders/reminders';
import { createHarness, jobStatus, LINEAR_IDS, makeIssue, press, seedLinear, STATES, testPrisma, TG, usingPrisma, type Harness } from '../../helpers/reminderHarness';
import { FakeLinear } from '../../helpers/reminderLinear';
import { text } from '../../helpers/fakeModel';
import { BOT_MENTION, groupText } from '../../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_EXEC = -1001000000300;
const UK_EXEC = -1001000000600;
const SUPREME_COUNCIL = -1001000000700;
const STAR_CHAMBER = -1001000000800;
const OPS_TOPIC = 11;
const UK_OPS_TOPIC = 21;
const STAR_TOPIC = 31;

// Wednesday 28 October 2026 is the day of the harness clock.
const TODAY = '2026-10-28';

const SUPERHEROES = { id: 'team-uzsp', key: 'UZSP', name: 'Superheroes' };
const EXEC_CIRCLE = { id: 'team-uzc', key: 'UZC', name: 'Executive Circle' };

const SETTINGS = {
  groups: [
    {
      chatId: DE_EXEC,
      boards: [{ workspace: 'DE_IT', team: 'UZSP' }],
      departments: [
        { key: 'ops', name: 'Operations', emoji: '🛠', topicId: OPS_TOPIC, members: ['amina.karimova@example.org', 'bekzod@example.org'] },
        { key: 'finance', name: 'Finance', emoji: '💶', topicId: 12, members: ['dilnoza@example.org'] },
      ],
      leadershipFor: ['lead.de@example.org'],
    },
    {
      chatId: UK_EXEC,
      boards: [{ workspace: 'UK_EXEC', team: 'UZC' }],
      departments: [{ key: 'uk-ops', name: 'UK Operations', emoji: '🛠', topicId: UK_OPS_TOPIC, members: ['amina.karimova@example.org', 'bekzod@example.org'] }],
      leadershipFor: ['lead.uk@example.org'],
    },
  ],
  leadership: { DE: { chatId: SUPREME_COUNCIL }, UK: { chatId: STAR_CHAMBER, topicId: STAR_TOPIC } },
};

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: DE_EXEC, country: 'DE', kind: 'exec' },
    { key: 'uk-exec', chatId: UK_EXEC, country: 'UK', kind: 'exec' },
    { key: 'supreme', chatId: SUPREME_COUNCIL, country: 'DE', kind: 'exec' },
    { key: 'star', chatId: STAR_CHAMBER, country: 'UK', kind: 'exec' },
  ],
  exec: [TG.amina.id, TG.bek.id, TG.dilnoza.id],
  brief: [],
  mail: new Map(),
  members: null,
};

interface World {
  h: Harness;
  de: FakeLinear;
  uk: FakeLinear;
}

/** Amina and Bek are in every group. Dilnoza is an exec of the UK circle only. */
function join(h: Harness): void {
  for (const chat of [UK_EXEC, SUPREME_COUNCIL, STAR_CHAMBER]) {
    h.tg.setStatus(chat, TG.amina.id, 'member');
    h.tg.setStatus(chat, TG.bek.id, 'member');
  }
  h.tg.setStatus(UK_EXEC, TG.dilnoza.id, 'member');
}

async function world(departments: unknown = SETTINGS): Promise<World> {
  const de = seedLinear(new FakeLinear());
  const uk = seedLinear(new FakeLinear());
  uk.teamStates.set(EXEC_CIRCLE.id, Object.values(STATES));
  const h = await createHarness({ register: REGISTER, departments, workspaces: { DE_IT: de, UK_EXEC: uk }, started: [TG.amina, TG.bek, TG.dilnoza] });
  join(h);
  return { h, de, uk };
}

const deTask = (id: string, assigneeId: string, title = 'Book the hall') => makeIssue({ id, identifier: `UZSP-${id.slice(1)}`, title, dueDate: TODAY, assigneeId, team: SUPERHEROES });
const ukTask = (id: string, assigneeId: string) => makeIssue({ id, identifier: `UZC-${id.slice(1)}`, title: 'Call the venue', dueDate: TODAY, assigneeId, team: EXEC_CIRCLE });

/** The posts of one group, without the pinned boards. */
function postsIn(h: Harness, chatId: number) {
  return h.tg.messagesTo(chatId).filter((call) => !String(call.payload.text).startsWith('📋'));
}

describe('the place of a task', () => {
  it('follows the board, the leadership label, the leadership list and the department of the person', () => {
    const config = parseDepartments(SETTINGS);
    const ask = (workspace: string, team: string, assigneeEmail: string, labels: string[] | null = []) => {
      const place = placeOf(config, { id: `${workspace}:x`, team: { id: team, key: team, name: team }, assigneeEmail, ...(labels === null ? {} : { labels }) });
      return place === null ? 'private only' : `${place.chatId}/${place.topicId ?? '-'}`;
    };
    const AMINA = 'amina.karimova@example.org';
    const superheroes = `${DE_EXEC}/${OPS_TOPIC}`;
    const circle = `${UK_EXEC}/${UK_OPS_TOPIC}`;
    const supreme = `${SUPREME_COUNCIL}/-`;
    const star = `${STAR_CHAMBER}/${STAR_TOPIC}`;

    expect({
      superheroes: ask('DE_IT', 'UZSP', AMINA),
      circle: ask('UK_EXEC', 'UZC', AMINA),
      deLabel: ask('DE_IT', 'UZSP', AMINA, ['leadership']),
      ukLabelInCapitals: ask('UK_EXEC', 'UZC', AMINA, ['LeaderShip']),
      unknownLabels: ask('DE_IT', 'UZSP', AMINA, null),
      deListed: ask('DE_IT', 'UZSP', 'Lead.DE@example.org'),
      ukListed: ask('UK_EXEC', 'UZC', 'lead.uk@example.org'),
      noDepartment: ask('DE_IT', 'UZSP', 'olga@example.org'),
      uzs: ask('DE_IT', 'UZS', AMINA),
      deop: ask('DE_OPS', 'DEOP', AMINA),
      deinf: ask('DE_IT', 'DEINF', AMINA),
      ukoper: ask('UK_OPS', 'UKOPER', AMINA),
      ukit: ask('UK_EXEC', 'UKIT', AMINA),
      ukinf: ask('UK_EXEC', 'UKINF', AMINA),
      otherBoardWithLabel: ask('DE_IT', 'DEOP', AMINA, ['leadership']),
      boardKeyOfAnotherWorkspace: ask('UK_EXEC', 'UZSP', AMINA),
    }).toEqual({
      superheroes,
      circle,
      deLabel: supreme,
      ukLabelInCapitals: star,
      unknownLabels: 'private only',
      deListed: supreme,
      ukListed: star,
      noDepartment: 'private only',
      uzs: 'private only',
      deop: 'private only',
      deinf: 'private only',
      ukoper: 'private only',
      ukit: 'private only',
      ukinf: 'private only',
      otherBoardWithLabel: 'private only',
      boardKeyOfAnotherWorkspace: 'private only',
    });
  });
});

describe('the morning run with several groups', () => {
  it('posts silently in the topic of the board and links the post in private only for a person who is in that group', async () => {
    const { h, de } = await world();
    de.setIssue(deTask('i1', LINEAR_IDS.amina));
    de.setIssue(deTask('i2', LINEAR_IDS.dilnoza, 'Count the chairs'));

    const summary = await h.app.reminders.run();

    expect(summary).toMatchObject({ people: 2, posted: 2, sent: 2, failures: 0 });
    const inOps = h.tg.messagesIn(DE_EXEC, OPS_TOPIC).filter((call) => !String(call.payload.text).startsWith('📋'));
    expect(inOps.map((call) => [String(call.payload.text).includes('UZSP-1'), call.payload.disable_notification])).toEqual([[true, true]]);
    expect(h.tg.textsIn(DE_EXEC, 12)).toHaveLength(1);
    const [aminas] = h.tg.messagesTo(TG.amina.id);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
    expect(aminas!.payload.disable_notification).toBeUndefined();
    expect(String(aminas!.payload.text)).toContain(`<a href="https://t.me/c/1000000300/11/${inOps[0]!.messageId}">Open in group</a>`);
    expect(h.tg.messagesTo(TG.dilnoza.id)).toHaveLength(1);
    expect(h.tg.lastTextTo(TG.dilnoza.id)).toContain('Count the chairs');
    expect(h.tg.lastTextTo(TG.dilnoza.id)).not.toContain('Open in group');
    const logs = h.logs.join('');
    for (const secret of ['Amina', 'amina', 'Dilnoza', 'dilnoza', 'example.org', 'Book the hall', 'Count the chairs']) expect(logs).not.toContain(secret);
  });

  it('sends nothing twice when the run of the day repeats', async () => {
    const { h, de } = await world();
    de.setIssue(deTask('i1', LINEAR_IDS.amina));

    await h.app.reminders.run();
    await h.app.reminders.run();

    expect(postsIn(h, DE_EXEC)).toHaveLength(1);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
  });

  it('sends nothing again after a restart that left the row of a post running', async () => {
    const { h, de, uk } = await world();
    de.setIssue(deTask('i1', LINEAR_IDS.amina));
    const key = postKey(TODAY, TG.amina.id, 'DE_IT:i1');
    const finish = h.store.finishJobRun.bind(h.store);
    // The process stopped between the post and the end of its row.
    h.store.finishJobRun = (row, at) => (row === key ? Promise.resolve() : finish(row, at));
    await h.app.reminders.run();
    h.store.finishJobRun = finish;
    expect(await jobStatus(h, key)).toBe('running');

    // What every start does before anything else.
    await h.store.releaseInterruptedJobRuns();
    const restarted = await createHarness({ register: REGISTER, departments: SETTINGS, store: h.store, workspaces: { DE_IT: de, UK_EXEC: uk }, started: [TG.amina] });
    join(restarted);
    await restarted.app.reminders.run();

    expect(postsIn(restarted, DE_EXEC)).toEqual([]);
    expect(restarted.tg.messagesTo(TG.amina.id)).toEqual([]);
  });

  it('moves the post to the leadership group when the label is added, and removes the old one', async () => {
    const { h, de } = await world();
    de.setIssue(deTask('i1', LINEAR_IDS.amina));
    await h.app.reminders.run();
    const first = h.tg.latestIn(DE_EXEC, OPS_TOPIC);

    de.setIssue({ ...deTask('i1', LINEAR_IDS.amina), labels: ['leadership'] });
    h.now.value = new Date(h.now.value.getTime() + 24 * 60 * 60 * 1000);
    await h.app.reminders.run();

    expect(postsIn(h, SUPREME_COUNCIL).map((call) => String(call.payload.text).includes('UZSP-1'))).toEqual([true]);
    expect(h.tg.isDeleted(DE_EXEC, first.messageId)).toBe(true);
  });

  it('keeps a task labelled during the run out of the exec group, and the next poll removes the post that was already there', async () => {
    const { h, de } = await world();
    de.setIssue(deTask('i1', LINEAR_IDS.amina));
    de.setIssue(deTask('i2', LINEAR_IDS.bek, 'Pay the deposit'));
    // Both tasks get the label while the first post is on its way.
    h.tg.onCall = (method) => {
      if (method !== 'sendMessage') return;
      h.tg.onCall = null;
      de.setIssue({ ...deTask('i1', LINEAR_IDS.amina), labels: ['leadership'] });
      de.setIssue({ ...deTask('i2', LINEAR_IDS.bek, 'Pay the deposit'), labels: ['leadership'] });
    };

    await h.app.reminders.run();

    const identifiers = (chatId: number) => postsIn(h, chatId).map((call) => /UZSP-\d/.exec(String(call.payload.text))?.[0]);
    expect({ exec: identifiers(DE_EXEC), leadership: identifiers(SUPREME_COUNCIL) }).toEqual({ exec: ['UZSP-1'], leadership: ['UZSP-2'] });
    const [first] = postsIn(h, DE_EXEC);
    expect(h.tg.isDeleted(DE_EXEC, first!.messageId!)).toBe(false);

    await h.app.poll();

    expect(h.tg.isDeleted(DE_EXEC, first!.messageId!)).toBe(true);
  });

  it('counts a person without a department in the log line of the run', async () => {
    const { h, uk } = await world();
    uk.setIssue(ukTask('i2', LINEAR_IDS.dilnoza));

    await h.app.reminders.run();

    const line = JSON.parse(h.logs.find((entry) => entry.includes('"reminder_run"'))!) as Record<string, unknown>;
    expect(line.unplaced).toBe(1);
  });
});

describe('the pinned boards', () => {
  it('shows a task labelled leadership on the board of the leadership group and not on the board of the exec group', async () => {
    const { h, de } = await world();
    de.setIssue(deTask('i1', LINEAR_IDS.amina));
    de.setIssue({ ...deTask('i2', LINEAR_IDS.amina, 'Pay the deposit'), labels: ['leadership'] });

    await h.app.poll();

    const board = (chatId: number, name: string) => {
      const shown = h.tg.visible(chatId).map(({ text }) => text).filter((text) => text.startsWith('📋') && text.includes(name));
      return { boards: shown.length, hall: shown.join().includes('Book the hall'), deposit: shown.join().includes('Pay the deposit') };
    };
    expect(board(DE_EXEC, 'OPERATIONS')).toEqual({ boards: 1, hall: true, deposit: false });
    expect(board(SUPREME_COUNCIL, 'LEADERSHIP')).toEqual({ boards: 1, hall: false, deposit: true });
  });
});

describe('the buttons under a post in a group', () => {
  it('works for the assignee in the second group and changes nothing for another member', async () => {
    const { h, uk } = await world();
    uk.setIssue(ukTask('i2', LINEAR_IDS.amina));
    await h.app.reminders.run();
    const post = h.tg.latestIn(UK_EXEC, UK_OPS_TOPIC);

    await press(h, TG.bek, post, 'd:UK_EXEC:i2');
    expect((await uk.getIssue('i2'))?.state.name).toBe('In Progress');

    await press(h, TG.amina, post, 'd:UK_EXEC:i2');
    expect((await uk.getIssue('i2'))?.state.name).toBe('In Review');
  });

  it('takes the task out of the post once its group may no longer show it', async () => {
    const { h, de } = await world();
    de.setIssue(deTask('i1', LINEAR_IDS.amina));
    await h.app.reminders.run();
    const post = h.tg.latestIn(DE_EXEC, OPS_TOPIC);

    de.setIssue({ ...deTask('i1', LINEAR_IDS.amina), labels: ['leadership'] });
    await press(h, TG.amina, post, 'g:DE_IT:i1');

    expect(h.tg.message(DE_EXEC, post.messageId).text).toBe('↪️ This task has moved.');
  });
});

describe('the settings form for one group', () => {
  it('shows a task labelled leadership in private only', async () => {
    const h = await createHarness({ started: [TG.amina] });
    h.linear.setIssue({ ...makeIssue({ id: 'i1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY, assigneeId: LINEAR_IDS.amina }), labels: ['leadership'] });

    const summary = await h.app.reminders.run();

    expect(summary).toMatchObject({ posted: 0, sent: 1 });
    expect(h.tg.messagesTo(DE_EXEC)).toEqual([]);
    expect(h.tg.lastTextTo(TG.amina.id)).toContain('Book the hall');
  });
});

describe('the team of a new task set in a leadership group', () => {
  it('is the board of the exec group of the same country, and of no other chat', () => {
    const itTeam = { chatId: -1001000000900, boards: [{ workspace: 'UK_IT', team: 'UKIT' }], topic: { key: 'uk-it-team', name: 'UK IT', topicId: 5 } };
    const config = parseDepartments({ ...SETTINGS, groups: [itTeam, ...SETTINGS.groups] });
    expect([STAR_CHAMBER, SUPREME_COUNCIL, UK_EXEC, DE_EXEC, TG.amina.id].map((chat) => homeTeam(config, chat))).toEqual(['UK_EXEC:UZC', 'DE_IT:UZSP', null, null, null]);
  });

  it('is told to the model in the Star Chamber and not in the exec group', async () => {
    const { h } = await world();
    const told = async (chatId: number): Promise<string[]> => {
      h.model.script(text('Who takes it?'));
      await h.send(groupText(TG.amina, chatId, `${BOT_MENTION} make a task to call the venue`));
      return JSON.stringify(h.model.requests.at(-1)!.messages).match(/goes to the team [A-Z_:]+/g) ?? [];
    };

    expect(await told(STAR_CHAMBER)).toEqual(['goes to the team UK_EXEC:UZC']);
    expect(await told(UK_EXEC)).toEqual([]);
  });
});

describe('the one post of a task for several people', () => {
  const [german, british] = SETTINGS.groups;
  // A leadership person is in no department of the group.
  const departments = german!.departments.map((department) => ({ ...department, members: department.members.filter((email) => email !== 'bekzod@example.org') }));
  const BEK_IS_LEADERSHIP = { ...SETTINGS, groups: [{ ...german!, departments, leadershipFor: ['bekzod@example.org'] }, british!] };

  it.each([
    ['the main task has the label "leadership", which its parts lack', SETTINGS, ['leadership']],
    ['one of its people belongs to the leadership group', BEK_IS_LEADERSHIP, []],
  ])('goes to the leadership group and to no department topic when %s', async (_when, settings, labels) => {
    const { h, de } = await world(settings);
    de.setIssue({ ...makeIssue({ id: 'm1', identifier: 'UZSP-1', title: 'Book the hall', team: SUPERHEROES }), labels });
    await h.store.addSharedTask({ issueId: 'DE_IT:m1', askerId: TG.dilnoza.id, identifier: 'UZSP-1', title: 'Book the hall', url: 'https://linear.app/example/issue/UZSP-1', passed: { title: 'Book the hall', dueDate: null, labelIds: [] }, createdAt: h.now.value });
    [LINEAR_IDS.amina, LINEAR_IDS.bek].forEach((assigneeId, index) => de.setIssue(makeIssue({ id: `p${index}`, assigneeId, team: SUPERHEROES, parentId: 'm1' })));

    await h.app.poll();

    const about = (chatId: number): string[] => h.tg.textsTo(chatId).filter((said) => said.includes('UZSP-1 Book the hall'));
    expect(about(DE_EXEC)).toEqual([]);
    expect(about(SUPREME_COUNCIL).map((said) => said.split('\n')[1])).toEqual(['Amina, Bekzod']);
  });

  const oneTopic = { chatId: DE_EXEC, boards: german!.boards, topic: { key: 'de-team', name: 'Germany', topicId: OPS_TOPIC } };

  it.each([
    ['a department topic', SETTINGS.groups],
    ['the one topic of a board', [oneTopic, british!]],
  ])('puts no post and no names into %s when a part is for leadership and the country has no leadership chat', async (_where, groups) => {
    const { h, de } = await world({ groups, leadership: { UK: SETTINGS.leadership.UK } });
    de.setIssue(makeIssue({ id: 'm1', identifier: 'UZSP-1', title: 'Book the hall', dueDate: TODAY, team: SUPERHEROES }));
    await h.store.addSharedTask({ issueId: 'DE_IT:m1', askerId: TG.dilnoza.id, identifier: 'UZSP-1', title: 'Book the hall', url: 'https://linear.app/example/issue/UZSP-1', passed: { title: 'Book the hall', dueDate: TODAY, labelIds: [] }, createdAt: h.now.value });
    de.setIssue(makeIssue({ id: 'p0', identifier: 'UZSP-2', title: 'Book the hall', dueDate: TODAY, assigneeId: LINEAR_IDS.amina, team: SUPERHEROES, parentId: 'm1' }));
    de.setIssue({ ...makeIssue({ id: 'p1', identifier: 'UZSP-3', title: 'Book the hall', dueDate: TODAY, assigneeId: LINEAR_IDS.bek, team: SUPERHEROES, parentId: 'm1' }), labels: ['leadership'] });

    await h.app.poll();
    await h.app.reminders.run();

    // The pinned board lists the part without the label under its own assignee; no post of the task names them all.
    expect(h.tg.textsTo(DE_EXEC).filter((said) => said.includes('UZSP-1 Book the hall'))).toEqual([]);
  });

  it('puts nothing of a leadership task for two people into a department topic: no post, reminder, board or link', async () => {
    const { h, de } = await world();
    const labels = ['leadership'];
    de.setIssue({ ...makeIssue({ id: 'm1', identifier: 'UZSP-1', title: 'Book the hall', dueDate: TODAY, team: SUPERHEROES }), labels });
    await h.store.addSharedTask({ issueId: 'DE_IT:m1', askerId: TG.dilnoza.id, identifier: 'UZSP-1', title: 'Book the hall', url: 'https://linear.app/example/issue/UZSP-1', passed: { title: 'Book the hall', dueDate: TODAY, labelIds: [] }, createdAt: h.now.value });
    [LINEAR_IDS.amina, LINEAR_IDS.bek].forEach((assigneeId, index) => de.setIssue({ ...makeIssue({ id: `p${index}`, identifier: `UZSP-${index + 2}`, title: 'Book the hall', dueDate: TODAY, assigneeId, team: SUPERHEROES, parentId: 'm1' }), labels }));

    await h.app.poll();
    await h.app.reminders.run();
    await h.app.poll();

    const about = (chatId: number): string[] => h.tg.textsTo(chatId).filter((said) => said.includes('Book the hall'));
    expect(about(DE_EXEC)).toEqual([]);
    // The new-task post, the board and the reminder, all in the leadership group.
    expect(about(SUPREME_COUNCIL).some((said) => said.includes('Psst. Due today'))).toBe(true);
    for (const who of [TG.amina, TG.bek]) {
      const links = h.tg.messagesTo(who.id).map((call) => String(call.payload.text)).join('\n').match(/t\.me\/c\/\d+/g);
      expect([...new Set(links)]).toEqual(['t.me/c/1000000700']);
    }
  });
});
