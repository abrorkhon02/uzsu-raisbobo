import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { send } from '../helpers/answerPageWeb';
import { signed, type Started } from '../helpers/chatWeb';
import { GROUP_ID, MINUTE, testPrisma, usingPrisma, type Harness } from '../helpers/harness';
import { address, ask, call, confirmed, FARIDA, KAMILA, LENA, LIMITED, MALIKA, NODIR, OWNER, OYBEK, REFUSED, SABINA, startPeople, STRANGER } from '../helpers/peopleWorld';
import { BOT_INFO, privateText } from '../helpers/telegram';

// The calls of the app about invites by link, asked over HTTP the way the page asks. Invented people.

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

const UMID = { firstName: 'Umid', country: 'DE', team: 'it', position: 'officer', title: null, email: '' };
const GONE = 'This invite link no longer works.';
const DAY = 24 * 60 * MINUTE;

interface Invite {
  id: string;
  firstName: string;
  words: string;
  place: Record<string, unknown>;
  sent: string;
  ends: string;
  by?: string;
}
interface Made {
  state: 'made';
  invite: Invite;
  link: string;
  text: string;
  share: string;
}

async function made(started: Started, who: { id: number }, over: Record<string, unknown> = {}): Promise<Made> {
  const [status, body] = await call(started, who, 'invite_make', { ...UMID, ...over });
  if (status !== 200 || (body as Made).state !== 'made') throw new Error(`not made: ${status} ${JSON.stringify(body)}`);
  return body as Made;
}
const codeOf = ({ link }: Made): string => new URL(link).searchParams.get('start')!;
async function page(started: Started, who: { id: number }): Promise<{ may: { invite: { country: string; team: string | null; rank: string }[] }; invites: Invite[] }> {
  const [status, body] = await call(started, who, 'people');
  if (status !== 200) throw new Error(`people answered ${status}`);
  return body as Awaited<ReturnType<typeof page>>;
}
const offered = async (started: Started, who: { id: number }): Promise<string[]> => (await page(started, who)).may.invite.map(({ country, team, rank }) => `${country} ${team ?? 'leadership'} ${rank}`).sort();
async function says(h: Harness, who: typeof STRANGER, words: string): Promise<string> {
  await h.send(privateText(who, words));
  await h.app.idle();
  return h.tg.textsTo(who.id).at(-1)!;
}

const TEAMS = ['operations', 'infocom', 'finance-coop', 'it', 'strategy'];
const inTeams = (country: string): string[] => TEAMS.flatMap((team) => ['executive', 'officer', 'member'].map((rank) => `${country} ${team} ${rank}`));

describe('who may invite to what', () => {
  it('offers each rank the places below it, and makes no invite beyond them', async () => {
    const started = await start();
    const { h } = started;
    // Kamila is an executive of the Global IT, Sabina the Global chairperson; both decide through an exec group.
    h.tg.setStatus(GROUP_ID, SABINA.id, 'member');
    await confirmed(h, KAMILA, { country: 'Global', team: 'it', rank: 'executive' });
    await confirmed(h, SABINA, { country: 'Global', team: null, rank: 'leadership' });

    expect(await offered(started, MALIKA)).toEqual([]);
    expect(await offered(started, FARIDA)).toEqual(['DE finance-coop member', 'DE finance-coop officer']);
    expect(await offered(started, LENA)).toEqual(inTeams('DE').sort());
    expect(await offered(started, KAMILA)).toEqual(['Global it member', 'Global it officer']);
    expect(await offered(started, SABINA)).toEqual([...inTeams('DE'), ...inTeams('UK'), ...inTeams('Global'), 'DE leadership leadership', 'UK leadership leadership'].sort());

    const tries: [{ id: number }, string, string, string, string][] = [
      [MALIKA, 'DE', 'finance-coop', 'member', 'refused'],
      [FARIDA, 'DE', 'finance-coop', 'officer', 'made'],
      [FARIDA, 'DE', 'finance-coop', 'executive', 'refused'],
      [FARIDA, 'DE', 'it', 'member', 'refused'],
      [LENA, 'DE', 'strategy', 'executive', 'made'],
      [LENA, 'UK', 'it', 'member', 'refused'],
      [KAMILA, 'Global', 'it', 'officer', 'made'],
      [KAMILA, 'DE', 'it', 'officer', 'refused'],
    ];
    for (const [who, country, team, position, state] of tries) {
      const [, body] = await call(started, who, 'invite_make', { ...UMID, country, team, position });
      expect([who.id, country, team, position, (body as { state: string }).state]).toEqual([who.id, country, team, position, state]);
    }
    expect((await made(started, SABINA, { country: 'UK', team: 'leadership', position: 'Deputy' })).invite.words).toBe('Deputy · UK');
    expect((await page(started, OWNER)).invites).toHaveLength(4);
  });

  it('refuses every call of somebody who may not read the page', async () => {
    const started = await start();
    const { invite } = await made(started, LENA);

    for (const who of [STRANGER, SABINA]) {
      for (const action of ['invite_make', 'invite_share', 'invite_withdraw']) expect([action, ...(await call(started, who, action, { ...UMID, id: invite.id }))]).toEqual([action, ...REFUSED]);
    }
    expect((await page(started, LENA)).invites.map(({ id }) => id)).toEqual([invite.id]);
  });

  it('shows the page without Invite while the places cannot be read', async () => {
    const started = await start();
    await made(started, LENA);
    const { positions } = started.h.rawStore;
    const of = positions.of.bind(positions);
    let asked = 0;
    // The first reading is the gate of the page; the places are read after it.
    positions.of = (userId) => (asked++ === 0 ? of(userId) : Promise.reject(new Error('no database')));
    try {
      const [status, body] = await call(started, LENA, 'people');
      expect([status, body]).toEqual([200, expect.objectContaining({ may: { invite: [] }, invites: [] })]);
      expect((body as { people: unknown[] }).people.length).toBeGreaterThan(0);
    } finally {
      positions.of = of;
    }
  });
});

describe('the open invites', () => {
  it('shows each inviter their own, and the owner all with who sent them', async () => {
    const started = await start();
    const { h } = started;
    const germany = (await made(started, LENA, { email: 'umid@example.org' })).invite;
    const britain = (await made(started, OYBEK, { country: 'UK' })).invite;

    expect((await page(started, LENA)).invites).toEqual([
      {
        id: germany.id,
        firstName: 'Umid',
        words: 'IT officer · Germany',
        place: { country: 'DE', team: 'it', position: 'officer', title: null },
        sent: h.now.value.toISOString(),
        ends: new Date(h.now.value.getTime() + 7 * DAY).toISOString(),
      },
    ]);
    expect((await page(started, OYBEK)).invites.map(({ id, by }) => [id, by])).toEqual([[britain.id, undefined]]);
    expect((await page(started, NODIR)).invites).toEqual([]);
    expect((await page(started, OWNER)).invites.map(({ id, by }) => [id, by]).sort()).toEqual(
      [
        [germany.id, 'Lena Weber'],
        [britain.id, 'Oybek Weber'],
      ].sort(),
    );

    expect(await call(started, LENA, 'invite_share', { id: britain.id })).toEqual([200, { state: 'gone' }]);
    expect(await call(started, LENA, 'invite_withdraw', { id: britain.id })).toEqual([200, { state: 'gone' }]);
    expect(await call(started, OWNER, 'invite_withdraw', { id: britain.id })).toEqual([200, { state: 'withdrawn' }]);
    expect((await page(started, OYBEK)).invites).toEqual([]);
  });

  it('answers wrong fields like the form, and makes nothing', async () => {
    const started = await start();
    const wrong = (over: Record<string, unknown>) => call(started, LENA, 'invite_make', { ...UMID, ...over });

    expect(await wrong({ firstName: 'U', email: 'no', country: 'FR' })).toEqual([422, { fields: ['firstName', 'email', 'country'] }]);
    expect(await wrong({ firstName: 'um@example.org' })).toEqual([422, { fields: ['firstName'] }]);
    expect(await wrong({ team: 'none' })).toEqual([422, { fields: ['team'] }]);
    expect(await wrong({ position: 'other', title: ' ' })).toEqual([422, { fields: ['title'] }]);
    expect(await wrong({ email: 7 })).toEqual([422, { fields: ['email'] }]);
    expect(await call(started, LENA, 'invite_share', { id: 'one' })).toEqual([400, { state: 'bad_request' }]);
    expect((await page(started, LENA)).invites).toEqual([]);
  });
});

describe('the link of an invite', () => {
  it.each<[string, string]>([
    ['DE', 'Join UzSU Germany'],
    ['UK', 'Join UzSU UK'],
    ['Global', 'Join UzSU Global'],
  ])('goes to the share sheet of Telegram with nothing about the person, for %s as "%s"', async (country, words) => {
    const started = await start();
    const answer = await made(started, OWNER, { country });

    expect(answer.link).toMatch(new RegExp(`^https://t\\.me/${BOT_INFO.username}\\?start=[A-Za-z0-9_-]{43}$`));
    expect(answer.text).toBe(words);
    const share = new URL(answer.share);
    expect([share.origin + share.pathname, [...share.searchParams]]).toEqual([
      'https://t.me/share/url',
      [
        ['url', answer.link],
        ['text', words],
      ],
    ]);
  });

  it('opens Rais for somebody without a tier, with the greeting and the form', async () => {
    const started = await start();
    const { h, port } = started;
    const code = codeOf(await made(started, LENA));

    expect(await says(h, STRANGER, `/start ${code}`)).toBe('Umid, Lena invites you as IT officer in Germany.');
    const form = await send(port, 'POST', '/api/details/get', JSON.stringify({ initData: signed(h, STRANGER.id), invite: code }), { 'content-type': 'application/json', 'x-real-ip': address() });
    expect(JSON.parse(form.body)).toMatchObject({ state: 'invite', firstName: 'Umid', words: 'IT officer · Germany' });
  });

  it('ends when a new one is made for the same person, and when the invite is withdrawn', async () => {
    const started = await start();
    const { h } = started;
    const first = await made(started, LENA);
    const [, body] = await call(started, LENA, 'invite_share', { id: first.invite.id });
    const second = body as Made;

    expect(second).toMatchObject({ state: 'made', text: 'Join UzSU Germany', invite: { firstName: 'Umid', words: 'IT officer · Germany' } });
    expect(await says(h, STRANGER, `/start ${codeOf(first)}`)).toBe(GONE);
    expect(await says(h, STRANGER, `/start ${codeOf(second)}`)).toContain('invites you');
    expect(await call(started, LENA, 'invite_withdraw', { id: second.invite.id })).toEqual([200, { state: 'withdrawn' }]);
    expect(await says(h, STRANGER, `/start ${codeOf(second)}`)).toBe(GONE);
    expect((await page(started, LENA)).invites).toEqual([]);
  });

  it('is in the answer to its maker and nowhere else: not on the page, not in the store, not in the log', async () => {
    const started = await start();
    const { h } = started;
    h.logs.length = 0;
    const first = await made(started, LENA, { email: 'umid@example.org' });
    const second = (await call(started, LENA, 'invite_share', { id: first.invite.id }))[1] as Made;
    const pages = [await ask(started, LENA, 'people'), await ask(started, OWNER, 'people')].map(({ body }) => body);
    const rows = JSON.stringify([await h.rawStore.positionInvites.find(first.invite.id), await h.rawStore.positionInvites.find(second.invite.id)]);
    const log = h.logs.join('');

    expect(log).toContain('"action":"invite_make"');
    expect(pages[1]).toContain(second.invite.id);
    for (const code of [codeOf(first), codeOf(second)]) expect([...pages, rows, log].filter((text) => text.includes(code))).toEqual([]);
    expect([...pages, log].filter((text) => text.includes('umid@example.org'))).toEqual([]);
  });
});

describe('how often', () => {
  it('lets a person make and share thirty links in ten minutes, counted together', async () => {
    const started = await start();
    let { invite } = await made(started, LENA);
    for (let at = 1; at < 30; at += 1) {
      const [status, body] = await call(started, LENA, 'invite_share', { id: invite.id });
      expect(status).toBe(200);
      invite = (body as Made).invite;
    }

    expect(await call(started, LENA, 'invite_share', { id: invite.id })).toEqual(LIMITED);
    expect(await call(started, LENA, 'invite_make', UMID)).toEqual(LIMITED);
    expect((await made(started, OYBEK, { country: 'UK' })).state).toBe('made');
    started.h.now.value = new Date(started.h.now.value.getTime() + 10 * MINUTE);
    expect((await made(started, LENA)).state).toBe('made');
  }, 30_000);

  it('lets a person withdraw sixty times in ten minutes, apart from the links', async () => {
    const started = await start();
    for (let at = 0; at < 60; at += 1) expect((await call(started, LENA, 'invite_withdraw', { id: randomUUID() }))[0]).toBe(200);

    expect(await call(started, LENA, 'invite_withdraw', { id: randomUUID() })).toEqual(LIMITED);
    expect((await made(started, LENA)).state).toBe('made');
  }, 30_000);
});
