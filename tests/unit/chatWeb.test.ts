import { createHmac } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { FIRST_ALLOCATED_CHAT_MESSAGE_ID } from '../../src/store/types';
import { startWebServer, type WebServer } from '../../src/web/server';
import { send, type Raw } from '../helpers/answerPageWeb';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const TOKEN = '123456:TEST-token-for-chat-api';
const MEMBERS = -1001000000400;
const OTHER_MEMBERS = -1001000000401;
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
    { key: 'uk-members', chatId: OTHER_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 5, maxAnswerTokens: 400 },
};

/** TG.amina is an exec, TG.member an officer (in the exec group), TG.stranger a plain member, TG.dilnoza has no tier. */
const EXEC = TG.amina;
const OFFICER = TG.member;
const MEMBER = TG.stranger;
const NO_TIER = TG.dilnoza;

const REFUSED = JSON.stringify({ state: 'not_available' });
const FIRST_ID = FIRST_ALLOCATED_CHAT_MESSAGE_ID;

let server: WebServer | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
  vi.restoreAllMocks();
});

interface Started {
  h: Harness;
  port: number;
  /** Reads of the chat routes' clock, the sign-in check and the replay window included. */
  clockReads: { count: number; onRead?: () => void };
}

async function start(options: { chat?: boolean } = {}): Promise<Started> {
  const h = await createHarness({ register });
  h.tg.setStatus(MEMBERS, MEMBER.id, 'member');
  h.tg.setStatus(MEMBERS, OFFICER.id, 'member');
  const clockReads: Started['clockReads'] = { count: 0 };
  const now = (): Date => {
    clockReads.count += 1;
    clockReads.onRead?.();
    return h.now.value;
  };
  server = await startWebServer({
    port: 0,
    logger: h.logger,
    calendar: null,
    ...(options.chat === false ? {} : { chat: { answer: h.app.answerDeps, api: h.app.bot.api, botToken: TOKEN, now } }),
  });
  return { h, port: server.port, clockReads };
}

/** initData as Telegram signs it for the Mini App, issued a minute before the harness clock. */
function signed(h: Harness, userId: number, token = TOKEN): string {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(h.now.value.getTime() / 1000) - 60),
    user: JSON.stringify({ id: userId, first_name: 'Webuser' }),
  };
  const check = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
}

const post = (port: number, action: string, body: unknown): Promise<Raw> =>
  send(port, 'POST', `/api/chat/${action}`, JSON.stringify(body), { 'content-type': 'application/json' });

const ask = (port: number, initData: string, question: string, clientId = 'client-0001'): Promise<Raw> => post(port, 'send', { initData, text: question, clientId });

describe('chat send', () => {
  it('answers a plain member on the member path', async () => {
    const { h, port } = await start();
    const exec = vi.spyOn(h.app.answerDeps.assistant, 'answer');
    const member = vi.spyOn(h.app.answerDeps.assistant, 'answerMember');
    h.model.script(text('Membership costs **20 EUR** a year.'));

    const res = await ask(port, signed(h, MEMBER.id), '  how much is membership?  ');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const at = h.now.value.toISOString();
    expect(JSON.parse(res.body)).toEqual({
      question: { id: FIRST_ID, at },
      answer: { id: FIRST_ID + 1, at, markdown: 'Membership costs **20 EUR** a year.' },
    });
    expect(member).toHaveBeenCalledTimes(1);
    expect(exec).not.toHaveBeenCalled();
  });

  it('answers an exec on the exec path', async () => {
    const { h, port } = await start();
    const exec = vi.spyOn(h.app.answerDeps.assistant, 'answer');
    const member = vi.spyOn(h.app.answerDeps.assistant, 'answerMember');
    h.model.script(text('The hall is booked for **Friday**.'));

    const res = await ask(port, signed(h, EXEC.id), 'when is the hall booked?');

    expect(res.status).toBe(200);
    expect((JSON.parse(res.body) as { answer: { markdown: string } }).answer.markdown).toBe('The hall is booked for **Friday**.');
    expect(exec).toHaveBeenCalledTimes(1);
    expect(member).not.toHaveBeenCalled();
  });

  it('refuses a bad initData and a user without a tier with the same 403 body', async () => {
    const { h, port } = await start();

    const forged = await ask(port, signed(h, MEMBER.id, '999:other-token'), 'how much is membership?');
    const noTier = await ask(port, signed(h, NO_TIER.id), 'how much is membership?');

    expect(forged.status).toBe(403);
    expect(noTier.status).toBe(403);
    expect(forged.body).toBe(REFUSED);
    expect(noTier.body).toBe(REFUSED);
    expect(h.model.requests).toHaveLength(0);
  });

  it('returns the first answer to a retried client id without asking the model again', async () => {
    const { h, port } = await start();
    h.model.script(text('Membership costs **20 EUR** a year.'));

    const first = await ask(port, signed(h, MEMBER.id), 'how much is membership?', 'retry-abcdefgh');
    const retry = await ask(port, signed(h, MEMBER.id), 'how much is membership?', 'retry-abcdefgh');

    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(retry.body).toBe(first.body);
    expect(h.model.requests).toHaveLength(1);
  });

  it('refuses the replay of an exec answer once its asker is only a member', async () => {
    const { h, port } = await start();
    h.tg.setStatus(GROUP_ID, TG.bek.id, 'administrator');
    h.model.script(text('Exec-only answer.'));
    const first = await ask(port, signed(h, TG.bek.id), 'exec question', 'demoted-0001');
    h.tg.setStatus(GROUP_ID, TG.bek.id, 'left');
    h.tg.setStatus(MEMBERS, TG.bek.id, 'member');

    const retry = await ask(port, signed(h, TG.bek.id), 'exec question', 'demoted-0001');

    expect(first.status).toBe(200);
    expect(retry.status).toBe(403);
    expect(retry.body).toBe(REFUSED);
    expect(h.model.requests).toHaveLength(1);
  });

  it('makes a retry that arrives while the first send runs wait for it instead of asking again', async () => {
    const { h, port, clockReads } = await start();
    h.model.script(text('Membership costs **20 EUR** a year.'));
    const assistant = h.app.answerDeps.assistant;
    const original = assistant.answerMember.bind(assistant);
    let entered!: () => void;
    const modelEntered = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(assistant, 'answerMember').mockImplementation(async (question) => {
      entered();
      await gate;
      return original(question);
    });

    const first = ask(port, signed(h, MEMBER.id), 'how much is membership?', 'inflight-0001');
    await modelEntered;
    // The retry reads the clock for the rate limit, the sign-in age and the replay window; after the third read it looks the client id up synchronously.
    const readsBefore = clockReads.count;
    const retryLookedUp = new Promise<void>((resolve) => {
      clockReads.onRead = () => {
        if (clockReads.count - readsBefore >= 3) queueMicrotask(resolve);
      };
    });
    const retry = ask(port, signed(h, MEMBER.id), 'how much is membership?', 'inflight-0001');
    await retryLookedUp;
    release();
    const [one, two] = await Promise.all([first, retry]);

    expect(one.status).toBe(200);
    expect(two.body).toBe(one.body);
    expect(h.model.requests).toHaveLength(1);
  });

  it('refuses empty text, text over 4000 characters and a malformed client id with 400', async () => {
    const { h, port } = await start();
    const initData = signed(h, MEMBER.id);

    const bad = [
      await ask(port, initData, '   '),
      await ask(port, initData, 'x'.repeat(4001)),
      await ask(port, initData, 'a question', 'short'),
      await ask(port, initData, 'a question', 'has space in it'),
    ];

    expect(bad.map((res) => res.status)).toEqual([400, 400, 400, 400]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers 404 when the chat is not configured', async () => {
    const { h, port } = await start({ chat: false });

    const res = await ask(port, signed(h, MEMBER.id), 'how much is membership?');

    expect(res.status).toBe(404);
  });

  it('never logs the question text or the initData', async () => {
    const { h, port } = await start();
    h.model.script(text('Membership costs **20 EUR** a year.'));
    const initData = signed(h, MEMBER.id);
    const hash = new URLSearchParams(initData).get('hash')!;

    const res = await ask(port, initData, 'what is the zebracorn quota?');

    expect(res.status).toBe(200);
    const logged = h.logs.join('\n');
    expect(logged).toContain('"event":"chat_request"');
    expect(logged).not.toContain('zebracorn');
    expect(logged).not.toContain(hash);
    expect(logged).not.toContain('Webuser');
  });
});

describe('chat history', () => {
  it('returns the Telegram and the web turns of the user in time order, and no one else’s rows', async () => {
    const { h, port } = await start();
    h.model.script(text('Officer answer.'));
    await h.send(privateText(OFFICER, 'officer question', { date: Math.floor(h.now.value.getTime() / 1000) }));
    h.model.script(text('First answer.'));
    await h.send(privateText(MEMBER, 'first question', { date: Math.floor(h.now.value.getTime() / 1000) }));
    const telegramAt = h.now.value.toISOString();
    h.now.value = new Date(h.now.value.getTime() + 60_000);
    h.model.script(text('Second answer.'));
    await ask(port, signed(h, MEMBER.id), 'second question');
    const webAt = h.now.value.toISOString();

    const res = await post(port, 'history', { initData: signed(h, MEMBER.id) });

    expect(res.status).toBe(200);
    const rows = (JSON.parse(res.body) as { rows: { id: number; role: string; at: string; markdown: string }[] }).rows;
    expect(rows.map(({ role, at, markdown }) => ({ role, at, markdown }))).toEqual([
      { role: 'user', at: telegramAt, markdown: 'first question' },
      { role: 'rais', at: telegramAt, markdown: 'First answer.' },
      { role: 'user', at: webAt, markdown: 'second question' },
      { role: 'rais', at: webAt, markdown: 'Second answer.' },
    ]);
    expect(rows.slice(2).map((row) => row.id)).toEqual([FIRST_ID, FIRST_ID + 1]);
  });

  it('keeps an answer given in the exec tier from a user who is now a member', async () => {
    const { h, port } = await start();
    h.tg.setStatus(GROUP_ID, TG.bek.id, 'administrator');
    h.model.script(text('Exec-only answer.'));
    await ask(port, signed(h, TG.bek.id), 'exec question');
    h.tg.setStatus(GROUP_ID, TG.bek.id, 'left');
    h.tg.setStatus(MEMBERS, TG.bek.id, 'member');
    h.now.value = new Date(h.now.value.getTime() + 2 * 60_000);

    const res = await post(port, 'history', { initData: signed(h, TG.bek.id) });

    expect(res.status).toBe(200);
    expect((JSON.parse(res.body) as { rows: { role: string; markdown: string }[] }).rows.map(({ role, markdown }) => ({ role, markdown }))).toEqual([
      { role: 'user', markdown: 'exec question' },
    ]);
  });

  it('refuses a user without a tier with the same 403 body', async () => {
    const { h, port } = await start();

    const res = await post(port, 'history', { initData: signed(h, NO_TIER.id) });

    expect(res.status).toBe(403);
    expect(res.body).toBe(REFUSED);
  });
});

describe('chat targets', () => {
  it('lists only the members groups a plain member is in', async () => {
    const { h, port } = await start();

    const res = await post(port, 'targets', { initData: signed(h, MEMBER.id) });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual([{ chatId: MEMBERS, title: 'de-members' }]);
  });

  it('lists only exec groups to an officer and an exec, even when they are in a members group', async () => {
    const { h, port } = await start();
    h.tg.setStatus(MEMBERS, EXEC.id, 'member');

    const officer = await post(port, 'targets', { initData: signed(h, OFFICER.id) });
    const exec = await post(port, 'targets', { initData: signed(h, EXEC.id) });

    expect(JSON.parse(officer.body)).toEqual([{ chatId: GROUP_ID, title: 'superheroes' }]);
    expect(JSON.parse(exec.body)).toEqual([{ chatId: GROUP_ID, title: 'superheroes' }]);
  });
});
