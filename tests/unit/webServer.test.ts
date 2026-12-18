import { afterEach, describe, expect, it } from 'vitest';
import type { CalendarService } from '../../src/calendar/service';
import { createLogger } from '../../src/logger';
import { SECURITY_HEADERS, STATE_COOKIE, startWebServer, type WebServer } from '../../src/web/server';
import { rawRequest } from '../helpers/fakeGoogle';

const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

let server: WebServer | null = null;
const logs: string[] = [];
const logger = createLogger('info', { write: (line: string) => logs.push(line) });

afterEach(async () => {
  await server?.close();
  server = null;
  logs.length = 0;
});

function expectSecurityHeaders(headers: Record<string, string>): void {
  expect(headers['content-security-policy']).toBe(CSP);
  expect(headers['referrer-policy']).toBe('no-referrer');
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['content-type']).toBe('text/html; charset=utf-8');
}

describe('web server', () => {
  it('serves the home and privacy pages with the security headers and no scripts', async () => {
    server = await startWebServer({ port: 0, logger, calendar: null });
    const home = await rawRequest(server.port, 'GET', '/');
    expect(home.status).toBe(200);
    expectSecurityHeaders(home.headers);
    expect(home.body).toContain('Rais is the assistant of the Uzbekistan Students Union');
    expect(home.body).toContain('href="/privacy"');
    expect(home.body).toContain('One UzSU Google account creates meetings and sends the invitations.');
    expect(home.body).toContain('Members connect nothing');
    expect(home.body).not.toMatch(/free and busy|free\/busy|connect their own/i);
    const privacy = await rawRequest(server.port, 'GET', '/privacy');
    expect(privacy.status).toBe(200);
    expectSecurityHeaders(privacy.headers);
    expect(privacy.body).toContain(
      "Rais's use of information received from Google APIs adheres to the <a href=\"https://developers.google.com/terms/api-services-user-data-policy\">Google API Services User Data Policy</a>, including the Limited Use requirements.",
    );
    expect(privacy.body).toContain('uzsu.raisbobo@gmail.com');
    expect(privacy.body).toContain('/calendar disconnect');
    expect(privacy.body).toContain("Only the connected account's Google refresh token");
    expect(privacy.body).toContain('Members connect no account');
    expect(privacy.body).toContain('access setting of the Google Meet calls it creates');
    expect(privacy.body).not.toMatch(/free and busy|each connected member/i);
    expect(privacy.body).toContain('Germany');
    for (const page of [home.body, privacy.body]) {
      expect(page).not.toMatch(/<script|src="http|<link /i);
    }
  });

  it('answers 404 for an unknown route and 405 with Allow for another method', async () => {
    server = await startWebServer({ port: 0, logger, calendar: null });
    const missing = await rawRequest(server.port, 'GET', '/admin');
    expect(missing.status).toBe(404);
    expectSecurityHeaders(missing.headers);
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
      const refused = await rawRequest(server.port, method, '/privacy');
      expect(refused.status).toBe(405);
      expect(refused.headers.allow).toBe('GET');
      expectSecurityHeaders(refused.headers);
    }
    expect((await rawRequest(server.port, 'POST', '/nowhere')).status).toBe(404);
  });

  it('gives the error page when a handler throws and keeps serving', async () => {
    const failing = { start: () => Promise.reject(new Error('boom with secret detail')) } as unknown as CalendarService;
    server = await startWebServer({ port: 0, logger, calendar: failing });
    const broken = await rawRequest(server.port, 'GET', '/oauth/google/start?t=abc');
    expect(broken.status).toBe(500);
    expect(broken.headers['cache-control']).toBe('no-store');
    expectSecurityHeaders(broken.headers);
    expect(broken.body).toContain('Something went wrong');
    expect((await rawRequest(server.port, 'GET', '/')).status).toBe(200);
    const text = logs.join('');
    expect(text).toContain('http_handler_failed');
    expect(text).not.toContain('secret detail');
    expect(text).not.toContain('abc');
  });

  it('answers 403 for a wrong Google account without naming any account', async () => {
    const wrong = { callback: () => Promise.resolve({ kind: 'wrong_account' }) } as unknown as CalendarService;
    server = await startWebServer({ port: 0, logger, calendar: wrong });
    const page = await rawRequest(server.port, 'GET', '/oauth/google/callback?state=s1&code=c1', { cookie: `${STATE_COOKIE}=s1` });
    expect(page.status).toBe(403);
    expect(page.headers['cache-control']).toBe('no-store');
    expectSecurityHeaders(page.headers);
    expect(page.body).toContain('This account cannot be connected.');
    expect(page.body).not.toContain('@');
  });

  it('answers a stray callback 400 without clearing the state cookie, and never reaches the service', async () => {
    let reached = false;
    const calendar = {
      callback: () => {
        reached = true;
        return Promise.resolve({ kind: 'link_invalid' });
      },
    } as unknown as CalendarService;
    server = await startWebServer({ port: 0, logger, calendar });
    for (const [query, headers] of [
      ['code=c1', {}],
      ['state=s1&code=c1', {}],
      ['state=s1&code=c1', { cookie: `${STATE_COOKIE}=other` }],
    ] as const) {
      const page = await rawRequest(server.port, 'GET', `/oauth/google/callback?${query}`, { ...headers });
      expect(page.status).toBe(400);
      expect(page.headers['set-cookie']).toBeUndefined();
    }
    expect(reached).toBe(false);
    const reachedService = await rawRequest(server.port, 'GET', '/oauth/google/callback?state=s1&code=c1', { cookie: `${STATE_COOKIE}=s1` });
    expect(reachedService.headers['set-cookie']).toContain(`${STATE_COOKIE}=; Path=/; Max-Age=0`);
    expect(reached).toBe(true);
  });

  it('turns the OAuth routes away while the calendar is off', async () => {
    server = await startWebServer({ port: 0, logger, calendar: null });
    expect((await rawRequest(server.port, 'GET', '/oauth/google/start?t=x')).status).toBe(404);
  });

  it('lists exactly the required security headers', () => {
    expect(Object.keys(SECURITY_HEADERS).sort()).toEqual(['content-security-policy', 'referrer-policy', 'x-content-type-options']);
  });
});
