import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { checkPicture } from '../../src/pictures/check';
import type { CheckedPhoto } from '../../src/pictures/types';
import type { Started } from '../helpers/chatWeb';
import { GROUP_ID, testPrisma, usingPrisma } from '../helpers/harness';
import { ask, BUSY, call, confirmed, ends, FARIDA, KAMILA, LENA, LIMITED, listed, MALIKA, MEMBERS, NODIR, OWNER, OYBEK, REFUSED, RUSTAM, SABINA, startPeople, STRANGER } from '../helpers/peopleWorld';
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

    for (const who of [STRANGER, SABINA, FARIDA, NODIR]) expect([who.first_name, await everyCall(started, who, key)]).toEqual([who.first_name, refused]);
    // Nor do the settings of those who still have the app show the row.
    for (const who of [SABINA, NODIR]) {
      const [status, body] = await call(started, who, 'settings');
      expect([who.first_name, status, Object.keys(body as object).includes('people')]).toEqual([who.first_name, 200, false]);
    }
  });

  it('refuses somebody without a position who was taken out of one while still in another exec group', async () => {
    const started = await start();
    started.h.tg.setStatus(-1001000000500, FARIDA.id, 'member');
    await ends(started.h, FARIDA);
    expect(await call(started, FARIDA, 'people')).toEqual(REFUSED);
  });

  it('asks Telegram at every call: somebody who has left the groups reads nothing from that moment', async () => {
    const started = await start();
    expect((await call(started, NODIR, 'people'))[0]).toBe(200);
    started.h.tg.setStatus(MEMBERS, NODIR.id, 'left');
    expect(await call(started, NODIR, 'people')).toEqual(REFUSED);
  });

  it('answers busy, never the list, while Telegram or the positions do not answer', async () => {
    const started = await start();
    started.h.tg.failNext('getChatMember', 500, 'Internal Server Error', MEMBERS);
    expect(await call(started, NODIR, 'people')).toEqual(BUSY);

    const { positions } = started.h.rawStore;
    const of = positions.of.bind(positions);
    positions.of = () => Promise.reject(new Error('no database'));
    try {
      expect(await call(started, NODIR, 'people')).toEqual(BUSY);
    } finally {
      positions.of = of;
    }
    expect((await call(started, NODIR, 'people'))[0]).toBe(200);
  });

  it('stops a person at 60 lists in ten minutes, and nobody else', async () => {
    const started = await start();
    for (let at = 0; at < 60; at += 1) expect((await call(started, NODIR, 'people'))[0]).toBe(200);
    expect(await call(started, NODIR, 'people')).toEqual(LIMITED);
    expect((await call(started, MALIKA, 'people'))[0]).toBe(200);
  });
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
    expect(await username()).toEqual([200, { username: 'nodir_old' }]);
    h.tg.accounts.set(NODIR.id, { first_name: 'Nodir', username: 'nodir_new' });
    expect(await username()).toEqual([200, { username: 'nodir_new' }]);
    h.tg.accounts.set(NODIR.id, { first_name: 'Nodir' });
    expect(await username()).toEqual([200, { username: null }]);

    h.tg.accounts.set(NODIR.id, { first_name: 'Nodir', username: 'nodir_new' });
    // The person asking needs these groups too: only what comes after the check fails.
    h.tg.failNext('getChatMember', 500, 'Internal Server Error', GROUP_ID, 1);
    h.tg.failNext('getChatMember', 500, 'Internal Server Error', -1001000000500);
    h.tg.failNext('getChat', 500, 'Internal Server Error');
    expect(await username()).toEqual(BUSY);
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
