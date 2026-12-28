import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { createBriefTick } from '../../src/brief/schedule';
import { formatFillCounts } from '../../src/cli/positionsDryRun';
import { inviteRight } from '../../src/linear/peopleFacts';
import { People, type Person } from '../../src/people';
import { dryFill } from '../../src/positions/live';
import type { Position, PositionCountry, PositionRank, PositionTeam, TitledPlace } from '../../src/positions/types';
import { questionRole } from '../../src/questions/roles';
import { parseDepartments, type DepartmentsConfig } from '../../src/reminders/departments';
import { loadSummaryRoles } from '../../src/summaries/chatSummaries';
import { post, signed, startChatServer, type Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { FakeNotion, notionPage } from '../helpers/fakeNotion';
import { createHarness, GROUP_ID, MINUTE, PEOPLE, TG, type Harness, type HarnessOptions } from '../helpers/harness';
import { MemoryStore } from '../helpers/memoryStore';
import { privateText } from '../helpers/telegram';

// Who has which rights, on an invented register with every kind of entry, asked the way the bot asks.

const UK_GROUP = -1001000000778;
const DE_MEMBERS = -1001000000400;

const AMINA = TG.amina.id; // the owner and Global chairperson
const BEK = TG.bek.id; // an executive with a department
const DILNOZA = TG.dilnoza.id; // an executive with a department, in no group
const UMA = 7101; // leads the UK
const NURA = 7102; // an executive without a department
const GIO = 7103; // a Global executive
const OLIM = 7104; // an officer by departments.json
const NODIRA = 7105; // an officer by the Structure page
const RUSTAM = 7106; // a Global role without being an executive
const LENA = 7107; // leads Germany
const TWIN = 7108; // an officer of two teams of one country
const MEMBER = TG.member.id;
const STRANGER = TG.stranger.id;

const MORE: Person[] = [
  { name: 'Uma', telegramId: UMA, linearEmail: 'uma@uzsu.example' },
  { name: 'Nura', telegramId: NURA, linearEmail: 'nura@uzsu.example' },
  { name: 'Gio', telegramId: GIO, linearEmail: 'gio@uzsu.example' },
  { name: 'Olim', telegramId: OLIM, linearEmail: 'olim@uzsu.example' },
  { name: 'Lena', telegramId: LENA, linearEmail: 'lena@uzsu.example' },
];
const EVERYBODY = new People([...PEOPLE.all, ...MORE]);

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'uk-exec', chatId: UK_GROUP, country: 'UK', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  // The exec list names the leaders in the other order than the list of leaders.
  exec: [AMINA, BEK, DILNOZA, NURA, GIO, LENA, UMA],
  brief: [AMINA, BEK],
  mail: new Map(),
  owner: AMINA,
  members: { dailyRequests: 200, maxAnswerTokens: 400 },
  leaders: [
    { telegramId: UMA, country: 'UK' },
    { telegramId: LENA, country: 'DE' },
  ],
  globalRoles: [
    { telegramId: AMINA, level: 'chairperson', team: 'leadership' },
    { telegramId: GIO, level: 'executive', team: 'strategy' },
    { telegramId: RUSTAM, level: 'executive', team: 'infocom' },
  ],
};

const DEPARTMENTS: DepartmentsConfig = parseDepartments(
  {
    groups: [
      {
        chatId: GROUP_ID,
        boards: [{ workspace: 'DE_OPS', team: 'OPS' }],
        departments: [
          { key: 'de_it', name: 'IT', emoji: 'x', topicId: 11, members: ['bek@uzsu.example'] },
          { key: 'de_infocom', name: 'InfoCom', emoji: 'x', topicId: 12, members: ['dilnoza@uzsu.example'] },
          { key: 'de_operations', name: 'Operations', emoji: 'x', topicId: 13, members: ['olim@uzsu.example'] },
        ],
      },
    ],
  },
  GROUP_ID,
  [GROUP_ID, UK_GROUP],
);

/** The group each person writes in, if any. */
const HOME: ReadonlyMap<number, number> = new Map([
  ...[AMINA, BEK, NURA, GIO, LENA, OLIM, RUSTAM].map((userId) => [userId, GROUP_ID] as const),
  ...[UMA, NODIRA, TWIN].map((userId) => [userId, UK_GROUP] as const),
  [MEMBER, DE_MEMBERS],
]);

const NAMES: ReadonlyMap<string, number> = new Map(Object.entries({ AMINA, BEK, DILNOZA, UMA, NURA, GIO, OLIM, NODIRA, RUSTAM, LENA, TWIN, MEMBER, STRANGER }));

function join(h: Harness): void {
  h.tg.setStatus(GROUP_ID, MEMBER, 'left');
  for (const [userId, chatId] of HOME) h.tg.setStatus(chatId, userId, 'member');
}

/** The people register and the Structure pages, as the bot holds them before its first start with positions. */
async function known(h: Harness): Promise<void> {
  for (const [name, telegramId] of [['Bek', BEK], ['Nodira Testova', NODIRA], ['Twin Testov', TWIN]] as const) {
    await h.rawStore.insertRegisterPerson({ name, telegramId, source: 'card', now: h.now.value, ...(telegramId === BEK ? { country: 'DE' as const } : {}) });
  }
  const officer = (name: string, team: 'operations' | 'it' | 'infocom') => ({ name, branch: 'UK' as const, team, role: 'Officer', level: 'officer' as const, toConfirm: false });
  await h.rawStore.replaceStructureRoles('DE', [{ name: 'Bek', branch: 'DE', team: 'it', role: 'IT Executive', level: 'executive', toConfirm: false }], h.now.value, h.now.value);
  await h.rawStore.replaceStructureRoles('UK', [officer('Nodira Testova', 'operations'), officer('Twin Testov', 'it'), officer('Twin Testov', 'infocom')], h.now.value, h.now.value);
}

const OPTIONS: HarnessOptions = { register: REGISTER, departments: DEPARTMENTS, people: MORE };

/** A bot before its first load of the positions. */
async function bot(options: Partial<HarnessOptions> = {}): Promise<Harness> {
  const h = await createHarness({ ...OPTIONS, ...options });
  join(h);
  if (options.store === undefined) await known(h);
  return h;
}

/** The start as main.ts runs it. */
async function start(options: Partial<HarnessOptions> = {}): Promise<Harness> {
  const h = await bot(options);
  await h.app.positions.load();
  await h.app.positions.fill();
  return h;
}

/** The same bot after a restart, on the same database and chats. */
const restart = (h: Harness, options: Partial<HarnessOptions> = {}): Promise<Harness> => start({ store: h.rawStore, clock: h.now, world: h.tg.world, ...options });

/** Everything somebody may do, in words. */
async function may(h: Harness, userId: number): Promise<string> {
  const { access, register } = h.app;
  const home = HOME.get(userId);
  const leads = (register.leaders ?? []).filter(({ telegramId }) => telegramId === userId).map(({ country }) => country);
  const global = (register.globalRoles ?? []).filter(({ telegramId }) => telegramId === userId).map(({ level }) => level);
  const linear: string[] = [];
  for (const workspace of ['DE_OPS', 'UK_OPS']) {
    const right = await inviteRight({ access: register, people: EVERYBODY, store: h.rawStore }, userId, workspace, null);
    if (right.allowed) linear.push(workspace.slice(0, 2));
  }
  return [
    (await access.tier(userId, { fresh: true })).kind,
    ...(home === undefined ? [] : [`in group ${(await access.tier(userId, { chatId: home, fresh: true })).kind}`]),
    ...((await access.officerIn(userId, userId, { fresh: true })) ? ['reads Linear'] : []),
    `asks as ${(await questionRole(access, userId))?.rank ?? 'nobody'}`,
    ...(register.exec.includes(userId) ? ['on the exec list'] : []),
    ...(leads.length === 0 ? [] : [`leads ${leads.join()}`]),
    ...(global.length === 0 ? [] : [`Global ${global.join()}`]),
    ...(linear.length === 0 ? [] : [`invites in ${linear.join()}`]),
  ].join(', ');
}

async function mayAll(h: Harness): Promise<Record<string, string>> {
  const rows: Record<string, string> = {};
  for (const [name, userId] of NAMES) rows[name] = await may(h, userId);
  return rows;
}

const EXEC = 'exec, in group exec, asks as exec, on the exec list';
const OFFICER = 'officer, in group officer, reads Linear, asks as officer';

/** The rights of the files, which the positions must leave as they are. */
const TODAY: Record<string, string> = {
  // The owner leads everywhere.
  AMINA: 'exec, in group exec, asks as leadership, on the exec list, Global chairperson, invites in DE,UK',
  BEK: `${EXEC}, invites in DE`,
  DILNOZA: 'none, asks as member, on the exec list',
  UMA: 'exec, in group exec, asks as leadership, on the exec list, leads UK, invites in UK',
  NURA: EXEC,
  GIO: `${EXEC}, Global executive`,
  OLIM: OFFICER,
  NODIRA: OFFICER,
  RUSTAM: `${OFFICER}, Global executive`,
  LENA: 'exec, in group exec, asks as leadership, on the exec list, leads DE, invites in DE',
  TWIN: OFFICER,
  MEMBER: 'member, in group member, asks as member',
  STRANGER: 'none, asks as member',
};

/** The one row of somebody whose last position was taken, in the DE exec group and no member group. */
const NOTHING = 'none, in group none, asks as member';

const place = (country: PositionCountry, rank: PositionRank, team: PositionTeam | null = 'it'): TitledPlace => ({ country, rank, team, title: null });

async function claim(h: Harness, userId: number, wish: TitledPlace): Promise<string> {
  const claimed = await h.app.positionDesk.claim(userId, wish);
  if (claimed.outcome !== 'claimed') throw new Error(`not claimed: ${claimed.outcome}`);
  return claimed.position.id;
}

async function confirmed(h: Harness, deciderId: number, userId: number, wish: TitledPlace): Promise<void> {
  expect(await h.app.positionDesk.confirm(deciderId, await claim(h, userId, wish))).toMatchObject({ outcome: 'confirmed' });
}

async function positionOf(h: Harness, userId: number, rank: PositionRank, country: PositionCountry): Promise<Position> {
  const found = (await h.rawStore.positions.of(userId)).find((position) => position.rank === rank && position.country === country && position.state === 'confirmed');
  if (found === undefined) throw new Error('no such position');
  return found;
}

async function end(h: Harness, deciderId: number, userId: number, rank: PositionRank, country: PositionCountry): Promise<void> {
  expect(await h.app.positionDesk.end(deciderId, (await positionOf(h, userId, rank, country)).id)).toEqual({ outcome: 'ended' });
}

const rows = async (h: Harness): Promise<Position[]> => (await h.rawStore.positions.all()).sort((a, b) => a.id.localeCompare(b.id));

/** The recipients the brief job of main.ts sends today's brief to. */
async function briefed(h: Harness, recipients: number[], on = true, atBuild: () => void = () => undefined): Promise<number[]> {
  const sent: number[] = [];
  const tick = createBriefTick({
    // Job rows of its own, so that every call is the first of its day.
    store: new MemoryStore(),
    clock: () => h.now.value,
    logger: h.logger,
    hour: 8,
    recipients,
    build: () => {
      atBuild();
      return Promise.resolve({ message: { summary: 'brief', details: [], linearUrl: null }, card: { markdown: 'brief' }, counts: { overdue: 0, dueToday: 0, dueSoon: 0, stuck: 0, pulls: 0, failingCi: 0, healthDown: 0 }, tasksRead: true });
    },
    send: (recipientId) => {
      sent.push(recipientId);
      return Promise.resolve();
    },
    register: on ? h.app.register : { on: false, positions: h.app.register.positions },
    access: h.app.access,
  });
  await tick();
  return sent;
}

const commands = (h: Harness, userId: number): string[] => (h.tg.commands[`chat:${userId}`] ?? []).map(({ command }) => command);

let server: Started | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
  vi.restoreAllMocks();
});

describe('the first filling', () => {
  it('leaves every person the rights of the files, person by person, before it, after it and after a second one', async () => {
    const h = await bot();
    expect(await mayAll(h)).toEqual(TODAY);

    await h.app.positions.load();
    expect(await mayAll(h)).toEqual(TODAY);

    expect(await h.app.positions.fill()).toEqual({ added: { leadership: 3, executive: 4, officer: 2, member: 0 }, ended: 0, unplaced: 2 });
    expect(await mayAll(h)).toEqual(TODAY);

    expect(await h.app.positions.fill()).toEqual({ added: { leadership: 0, executive: 0, officer: 0, member: 0 }, ended: 0, unplaced: 2 });
    expect(await mayAll(h)).toEqual(TODAY);
    expect(h.app.register.leaders).toEqual([
      { telegramId: UMA, country: 'UK' },
      { telegramId: LENA, country: 'DE' },
    ]);
  });

  it('is counted by the dry run, every place once and officers of two teams as unplaced, nothing written, and the filling writes the same', async () => {
    // The files name the chairperson twice, under two teams, and an executive in two departments of one team.
    const register: AccessRegister = { ...REGISTER, globalRoles: [...REGISTER.globalRoles!, { telegramId: AMINA, level: 'chairperson', team: 'strategy' }] };
    const departments: DepartmentsConfig = {
      ...DEPARTMENTS,
      groups: DEPARTMENTS.groups.map((group) => ({ ...group, departments: [...group.departments, { key: 'de_it_web', name: 'Web IT', emoji: 'x', topicId: 14, members: ['bek@uzsu.example'] }] })),
    };
    const h = await bot({ register, departments });

    const counts = await dryFill({ register, people: EVERYBODY, departments }, h.rawStore);

    expect(formatFillCounts(counts)).toBe(
      'dry run (nothing written; the start writes these)\n' +
        'positions to add: leadership 3, executive 4, officer 2, member 0\n' +
        'positions to end, no longer in the files: 0\n' +
        'without a clear country or team, rights unchanged: 2\n',
    );
    expect(await h.rawStore.positions.all()).toEqual([]);
    await h.app.positions.load();
    expect(await h.app.positions.fill()).toEqual({ added: { leadership: 3, executive: 4, officer: 2, member: 0 }, ended: 0, unplaced: 2 });
  });

  it('changes nothing at a second start, and brings back nobody whose position was ended or replaced by a higher one', async () => {
    const h = await start();
    await confirmed(h, LENA, OLIM, place('DE', 'executive', 'operations'));
    await end(h, AMINA, BEK, 'executive', 'DE');
    const before = await rows(h);
    expect(before.filter(({ userId }) => userId === OLIM).map(({ rank, state, endedWhy }) => `${rank} ${state} ${endedWhy}`).sort()).toEqual(['executive confirmed null', 'officer ended promoted']);

    const again = await restart(h);

    expect(await rows(again)).toEqual(before);
    expect(await may(again, BEK)).toBe(NOTHING);
  });

  it('ends the positions of people the files no longer name, which before that give nothing and answer no claim', async () => {
    const h = await start();
    const without: AccessRegister = { ...REGISTER, exec: REGISTER.exec.filter((userId) => userId !== BEK), leaders: [{ telegramId: UMA, country: 'UK' }] };

    const later = await bot({ store: h.rawStore, clock: h.now, world: h.tg.world, register: without });
    await later.app.positions.load();

    expect(await may(later, LENA)).toBe(EXEC);
    expect(await may(later, BEK)).toBe(OFFICER);
    expect(await later.app.positionDesk.claim(LENA, place('DE', 'leadership', null))).toMatchObject({ outcome: 'claimed' });
    expect(await later.app.positions.fill()).toMatchObject({ ended: 2 });
    const unlisted = (await rows(later)).filter(({ endedWhy }) => endedWhy === 'unlisted');
    expect(unlisted.map(({ userId, rank, endedBy }) => [userId, rank, endedBy]).sort()).toEqual([
      [BEK, 'executive', null],
      [LENA, 'leadership', null],
    ]);
  });
});

describe('a claimed position', () => {
  it('gives nothing to anybody, whatever it claims, also after a restart', async () => {
    const h = await start();
    for (const [userId, wish] of [
      [STRANGER, place('Global', 'leadership', null)],
      [MEMBER, place('DE', 'executive')],
      [OLIM, place('DE', 'executive', 'operations')],
      [NODIRA, place('UK', 'leadership', null)],
      [BEK, place('DE', 'leadership', null)],
      [NURA, place('Global', 'executive')],
    ] as const) {
      await claim(h, userId, wish);
    }

    expect(await mayAll(h)).toEqual(TODAY);
    expect(await mayAll(await restart(h))).toEqual(TODAY);
  });
});

describe('an ended position, while the files still name the person', () => {
  it('takes the rights at once in Telegram, the app, the brief, the summaries, the menus and Linear', async () => {
    server = await startChatServer({ register: REGISTER, departments: DEPARTMENTS, people: MORE });
    const { h, port } = server;
    join(h);
    await known(h);
    await h.app.positions.load();
    await h.app.positions.fill();
    await h.app.syncMenus();
    const ask = async (clientId: string) => (await post(port, 'send', { initData: signed(h, BEK), text: 'hello', clientId })).status;
    h.model.script(text('Hello.'), text('Hello.'));
    expect(await ask('client-0001')).toBe(200);
    expect(await briefed(h, [AMINA, BEK])).toEqual([AMINA, BEK]);
    expect(await loadSummaryRoles(h.rawStore, h.app.register, BEK)).toEqual([{ branch: 'DE', team: 'it', level: 'executive', role: 'IT Executive', toConfirm: false }]);
    expect(commands(h, BEK)).toContain('help');
    const asked = h.model.requests.length;

    await end(h, AMINA, BEK, 'executive', 'DE');
    await h.app.idle();

    expect(REGISTER.exec).toContain(BEK);
    expect(await may(h, BEK)).toBe(NOTHING);
    await h.send(privateText(TG.bek, 'hello'));
    expect(await ask('client-0002')).toBe(403);
    expect(h.model.requests).toHaveLength(asked);
    expect(await briefed(h, [AMINA, BEK])).toEqual([AMINA]);
    expect(await loadSummaryRoles(h.rawStore, h.app.register, BEK)).toEqual([]);
    expect(commands(h, BEK)).toEqual(['start', 'skills', 'whatsnew']);
  });

  it('takes the Global role and the Notion pages of every branch from a Global executive', async () => {
    const h = await start({ notionSources: [{ workspace: 'UK', notion: new FakeNotion() }] });
    await h.rawStore.insertRegisterPerson({ name: 'Gio', telegramId: GIO, country: 'Global', source: 'card', now: h.now.value });
    expect(await h.app.answerDeps.notionView!.reads(GIO)).toBe(true);

    await end(h, AMINA, GIO, 'executive', 'Global');

    expect(await may(h, GIO)).toBe(NOTHING);
    expect(await h.app.answerDeps.notionView!.reads(GIO)).toBe(false);
  });

  it('takes what names the holder in that country, which no position elsewhere keeps and a new one gives back only as far as it says', async () => {
    const h = await start({ notionSources: [{ workspace: 'DE', notion: new FakeNotion() }] });
    await h.rawStore.insertRegisterPerson({ name: 'Gio', telegramId: GIO, country: 'DE', source: 'card', now: h.now.value });
    await confirmed(h, AMINA, BEK, place('UK', 'member'));

    await end(h, AMINA, BEK, 'executive', 'DE');

    expect(await loadSummaryRoles(h.rawStore, h.app.register, BEK)).toEqual([]);
    expect(await h.app.answerDeps.notionView!.reads(BEK)).toBe(false);

    await confirmed(h, AMINA, BEK, place('DE', 'officer'));

    // The Structure page says executive, the new position officer.
    expect(await loadSummaryRoles(h.rawStore, h.app.register, BEK)).toEqual([]);
    expect(await h.app.answerDeps.notionView!.reads(BEK)).toBe(true);

    // Linear: somebody who stays an executive of Global loses the country the register names.
    await confirmed(h, LENA, GIO, place('DE', 'executive', 'strategy'));
    expect(await may(h, GIO)).toBe(`${EXEC}, Global executive, invites in DE`);

    await end(h, LENA, GIO, 'executive', 'DE');

    expect(await may(h, GIO)).toBe(`${EXEC}, Global executive`);

    // Neither a member nor an officer position there brings back what an executive may.
    for (const rank of ['member', 'officer'] as const) {
      await confirmed(h, LENA, GIO, place('DE', rank, 'strategy'));
      expect(await may(h, GIO)).toBe(`${EXEC}, Global executive`);
    }
  });

  it('opens the exec pages of a branch again only to an executive position there', async () => {
    const notion = new FakeNotion();
    notion.pages = [notionPage('plan', '2026-11-01T10:00:00.000Z', 'Plan'), notionPage('accounts', '2026-11-01T10:00:00.000Z', 'Access register')];
    const h = await start({ notionSources: [{ workspace: 'DE', notion }] });
    h.tg.setStatus(UK_GROUP, BEK, 'member');
    await confirmed(h, UMA, BEK, place('UK', 'executive'));
    // The plan is for everybody of the branch, the access register for its execs.
    const opened = (): Promise<string[]> =>
      Promise.all(
        ['plan', 'accounts'].map(async (id) => {
          const found = await h.app.answerDeps.notionView!.opens({ userId: BEK, rank: 'exec' }, id);
          return typeof found === 'string' ? found : found.state;
        }),
      );
    expect(await opened()).toEqual(['ok', 'ok']);

    await end(h, LENA, BEK, 'executive', 'DE');
    await confirmed(h, LENA, BEK, place('DE', 'member'));

    expect(await opened()).toEqual(['ok', 'closed']);

    await confirmed(h, LENA, BEK, place('DE', 'executive'));

    expect(await opened()).toEqual(['ok', 'ok']);
  });

  it('takes nothing beyond its country and team: other Global roles of the files stand, and an officer stays one through the group of another', async () => {
    // "other" is no team a Global position could name, so the role stays in the files alone. Gio has two Global teams.
    const h = await start({ register: { ...REGISTER, globalRoles: [...REGISTER.globalRoles!, { telegramId: BEK, level: 'executive', team: 'other' }, { telegramId: GIO, level: 'executive', team: 'it' }] } });
    h.tg.setStatus(GROUP_ID, UMA, 'member');
    expect(await may(h, BEK)).toBe(`${EXEC}, Global executive, invites in DE`);

    await end(h, LENA, BEK, 'executive', 'DE');
    await end(h, AMINA, UMA, 'leadership', 'UK');

    expect(await may(h, BEK)).toBe(`${EXEC}, Global executive`);
    expect(await may(h, UMA)).toBe('officer, in group none, reads Linear, asks as officer');

    const teams = async (): Promise<string[]> => (await loadSummaryRoles(h.rawStore, h.app.register, GIO)).map(({ team }) => team);
    const endGlobal = async (team: PositionTeam): Promise<void> => {
      const { id } = (await h.rawStore.positions.of(GIO)).find((position) => position.team === team)!;
      expect(await h.app.positionDesk.end(AMINA, id)).toEqual({ outcome: 'ended' });
    };
    expect(await teams()).toEqual(['strategy', 'it']);

    await endGlobal('it');

    expect(await teams()).toEqual(['strategy']);

    await endGlobal('strategy');

    expect(await teams()).toEqual([]);
    expect(await may(h, GIO)).toBe(NOTHING);
  });

  it('holds back the brief of an executive whose position ends while Telegram is asked for the last time', async () => {
    const h = await start();
    const ending: Promise<void>[] = [];
    const atBuild = (): void => {
      h.tg.onCall = (method) => {
        if (method !== 'getChatMember') return;
        h.tg.onCall = null;
        ending.push(end(h, AMINA, BEK, 'executive', 'DE'));
        return ending[0];
      };
    };

    expect(await briefed(h, [BEK], true, atBuild)).toEqual([]);
    expect(ending).toHaveLength(1);
    await Promise.all(ending);
    expect(await may(h, BEK)).toBe(NOTHING);
  });

  it('takes the brief from an exec also without config/access.json', async () => {
    const h = await createHarness();
    await h.app.positions.load();
    await h.app.positions.fill();
    const desk = h.app.positionDesk;
    const id = await claim(h, BEK, place('DE', 'executive'));
    // Without access.json nobody is the owner or a leader, so the position is written as the desk would write it.
    expect(await desk.confirm(AMINA, id)).toEqual({ outcome: 'refused' });
    await h.app.positions.locked([BEK], async (positions) => {
      await positions.change(id, { state: 'confirmed', decidedBy: AMINA, decidedAt: h.now.value, since: '2026-11-08' });
      await positions.change(id, { state: 'ended', endedBy: AMINA, endedAt: h.now.value, endedWhy: 'removed' });
    });

    expect(await briefed(h, [AMINA, BEK], false)).toEqual([AMINA]);
  });

  it('never takes anything from the owner', async () => {
    const h = await start();
    const id = (await positionOf(h, AMINA, 'leadership', 'Global')).id;
    await h.app.positions.locked([AMINA], (positions) => positions.change(id, { state: 'ended', endedBy: LENA, endedAt: h.now.value, endedWhy: 'removed' }));

    expect(await may(h, AMINA)).toBe(TODAY.AMINA);
    expect(await may(await restart(h), AMINA)).toBe(TODAY.AMINA);
  });
});

describe('a database that cannot be read', () => {
  it('gives nobody more: ended stays ended, whoever\'s rights are uncertain has only what a members group gives, the others keep theirs, and a start fails', async () => {
    const h = await start();
    await end(h, AMINA, BEK, 'executive', 'DE');
    await confirmed(h, LENA, OLIM, place('DE', 'executive', 'operations'));
    const promoted = `${EXEC}, invites in DE`;
    await h.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: OLIM, country: 'DE', source: 'card', now: h.now.value });
    expect(await may(h, OLIM)).toBe(promoted);
    // An exec of the files whom the register puts in the UK and a claimed position makes a leader of Germany.
    await h.rawStore.insertRegisterPerson({ name: 'Nura', telegramId: NURA, country: 'UK', source: 'card', now: h.now.value });
    await confirmed(h, AMINA, NURA, place('DE', 'leadership', null));
    const leading = 'exec, in group exec, asks as leadership, on the exec list, leads DE, invites in DE';
    expect(await may(h, NURA)).toBe(leading);
    const invitesOlim = () => inviteRight({ access: h.app.register, people: EVERYBODY, store: h.rawStore }, LENA, 'DE_OPS', { email: 'olim@uzsu.example', userId: null });
    // What the members group gives never came from a position.
    h.tg.setStatus(DE_MEMBERS, NURA, 'member');

    const reads = vi.spyOn(h.rawStore.positions, 'all').mockRejectedValue(new Error('database unavailable'));
    await h.app.positions.refresh();

    expect(await may(h, NURA)).toBe('member, in group none, asks as nobody');
    expect(await invitesOlim()).toEqual({ allowed: false, reason: 'unknown_rank' });
    expect(await may(h, BEK)).toBe(NOTHING);
    expect(await may(h, OLIM)).toBe('none, in group none, asks as nobody');
    expect(await may(h, LENA)).toBe(TODAY.LENA);
    const next = await bot({ store: h.rawStore, clock: h.now, world: h.tg.world });
    await expect(next.app.positions.load()).rejects.toThrow('database unavailable');

    reads.mockRestore();
    await h.app.positions.refresh();
    expect(await may(h, OLIM)).toBe(promoted);
    expect(await may(h, NURA)).toBe(leading);
    expect(await invitesOlim()).toEqual({ allowed: true });
    expect(await may(h, BEK)).toBe(NOTHING);
  });

  it('has an invitee looked up in the register only while somebody\'s rights are in doubt', async () => {
    const h = await start();
    // Somebody only the register knows by the address, an executive by a claim alone.
    await h.rawStore.insertRegisterPerson({ name: 'Sardor Testov', telegramId: STRANGER, email: 'sardor@uzsu.example', source: 'card', now: h.now.value });
    await confirmed(h, LENA, STRANGER, place('DE', 'executive'));
    const invites = (email: string, userId: string | null = null) => inviteRight({ access: h.app.register, people: EVERYBODY, store: h.rawStore }, LENA, 'DE_OPS', { email, userId });
    // A register that fails on whoever is invited stops nothing.
    const find = h.rawStore.findRegisterPersonByContact.bind(h.rawStore);
    const lookups = vi
      .spyOn(h.rawStore, 'findRegisterPersonByContact')
      .mockImplementation((contact) => ('linearId' in contact || ('email' in contact && contact.email === 'new@uzsu.example') ? Promise.reject(new Error('register unavailable')) : find(contact)));
    expect(await invites('new@uzsu.example', 'DE_OPS:new')).toEqual({ allowed: true });
    lookups.mockRestore();

    vi.spyOn(h.rawStore.positions, 'all').mockRejectedValue(new Error('database unavailable'));
    await h.app.positions.refresh();

    expect(await invites('sardor@uzsu.example')).toEqual({ allowed: false, reason: 'unknown_rank' });
  });

  it.each(['fails', 'ends'] as const)('changes nothing by a read that %s after a newer one has worked', async (how) => {
    const h = await start();
    await confirmed(h, LENA, OLIM, place('DE', 'executive', 'operations'));
    let finish!: () => void;
    const held = new Promise<Position[]>((resolve, reject) => {
      finish = how === 'fails' ? () => reject(new Error('database unavailable')) : () => resolve([]);
    });
    const reads = vi.spyOn(h.rawStore.positions, 'all').mockImplementationOnce(() => held);

    const older = h.app.positions.refresh();
    await h.app.positions.refresh();
    // A further read of the older one would fail.
    reads.mockRejectedValue(new Error('database unavailable'));
    finish();
    await older;

    expect(await may(h, OLIM)).toBe(`${EXEC}, invites in DE`);
  });

  it('leaves somebody no more than the smaller of both states after a write whose end is unknown, until a read works', async () => {
    const h = await start();
    const { id } = await positionOf(h, BEK, 'executive', 'DE');
    const store = h.rawStore.positions;
    const write = store.locked.bind(store);
    let reads: { mockRestore(): void } | undefined;
    // The write is stored, its answer is lost and the read after it fails.
    vi.spyOn(store, 'locked').mockImplementationOnce(async (userIds, work) => {
      await write(userIds, work);
      reads = vi.spyOn(store, 'all').mockRejectedValue(new Error('database unavailable'));
      throw new Error('connection lost');
    });

    await expect(h.app.positionDesk.end(AMINA, id)).rejects.toThrow('connection lost');

    expect(await may(h, BEK)).toBe('none, in group none, asks as nobody');
    expect(await may(h, LENA)).toBe(TODAY.LENA);
    expect(await may(h, AMINA)).toBe(TODAY.AMINA);
    reads!.mockRestore();
    await h.app.positions.refresh();
    expect(await may(h, BEK)).toBe(NOTHING);
  });
});

describe('an executive by a claim', () => {
  it('is one, and decides, only through an exec group of the own country', async () => {
    const h = await start();
    await confirmed(h, UMA, OLIM, place('UK', 'executive'));
    const theirs = await claim(h, STRANGER, place('UK', 'officer'));

    expect(await may(h, OLIM)).toBe(`${OFFICER}, on the exec list`);
    expect(await h.app.positionDesk.confirm(OLIM, theirs)).toEqual({ outcome: 'refused' });

    h.tg.setStatus(UK_GROUP, OLIM, 'member');
    h.now.value = new Date(h.now.value.getTime() + MINUTE);

    expect((await h.app.access.tier(OLIM, { fresh: true })).kind).toBe('exec');
    expect(await h.app.positionDesk.confirm(OLIM, theirs)).toMatchObject({ outcome: 'confirmed', position: { userId: STRANGER, state: 'confirmed', decidedBy: OLIM } });

    // Being an exec through the group of another country gives a claimed position nothing.
    await confirmed(h, UMA, BEK, place('UK', 'executive'));
    expect(await may(h, BEK)).toBe(`${EXEC}, invites in DE`);

    // In the exec chat of a country, only what counts there makes somebody an exec.
    const inChat = async (userId: number, chatId: number): Promise<string[]> => [
      await h.app.access.execStatusIn(userId, chatId, { fresh: true }),
      (await h.app.access.tier(userId, { chatId, fresh: true })).kind,
    ];
    await confirmed(h, LENA, MEMBER, place('DE', 'executive'));
    await confirmed(h, UMA, MEMBER, place('UK', 'executive'));
    h.tg.setStatus(GROUP_ID, MEMBER, 'member');
    expect(await inChat(MEMBER, GROUP_ID)).toEqual(['allowed', 'exec']);
    expect(await inChat(MEMBER, UK_GROUP)).toEqual(['denied', 'member']);

    h.tg.setStatus(UK_GROUP, MEMBER, 'member');
    h.tg.setStatus(GROUP_ID, MEMBER, 'left');
    expect(await inChat(MEMBER, GROUP_ID)).toEqual(['denied', 'member']);
    expect(await inChat(MEMBER, UK_GROUP)).toEqual(['allowed', 'exec']);

    // A Global position counts through any exec group, and the files name no country.
    await confirmed(h, AMINA, NODIRA, place('Global', 'executive'));
    expect(await inChat(NODIRA, GROUP_ID)).toEqual(['allowed', 'exec']);
    expect(await inChat(BEK, UK_GROUP)).toEqual(['allowed', 'exec']);
  });
});

describe('an executive who is not in people.json', () => {
  it('is called what the people register calls them, and never what people.json calls somebody else', async () => {
    const h = await start();
    await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: STRANGER, source: 'card', now: h.now.value });
    for (const userId of [NODIRA, STRANGER]) {
      h.tg.setStatus(UK_GROUP, userId, 'member');
      await confirmed(h, UMA, userId, place('UK', 'executive', 'operations'));
    }

    const called = async (userId: number) => h.app.access.allowedPerson(userId);

    expect(await called(NODIRA)).toEqual({ telegramId: NODIRA, name: 'Nodira Testova' });
    expect(await called(STRANGER)).toEqual({ telegramId: STRANGER, name: 'UzSU executive' });
  });

  it('lists the tasks of the linked Linear account for "me", whatever address the register has, and none without a link', async () => {
    const h = await start();
    h.tg.setStatus(UK_GROUP, NODIRA, 'member');
    await confirmed(h, UMA, NODIRA, place('UK', 'executive', 'operations'));
    h.linear.users.push({ id: 'lu-nodira', name: 'Nodira T.', email: 'nodira@linear.example' });
    Object.assign(h.linear.issues.find(({ identifier }) => identifier === 'IT-7')!, { assigneeId: 'lu-nodira', assigneeName: 'Nodira T.', assigneeEmail: 'nodira@linear.example' });
    const own = (await h.rawStore.findRegisterPersonByContact({ telegramId: NODIRA }))!;
    const mine = async (): Promise<unknown> => {
      const asked = h.model.requests.length;
      h.model.script(tool('list_issues', { assignee: 'me' }), text('Done.'));
      await h.send(privateText({ id: NODIRA, is_bot: false, first_name: 'Nodira' }, 'my tasks'));
      const answer = JSON.parse(h.model.toolResults(asked + 1)[0]!.content as string) as { issues?: { identifier: string }[]; error?: string };
      return answer.issues?.map(({ identifier }) => identifier) ?? answer.error;
    };

    await h.rawStore.fillRegisterPerson(own.id, { email: 'nodira@linear.example' }, h.now.value);
    expect(await mine()).toBe('No person for you in the people register; give a person name, "unassigned", or leave assignee out.');
    await h.rawStore.fillRegisterPerson(own.id, { linearId: 'lu-nodira' }, h.now.value);
    expect(await mine()).toEqual(['IT-7']);

    // Bek has tasks of his own; an exec writes his address on the entry.
    const actionId = '3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f601';
    await h.rawStore.createPending({ id: actionId, telegramUserId: UMA, chatId: UK_GROUP, kind: 'update_person', payload: {}, createdAt: h.now.value, expiresAt: new Date(h.now.value.getTime() + MINUTE) });
    await h.rawStore.claimPending(actionId, h.now.value);
    expect(await h.rawStore.applyRegisterChange({ actionId, personId: own.id, before: {}, after: { email: 'bek@uzsu.example' }, updatedBy: UMA, now: h.now.value })).toBe('done');
    expect(await mine()).toEqual(['IT-7']);
  });
});

describe('an executive the files could not place', () => {
  it('gets the country the leadership places them in, and loses everything when that position ends', async () => {
    const h = await start();

    await confirmed(h, LENA, NURA, place('DE', 'executive', 'strategy'));
    // Placing them says which country is theirs.
    expect(await may(h, NURA)).toBe(`${EXEC}, invites in DE`);
    expect((await h.rawStore.positions.of(NURA)).map(({ country, team, state }) => `${country} ${team} ${state}`)).toEqual(['DE strategy confirmed']);

    await end(h, LENA, NURA, 'executive', 'DE');
    expect(await may(h, NURA)).toBe(NOTHING);
  });
});

