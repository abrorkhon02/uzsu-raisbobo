import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { checkPicture } from '../../src/pictures/check';
import type { CheckedPhoto } from '../../src/pictures/types';
import type { StructureRoleInput } from '../../src/store/types';
import type { Started } from '../helpers/chatWeb';
import { GROUP_ID, testPrisma, usingPrisma } from '../helpers/harness';
import { ask, BUSY, call, confirmed, ends, FARIDA, KAMILA, LENA, listed, MALIKA, MEMBERS, NODIR, OWNER, OYBEK, REFUSED, RUSTAM, SABINA, startPeople, STRANGER, UK_GROUP } from '../helpers/peopleWorld';
import { jpeg, lossyWebp } from '../helpers/pictures';

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

async function start(): Promise<Started> {
  const started = await startPeople();
  close = started.close;
  return started;
}

const webp = checkPicture(lossyWebp(512), lossyWebp(128)) as CheckedPhoto;
const photo = checkPicture(jpeg(512), jpeg(128)) as CheckedPhoto;
const CALLS = ['people', 'people_person', 'people_faces', 'people_photo'];

/** What each call of the page answers this person about Malika, who has a photo. */
async function everyCall(started: Started, who: { id: number }, key: string): Promise<[string, number, unknown][]> {
  const answers: [string, number, unknown][] = [];
  for (const action of CALLS) {
    const res = await ask(started, who, action, action === 'people_faces' ? { people: [key] } : { person: key });
    answers.push([action, res.status, res.status === 200 ? 'read' : JSON.parse(res.body)]);
  }
  return answers;
}
const read = CALLS.map((action) => [action, 200, 'read']);
const refused = CALLS.map((action) => [action, ...REFUSED]);

/** What the owner is offered to end for an officer of Germany. */
const LEAVE = [{ country: 'DE', label: 'Left UzSU' }];

describe('who reads the People page', () => {
  it('answers everybody with a confirmed position, in the exec group or not, and an officer of the exec group without one', async () => {
    const started = await start();
    await started.h.rawStore.pictures.put(MALIKA.id, photo, started.h.now.value);
    const { key } = (await listed(started, OWNER)).Malika!;

    for (const who of [OWNER, OYBEK, FARIDA, MALIKA, NODIR, KAMILA]) {
      expect([who.first_name, await everyCall(started, who, key)]).toEqual([who.first_name, read]);
      expect([who.first_name, (await call(started, who, 'settings'))[1]]).toEqual([who.first_name, expect.objectContaining({ people: true })]);
    }
  });

  it('refuses a stranger, a member without a position and somebody whose position was taken with the same words', async () => {
    const started = await start();
    await started.h.rawStore.pictures.put(MALIKA.id, photo, started.h.now.value);
    const { key } = (await listed(started, OWNER)).Malika!;
    await ends(started.h, FARIDA);
    await ends(started.h, NODIR);

    for (const who of [STRANGER, SABINA, FARIDA, NODIR]) {
      expect([who.first_name, await everyCall(started, who, key), await call(started, who, 'picture_remove')]).toEqual([who.first_name, refused, REFUSED]);
    }
    // Nor do the settings of those who still have the app show the row.
    for (const who of [SABINA, NODIR]) {
      const [status, body] = await call(started, who, 'settings');
      expect([who.first_name, status, Object.keys(body as object).includes('people')]).toEqual([who.first_name, 200, false]);
    }
  });

  it('refuses somebody without a position who was taken out of one while still in another exec group', async () => {
    const started = await start();
    started.h.tg.setStatus(UK_GROUP, FARIDA.id, 'member');
    await ends(started.h, FARIDA);
    expect(await call(started, FARIDA, 'people')).toEqual(REFUSED);
  });

  it('checks at every call: somebody who has left the groups or lost the position reads nothing from that moment', async () => {
    const started = await start();
    for (const who of [KAMILA, NODIR]) expect((await call(started, who, 'people'))[0]).toBe(200);
    started.h.tg.setStatus(GROUP_ID, KAMILA.id, 'left');
    // Nodir stays in the member group: only the position is gone.
    await ends(started.h, NODIR);
    for (const who of [KAMILA, NODIR]) expect(await call(started, who, 'people')).toEqual(REFUSED);
  });

  it('answers busy, never the list, while Telegram or the positions do not answer, and the settings stand without the row', async () => {
    const started = await start();
    started.h.tg.failNext('getChatMember', 500, 'Internal Server Error', MEMBERS);
    expect(await call(started, NODIR, 'people')).toEqual(BUSY);

    const { positions } = started.h.rawStore;
    const of = positions.of.bind(positions);
    positions.of = () => Promise.reject(new Error('no database'));
    try {
      expect(await call(started, NODIR, 'people')).toEqual(BUSY);
      expect(await call(started, NODIR, 'settings')).toEqual([200, { reminders: 0, notes: { enabled: true, count: 0 }, skills: 0 }]);
    } finally {
      positions.of = of;
    }
    expect((await call(started, NODIR, 'people'))[0]).toBe(200);
  });

  it('tells the settings of somebody with a position their own key, position and picture, and nothing of anybody else', async () => {
    const started = await start();
    await started.h.rawStore.pictures.put(RUSTAM.id, { avatar: 'melon' }, started.h.now.value);
    const version = await started.h.rawStore.pictures.put(MALIKA.id, photo, started.h.now.value);
    const { key } = (await listed(started, OWNER)).Malika!;
    const own = async (who: { id: number }) => (await call(started, who, 'settings'))[1] as { people?: boolean; me?: unknown };

    expect((await own(MALIKA)).me).toEqual({ key, role: 'Finance officer, Germany', face: { photo: version } });
    // An officer of the exec group without a position reads the page and has no picture of their own.
    expect(await own(KAMILA)).toMatchObject({ people: true });
    expect([(await own(KAMILA)).me, (await own(SABINA)).me]).toEqual([undefined, undefined]);
  });

  it.each([
    ['people', 60],
    ['people_person', 60],
    ['people_faces', 200],
    ['people_photo', 200],
  ])('stops a person at the limit of %s, %i in ten minutes, and nobody else', async (action, limit) => {
    const started = await start();
    await started.h.rawStore.pictures.put(MALIKA.id, photo, started.h.now.value);
    const { key } = (await listed(started, OWNER)).Malika!;
    const asks = async (who: { id: number }): Promise<number> => (await ask(started, who, action, action === 'people_faces' ? { people: [key] } : { person: key })).status;
    for (let at = 0; at < limit; at += 1) expect(await asks(NODIR)).toBe(200);
    expect(await asks(NODIR)).toBe(429);
    expect(await asks(MALIKA)).toBe(200);
  }, 30_000);
});

/** Stores these rows as the Structure page of Germany, after the register knows these accounts by name. */
async function structureRows({ h }: Started, known: [{ id: number }, string][], ...rows: Omit<StructureRoleInput, 'toConfirm'>[]): Promise<void> {
  for (const [{ id }, name] of known) expect(await h.rawStore.insertRegisterPerson({ name, telegramId: id, source: 'card', now: h.now.value })).not.toBeNull();
  await h.rawStore.replaceStructureRoles('DE', rows.map((row) => ({ ...row, toConfirm: false })), h.now.value, h.now.value);
}
const financeExecutive = (name: string) => ({ name, branch: 'DE', team: 'finance-coop', level: 'executive', role: 'Finance Executive' }) as const;

it('shows what a Structure row says of somebody and gives them no right by it', async () => {
  const started = await start();
  await structureRows(started, [[SABINA, 'Sabina Example'], [MALIKA, 'Malika Example']], financeExecutive('Sabina Example'), financeExecutive('Malika Example'));
  await started.h.rawStore.pictures.put(NODIR.id, photo, started.h.now.value);

  const [, page] = await call(started, MALIKA, 'people');
  const { key } = (await listed(started, MALIKA)).Nodir!;

  expect(((await call(started, MALIKA, 'settings'))[1] as { me: { role: string } }).me.role).toBe('Finance Executive, Germany');
  expect((page as { may: unknown }).may).toEqual({ invite: [] });
  expect((await listed(started, MALIKA)).Nodir!.mayRemove).toBe(false);
  expect(await call(started, MALIKA, 'people_person', { person: key })).toEqual([200, { username: null }]);
  expect(await call(started, MALIKA, 'picture_remove', { person: key })).toEqual(REFUSED);
  expect(await everyCall(started, SABINA, key)).toEqual(refused);
  // The same place as a position would give it: Malika could remove this picture.
  await confirmed(started.h, MALIKA, { rank: 'executive' });
  expect((await listed(started, MALIKA)).Nodir!.mayRemove).toBe(true);
});

/** A role as it is written on the page, and as it leaves the server. */
const WRITTEN = {
  'Adviser telegram.me/one_secret': 'Adviser',
  'Editor T.ME/two_secret TG://user?id=1': 'Editor',
  'Host https://Telegram.Dog/three_secret': 'Host',
  'Writer four@ @x': 'Writer',
  'Officer 12345': 'Officer',
  'Officer Region 4': 'Officer Region 4',
  'Team 2026-2027': 'Team 2026-2027',
  'Team 2026-27': 'Team 2026-27',
  'Region 4 (2026-2027)': 'Region 4 (2026-2027)',
  'Team 2 2026': 'Team 2 2026',
  'Team 2026-270': 'Team',
  'Team 12345 2026': 'Team',
  'Officer 20 2000 12 34': 'Officer',
  'Officer +49 2020 11': 'Officer',
};

it('answers somebody who holds no position with their name and places and nothing else', async () => {
  const started = await start();
  await structureRows(
    started,
    [[SABINA, 'Sabina Example']],
    { name: 'Sabina Example', branch: 'DE', team: 'it', level: 'officer', role: 'IT Officer 2026-2027' },
    { name: 'Bek Example @bek_secret 100000001', branch: 'UK', team: 'operations', level: 'officer', role: 'Regional Coordinator (London) bek@uzsu.example +44 (0) 20 0000-00.00' },
    ...Object.keys(WRITTEN).map((role, at) => ({ name: `Row ${'abcdefghijklmn'[at]!}`, branch: 'UK', team: 'it', level: 'officer', role }) as const),
  );

  const [, body] = await call(started, OWNER, 'people');

  expect((body as { others: unknown }).others).toStrictEqual([
    { name: 'Bek Example', known: false, places: [{ country: 'UK', team: 'operations', level: 'officer', title: 'Regional Coordinator', region: 'London' }] },
    ...Object.values(WRITTEN).map((title, at) => ({ name: `Row ${'abcdefghijklmn'[at]!}`, known: false, places: [{ country: 'UK', team: 'it', level: 'officer', title, region: null }] })),
    { name: 'Sabina Example', known: true, places: [{ country: 'DE', team: 'it', level: 'officer', title: 'IT Officer 2026-2027', region: null }] },
  ]);
});

describe('what the calls give away', () => {
  it('names no id, address, number or username in any answer, but the username of the one opened person', async () => {
    const started = await start();
    const { h } = started;
    await h.rawStore.saveMemberDetails({ telegramId: MALIKA.id, fullName: 'Malika Karimova', email: 'malika@uzsu.example', position: 'Finance', now: h.now.value });
    for (const { id } of [MALIKA, FARIDA]) h.tg.accounts.set(id, { first_name: 'Shown', username: `name_${id === MALIKA.id ? 'malika' : 'farida'}` });
    await h.rawStore.pictures.put(MALIKA.id, webp, h.now.value);
    const { key } = (await listed(started, NODIR)).Malika!;

    const answers = await Promise.all(CALLS.map((action) => ask(started, NODIR, action, action === 'people_faces' ? { people: [key] } : { person: key })));
    const sent = answers.map(({ body, headers }) => JSON.stringify(headers) + body);
    expect(sent[0]).toContain('Malika Karimova');
    for (const [at, action] of CALLS.entries()) {
      for (const secret of [...[OWNER, LENA, OYBEK, FARIDA, RUSTAM, MALIKA, NODIR].map(({ id }) => String(id)), '@', 'uzsu.example', 'name_farida', ...(action === 'people_person' ? [] : ['name_malika'])]) {
        expect([action, secret, sent[at]!.includes(secret)]).toEqual([action, secret, false]);
      }
    }
    expect(JSON.parse(answers[1]!.body)).toEqual({ username: 'name_malika' });
  });

  it('writes neither the people nor what was asked about them to the log', async () => {
    const started = await start();
    const { h } = started;
    h.tg.accounts.set(MALIKA.id, { first_name: 'Malika', username: 'name_malika' });
    await h.rawStore.pictures.put(MALIKA.id, webp, h.now.value);
    const { key } = (await listed(started, NODIR)).Malika!;
    h.logs.length = 0;
    await everyCall(started, NODIR, key);
    h.tg.failNext('getChatMember', 500, 'Internal Server Error', GROUP_ID);
    await call(started, NODIR, 'people_person', { person: key });

    const log = h.logs.join('\n');
    expect(log).toContain('"action":"people_person"');
    for (const personal of [String(MALIKA.id), 'Malika', 'name_malika', key]) expect([personal, log.includes(personal)]).toEqual([personal, false]);
  });

  it('reads the username at each opening, and says busy instead of none when Telegram does not answer', async () => {
    const started = await start();
    const { h } = started;
    const { key } = (await listed(started, OWNER)).Nodir!;
    const username = () => call(started, OWNER, 'people_person', { person: key });
    h.tg.accounts.set(NODIR.id, { first_name: 'Nodir', username: 'nodir_old' });
    expect(await username()).toEqual([200, { username: 'nodir_old', leave: LEAVE }]);
    h.tg.accounts.set(NODIR.id, { first_name: 'Nodir', username: 'nodir_new' });
    expect(await username()).toEqual([200, { username: 'nodir_new', leave: LEAVE }]);
    h.tg.accounts.set(NODIR.id, { first_name: 'Nodir' });
    expect(await username()).toEqual([200, { username: null, leave: LEAVE }]);

    h.tg.accounts.set(NODIR.id, { first_name: 'Nodir', username: 'nodir_new' });
    h.tg.failNext('getChat', 500, 'Internal Server Error');
    expect(await username()).toEqual(BUSY);
  });

  it('asks Telegram about the opened person only in the groups they were seen in, then by itself', async () => {
    const started = await start();
    const { h } = started;
    const seen = (chatId: number, status: 'member' | 'left') => h.rawStore.recordGroupMembership({ chatId, telegramId: NODIR.id, status, source: 'import', at: h.now.value, allowNewPerson: false });
    await seen(GROUP_ID, 'left');
    await seen(MEMBERS, 'member');
    const { key } = (await listed(started, OWNER)).Nodir!;
    h.tg.accounts.set(NODIR.id, { first_name: 'Nodir', username: 'nodir' });
    const asked = async (): Promise<unknown[]> => {
      h.tg.calls.length = 0;
      expect(await call(started, OWNER, 'people_person', { person: key })).toEqual([200, { username: 'nodir', leave: LEAVE }]);
      return h.tg.calls.filter(({ method, payload }) => method === 'getChat' || (method === 'getChatMember' && payload.user_id === NODIR.id)).map(({ method, payload }) => [method, payload.chat_id]);
    };

    expect(await asked()).toEqual([['getChatMember', MEMBERS]]);
    // The group does not answer: the account is asked itself.
    h.tg.failNext('getChatMember', 500, 'Internal Server Error', MEMBERS);
    expect(await asked()).toEqual([['getChatMember', MEMBERS], ['getChat', NODIR.id]]);
  });

  it('answers the key of somebody who is not listed like a key that never was', async () => {
    const started = await start();
    const { h } = started;
    await h.rawStore.pictures.put(MALIKA.id, webp, h.now.value);
    const { key } = (await listed(started, OWNER)).Malika!;
    expect((await call(started, OWNER, 'people_person', { person: key }))[0]).toBe(200);
    await ends(h, MALIKA);

    for (const person of [key, 'AAAAAAAAAAAAAAAAAAAAAA', String(NODIR.id), 7, null]) {
      expect([person, await call(started, OWNER, 'people_person', { person }), await call(started, OWNER, 'people_photo', { person })]).toEqual([person, REFUSED, REFUSED]);
    }
    expect(await call(started, OWNER, 'people_faces', { people: [key, 'AAAAAAAAAAAAAAAAAAAAAA', String(NODIR.id)] })).toEqual([200, { faces: [] }]);
    expect(Object.keys(await listed(started, OWNER))).not.toContain('Malika');
  });
});

describe('the pictures of the page', () => {
  it('gives the small pictures of listed people by key and the large one as a file that is never stored', async () => {
    const started = await start();
    const { h } = started;
    await h.rawStore.pictures.put(MALIKA.id, webp, h.now.value);
    await h.rawStore.pictures.put(FARIDA.id, photo, h.now.value);
    await h.rawStore.pictures.put(RUSTAM.id, { avatar: 'melon' }, h.now.value);
    const people = await listed(started, NODIR);
    expect([people.Rustam!.face, people.Nodir!.face, people.Malika!.face]).toEqual([{ avatar: 'melon' }, null, { photo: expect.any(Number) as number }]);

    const keys = [people.Malika!.key, people.Farida!.key, people.Rustam!.key, people.Malika!.key];
    expect(await call(started, NODIR, 'people_faces', { people: keys })).toEqual([
      200,
      {
        faces: [
          { person: people.Malika!.key, type: 'image/webp', data: webp.thumb.toString('base64') },
          { person: people.Farida!.key, type: 'image/jpeg', data: photo.thumb.toString('base64') },
        ],
      },
    ]);
    const large = await ask(started, NODIR, 'people_photo', { person: people.Malika!.key });
    expect([large.status, large.headers['content-type'], large.headers['cache-control'], large.headers['content-disposition'], large.headers['content-length']]).toEqual([
      200,
      'image/webp',
      'no-store',
      'inline; filename="photo.webp"',
      String(webp.photo.length),
    ]);
    // An avatar is no photo.
    expect(await call(started, NODIR, 'people_photo', { person: people.Rustam!.key })).toEqual(REFUSED);
  });

  it('answers 50 faces in one call and refuses 51', async () => {
    const started = await start();
    const keys = (count: number): string[] => Array.from({ length: count }, (_, at) => `key-${at}`);
    expect(await call(started, NODIR, 'people_faces', { people: keys(50) })).toEqual([200, { faces: [] }]);
    for (const people of [keys(51), 'key-1', [7], undefined]) expect(await call(started, NODIR, 'people_faces', { people })).toEqual([400, { state: 'bad_request' }]);
  });
});

it('lists a person whose second position ended by the one they still hold', async () => {
  const started = await start();
  await confirmed(started.h, NODIR, { team: 'it' });
  const [first] = await started.h.rawStore.positions.of(NODIR.id);
  await started.h.app.positionDesk.end(OWNER.id, first!.id);
  expect((await call(started, NODIR, 'people'))[0]).toBe(200);
  expect(Object.keys(await listed(started, OWNER))).toContain('Nodir');
});
