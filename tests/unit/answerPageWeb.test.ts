import { createHmac } from 'node:crypto';
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { Api } from 'grammy';
import { afterEach, describe, expect, it } from 'vitest';
import { Access } from '../../src/access';
import { parseAccessRegister } from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { purgeAnswerPages } from '../../src/pages/answerPages';
import { People } from '../../src/people';
import type { AnswerPage, Store } from '../../src/store/types';
import { createWebHandler, startWebServer, type WebServer } from '../../src/web/server';
import { makeStore } from '../helpers/harness';

const TOKEN = '123456:TEST-token-for-page-api';
const NOW = new Date('2026-12-21T10:00:00.000Z');
const NOW_S = Math.floor(NOW.getTime() / 1000);
const DAY = 24 * 60 * 60 * 1000;

const EXEC_GROUP = -1001000000001;
const MEMBERS_GROUP = -1001000000003;
const EXEC = 7001;
const OFFICER = 7005;
const MEMBER = 7006;
const STRANGER = 7099;

const OPEN_ID = 'openopenopenopenopen_-';
const PRIVATE_ID = 'privprivprivprivpriv_-';
const OLD_ID = 'oldoldoldoldoldoldold_';
const MISSING_ID = 'missmissmissmissmiss_-';

const people = new People([{ name: 'Amina', telegramId: EXEC, linearEmail: 'amina@uzsu.example' }]);
const register = parseAccessRegister(
  JSON.stringify({
    groups: [
      { key: 'superheroes', chatId: EXEC_GROUP, country: 'DE', kind: 'exec' },
      { key: 'de-members', chatId: MEMBERS_GROUP, country: 'DE', kind: 'members' },
    ],
    exec: [EXEC],
    owner: EXEC,
    members: { dailyRequests: 10 },
  }),
  { people, groupChatId: EXEC_GROUP },
);

/** Telegram answers getChatMember from a table keyed "chat:user"; a missing key is "left". */
const STATUSES: Record<string, string> = {
  [`${EXEC_GROUP}:${EXEC}`]: 'member',
  [`${EXEC_GROUP}:${OFFICER}`]: 'administrator',
  [`${MEMBERS_GROUP}:${MEMBER}`]: 'member',
};
const telegram = {
  getChatMember: (chatId: number, userId: number) => Promise.resolve({ status: STATUSES[`${chatId}:${userId}`] ?? 'left' }),
} as unknown as Api;
const access = new Access({ api: telegram, people, register, clock: () => NOW, logger: createLogger('silent') });

function signed(userId: number, token = TOKEN): string {
  const fields: Record<string, string> = { auth_date: String(NOW_S - 60), user: JSON.stringify({ id: userId, first_name: 'Test' }) };
  const check = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
}

function page(id: string, overrides: Partial<AnswerPage> = {}): AnswerPage {
  return {
    id,
    chatId: EXEC_GROUP,
    askerId: EXEC,
    threadId: null,
    requiredTier: 'exec',
    question: 'Who is on the Bonn team?',
    markdown: 'Summary.\n\n- Aziza\n- Bek',
    createdAt: new Date(NOW.getTime() - 2 * DAY),
    ...overrides,
  };
}

interface Raw {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function send(port: number, method: string, path: string, body: string | null, headers: Record<string, string> = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { connection: 'close', ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const JSON_HEADERS = { 'content-type': 'application/json' };
const open = (port: number, id: string, initData: string, headers: Record<string, string> = {}): Promise<Raw> =>
  send(port, 'POST', `/api/answers/${id}`, JSON.stringify({ initData }), { ...JSON_HEADERS, ...headers });

let server: WebServer | null = null;
let store: Store;
let clock = NOW;
const logs: string[] = [];
const logger = createLogger('info', { write: (line: string) => logs.push(line) });

async function start(): Promise<number> {
  store = await makeStore();
  await store.createAnswerPage(page(OPEN_ID));
  await store.createAnswerPage(page(PRIVATE_ID, { chatId: MEMBER, askerId: MEMBER, requiredTier: 'member' }));
  await store.createAnswerPage(page(OLD_ID, { createdAt: new Date(NOW.getTime() - 31 * DAY) }));
  await purgeAnswerPages({ store, logger: createLogger('silent'), clock: () => NOW });
  clock = NOW;
  server = await startWebServer({ port: 0, logger, calendar: null, pages: { store, access, botToken: TOKEN, now: () => clock } });
  return server.port;
}

afterEach(async () => {
  await server?.close();
  server = null;
  logs.length = 0;
});

const REFUSED = JSON.stringify({ state: 'not_available' });

describe('answer page API', () => {
  it('gives the page to an allowed user with its dates and no-store', async () => {
    const port = await start();
    const res = await open(port, OPEN_ID, signed(EXEC));
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(res.body)).toEqual({
      question: 'Who is on the Bonn team?',
      createdAt: '2026-12-19T10:00:00.000Z',
      removeAt: '2027-01-18T10:00:00.000Z',
      markdown: 'Summary.\n\n- Aziza\n- Bek',
    });
    const own = await open(port, PRIVATE_ID, signed(MEMBER));
    expect(own.status).toBe(200);
  });

  it('refuses every case with one identical 403 body', async () => {
    const port = await start();
    const refusals = [
      await open(port, OPEN_ID, signed(EXEC, '999:other-token')),
      await open(port, OPEN_ID, 'auth_date=1&hash=zz'),
      await open(port, MISSING_ID, signed(EXEC)),
      await open(port, OPEN_ID, signed(MEMBER)),
      await open(port, OPEN_ID, signed(STRANGER)),
      await open(port, OPEN_ID, signed(OFFICER)),
      await open(port, PRIVATE_ID, signed(EXEC)),
    ];
    for (const res of refusals) {
      expect(res.status).toBe(403);
      expect(res.body).toBe(REFUSED);
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('answers 410 with the removal date for a purged page, to anyone who signs in', async () => {
    const port = await start();
    const res = await open(port, OLD_ID, signed(EXEC));
    expect(res.status).toBe(410);
    expect(JSON.parse(res.body)).toEqual({ state: 'removed', removedAt: '2026-12-21T10:00:00.000Z' });
    expect((await open(port, OLD_ID, signed(STRANGER, 'x:y'))).status).toBe(403);
  });

  it('answers 404 for an id of the wrong shape on both routes', async () => {
    const port = await start();
    expect((await open(port, 'short', signed(EXEC))).status).toBe(404);
    expect((await send(port, 'GET', '/a/short', null)).status).toBe(404);
    expect((await send(port, 'GET', `/a/${OPEN_ID}/extra`, null)).status).toBe(404);
  });

  it('answers 415, 400, 413 and 405 for malformed requests', async () => {
    const port = await start();
    const path = `/api/answers/${OPEN_ID}`;
    expect((await send(port, 'POST', path, '{}', { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await send(port, 'POST', path, '{}')).status).toBe(415);
    expect((await send(port, 'POST', path, '{not json', JSON_HEADERS)).status).toBe(400);
    expect((await send(port, 'POST', path, JSON.stringify({ initData: 5 }), JSON_HEADERS)).status).toBe(400);
    expect((await send(port, 'POST', path, JSON.stringify({ initData: 'x'.repeat(20_000) }), JSON_HEADERS)).status).toBe(413);
    expect((await send(port, 'GET', path, null)).status).toBe(405);
    expect((await send(port, 'DELETE', path, null)).status).toBe(405);
    expect((await send(port, 'POST', `/a/${OPEN_ID}`, '{}', JSON_HEADERS)).status).toBe(405);
  });

  it('serves the shell with a CSP that allows Telegram framing while the other routes keep frame-ancestors none', async () => {
    const port = await start();
    const shell = await send(port, 'GET', `/a/${OPEN_ID}`, null);
    expect(shell.status).toBe(200);
    expect(shell.headers['content-security-policy']).toBe(
      "default-src 'none'; script-src 'self' 'unsafe-inline' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors https://web.telegram.org https://*.telegram.org",
    );
    expect(shell.headers['cache-control']).toBe('no-store');
    expect(shell.headers['x-frame-options']).toBeUndefined();
    expect(shell.body).toContain('https://telegram.org/js/telegram-web-app.js');
    expect(shell.body).toContain('/api/answers/');
    const privacy = await send(port, 'GET', '/privacy', null);
    expect(privacy.headers['content-security-policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
  });

  it('answers 404 on the page routes when no pages are wired', async () => {
    server = await startWebServer({ port: 0, logger, calendar: null });
    expect((await send(server.port, 'GET', `/a/${OPEN_ID}`, null)).status).toBe(404);
    expect((await open(server.port, OPEN_ID, signed(EXEC))).status).toBe(404);
  });

  it('logs the id and status only', async () => {
    const port = await start();
    const initData = signed(EXEC);
    await open(port, OPEN_ID, initData);
    const lines = logs.filter((line) => line.includes('answer_page_request'));
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry).toMatchObject({ event: 'answer_page_request', id: OPEN_ID, status: 200 });
    const everything = logs.join('\n');
    expect(everything).not.toContain(initData);
    expect(everything).not.toContain('Bonn team');
    expect(everything).not.toContain('Aziza');
    expect(everything).not.toContain('first_name');
  });
});

describe('answer page rate limit', () => {
  it('answers 429 after 60 requests a minute from one client and frees the client when the minute is over', async () => {
    const port = await start();
    const headers = { 'x-real-ip': '203.0.113.5' };
    for (let n = 0; n < 60; n += 1) expect((await open(port, OPEN_ID, signed(EXEC), headers)).status).toBe(200);
    expect((await open(port, OPEN_ID, signed(EXEC), headers)).status).toBe(429);
    clock = new Date(NOW.getTime() + 61_000);
    expect((await open(port, OPEN_ID, signed(EXEC), headers)).status).toBe(200);
  });

  it('counts clients behind the local proxy separately by X-Real-IP', async () => {
    const port = await start();
    for (let n = 0; n < 61; n += 1) await open(port, OPEN_ID, signed(EXEC), { 'x-real-ip': '203.0.113.5' });
    expect((await open(port, OPEN_ID, signed(EXEC), { 'x-real-ip': '203.0.113.5' })).status).toBe(429);
    expect((await open(port, OPEN_ID, signed(EXEC), { 'x-real-ip': '203.0.113.6' })).status).toBe(200);
  });

  /** Drives the handler with a request whose peer address is chosen by the test. */
  async function viaPeer(handler: (request: IncomingMessage, response: ServerResponse) => void, peer: string, realIp: string): Promise<number> {
    const body = JSON.stringify({ initData: signed(EXEC) });
    const request = Object.assign(Readable.from([Buffer.from(body)]), {
      method: 'POST',
      url: `/api/answers/${OPEN_ID}`,
      headers: { 'content-type': 'application/json', 'content-length': String(body.length), 'x-real-ip': realIp },
      socket: { remoteAddress: peer },
    }) as unknown as IncomingMessage;
    return new Promise<number>((resolve) => {
      const headers = new Map<string, unknown>();
      const response = {
        statusCode: 0,
        headersSent: false,
        writableEnded: false,
        setHeader: (name: string, value: unknown) => headers.set(name, value),
        end: () => resolve(response.statusCode),
      } as unknown as ServerResponse;
      handler(request, response);
    });
  }

  it('ignores X-Real-IP from a peer that is not the local proxy', async () => {
    await start();
    const handler = createWebHandler({ logger: createLogger('silent'), calendar: null, pages: { store, access, botToken: TOKEN, now: () => NOW } }, null);
    for (let n = 0; n < 60; n += 1) expect(await viaPeer(handler, '198.51.100.9', `10.0.0.${n}`)).toBe(200);
    expect(await viaPeer(handler, '198.51.100.9', '10.9.9.9')).toBe(429);
    expect(await viaPeer(handler, '198.51.100.10', '10.9.9.9')).toBe(200);
  });

  it('honours X-Real-IP from an IPv6 and a mapped loopback peer', async () => {
    await start();
    const handler = createWebHandler({ logger: createLogger('silent'), calendar: null, pages: { store, access, botToken: TOKEN, now: () => NOW } }, null);
    for (let n = 0; n < 61; n += 1) await viaPeer(handler, '::1', '203.0.113.7');
    expect(await viaPeer(handler, '::1', '203.0.113.7')).toBe(429);
    expect(await viaPeer(handler, '::ffff:127.0.0.1', '203.0.113.8')).toBe(200);
    expect(await viaPeer(handler, '::1', '203.0.113.8')).toBe(200);
  });
});
