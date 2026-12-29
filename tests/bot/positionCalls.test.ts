import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { TitledPlace } from '../../src/positions/types';
import { send, type Raw } from '../helpers/answerPageWeb';
import { signed, startChatServer, TOKEN, type Started } from '../helpers/chatWeb';
import { GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { user } from '../helpers/telegram';

// The calls behind the cards of the app, asked over HTTP the way its page asks. Invented people.

const MEMBERS = -1001000000400;
const UK_GROUP = -1001000000500;
const OWNER = TG.amina;
const LENA = user(7107, 'Lena', 'lena_w'); // leads Germany
const TIMUR = user(7108, 'Timur', 'timur_t'); // leads Germany too
const OYBEK = user(7110, 'Oybek', 'oybek_k'); // leads the UK
const FARIDA = user(7111, 'Farida', 'farida_f'); // confirmed for the finance of Germany in a test
const CLAIMANT = TG.member;
const OTHER = TG.stranger;
const EMAIL = 'malika@uzsu.example';
const REFUSED = [403, { state: 'not_available' }];
const BAD = [400, { state: 'bad_request' }];

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'uk-exec', chatId: UK_GROUP, country: 'UK', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [OWNER.id, LENA.id, TIMUR.id, OYBEK.id],
  brief: [],
  mail: new Map(),
  owner: OWNER.id,
  members: { dailyRequests: 200, maxAnswerTokens: 400 },
  leaders: [...[LENA, TIMUR].map(({ id }) => ({ telegramId: id, country: 'DE' as const })), { telegramId: OYBEK.id, country: 'UK' }],
  globalRoles: [{ telegramId: OWNER.id, level: 'chairperson', team: 'leadership' }],
};
const PEOPLE = [LENA, TIMUR, OYBEK, FARIDA].map(({ id, first_name: name }) => ({ name: `${name} Weber`, telegramId: id, linearEmail: `${name.toLowerCase()}@uzsu.example` }));

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

async function start(): Promise<Started> {
  const started = await startChatServer({ register: REGISTER, people: PEOPLE, pages: true, newcomers: true });
  close = started.close;
  const { h } = started;
  for (const { id } of [OWNER, LENA, TIMUR]) h.tg.setStatus(GROUP_ID, id, 'member');
  h.tg.setStatus(UK_GROUP, OYBEK.id, 'member');
  h.tg.setStatus(GROUP_ID, CLAIMANT.id, 'left');
  for (const { id } of [CLAIMANT, OTHER]) h.tg.setStatus(MEMBERS, id, 'member');
  await h.app.positions.load();
  await h.app.positions.fill();
  return started;
}

const OFFICER: TitledPlace = { country: 'DE', rank: 'officer', team: 'finance-coop', title: null };

/** The form of the claimant, and the cards it sends. */
async function claims(h: Harness, wish: Partial<TitledPlace> = {}, over: { email?: string } = {}): Promise<string> {
  await h.app.positionService.sent(CLAIMANT.id, { fullName: 'Malika Karimova', email: EMAIL, position: 'Finance', username: 'malika_k', ...over }, { ...OFFICER, ...wish });
  await h.app.idle();
  return (await h.rawStore.positions.of(CLAIMANT.id)).find(({ state }) => state === 'claimed')!.id;
}

/** Makes somebody the confirmed executive of the finance of Germany. */
async function leadsFinance(h: Harness, { id }: { id: number }): Promise<void> {
  const claimed = await h.app.positionDesk.claim(id, { ...OFFICER, rank: 'executive' });
  if (claimed.outcome !== 'claimed') throw new Error(claimed.outcome);
  expect((await h.app.positionDesk.confirm(OWNER.id, claimed.position.id)).outcome).toBe('confirmed');
  await h.app.positions.refresh();
}

type Who = { id: number; username?: string };
let client = 0;
/** One call from an address of its own, so that only the limits of the person count. */
async function call({ h, port }: Started, who: Who, action: 'positions' | 'position_decide', body: Record<string, unknown> = {}): Promise<[number, unknown]> {
  client += 1;
  const headers = { 'content-type': 'application/json', 'x-real-ip': `203.0.${client >> 8}.${client & 255}` };
  const res: Raw = await send(port, 'POST', `/api/chat/${action}`, JSON.stringify({ ...body, initData: signed(h, who.id, TOKEN, who.username) }), headers);
  return [res.status, JSON.parse(res.body)];
}
interface Shown {
  own: Record<string, unknown> | null;
  cards: ({ id: string; version: number; places: { country: string; team: string; rank: string }[] } & Record<string, unknown>)[];
  ask: boolean;
}
async function shown(started: Started, who: Who): Promise<Shown> {
  const [status, body] = await call(started, who, 'positions');
  expect(status).toBe(200);
  return body as Shown;
}
async function decide(started: Started, who: Who, body: Record<string, unknown>): Promise<[number, unknown]> {
  const answer = await call(started, who, 'position_decide', body);
  await started.h.app.idle();
  return answer;
}
const states = async (h: Harness): Promise<string[]> => (await h.rawStore.positions.of(CLAIMANT.id)).map(({ state, country, team, rank, title }) => `${state} ${country} ${team} ${rank} ${title}`).sort();

describe('what the app shows of positions', () => {
  it('gives the address and the Linear row to somebody told who may decide, and to nobody else', async () => {
    const started = await start();
    const { h } = started;
    h.linear.users.push({ id: 'u-malika', name: 'M. Karimova', email: EMAIL });
    const id = await claims(h);

    const { cards } = await shown(started, LENA);
    expect(cards).toHaveLength(1);
    const { places, ...card } = cards[0]!;
    expect(card).toEqual({
      id,
      state: 'open',
      version: 1,
      name: 'Malika Karimova',
      username: 'malika_k',
      place: 'Finance officer · Germany',
      country: 'DE',
      team: 'finance-coop',
      rank: 'officer',
      title: null,
      groups: ['Germany'],
      email: EMAIL,
      linear: 'Found',
      linearName: 'M. Karimova',
    });
    // Everything below the leadership of Germany, and nothing elsewhere.
    expect(places).toHaveLength(15);
    expect(new Set(places.map(({ country }) => country))).toEqual(new Set(['DE']));
    expect(new Set(places.map(({ rank }) => rank))).toEqual(new Set(['executive', 'officer', 'member']));

    // The owner may decide it and was not told, the UK leader may not, and a member decides nothing.
    for (const who of [OWNER, OYBEK, OTHER]) expect([who.first_name, (await shown(started, who)).cards]).toEqual([who.first_name, []]);
  });

  it('shows the claimant the state and who confirms, never the check of the address', async () => {
    const started = await start();
    const id = await claims(started.h);
    const waiting = { state: 'claimed', place: 'Finance officer · Germany', by: [{ name: 'Lena Weber', role: 'Leadership' }, { name: 'Timur Weber', role: 'Leadership' }], text: 'Lena or Timur confirms' };
    expect(await shown(started, CLAIMANT)).toEqual({ own: waiting, cards: [], ask: false });

    // Somebody nearer is confirmed now and has no card: the names stay those of the people who have one.
    started.h.tg.setStatus(GROUP_ID, FARIDA.id, 'member');
    await leadsFinance(started.h, FARIDA);
    expect((await shown(started, CLAIMANT)).own).toEqual(waiting);

    const at = started.h.now.value.toISOString();
    await decide(started, LENA, { id, version: 1, choice: 'confirm' });
    expect(await shown(started, CLAIMANT)).toEqual({ own: { state: 'confirmed', place: 'Finance officer · Germany', by: { name: 'Lena Weber', role: 'Leadership' }, at, adjusted: false }, cards: [], ask: false });

    // Read in from the files at the start: nobody confirmed it, so the page has no news to show.
    expect((await shown(started, LENA)).own).toMatchObject({ state: 'confirmed', by: null, at: null });
    // Read in later than somebody confirmed another place, it does not hide that.
    await leadsFinance(started.h, LENA);
    await started.h.rawStore.positions.locked([LENA.id], async (positions) => {
      const files = (await positions.of(LENA.id)).find(({ source }) => source === 'files')!;
      await positions.change(files.id, { decidedAt: new Date(Date.parse(at) + 60_000) });
    });
    expect((await shown(started, LENA)).own).toMatchObject({ place: 'Finance executive · Germany', at });

    // A leadership of Germany is confirmed from outside it, which the role says.
    await started.h.app.positionService.sent(OTHER.id, { fullName: 'Lola N', email: 'lola@uzsu.example', position: 'Deputy', username: null }, { country: 'DE', team: null, rank: 'leadership', title: 'Deputy' });
    await started.h.app.idle();
    expect((await shown(started, OTHER)).own).toMatchObject({ by: [{ role: 'Leadership · Global' }] });
  });

  it('tells the claimant who said no, with the username they said it under', async () => {
    const started = await start();
    const id = await claims(started.h);
    const at = started.h.now.value.toISOString();
    // A name in the body is nobody's: the signed one counts.
    await decide(started, LENA, { id, version: 1, choice: 'decline', username: 'somebody_else', userId: OWNER.id });
    expect((await shown(started, CLAIMANT)).own).toEqual({ state: 'declined', place: 'Finance officer · Germany', by: { name: 'Lena Weber', role: 'Leadership' }, at, username: 'lena_w' });
  });

  it('takes the card back from somebody told who may not decide any more, though still an exec elsewhere', async () => {
    const started = await start();
    const { h } = started;
    h.tg.setStatus(GROUP_ID, OYBEK.id, 'member');
    await leadsFinance(h, OYBEK);
    const id = await claims(h);
    expect((await shown(started, OYBEK)).cards).toMatchObject([{ id, email: EMAIL }]);

    // The leader of the UK is an exec there still; what they decide in Germany went through its group.
    h.tg.setStatus(GROUP_ID, OYBEK.id, 'left');
    expect((await shown(started, OYBEK)).cards).toEqual([]);
    expect(await decide(started, OYBEK, { id, version: 1, choice: 'confirm' })).toEqual(REFUSED);
    expect(await states(h)).toEqual(['claimed DE finance-coop officer null']);
  });

  it('asks for a position once, only somebody with a form and none, and never the owner', async () => {
    const started = await start();
    const { h } = started;
    expect((await shown(started, OTHER)).ask).toBe(false);
    for (const { id } of [OTHER, OWNER, CLAIMANT]) await h.rawStore.saveMemberDetails({ telegramId: id, fullName: 'Lola N', email: `p${id}@example.org`, position: 'Helper', now: h.now.value });
    await claims(h);
    expect((await shown(started, OTHER)).ask).toBe(true);
    for (const who of [OTHER, OWNER, CLAIMANT]) expect([who.first_name, (await shown(started, who)).ask]).toEqual([who.first_name, false]);
  });

  it('is counted by person: 60 calls a minute, the next is refused', async () => {
    const started = await start();
    for (let n = 1; n <= 60; n += 1) expect([n, (await call(started, OTHER, 'positions'))[0]]).toEqual([n, 200]);
    expect((await call(started, OTHER, 'positions'))[0]).toBe(429);
    expect((await call(started, CLAIMANT, 'positions'))[0]).toBe(200);
    for (let n = 1; n <= 60; n += 1) expect([n, (await call(started, LENA, 'position_decide'))[0]]).toEqual([n, 400]);
    expect((await call(started, LENA, 'position_decide'))[0]).toBe(429);
  });
});

describe('deciding a claim in the app', () => {
  it('is refused with one answer to everybody but an exec who was told, whatever the body says', async () => {
    const started = await start();
    const { h } = started;
    const id = await claims(h);
    const confirm = { id, version: 1, choice: 'confirm' };
    h.tg.setStatus(GROUP_ID, TIMUR.id, 'left');
    h.tg.setStatus(MEMBERS, TIMUR.id, 'member');

    for (const who of [OWNER, OYBEK, OTHER, CLAIMANT, TIMUR, TG.dilnoza]) expect([who.first_name, ...(await decide(started, who, { ...confirm, userId: LENA.id }))]).toEqual([who.first_name, ...REFUSED]);
    expect(await decide(started, LENA, { ...confirm, id: '00000000-0000-4000-8000-000000000000' })).toEqual(REFUSED);
    expect(await states(h)).toEqual(['claimed DE finance-coop officer null']);

    expect(await decide(started, LENA, confirm)).toEqual([
      200,
      {
        state: 'confirmed',
        card: {
          id,
          state: 'closed',
          name: 'Malika Karimova',
          username: 'malika_k',
          place: 'Finance officer · Germany',
          country: 'DE',
          team: 'finance-coop',
          rank: 'officer',
          title: null,
          status: 'Confirmed',
          by: 'Lena Weber',
          at: h.now.value.toISOString(),
          linear: 'Linked later',
        },
      },
    ]);
    expect(await states(h)).toEqual(['confirmed DE finance-coop officer null']);
    // Told once, and no exec any more: not even who decided.
    expect(await decide(started, TIMUR, confirm)).toEqual(REFUSED);
  });

  it('confirms another place from the lists, and nothing from outside them', async () => {
    const started = await start();
    const { h } = started;
    const id = await claims(h, { rank: 'executive' });
    const adjust = { id, version: 1, choice: 'adjust', country: 'DE', team: 'it', rank: 'member' };
    const wrong: Record<string, unknown>[] = [
      { country: 'FR' },
      { country: undefined },
      { team: 'other' },
      { team: null },
      { rank: 'owner' },
      { rank: 'leadership' },
      { team: 'leadership' },
      { title: 't'.repeat(65) },
      { title: 7 },
      { title: 'x@y' },
      { choice: 'remove' },
      { choice: undefined },
      { version: '1' },
      { version: 1.5 },
      { id: 'position-1' },
    ];
    for (const over of wrong) expect([over, ...(await decide(started, LENA, { ...adjust, ...over }))]).toEqual([over, ...BAD]);
    // On the lists, and not the leader's to give.
    for (const over of [{ country: 'UK' }, { country: 'Global' }, { team: 'leadership', rank: 'leadership' }]) expect([over, ...(await decide(started, LENA, { ...adjust, ...over }))]).toEqual([over, ...REFUSED]);
    expect(await states(h)).toEqual(['claimed DE finance-coop executive null']);

    expect(await decide(started, LENA, { ...adjust, title: 'Photographer' })).toMatchObject([200, { state: 'confirmed', card: { state: 'closed', place: 'IT member, Photographer · Germany', status: 'Confirmed' } }]);
    expect(await states(h)).toEqual(['confirmed DE it member Photographer', 'declined DE finance-coop executive null']);
    expect((await shown(started, CLAIMANT)).own).toMatchObject({ state: 'confirmed', place: 'IT member, Photographer · Germany', adjusted: true });
  });

  it('offers an executive the lower places of their own team alone', async () => {
    const started = await start();
    const { h } = started;
    h.tg.setStatus(GROUP_ID, FARIDA.id, 'member');
    await leadsFinance(h, FARIDA);
    const id = await claims(h);

    const { cards } = await shown(started, FARIDA);
    expect(cards.map(({ places }) => places)).toEqual([
      [
        { country: 'DE', team: 'finance-coop', rank: 'officer' },
        { country: 'DE', team: 'finance-coop', rank: 'member' },
      ],
    ]);
    expect((await shown(started, CLAIMANT)).own).toMatchObject({ by: [{ name: 'Farida Weber', role: 'Finance executive' }], text: 'Farida confirms' });
    expect(await decide(started, FARIDA, { id, version: 1, choice: 'adjust', country: 'DE', team: 'it', rank: 'officer' })).toEqual(REFUSED);
    expect(await states(h)).toEqual(['claimed DE finance-coop officer null']);
  });

  it('shows the new card for one that changed, and the closed one, without the address, for one decided already', async () => {
    const started = await start();
    const { h } = started;
    const id = await claims(h);
    await claims(h, {}, { email: 'new@uzsu.example' });
    expect(await decide(started, LENA, { id, version: 1, choice: 'confirm' })).toMatchObject([200, { state: 'changed', text: 'This changed. Look again.', card: { id, state: 'open', version: 2, email: 'new@uzsu.example' } }]);
    expect(await states(h)).toEqual(['claimed DE finance-coop officer null']);

    expect((await decide(started, LENA, { id, version: 2, choice: 'decline' }))[0]).toBe(200);
    const [status, body] = await decide(started, TIMUR, { id, version: 2, choice: 'confirm' });
    expect([status, body]).toMatchObject([200, { state: 'gone', text: 'Already decided', card: { state: 'closed', status: 'Not confirmed', by: 'Lena Weber' } }]);
    expect(JSON.stringify(body)).not.toContain('uzsu.example');
    expect(await states(h)).toEqual(['declined DE finance-coop officer null']);
    expect(h.logs.join('\n')).not.toContain('new@uzsu.example');
  });
});
