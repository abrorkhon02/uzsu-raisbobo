import { request as httpRequest } from 'node:http';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { signed, type Started } from '../helpers/chatWeb';
import { GROUP_ID, testPrisma, usingPrisma } from '../helpers/harness';
import { address, BUSY, call, confirmed, ends, FARIDA, KAMILA, LENA, LIMITED, listed, MALIKA, MEMBERS, NODIR, OWNER, OYBEK, REFUSED, RUSTAM, SABINA, startPeople, STRANGER } from '../helpers/peopleWorld';
import { exif, jpeg, lossyWebp, withSegments } from '../helpers/pictures';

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

const LARGE = [422, { state: 'picture_refused', reason: 'large' }];
const BAD = [400, { state: 'bad_request' }];
const KB = 1024;

/** Sends the headers of a photo and `body`, which may be less than they promise, and reads the answer. */
function send({ h, port }: Started, { id }: { id: number }, headers: Record<string, string>, body: Buffer): Promise<[number, unknown]> {
  const all = { connection: 'close', 'content-type': 'application/octet-stream', 'x-init-data': signed(h, id), 'x-real-ip': address(), ...headers };
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/api/chat/picture', headers: all }, (res) => {
      let text = '';
      res.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8');
        // The answer to a body that never comes: the server keeps the connection until this side ends it.
        if (text.length < Number(res.headers['content-length'])) return;
        resolve([res.statusCode ?? 0, JSON.parse(text)]);
        req.destroy();
      });
    });
    req.on('error', reject);
    req.flushHeaders();
    req.write(body);
  });
}

const upload = (started: Started, who: { id: number }, photo: Buffer, thumb: Buffer): Promise<[number, unknown]> =>
  send(started, who, { 'content-length': String(photo.length + thumb.length), 'x-thumb-bytes': String(thumb.length) }, Buffer.concat([photo, thumb]));

const pictured = async ({ h }: Started): Promise<number[]> => [...(await h.rawStore.pictures.faces()).keys()].sort((a, b) => a - b);
const melon = { avatar: 'melon' };

describe('an own photo', () => {
  it('is stored without its hidden data and shown to the others at once', async () => {
    const started = await start();
    const [status, body] = await upload(started, NODIR, withSegments(jpeg(512), exif), withSegments(jpeg(128), exif));
    expect([status, body]).toEqual([200, { state: 'saved', face: { photo: expect.any(Number) as number } }]);
    expect((await listed(started, MALIKA)).Nodir!.face).toEqual((body as { face: unknown }).face);
    const [photo, thumb] = [await started.h.rawStore.pictures.photo(NODIR.id), (await started.h.rawStore.pictures.thumbs([NODIR.id])).get(NODIR.id)];
    expect([photo!.type, photo!.bytes.includes('GPS'), thumb!.bytes.includes('GPS')]).toEqual(['image/jpeg', false, false]);
  });

  it('is refused for its size by the headers, before the body arrives', async () => {
    const started = await start();
    const promised = (photo: number, thumb: number) => send(started, NODIR, { 'content-length': String(photo + thumb), 'x-thumb-bytes': String(thumb) }, Buffer.alloc(0));
    // Not a byte of the body is ever sent.
    expect(await promised(200 * KB + 1, 20 * KB)).toEqual(LARGE);
    expect(await promised(100 * KB, 20 * KB + 1)).toEqual(LARGE);
    // At the limit the body is read, and refused for what it is.
    expect(await upload(started, NODIR, Buffer.alloc(200 * KB), Buffer.alloc(20 * KB))).toEqual([422, { state: 'picture_refused', reason: 'type' }]);
    expect(await pictured(started)).toEqual([]);
  });

  it('is refused when the headers name no small picture, or one that leaves nothing, or another type of body', async () => {
    const started = await start();
    const wrong: Record<string, string>[] = [{ 'content-length': '100' }, { 'content-length': '100', 'x-thumb-bytes': '100' }, { 'content-length': '100', 'x-thumb-bytes': '-1' }, { 'content-length': '100', 'x-thumb-bytes': '10', 'content-type': 'image/webp' }];
    for (const headers of wrong) {
      expect([headers, await send(started, NODIR, headers, Buffer.alloc(0))]).toEqual([headers, BAD]);
    }
  });

  it('is refused in the wrong measures, and the old picture stays', async () => {
    const started = await start();
    await started.h.rawStore.pictures.put(NODIR.id, melon, started.h.now.value);
    expect(await upload(started, NODIR, lossyWebp(511), lossyWebp(128))).toEqual([422, { state: 'picture_refused', reason: 'pixels' }]);
    expect((await listed(started, NODIR)).Nodir!.face).toEqual(melon);
  });

  it('is taken ten times in ten minutes and not an eleventh, refused ones included', async () => {
    const started = await start();
    for (let at = 0; at < 10; at += 1) expect((await upload(started, NODIR, lossyWebp(511), lossyWebp(128)))[0]).toBe(422);
    expect(await upload(started, NODIR, lossyWebp(512), lossyWebp(128))).toEqual(LIMITED);
    expect((await upload(started, MALIKA, lossyWebp(512), lossyWebp(128)))[0]).toBe(200);
    started.h.now.value = new Date(started.h.now.value.getTime() + 10 * 60_000);
    expect((await upload(started, NODIR, lossyWebp(512), lossyWebp(128)))[0]).toBe(200);
  });
});

describe('who sets a picture', () => {
  it('refuses everybody without a confirmed position of their own, a photo and an avatar alike', async () => {
    const started = await start();
    await ends(started.h, MALIKA);
    // Kamila reads the page through the exec group, but is not on it.
    for (const who of [STRANGER, SABINA, KAMILA, MALIKA]) {
      expect([who.first_name, await upload(started, who, lossyWebp(512), lossyWebp(128)), await call(started, who, 'picture_avatar', melon)]).toEqual([who.first_name, REFUSED, REFUSED]);
    }
    expect(await pictured(started)).toEqual([]);
  });

  it('sets only the picture of the person who signed in, whoever the request names', async () => {
    const started = await start();
    const { key } = (await listed(started, OWNER)).Nodir!;
    expect(await call(started, OWNER, 'picture_avatar', { ...melon, person: key, userId: NODIR.id })).toEqual([200, { state: 'saved', face: melon }]);
    expect(await pictured(started)).toEqual([OWNER.id]);
  });

  it('takes a key of the list, one of Mosh included, and no other', async () => {
    const started = await start();
    const animals = ['alabay', 'tazy', 'corgi', 'dachshund', 'husky', 'puppy'].map((dog) => `dog-${dog}`).concat(['ginger', 'tuxedo', 'black', 'siamese', 'calico', 'white'].map((cat) => `cat-${cat}`));
    for (const avatar of ['tea-bowl', 'cotton', 'stork', ...animals, 'mosh-8']) expect(await call(started, NODIR, 'picture_avatar', { avatar })).toEqual([200, { state: 'saved', face: { avatar } }]);
    for (const avatar of ['cotton-branch', 'storks', 'mosh-9', '../melon', '', 7, undefined]) expect([avatar, await call(started, NODIR, 'picture_avatar', { avatar })]).toEqual([avatar, BAD]);
    expect((await listed(started, NODIR)).Nodir!.face).toEqual({ avatar: 'mosh-8' });
  });
});

it.each([
  ['picture_avatar', { avatar: 'melon' }],
  ['picture_remove', {}],
])('takes %s sixty times in ten minutes and not once more', async (action, body) => {
  const started = await start();
  for (let at = 0; at < 60; at += 1) expect((await call(started, NODIR, action, body))[0]).toBe(200);
  expect(await call(started, NODIR, action, body)).toEqual(LIMITED);
  expect((await call(started, MALIKA, action, body))[0]).toBe(200);
});

describe('who removes a picture', () => {
  /** Everybody but Malika's own superiors tries; who may is what the page says as well. */
  async function removes(started: Started, who: { id: number }, target: 'Malika' | 'Farida' | 'Amina'): Promise<[boolean, unknown[]]> {
    const id = { Malika: MALIKA, Farida: FARIDA, Amina: OWNER }[target].id;
    await started.h.rawStore.pictures.put(id, melon, started.h.now.value);
    const { key, mayRemove } = (await listed(started, who))[target]!;
    return [mayRemove, await call(started, who, 'picture_remove', { person: key })];
  }
  const DONE = [true, [200, { state: 'removed' }]];
  const NO = [false, REFUSED];

  it('lets the own person, with or without the key, and leaves everybody else theirs', async () => {
    const started = await start();
    for (const { id } of [NODIR, MALIKA]) await started.h.rawStore.pictures.put(id, melon, started.h.now.value);
    expect(await call(started, NODIR, 'picture_remove')).toEqual([200, { state: 'removed' }]);
    expect(await pictured(started)).toEqual([MALIKA.id]);
    const { key } = (await listed(started, MALIKA)).Malika!;
    expect(await call(started, MALIKA, 'picture_remove', { person: key })).toEqual([200, { state: 'removed' }]);
    expect(await pictured(started)).toEqual([]);
  });

  it('lets the owner, the leadership of the branch and the executive of the team', async () => {
    const started = await start();
    for (const who of [OWNER, LENA, FARIDA]) {
      expect([who.first_name, await removes(started, who, 'Malika')]).toEqual([who.first_name, DONE]);
      expect(await pictured(started)).toEqual([]);
    }
    // The owner keeps the right outside every exec group.
    started.h.tg.setStatus(GROUP_ID, OWNER.id, 'left');
    started.h.tg.setStatus(MEMBERS, OWNER.id, 'member');
    expect(await removes(started, OWNER, 'Malika')).toEqual(DONE);
  });

  it('refuses a peer, a lower rank and another country, and the picture stays', async () => {
    const started = await start();
    const tries = [
      [NODIR, 'Malika'], // both officers of one team
      [KAMILA, 'Malika'], // no position
      [OYBEK, 'Malika'], // leads the other country
      [RUSTAM, 'Farida'], // both executives of one team
      [MALIKA, 'Farida'], // below her
      [LENA, 'Amina'], // below the owner
    ] as const;
    for (const [who, target] of tries) expect([who.first_name, target, await removes(started, who, target)]).toEqual([who.first_name, target, NO]);
    expect(await pictured(started)).toEqual([OWNER.id, FARIDA.id, MALIKA.id].sort((a, b) => a - b));
  });

  it('asks for the right at the press: a rank taken or a group left since the page was read counts', async () => {
    const started = await start();
    const { h } = started;
    await confirmed(h, FARIDA, { country: 'UK', team: 'it' });
    await h.rawStore.pictures.put(MALIKA.id, melon, h.now.value);
    const { key, mayRemove } = (await listed(started, FARIDA)).Malika!;
    expect(mayRemove).toBe(true);
    // She still reads the page by her place in the UK.
    const own = (await h.rawStore.positions.of(FARIDA.id)).find(({ country, state }) => country === 'DE' && state === 'confirmed')!;
    await h.app.positionDesk.end(OWNER.id, own.id);
    expect(await call(started, FARIDA, 'picture_remove', { person: key })).toEqual(REFUSED);

    // Lena leads Germany and still reads the page, but has left its exec group.
    expect((await listed(started, LENA)).Malika!.mayRemove).toBe(true);
    h.tg.setStatus(GROUP_ID, LENA.id, 'left');
    h.tg.setStatus(MEMBERS, LENA.id, 'member');
    expect(await call(started, LENA, 'picture_remove', { person: key })).toEqual(REFUSED);
    expect(await pictured(started)).toEqual([MALIKA.id]);
  });

  it('answers busy and removes nothing while Telegram does not say who is in the exec groups', async () => {
    const started = await start();
    const { h } = started;
    await h.rawStore.pictures.put(MALIKA.id, melon, h.now.value);
    const { key } = (await listed(started, FARIDA)).Malika!;
    // The first question is whether she may read the page, the second is about her right.
    h.tg.failNext('getChatMember', 500, 'Internal Server Error', undefined, 1);
    expect(await call(started, FARIDA, 'picture_remove', { person: key })).toEqual(BUSY);
    expect(await pictured(started)).toEqual([MALIKA.id]);
  });

  it('answers a key nobody listed has like one that never was', async () => {
    const started = await start();
    const { h } = started;
    await h.rawStore.pictures.put(MALIKA.id, melon, h.now.value);
    const { key } = (await listed(started, OWNER)).Malika!;
    await ends(h, MALIKA);
    for (const person of [key, 'AAAAAAAAAAAAAAAAAAAAAA', 7, null]) expect([person, await call(started, OWNER, 'picture_remove', { person })]).toEqual([person, REFUSED]);
  });
});

describe('the end of a position', () => {
  it('hides the picture at once and deletes it with the next tick, and only that one', async () => {
    const started = await start();
    const { h } = started;
    await upload(started, MALIKA, lossyWebp(512), lossyWebp(128));
    for (const { id } of [NODIR, FARIDA]) await h.rawStore.pictures.put(id, melon, h.now.value);
    // Farida keeps a second position.
    await confirmed(h, FARIDA, { team: 'it' });
    const { key } = (await listed(started, NODIR)).Malika!;
    const first = (await h.rawStore.positions.of(FARIDA.id)).find(({ team }) => team === 'finance-coop')!;
    await h.app.positionDesk.end(OWNER.id, first.id);
    await ends(h, MALIKA);

    expect(await call(started, NODIR, 'people_faces', { people: [key] })).toEqual([200, { faces: [] }]);
    expect(await call(started, NODIR, 'people_photo', { person: key })).toEqual(REFUSED);
    expect(await pictured(started)).toEqual([FARIDA.id, MALIKA.id, NODIR.id]);
    await h.app.positionsTick();
    expect(await pictured(started)).toEqual([FARIDA.id, NODIR.id]);
  });

  it('keeps the picture of somebody confirmed again after the ended position was read', async () => {
    const started = await start();
    const { h } = started;
    await h.rawStore.pictures.put(MALIKA.id, melon, h.now.value);
    await ends(h, MALIKA);
    const { positions } = h.app;
    const all = positions.all.bind(positions);
    // Confirmed again between the reading of all rows and the deleting.
    positions.all = async () => {
      positions.all = all;
      const read = await all();
      await confirmed(h, MALIKA);
      await h.rawStore.pictures.put(MALIKA.id, melon, h.now.value);
      return read;
    };
    await h.app.positionsTick();
    expect(await pictured(started)).toEqual([MALIKA.id]);
  });

  it('deletes nothing when the positions cannot be read, or name nobody', async () => {
    const started = await start();
    const { h } = started;
    await h.rawStore.pictures.put(MALIKA.id, melon, h.now.value);
    await ends(h, MALIKA);
    const { positions } = h.rawStore;
    const all = positions.all.bind(positions);
    positions.all = () => Promise.reject(new Error('no database'));
    await expect(h.app.positionsTick()).rejects.toThrow('no database');
    positions.all = () => Promise.resolve([]);
    await h.app.positionsTick();
    expect(await pictured(started)).toEqual([MALIKA.id]);
    positions.all = all;
    await h.app.positionsTick();
    expect(await pictured(started)).toEqual([]);
  });
});

it('writes nothing about a picture or a person to the log but that a call was made', async () => {
  const started = await start();
  const { h } = started;
  const { key } = (await listed(started, FARIDA)).Malika!;
  await h.rawStore.pictures.put(MALIKA.id, melon, h.now.value);
  h.logs.length = 0;
  await call(started, FARIDA, 'picture_avatar', { avatar: 'samovar' });
  await call(started, FARIDA, 'picture_remove', { person: key });
  // The clock of a line can hold the digits of an id by chance.
  const log = h.logs.join('\n').replace(/"time":\d+,/g, '');
  expect(log).toContain('"action":"picture_remove"');
  for (const personal of ['samovar', 'melon', key, String(MALIKA.id), 'Malika']) expect([personal, log.includes(personal)]).toEqual([personal, false]);
});
