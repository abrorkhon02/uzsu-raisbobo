import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AccessGroup, AccessRegister } from '../../src/accessRegister';
import { People } from '../../src/people';
import { cachedNames, firstPlace, peopleDirectory, personKey, structurePage, type DirectoryRequest, type DirectorySources } from '../../src/positions/directory';
import { LivePositions } from '../../src/positions/live';
import type { PeoplePageAnswer } from '../../src/positions/structurePlaces';
import type { Position, PositionCountry, PositionRank, PositionTeam } from '../../src/positions/types';
import type { DepartmentsConfig } from '../../src/reminders/departments';
import type { StructureRoleInput } from '../../src/store/types';
import { MemoryStore } from '../helpers/memoryStore';

const NOW = new Date('2026-12-28T10:00:00.000Z');
const TOKEN = 'test-bot-token';
const OWNER = 5_000_000_001;
const MALIKA = 6_000_000_001;
const AZIZ = 6_000_000_002;
const NODIRA = 6_000_000_003;
const SARDOR = 6_000_000_004;
const LOLA = 6_000_000_005;
const KAMILA = 6_000_000_006;
const GONE = 6_000_000_007;

let store: MemoryStore;
let people: People;
let exec: number[];
let groups: AccessGroup[];
let departments: DepartmentsConfig | null;
let telegram: Map<number, string>;

beforeEach(() => {
  store = new MemoryStore();
  people = new People([{ name: 'Owner Person', telegramId: OWNER, linearEmail: 'owner@example.org' }]);
  exec = [];
  groups = [];
  departments = null;
  telegram = new Map();
});

type At = [country: PositionCountry, rank: PositionRank, team: PositionTeam | null];

async function position(userId: number, [country, rank, team]: At, extra: Partial<Position> = {}): Promise<string> {
  const row: Position = {
    id: randomUUID(),
    userId,
    country,
    rank,
    team,
    title: null,
    state: 'confirmed',
    source: 'claim',
    claimedBy: userId,
    claimedAt: NOW,
    decidedBy: OWNER,
    decidedAt: NOW,
    since: '2026-12-01',
    endedBy: null,
    endedAt: null,
    endedWhy: null,
    adjusts: null,
    ...extra,
  };
  await store.positions.locked([userId], (positions) => positions.add(row));
  return row.id;
}

async function live(): Promise<LivePositions> {
  const files: AccessRegister = { on: true, groups, exec, brief: [], mail: new Map(), members: null, owner: OWNER };
  const positions = new LivePositions({ files, people, departments, store, clock: () => NOW, logger: pino({ level: 'silent' }), execGroupsOf: () => Promise.resolve([]) });
  await positions.load();
  return positions;
}

const sources = (positions: LivePositions): DirectorySources => ({
  positions,
  store,
  people,
  groups,
  departments,
  telegramName: (userId) => Promise.resolve(telegram.get(userId) ?? null),
  botToken: TOKEN,
});

const build = async (request: Partial<DirectoryRequest> = {}) => peopleDirectory(sources(await live()), { viewer: OWNER, ...request });
const names = async (): Promise<string[]> => (await build()).people.map(({ name }) => name);

async function form(telegramId: number, fullName: string): Promise<void> {
  await store.saveMemberDetails({ telegramId, fullName, email: `${telegramId}@example.org`, position: 'Typed position', now: NOW });
}

async function entry(telegramId: number, name: string, { byUsername = false } = {}): Promise<void> {
  const added = (await store.insertRegisterPerson({ name, telegramId, source: 'card', now: NOW }))!;
  store.register.get(added.id)!.telegramIdByUsername = byUsername;
}

const membership = (telegramId: number, chatId: number, status: 'member' | 'left') =>
  store.recordGroupMembership({ chatId, telegramId, status, source: status === 'member' ? 'join' : 'leave', at: NOW, allowNewPerson: false });

const role = (input: Pick<StructureRoleInput, 'name' | 'branch' | 'team' | 'level' | 'role'>): StructureRoleInput => ({ toConfirm: false, ...input });
const roles = (...inputs: StructureRoleInput[]) => store.replaceStructureRoles('DE', inputs, NOW, NOW);

describe('who the directory lists', () => {
  it('lists somebody with a confirmed position under a key of the bot token', async () => {
    await form(MALIKA, 'Malika Yusupova');
    await position(MALIKA, ['DE', 'officer', 'it']);

    expect((await build()).people).toEqual([
      { key: '5krPx2ljj1sYfObwn4zvbs', name: 'Malika Yusupova', places: [{ country: 'DE', team: 'it', rank: 'officer', title: 'IT officer', since: '2026-12-01' }], face: null, mayRemove: false },
    ]);
  });

  it('never lists an open claim', async () => {
    await position(MALIKA, ['DE', 'officer', 'it'], { state: 'claimed', decidedBy: null, decidedAt: null, since: null });

    expect((await build()).people).toEqual([]);
  });

  it('never lists a declined position', async () => {
    await position(MALIKA, ['DE', 'officer', 'it'], { state: 'declined', since: null });

    expect((await build()).people).toEqual([]);
  });

  it('never lists an ended position', async () => {
    await position(MALIKA, ['DE', 'officer', 'it'], { state: 'ended', endedBy: OWNER, endedAt: NOW, endedWhy: 'removed' });

    expect((await build()).people).toEqual([]);
  });

  it('never lists a position of the files whose holder the files no longer name', async () => {
    await position(MALIKA, ['DE', 'executive', 'it'], { source: 'files', claimedBy: null, claimedAt: null, decidedBy: null, since: null });

    expect((await build()).people).toEqual([]);
  });

  it('never lists somebody who left every group', async () => {
    await position(MALIKA, ['DE', 'officer', 'it']);
    await membership(MALIKA, -1001, 'left');
    await membership(MALIKA, -1002, 'left');

    const payload = await build();

    expect(payload.people).toEqual([]);
    expect(payload.teams).toEqual([]);
  });

  it('lists somebody who is still in one of their groups', async () => {
    await form(MALIKA, 'Malika Yusupova');
    await position(MALIKA, ['DE', 'officer', 'it']);
    await membership(MALIKA, -1001, 'left');
    await membership(MALIKA, -1002, 'member');

    expect(await names()).toEqual(['Malika Yusupova']);
  });

  it('leaves out a position that a write of unknown end may have ended', async () => {
    const id = await position(MALIKA, ['DE', 'officer', 'it']);
    const positions = await live();
    const locked = store.positions.locked.bind(store.positions);
    store.positions.locked = async (userIds, work) => {
      await locked(userIds, work);
      store.positions.all = () => Promise.reject(new Error('the database is gone'));
      throw new Error('the answer was lost');
    };

    await expect(positions.locked([MALIKA], (writes) => writes.change(id, { state: 'ended', endedBy: OWNER, endedAt: NOW, endedWhy: 'removed' }))).rejects.toThrow('the answer was lost');

    expect((await peopleDirectory(sources(positions), { viewer: OWNER })).people).toEqual([]);
  });
});

describe('the names in the directory', () => {
  it('takes the first of the form, the register, people.json and Telegram', async () => {
    people = new People([
      { name: 'Aziz Listed', telegramId: AZIZ, linearEmail: 'aziz@example.org' },
      { name: 'Nodira Listed', telegramId: NODIRA, linearEmail: 'nodira@example.org' },
      { name: 'Malika Listed', telegramId: MALIKA, linearEmail: 'malika@example.org' },
    ]);
    await form(MALIKA, 'Malika Form');
    await entry(MALIKA, 'Malika Register');
    await entry(AZIZ, 'Aziz Register');
    for (const userId of [MALIKA, AZIZ, NODIRA, SARDOR]) telegram.set(userId, `Telegram ${userId}`);
    for (const userId of [MALIKA, AZIZ, NODIRA, SARDOR, LOLA]) await position(userId, ['DE', 'member', 'it']);

    expect(await names()).toEqual(['Aziz Register', 'Malika Form', 'Nodira Listed', 'Telegram 6000000004', 'UzSU member']);
  });

  it('names nobody from an entry tied to the account by a username alone', async () => {
    await entry(MALIKA, 'Somebody Else', { byUsername: true });
    await roles(role({ name: 'Somebody Else', branch: 'DE', team: 'leadership', level: 'branch-leadership', role: 'Secretary General' }));
    store.structureRoles[0]!.registerPersonId = [...store.register.keys()][0]!;
    telegram.set(MALIKA, 'Malika Telegram');
    await position(MALIKA, ['DE', 'leadership', null]);

    const [person] = (await build()).people;

    expect(person).toMatchObject({ name: 'Malika Telegram', places: [{ title: 'Leadership' }] });
  });

  it('keeps what Telegram answered for one hour', async () => {
    let at = NOW.getTime();
    let answer = 'First';
    const name = cachedNames(
      () => Promise.resolve(answer),
      () => new Date(at),
    );
    expect(await name(MALIKA)).toBe('First');
    answer = 'Second';

    at = NOW.getTime() + 60 * 60 * 1000 - 1;
    expect(await name(MALIKA)).toBe('First');
    at += 1;
    expect(await name(MALIKA)).toBe('Second');
  });

  it('asks Telegram again after a lookup that failed', async () => {
    let fails = true;
    const name = cachedNames(
      () => (fails ? Promise.reject(new Error('no answer')) : Promise.resolve('Malika')),
      () => NOW,
    );
    await position(MALIKA, ['DE', 'member', 'it']);
    const positions = await live();
    const read = async () => (await peopleDirectory({ ...sources(positions), telegramName: name }, { viewer: OWNER })).people[0]!.name;

    expect(await read()).toBe('UzSU member');
    fails = false;
    expect(await read()).toBe('Malika');
  });
});

describe('the places in the directory', () => {
  it('names a place by the own words, else by team and rank, with the date only where one is known', async () => {
    exec = [AZIZ];
    await position(AZIZ, ['DE', 'executive', 'finance-coop'], { source: 'files', claimedBy: null, claimedAt: null, decidedBy: null, since: null });
    await position(MALIKA, ['UK', 'member', 'infocom'], { title: 'Designer' });
    await form(AZIZ, 'Aziz');
    await form(MALIKA, 'Malika');

    expect((await build()).people.map(({ places }) => places)).toEqual([
      [{ country: 'DE', team: 'finance-coop', rank: 'executive', title: 'Finance executive', since: null }],
      [{ country: 'UK', team: 'infocom', rank: 'member', title: 'Designer', since: '2026-12-01' }],
    ]);
  });

  it('names a leader by the own words, else by the linked Structure role of that branch, else Leadership', async () => {
    const leaders: [number, string, PositionCountry, string | null][] = [
      [MALIKA, 'Malika', 'DE', null],
      [AZIZ, 'Aziz', 'DE', 'Head of Strategy'],
      [NODIRA, 'Nodira', 'Global', null],
      [SARDOR, 'Sardor', 'DE', null],
      [LOLA, 'Lola', 'Global', null],
    ];
    for (const [userId, name, country, title] of leaders) {
      await entry(userId, name);
      await position(userId, [country, 'leadership', null], { title });
    }
    await roles(
      role({ name: 'Malika', branch: 'DE', team: 'leadership', level: 'branch-leadership', role: 'Secretary General' }),
      role({ name: 'Aziz', branch: 'DE', team: 'leadership', level: 'branch-leadership', role: 'Deputy from Notion' }),
      role({ name: 'Nodira', branch: 'DE', team: 'leadership', level: 'branch-leadership', role: 'Role of another branch' }),
      role({ name: 'Nodira', branch: 'Global', team: 'it', level: 'officer', role: 'Role of another level' }),
      { ...role({ name: 'Sardor', branch: 'DE', team: 'leadership', level: 'branch-leadership', role: 'Role to confirm' }), toConfirm: true },
      role({ name: 'Lola', branch: 'Global', team: 'leadership', level: 'chairperson', role: 'Global Chairperson' }),
    );

    expect(Object.fromEntries((await build()).people.map(({ name, places }) => [name, places[0]!.title]))).toEqual({
      Malika: 'Secretary General',
      Aziz: 'Head of Strategy',
      Nodira: 'Leadership',
      Sardor: 'Leadership',
      Lola: 'Global Chairperson',
    });
  });

  it('puts leaders first: Secretary General, deputy, Head of Strategy, then by name', async () => {
    const leaders: [number, string, string][] = [
      [MALIKA, 'Anna', 'Head of Strategy and Development'],
      [AZIZ, 'Bella', 'Deputy Secretary General'],
      [NODIRA, 'Zarina', 'Secretary General'],
      [SARDOR, 'Aaron', 'Head of Strategy and Development'],
    ];
    for (const [userId, name, title] of leaders) {
      await form(userId, name);
      await position(userId, ['DE', 'leadership', null], { title });
    }
    await form(LOLA, 'Aaa Member');
    await position(LOLA, ['DE', 'member', 'it']);

    expect(await names()).toEqual(['Zarina', 'Bella', 'Aaron', 'Anna', 'Aaa Member']);
  });

  it('lists somebody of two teams once, with both places and the highest first', async () => {
    await position(MALIKA, ['DE', 'officer', 'it']);
    await position(MALIKA, ['UK', 'executive', 'strategy']);

    const { people: listed } = (await build());

    expect(listed).toHaveLength(1);
    expect(listed[0]!.places.map(({ country, team, rank }) => `${country} ${team} ${rank}`)).toEqual(['UK strategy executive', 'DE it officer']);
  });

  it('keeps the highest rank of somebody in one team', async () => {
    await position(MALIKA, ['DE', 'member', 'it']);
    await position(MALIKA, ['DE', 'executive', 'it']);

    expect((await build()).people[0]!.places.map(({ rank }) => rank)).toEqual(['executive']);
  });
});

describe('teams and vacancies in the directory', () => {
  it('has a team that a position, an exec group, a department or a Structure role names', async () => {
    await position(MALIKA, ['DE', 'officer', 'it']);
    groups = [
      { key: 'uk-ops', chatId: -1, country: 'UK', kind: 'exec', branch: 'UK', team: 'operations' },
      { key: 'uk-members', chatId: -2, country: 'UK', kind: 'members', branch: 'UK', team: 'strategy' },
      { key: 'de-other', chatId: -3, country: 'DE', kind: 'exec', branch: 'DE', team: 'other' },
    ];
    departments = { leadership: {}, groups: [{ chatId: -4, boards: [{ workspace: 'DE_OPS' }], departments: [{ key: 'infocom', name: 'InfoCom', emoji: '📣', topicId: 2, members: [] }], leadershipFor: [] }] };
    await roles(role({ name: 'Nobody', branch: 'Global', team: 'finance-coop', level: 'officer', role: 'Treasurer' }));

    expect((await build()).teams).toEqual([
      { country: 'DE', team: 'infocom' },
      { country: 'DE', team: 'it' },
      { country: 'UK', team: 'operations' },
      { country: 'Global', team: 'finance-coop' },
    ]);
  });

  it('shows as vacant a team without an executive and a branch without leadership, nothing else', async () => {
    await position(MALIKA, ['DE', 'leadership', null]);
    await position(AZIZ, ['DE', 'executive', 'it']);
    await position(NODIRA, ['DE', 'officer', 'strategy']);

    expect((await build()).vacancies).toEqual([
      { country: 'DE', team: 'strategy', rank: 'executive' },
      { country: 'UK', team: null, rank: 'leadership' },
      { country: 'Global', team: null, rank: 'leadership' },
    ]);
  });
});

describe('what the directory says about people', () => {
  it('holds no Telegram id, address, number or username', async () => {
    people = new People([{ name: 'Aziz', telegramId: AZIZ, telegramUsername: 'aziz_secret', linearEmail: 'aziz@example.org' }]);
    await form(MALIKA, 'Malika');
    const added = (await store.insertRegisterPerson({ name: 'Malika R', telegramId: MALIKA, telegramUsername: 'malika_secret', email: 'malika@uzsu.example', source: 'card', now: NOW }))!;
    expect(added.telegramId).toBe(MALIKA);
    await position(MALIKA, ['DE', 'officer', 'it']);
    await position(AZIZ, ['UK', 'member', 'it']);

    const sent = JSON.stringify(await build({ viewer: MALIKA }));

    for (const secret of [String(MALIKA), String(AZIZ), String(OWNER), '@', 'secret', 'Typed position']) expect(sent).not.toContain(secret);
    expect(sent).toContain('Malika');
  });

  it('marks the reader only when they are listed', async () => {
    await position(MALIKA, ['DE', 'officer', 'it']);

    expect((await build({ viewer: MALIKA })).me).toBe('5krPx2ljj1sYfObwn4zvbs');
    expect((await build({ viewer: AZIZ })).me).toBeNull();
  });

  it('gives each person their own face and remove right', async () => {
    await form(MALIKA, 'Malika');
    await form(AZIZ, 'Aziz');
    await position(MALIKA, ['DE', 'officer', 'it']);
    await position(AZIZ, ['DE', 'officer', 'it']);

    const payload = await build({ faces: new Map([[MALIKA, { photo: 3 }]]), mayRemove: (userId) => userId === MALIKA });

    expect(payload.people.map(({ name, face, mayRemove }) => ({ name, face, mayRemove }))).toEqual([
      { name: 'Aziz', face: null, mayRemove: false },
      { name: 'Malika', face: { photo: 3 }, mayRemove: true },
    ]);
  });
});

/** The page as the app is answered: the directory with the rows of the Structure pages over it. */
async function page(): Promise<PeoplePageAnswer> {
  const positions = await live();
  const directory = await peopleDirectory(sources(positions), { viewer: OWNER });
  const ids = new Set(positions.confirmed().map(({ userId }) => userId));
  return structurePage(sources(positions), directory, new Map([...ids].map((userId) => [personKey(TOKEN, userId), userId])));
}

describe('the page with the Structure pages', () => {
  it('stands as the directory does while no row is stored', async () => {
    await form(LOLA, 'Lola Karimova');
    await position(LOLA, ['DE', 'leadership', null]);
    await position(LOLA, ['DE', 'officer', 'it']);

    const answer = await page();

    expect(answer).toMatchObject({ structure: false, others: [] });
    expect(answer.people.map(({ places }) => places)).toEqual([
      [
        { country: 'DE', team: null, rank: 'leadership', level: 'branch-leadership', title: 'Leadership', region: null, since: '2026-12-01' },
        { country: 'DE', team: 'it', rank: 'officer', level: 'officer', title: 'IT officer', region: null, since: '2026-12-01' },
      ],
    ]);
  });

  it('places the people of a country by their rows and lists those without a position', async () => {
    await form(LOLA, 'Lola Karimova');
    await form(MALIKA, 'Malika Yusupova');
    await form(AZIZ, 'Aziz Rashidov');
    await form(NODIRA, 'Nodira Aliyeva');
    await form(SARDOR, 'Sardor Umarov');
    for (const userId of [LOLA, MALIKA, AZIZ]) await position(userId, ['DE', 'leadership', null]);
    await position(NODIRA, ['DE', 'officer', 'it']);
    await position(SARDOR, ['DE', 'officer', 'infocom']);
    await entry(MALIKA, 'Malika Yusupova');
    await entry(SARDOR, 'Sardor Umarov');
    await entry(KAMILA, 'Kamila Example');
    await entry(GONE, 'Gone Example');
    await membership(GONE, -1001, 'left');
    await roles(
      role({ name: 'Lola Karimova', branch: 'DE', team: 'operations', level: 'executive', role: 'Operations Executive' }),
      { ...role({ name: 'Malika Yusupova', branch: 'DE', team: 'leadership', level: 'branch-leadership', role: 'Secretary General (to confirm)' }), toConfirm: true },
      role({ name: 'Aziz Rashidov', branch: 'DE', team: 'leadership', level: 'branch-leadership', role: 'Head of Strategy and Development' }),
      role({ name: 'Sardor Umarov', branch: 'DE', team: 'it', level: 'officer', role: 'IT Officer' }),
      role({ name: 'Sardor Umarov', branch: 'DE', team: 'it', level: 'head-of-office', role: 'Head of IT Office' }),
      role({ name: 'Sardor Umarov', branch: 'Global', team: 'infocom', level: 'officer', role: 'Editor' }),
      role({ name: 'Dilshod Example', branch: 'DE', team: 'operations', level: 'officer', role: 'Regional Coordinators Hessen' }),
      role({ name: 'Kamila Example', branch: 'DE', team: 'finance-coop', level: 'executive', role: 'Finance Executive' }),
      role({ name: 'Gone Example', branch: 'DE', team: 'it', level: 'executive', role: 'IT Executive' }),
    );

    const answer = await page();

    const at = (country: PositionCountry, team: PositionTeam | null, level: string, title: string, region: string | null = null) => ({ country, team, level, title, region });
    expect(answer.structure).toBe(true);
    expect(answer.people.map(({ name, places }) => ({ name, places }))).toEqual([
      { name: 'Malika Yusupova', places: [{ ...at('DE', null, 'branch-leadership', 'Secretary General'), rank: 'leadership', since: '2026-12-01' }] },
      { name: 'Aziz Rashidov', places: [{ ...at('DE', 'strategy', 'branch-leadership', 'Head of Strategy and Development'), rank: 'leadership', since: '2026-12-01' }] },
      { name: 'Lola Karimova', places: [{ ...at('DE', 'operations', 'executive', 'Operations Executive'), rank: 'executive', since: '2026-12-01' }] },
      {
        name: 'Sardor Umarov',
        places: [
          { ...at('DE', 'it', 'head-of-office', 'Head of IT Office'), rank: 'officer', since: null },
          // Their position in a team no row of Germany names stays.
          { ...at('DE', 'infocom', 'officer', 'InfoCom officer'), rank: 'officer', since: '2026-12-01' },
          { ...at('Global', 'infocom', 'officer', 'Editor'), rank: 'officer', since: null },
        ],
      },
      { name: 'Nodira Aliyeva', places: [{ ...at('DE', 'it', 'officer', 'IT officer'), rank: 'officer', since: '2026-12-01' }] },
    ]);
    expect(answer.others).toStrictEqual([
      { name: 'Kamila Example', known: true, places: [at('DE', 'finance-coop', 'executive', 'Finance Executive')] },
      { name: 'Dilshod Example', known: false, places: [at('DE', 'operations', 'officer', 'Regional Coordinator', 'Hessen')] },
    ]);
    expect(answer.teams.map(({ country, team }) => `${country} ${team}`)).toEqual(['DE operations', 'DE infocom', 'DE finance-coop', 'DE it', 'DE strategy', 'Global infocom']);
    expect(answer.vacancies.map(({ country, team }) => `${country} ${team ?? 'leadership'}`)).toEqual(['DE infocom', 'DE it', 'UK leadership', 'Global leadership', 'Global infocom']);
  });

  it('leaves out the part of a role that says a post is vacant, and names the place by team and rank where nothing else is left', async () => {
    await roles(
      role({ name: 'Dilshod Example', branch: 'DE', team: 'infocom', level: 'officer', role: 'InfoCom Head of Office: vacant (recruiting) / Video Creator / Editor' }),
      role({ name: 'Kamila Example', branch: 'DE', team: 'it', level: 'officer', role: 'Head of Office (vacant)' }),
      role({ name: 'Malika Example', branch: 'DE', team: 'it', level: 'officer', role: 'Head of Office: vacancy (recruiting) / Open Vacancy / Head of Office (vacancy) / Vacancy Coordinator' }),
    );

    const answer = await page();

    expect(answer.others.map(({ name, places }) => [name, places[0]!.title])).toEqual([
      ['Dilshod Example', 'Video Creator / Editor'],
      ['Kamila Example', 'IT officer'],
      ['Malika Example', 'Vacancy Coordinator'],
    ]);
  });

  const removed = { state: 'ended', endedBy: OWNER, endedAt: NOW, endedWhy: 'removed' } as const;
  const rowsShown = (answer: PeoplePageAnswer) => [...answer.people, ...answer.others].flatMap(({ name, places }) => places.map(({ country, title }) => `${name}: ${country} ${title}`));
  const vacant = (answer: PeoplePageAnswer) => answer.vacancies.map(({ country, team }) => `${country} ${team ?? 'leadership'}`);

  it('shows no row of somebody removed from that country, tied or by name, and counts their places vacant', async () => {
    await form(KAMILA, 'Kamila Example');
    await form(LOLA, 'Lola');
    await position(KAMILA, ['DE', 'executive', 'finance-coop'], removed);
    await position(LOLA, ['DE', 'leadership', null], removed);
    await position(LOLA, ['UK', 'officer', 'it']);
    await position(GONE, ['DE', 'executive', 'it'], removed);
    await entry(KAMILA, 'Kamila Register');
    await entry(GONE, 'Gone Example');
    await membership(KAMILA, -1001, 'member');
    await roles(
      role({ name: 'K. Example', branch: 'DE', team: 'finance-coop', level: 'executive', role: 'Finance Executive' }),
      role({ name: 'Lola Karimova', branch: 'DE', team: 'leadership', level: 'branch-leadership', role: 'Secretary General' }),
      role({ name: 'Gone Example', branch: 'DE', team: 'it', level: 'executive', role: 'IT Executive' }),
    );
    store.structureRoles[0]!.registerPersonId = [...store.register.values()].find(({ telegramId }) => telegramId === KAMILA)!.id;

    const answer = await page();

    expect([rowsShown(answer), answer.others]).toEqual([['Lola: UK IT officer'], []]);
    expect(vacant(answer)).toEqual(['DE leadership', 'DE finance-coop', 'DE it', 'UK leadership', 'UK it', 'Global leadership']);
  });

  it('asks Telegram for no name of somebody removed, whose row then stays unless the register ties it', async () => {
    await position(KAMILA, ['DE', 'executive', 'it'], removed);
    telegram.set(KAMILA, 'Kamila Example');
    await roles(role({ name: 'Kamila Example', branch: 'DE', team: 'it', level: 'executive', role: 'IT Executive' }));
    const asked: number[] = [];
    const positions = await live();
    const from = { ...sources(positions), telegramName: (userId: number) => (asked.push(userId), Promise.resolve(telegram.get(userId) ?? null)) };

    const answer = await structurePage(from, await peopleDirectory(from, { viewer: OWNER }), new Map());

    expect([rowsShown(answer), asked]).toEqual([['Kamila Example: DE IT Executive'], []]);
  });

  const inStrategy = (answer: PeoplePageAnswer) => answer.people.map(({ name, places }) => `${name}: ${places.map(({ country, team }) => `${country} ${team ?? 'leadership'}`).join(', ')}`);

  it.each(['rows of others stored', 'no row stored'])('puts whoever heads Strategy or deputises there into it, filled by a head alone and the leadership left vacant, with %s', async (stored) => {
    await form(LOLA, 'Lola Karimova');
    await form(AZIZ, 'Aziz Rashidov');
    await form(NODIRA, 'Nodira Aliyeva');
    await position(LOLA, ['DE', 'leadership', null], { title: 'Head of Strategy' });
    await position(AZIZ, ['UK', 'leadership', null], { title: 'Director of Strategy' });
    await position(NODIRA, ['Global', 'leadership', null], { title: 'Deputy Head of Strategy' });
    // The exec groups of Strategy are what lists the team in the countries.
    groups = (['DE', 'UK', 'Global'] as const).map((branch) => ({ kind: 'exec', branch, team: 'strategy' }) as AccessGroup);
    if (stored === 'rows of others stored') await roles(role({ name: 'Somebody Else', branch: 'DE', team: 'it', level: 'officer', role: 'IT Officer' }));

    const answer = await page();

    expect(inStrategy(answer)).toEqual(['Nodira Aliyeva: Global strategy', 'Aziz Rashidov: UK strategy', 'Lola Karimova: DE strategy']);
    expect(answer.teams.filter(({ team }) => team === 'strategy').map(({ country }) => country)).toEqual(['DE', 'UK', 'Global']);
    expect(vacant(answer).filter((place) => place.endsWith('strategy'))).toEqual(['Global strategy']);
    expect(vacant(answer).filter((place) => place.endsWith('leadership'))).toEqual(['DE leadership', 'UK leadership', 'Global leadership']);
  });

  it('stands a Director and a Deputy Head of Strategy by their rows in Strategy, as it does a Head', async () => {
    await form(AZIZ, 'Aziz Rashidov');
    await position(AZIZ, ['DE', 'leadership', null]);
    await roles(
      role({ name: 'Aziz Rashidov', branch: 'DE', team: 'leadership', level: 'branch-leadership', role: 'Director of Strategy' }),
      role({ name: 'Dilshod Example', branch: 'UK', team: 'leadership', level: 'branch-leadership', role: 'Deputy Head of Strategy' }),
    );

    const answer = await page();

    expect([...answer.people, ...answer.others].map(({ name, places }) => `${name}: ${places.map(({ country, team }) => `${country} ${team ?? 'leadership'}`).join(', ')}`)).toEqual(['Aziz Rashidov: DE strategy', 'Dilshod Example: UK strategy']);
    expect(vacant(answer)).toEqual(['DE leadership', 'UK leadership', 'UK strategy', 'Global leadership']);
  });

  it('leaves a Head of Strategy where the rows of that country put them', async () => {
    await form(LOLA, 'Lola Karimova');
    await position(LOLA, ['DE', 'leadership', null], { title: 'Head of Strategy' });
    await roles(role({ name: 'Lola Karimova', branch: 'DE', team: 'operations', level: 'executive', role: 'Operations Executive' }));

    expect(inStrategy(await page())).toEqual(['Lola Karimova: DE operations']);
  });

  it('counts a leadership vacant above a deputy, who does not fill it', async () => {
    await position(MALIKA, ['DE', 'officer', 'it']);
    await roles(role({ name: 'Bek Umarov', branch: 'DE', team: 'leadership', level: 'branch-leadership', role: 'Deputy Secretary General' }));

    expect((await page()).vacancies).toContainEqual({ country: 'DE', team: null, rank: 'leadership' });
  });

  it('brings the row back once the leaving is taken back', async () => {
    await form(KAMILA, 'Kamila Example');
    const id = await position(KAMILA, ['DE', 'executive', 'it'], removed);
    await roles(role({ name: 'Kamila Example', branch: 'DE', team: 'it', level: 'executive', role: 'Head of all IT' }));
    const left = rowsShown(await page());

    await store.positions.locked([KAMILA], (writes) => writes.change(id, { state: 'confirmed', endedBy: null, endedAt: null, endedWhy: null }));

    expect([left, rowsShown(await page())]).toEqual([[], ['Kamila Example: DE Head of all IT']]);
  });

  it.each(['unlisted', 'promoted', 'replaced'] as const)('keeps the row of somebody whose position ended as %s', async (endedWhy) => {
    await form(KAMILA, 'Kamila Example');
    await position(KAMILA, ['DE', 'executive', 'it'], { state: 'ended', endedAt: NOW, endedWhy });
    await roles(role({ name: 'Kamila Example', branch: 'DE', team: 'it', level: 'executive', role: 'IT Executive' }));

    expect(rowsShown(await page())).toEqual(['Kamila Example: DE IT Executive']);
  });

  it('keeps the rows of somebody removed from one place who holds another one in that country', async () => {
    await form(KAMILA, 'Kamila Example');
    await position(KAMILA, ['DE', 'executive', 'it'], removed);
    await position(KAMILA, ['DE', 'member', 'infocom']);
    await roles(role({ name: 'Kamila Example', branch: 'DE', team: 'infocom', level: 'officer', role: 'Editor' }));

    expect(rowsShown(await page())).toEqual(['Kamila Example: DE Editor']);
  });

  it('keeps a row for a listed person whom it fits as well as somebody removed', async () => {
    await form(KAMILA, 'Javlonbek Karimov');
    await form(MALIKA, 'Javlon Karimov');
    await position(KAMILA, ['DE', 'officer', 'it'], removed);
    await position(MALIKA, ['DE', 'officer', 'it']);
    await roles(role({ name: 'Javlon Karimov', branch: 'DE', team: 'it', level: 'officer', role: 'Web Officer' }));

    expect(rowsShown(await page())).toEqual(['Javlon Karimov: DE Web Officer']);
  });

  it('leaves the row of a country somebody was removed from out of their own place', async () => {
    await position(LOLA, ['DE', 'executive', 'operations'], removed);
    await position(LOLA, ['UK', 'officer', 'it']);
    await entry(LOLA, 'Lola Karimova');
    await roles(role({ name: 'Lola Karimova', branch: 'DE', team: 'operations', level: 'executive', role: 'Operations Executive' }));
    store.structureRoles[0]!.registerPersonId = [...store.register.keys()][0]!;
    const positions = await live();

    const place = await firstPlace(sources(positions), LOLA, positions.confirmed().filter(({ userId }) => userId === LOLA));

    expect([place?.country, place?.title]).toEqual(['UK', 'IT officer']);
  });

  it('asks Telegram about nobody else for the own place of somebody the register ties a row to', async () => {
    await position(LOLA, ['DE', 'leadership', null]);
    await position(AZIZ, ['DE', 'officer', 'it']);
    await entry(LOLA, 'Lola Karimova');
    await roles(role({ name: 'Lola Karimova', branch: 'DE', team: 'operations', level: 'executive', role: 'Operations Executive' }));
    const asked: number[] = [];
    const positions = await live();

    const place = await firstPlace({ ...sources(positions), telegramName: (userId) => (asked.push(userId), Promise.resolve(null)) }, LOLA, positions.confirmed().filter(({ userId }) => userId === LOLA));

    expect([place?.country, place?.title, asked.filter((userId) => userId !== LOLA)]).toEqual(['DE', 'Operations Executive', []]);
  });
});
