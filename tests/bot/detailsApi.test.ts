import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { PAGE_CSP } from '../../src/web/server';
import { send, type Raw } from '../helpers/answerPageWeb';
import { signed, startChatServer, type Started } from '../helpers/chatWeb';
import { text } from '../helpers/fakeModel';
import { GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 5, maxAnswerTokens: 400 },
};
const MEMBER = TG.stranger;
const NO_TIER = TG.dilnoza;
const LOLA = { name: 'Lola Nazarova', email: 'lola@example.org', position: 'Event lead' };
const REFUSED = '{"state":"not_available"}';
const JSON_BODY = { 'content-type': 'application/json' };

let close: (() => Promise<void>) | null = null;
let siteDir: string | null = null;

afterEach(async () => {
  await close?.();
  close = null;
  if (siteDir !== null) rmSync(siteDir, { recursive: true, force: true });
  siteDir = null;
});

async function start(options: { siteDir?: string } = {}): Promise<Started> {
  const started = await startChatServer({ register, pages: true, newcomers: true, statuses: [{ chatId: MEMBERS, userId: MEMBER.id, status: 'member' }], ...options });
  close = started.close;
  return started;
}

const call = (port: number, action: 'get' | 'save', body: unknown): Promise<Raw> => send(port, 'POST', `/api/details/${action}`, JSON.stringify(body), JSON_BODY);
const save = (started: Started, over: Record<string, unknown> = {}): Promise<Raw> => call(started.port, 'save', { initData: signed(started.h, MEMBER.id), ...LOLA, ...over });
const outcome = (res: Raw): [number, unknown] => [res.status, JSON.parse(res.body)];

/** The member joins a team group holding the username of an entry someone else added: the entry takes their Telegram id. */
async function attachByUsername(h: Harness, fields: { name: string; email: string; role: string }): Promise<void> {
  await h.rawStore.insertRegisterPerson({ ...fields, telegramUsername: 'shared_handle', source: 'card', now: h.now.value });
  await h.rawStore.recordGroupMembership({ chatId: GROUP_ID, telegramId: MEMBER.id, status: 'member', source: 'import', at: h.now.value, allowNewPerson: true, profile: { firstName: 'Someone', username: 'shared_handle' } });
  expect((await h.rawStore.findRegisterPersonByContact({ telegramId: MEMBER.id }))?.name).toBe(fields.name);
}

describe('opening the details form', () => {
  it('fills it from the register for a person who never submitted it', async () => {
    const { h, port } = await start();
    await h.rawStore.insertRegisterPerson({ name: 'Lola N.', email: 'lola.old@example.org', role: 'Helper', telegramId: MEMBER.id, source: 'people', now: h.now.value });

    const res = await call(port, 'get', { initData: signed(h, MEMBER.id) });

    expect(outcome(res)).toEqual([200, { name: 'Lola N.', email: 'lola.old@example.org', position: 'Helper', saved: false }]);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('keeps back the email of an entry tied to the account by its username alone', async () => {
    const { h, port } = await start();
    await attachByUsername(h, { name: 'Zarina Aliyeva', email: 'zarina@example.org', role: 'Chair' });

    expect(outcome(await call(port, 'get', { initData: signed(h, MEMBER.id) }))).toEqual([200, { name: 'Zarina Aliyeva', email: '', position: 'Chair', saved: false }]);
  });

  it('is empty for a person nothing is known about', async () => {
    const { h, port } = await start();

    expect(outcome(await call(port, 'get', { initData: signed(h, MEMBER.id) }))).toEqual([200, { name: '', email: '', position: '', saved: false }]);
  });

  it('shows what the person typed before, not the register', async () => {
    const started = await start();
    const { h, port } = started;
    await h.rawStore.insertRegisterPerson({ name: 'Lola N.', email: 'lola.old@example.org', role: 'Helper', telegramId: MEMBER.id, source: 'people', now: h.now.value });
    await save(started);

    expect(outcome(await call(port, 'get', { initData: signed(h, MEMBER.id) }))).toEqual([200, { ...LOLA, saved: true }]);
  });
});

describe('saving the details form', () => {
  it('stores the trimmed values under the signed account and leaves the register as it was', async () => {
    const started = await start();
    const { h } = started;
    await h.rawStore.insertRegisterPerson({ name: 'Lola N.', telegramId: MEMBER.id, source: 'people', now: h.now.value });

    const res = await save(started, { name: '  Lola Nazarova ', email: ' Lola@Example.org ', position: ' Event lead\n', telegramId: TG.amina.id });

    expect(outcome(res)).toEqual([200, { state: 'saved', waiting: false }]);
    expect(await h.rawStore.listMemberDetails()).toEqual([
      { telegramId: MEMBER.id, fullName: 'Lola Nazarova', email: 'lola@example.org', position: 'Event lead', createdAt: h.now.value, updatedAt: h.now.value },
    ]);
    expect(await h.rawStore.findRegisterPersonByContact({ telegramId: MEMBER.id })).toMatchObject({ name: 'Lola N.', email: null, role: null });
  });

  it('takes a newcomer from the request to one answer in Telegram, and answers the next question directly', async () => {
    const started = await start();
    const { h } = started;
    await h.send(privateText(MEMBER, 'how much is membership?'));
    expect(h.tg.textsTo(MEMBER.id)).toEqual(["Add your details and I'll answer that."]);
    expect(h.model.requests).toHaveLength(0);
    h.model.script(text('Membership costs 20 EUR a year.'), text('Since 2017.'));

    const first = await save(started);
    await h.app.idle();
    const second = await save(started);
    await h.app.idle();
    await h.send(privateText(MEMBER, 'since when does UzSU exist?'));

    expect(outcome(first)).toEqual([200, { state: 'saved', waiting: true }]);
    expect(outcome(second)).toEqual([200, { state: 'saved', waiting: false }]);
    expect(h.tg.textsTo(MEMBER.id)).toEqual(["Add your details and I'll answer that.", 'Membership costs 20 EUR a year.', 'Since 2017.']);
    expect(h.model.requests).toHaveLength(2);
  });

  it('names every field that does not pass and stores nothing', async () => {
    const started = await start();
    const longest = `${'a'.repeat(242)}@example.org`;
    expect(longest).toHaveLength(254);
    const refused: [Record<string, unknown>, string[]][] = [
      [{ name: 'L', email: 'lola', position: ' x ' }, ['name', 'email', 'position']],
      [{ name: 'a'.repeat(65) }, ['name']],
      [{ position: 'a'.repeat(65) }, ['position']],
      [{ email: `a${longest}` }, ['email']],
      [{ email: 'lola@example.org, bek@example.org' }, ['email']],
      [{ name: 'lola@example.org' }, ['name']],
      [{ position: 'Lead @ events' }, ['position']],
      [{ name: 'Lola\nNazarova' }, ['name']],
      [{ position: 'Lead\u202Etnega' }, ['position']],
      [{ name: undefined, email: 7, position: null }, ['name', 'email', 'position']],
    ];

    for (const [over, fields] of refused) expect([over, ...outcome(await save(started, over))]).toEqual([over, 422, { fields }]);

    expect(await started.h.rawStore.listMemberDetails()).toEqual([]);
  });

  it('takes the shortest and the longest values', async () => {
    const started = await start();
    const longest = { name: 'n'.repeat(64), email: `${'a'.repeat(242)}@example.org`, position: 'p'.repeat(64) };

    expect(outcome(await save(started, { name: 'Li', position: 'IT' }))[0]).toBe(200);
    expect(outcome(await save(started, longest))[0]).toBe(200);

    expect(await started.h.rawStore.getMemberDetails(MEMBER.id)).toMatchObject({ fullName: longest.name, email: longest.email, position: longest.position });
  });

  it('answers a server error without a word about the values when the store fails', async () => {
    const started = await start();
    const { h } = started;
    started.h.app.answerDeps.store.saveMemberDetails = () => Promise.reject(new Error(`cannot store ${LOLA.email}`));

    expect(outcome(await save(started))).toEqual([500, { state: 'error' }]);
    expect(h.logs.join('\n')).not.toContain(LOLA.email);
  });
});

describe('who may use the details form', () => {
  it('gives a person without a tier and a forged sign-in the common refusal, and stores nothing', async () => {
    const { h, port } = await start();
    await h.rawStore.insertRegisterPerson({ name: 'Dilnoza', email: 'dilnoza@example.org', telegramId: NO_TIER.id, source: 'people', now: h.now.value });
    const forged = signed(h, MEMBER.id, '999:other-token');

    for (const initData of [signed(h, NO_TIER.id), forged, undefined]) {
      for (const [action, values] of [['get', {}], ['save', LOLA], ['save', { name: 'x' }]] as const) {
        const res = await call(port, action, { initData, ...values });
        expect([res.status, res.body]).toEqual([403, REFUSED]);
      }
    }

    expect(await h.rawStore.listMemberDetails()).toEqual([]);
  });

  it('takes POST with a small JSON body only, at most 60 calls a minute', async () => {
    const { h, port } = await start();
    const url = '/api/details/get';
    const body = JSON.stringify({ initData: signed(h, MEMBER.id) });

    const wrongMethod = await send(port, 'GET', url, null);
    expect([wrongMethod.status, wrongMethod.headers.allow]).toEqual([405, 'POST']);
    expect((await send(port, 'POST', url, body, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await send(port, 'POST', url, JSON.stringify({ initData: 'x'.repeat(17_000) }), JSON_BODY)).status).toBe(413);
    expect((await send(port, 'POST', '/api/details/other', body, JSON_BODY)).status).toBe(404);
    for (let n = 3; n <= 60; n += 1) expect((await send(port, 'POST', url, body, JSON_BODY)).status).toBe(200);
    expect(outcome(await send(port, 'POST', url, body, JSON_BODY))).toEqual([429, { state: 'rate_limited' }]);
  });

  it('logs the call and its status, never a typed value', async () => {
    const started = await start();
    await save(started);
    await save(started, { email: 'not-an-address' });

    const logged = started.h.logs.join('\n');
    const calls = started.h.logs.map((line) => JSON.parse(line) as { event?: string; action?: string; status?: number }).filter((line) => line.event === 'details_request');
    expect(calls.map(({ action, status }) => [action, status])).toEqual([['save', 200], ['save', 422]]);
    for (const value of [LOLA.name, LOLA.email, LOLA.position, 'not-an-address']) expect(logged).not.toContain(value);
  });
});

describe('the details page', () => {
  function site(files: Record<string, string>): string {
    siteDir = mkdtempSync(path.join(tmpdir(), 'rais-details-'));
    mkdirSync(path.join(siteDir, 'chat', 'assets'), { recursive: true });
    for (const [file, content] of Object.entries(files)) writeFileSync(path.join(siteDir, 'chat', file), content);
    return siteDir;
  }

  it('is served like the chat page, with its script, shared script and stylesheet', async () => {
    const { port } = await start({ siteDir: site({ 'index.html': 'chat page', 'details.html': 'details page', 'assets/details.js': 'form()', 'assets/common.js': 'shared()', 'assets/details.css': 'form{}' }) });

    for (const url of ['/app/details', '/app/details/']) {
      const page = await send(port, 'GET', url, null);
      expect([page.status, page.body, page.headers['content-type'], page.headers['cache-control'], page.headers['content-security-policy']]).toEqual([200, 'details page', 'text/html; charset=utf-8', 'no-store', PAGE_CSP]);
    }
    expect((await send(port, 'GET', '/app', null)).body).toBe('chat page');
    for (const [file, type, body] of [['details.js', 'text/javascript; charset=utf-8', 'form()'], ['common.js', 'text/javascript; charset=utf-8', 'shared()'], ['details.css', 'text/css; charset=utf-8', 'form{}']] as const) {
      const asset = await send(port, 'GET', `/app/assets/${file}`, null);
      expect([asset.status, asset.headers['content-type'], asset.body]).toEqual([200, type, body]);
    }
    expect((await send(port, 'POST', '/app/details', '{}', JSON_BODY)).status).toBe(405);
  });

  it('is not found while its file is missing', async () => {
    const { port } = await start({ siteDir: site({ 'index.html': 'chat page' }) });

    expect((await send(port, 'GET', '/app/details', null)).status).toBe(404);
  });
});
