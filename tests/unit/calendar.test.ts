import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadCalendarConfig, type CalendarFiles } from '../../src/calendar/config';
import { CalendarCryptoError, decryptForUser, encryptForUser, parseTokenKey, pkceChallenge, sha256Hex } from '../../src/calendar/crypto';
import { emailFromIdToken, GoogleClient, missingScopes, SCOPE_EVENTS, SCOPE_MEET_SETTINGS, shortScopeNames } from '../../src/calendar/google';
import * as calendarCopy from '../../src/calendar/copy';
import { ConfigError, parseEnv } from '../../src/config';
import { createLogger } from '../../src/logger';
import { MemoryStore } from '../helpers/memoryStore';
import { ACCOUNT_EMAIL, FakeGoogle, idToken, TEST_CLIENT, testSettings } from '../helpers/fakeGoogle';

const KEY = randomBytes(32);
const USER = 5_123_456_789;
const NOW = new Date('2026-12-18T12:00:00.000Z');
const NOW_SEC = Math.floor(NOW.getTime() / 1000);

describe('calendar token encryption', () => {
  it('round-trips and never stores the plain text', () => {
    const stored = encryptForUser(KEY, USER, 'refresh-token-value');
    expect(stored).toMatch(/^v1:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]+$/);
    expect(stored).not.toContain('refresh-token-value');
    expect(decryptForUser(KEY, USER, stored)).toBe('refresh-token-value');
    expect(encryptForUser(KEY, USER, 'refresh-token-value')).not.toBe(stored);
  });

  it('refuses a tampered ciphertext, tag or IV', () => {
    const stored = encryptForUser(KEY, USER, 'refresh-token-value');
    const [version, iv, tag, body] = stored.split(':') as [string, string, string, string];
    const flip = (part: string): string => {
      const bytes = Buffer.from(part, 'base64url');
      bytes[0] = bytes[0]! ^ 1;
      return bytes.toString('base64url');
    };
    for (const tampered of [
      [version, iv, tag, flip(body)],
      [version, iv, flip(tag), body],
      [version, flip(iv), tag, body],
      ['v2', iv, tag, body],
    ]) {
      expect(() => decryptForUser(KEY, USER, tampered.join(':'))).toThrow(CalendarCryptoError);
    }
  });

  it('refuses another user id and another key', () => {
    const stored = encryptForUser(KEY, USER, 'refresh-token-value');
    expect(() => decryptForUser(KEY, USER + 1, stored)).toThrow(CalendarCryptoError);
    expect(() => decryptForUser(randomBytes(32), USER, stored)).toThrow(CalendarCryptoError);
  });

  it('accepts only a 32-byte standard base64 key', () => {
    expect(parseTokenKey(KEY.toString('base64'))?.equals(KEY)).toBe(true);
    expect(parseTokenKey(randomBytes(16).toString('base64'))).toBeNull();
    expect(parseTokenKey(randomBytes(33).toString('base64'))).toBeNull();
    expect(parseTokenKey(KEY.toString('base64url'))).toBeNull();
  });

  it('hashes and derives the S256 challenge', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    // RFC 7636 appendix B.
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});

describe('id_token checks', () => {
  it('reads the verified email of this client', () => {
    expect(emailFromIdToken(idToken({}, NOW_SEC), TEST_CLIENT.clientId, NOW)).toBe(ACCOUNT_EMAIL);
    expect(emailFromIdToken(idToken({ iss: 'accounts.google.com' }, NOW_SEC), TEST_CLIENT.clientId, NOW)).toBe(ACCOUNT_EMAIL);
  });

  it('refuses a wrong audience, issuer, unverified email, expired token or garbage', () => {
    const refused = [
      idToken({ aud: 'another-client.apps.googleusercontent.com' }, NOW_SEC),
      idToken({ aud: [TEST_CLIENT.clientId] }, NOW_SEC),
      idToken({ iss: 'https://evil.example' }, NOW_SEC),
      idToken({ email_verified: false }, NOW_SEC),
      idToken({ email_verified: 'true' }, NOW_SEC),
      idToken({ exp: NOW_SEC - 3600 }, NOW_SEC),
      idToken({ email: 'not an email' }, NOW_SEC),
      'not.a-jwt',
      'a.b.c',
    ];
    for (const token of refused) expect(emailFromIdToken(token, TEST_CLIENT.clientId, NOW)).toBeNull();
  });

  it('names the missing API scopes', () => {
    expect(missingScopes('openid https://www.googleapis.com/auth/calendar.events')).toEqual([SCOPE_MEET_SETTINGS]);
    expect(missingScopes(`openid ${SCOPE_MEET_SETTINGS}`)).toEqual([SCOPE_EVENTS]);
    expect(missingScopes(`openid ${SCOPE_EVENTS} ${SCOPE_MEET_SETTINGS}`)).toEqual([]);
  });

  it('shortens granted scopes for display', () => {
    expect(shortScopeNames(`openid ${SCOPE_EVENTS} ${SCOPE_MEET_SETTINGS}`)).toEqual(['openid', 'calendar.events', 'meetings.space.settings']);
  });
});

const BASE_ENV = {
  BOT_TOKEN: '123456:TEST-TOKEN-NOT-A-REAL-TELEGRAM-TOKEN',
  ANTHROPIC_API_KEY: 'test-anthropic-key-0000000000',
  LINEAR_API_KEY: 'test-linear-key-00000000000000',
  DATABASE_URL: 'postgresql://raisbobo:pw@127.0.0.1:5432/raisbobo?schema=public',
  GROUP_CHAT_ID: '-1001234567890',
};
const ADMIN_ENV = { CALENDAR_ADMIN_TELEGRAM_ID: '7001', CALENDAR_ACCOUNT_EMAIL: 'Rais.Account@StudentsUnion.uz' };

const CLIENT_JSON = JSON.stringify({
  web: {
    client_id: TEST_CLIENT.clientId,
    client_secret: TEST_CLIENT.clientSecret,
    redirect_uris: [TEST_CLIENT.redirectUri],
    auth_uri: TEST_CLIENT.authUri,
    token_uri: TEST_CLIENT.tokenUri,
  },
});

function files(content: string | null): CalendarFiles {
  return { exists: () => content !== null, read: () => content ?? '' };
}

describe('calendar settings', () => {
  const key = KEY.toString('base64');

  it('is on with every setting and the file', () => {
    const env = parseEnv({ ...BASE_ENV, ...ADMIN_ENV, CALENDAR_TOKEN_KEY: key });
    expect(env.RAIS_HTTP_PORT).toBe(3390);
    expect(env.GOOGLE_OAUTH_CLIENT_FILE).toBe('config/google-oauth.json');
    const config = loadCalendarConfig(env, files(CLIENT_JSON));
    expect(config.on).toBe(true);
    if (config.on) {
      expect(config.settings.port).toBe(3390);
      expect(config.settings.key.equals(KEY)).toBe(true);
      expect(config.settings.publicOrigin).toBe('https://rais.studentsunion.uz');
      expect(config.settings.client).toEqual(TEST_CLIENT);
      expect(config.settings.adminTelegramId).toBe(7001);
      expect(config.settings.accountEmail).toBe(ACCOUNT_EMAIL);
    }
  });

  it('is off when a setting is missing', () => {
    const full = { ...BASE_ENV, ...ADMIN_ENV, CALENDAR_TOKEN_KEY: key };
    expect(loadCalendarConfig(parseEnv({ ...BASE_ENV, ...ADMIN_ENV }), files(CLIENT_JSON))).toEqual({ on: false, reason: 'no_token_key' });
    expect(loadCalendarConfig(parseEnv({ ...BASE_ENV, CALENDAR_TOKEN_KEY: key, CALENDAR_ACCOUNT_EMAIL: ADMIN_ENV.CALENDAR_ACCOUNT_EMAIL }), files(CLIENT_JSON))).toEqual({
      on: false,
      reason: 'no_admin',
    });
    expect(loadCalendarConfig(parseEnv({ ...BASE_ENV, CALENDAR_TOKEN_KEY: key, CALENDAR_ADMIN_TELEGRAM_ID: '7001' }), files(CLIENT_JSON))).toEqual({
      on: false,
      reason: 'no_account_email',
    });
    expect(loadCalendarConfig(parseEnv(full), files(null))).toEqual({ on: false, reason: 'no_client_file' });
    expect(loadCalendarConfig(parseEnv({ ...full, RAIS_HTTP_PORT: '0' }), files(CLIENT_JSON))).toEqual({
      on: false,
      reason: 'http_port_zero',
    });
  });

  it('stops the start on a malformed key or port, naming the variable only', () => {
    for (const bad of ['short', randomBytes(16).toString('base64'), KEY.toString('hex')]) {
      let error: unknown;
      try {
        parseEnv({ ...BASE_ENV, CALENDAR_TOKEN_KEY: bad });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).toMatch(/CALENDAR_TOKEN_KEY: must be exactly 32 bytes/);
      expect((error as Error).message).not.toContain(bad);
    }
    expect(() => parseEnv({ ...BASE_ENV, RAIS_HTTP_PORT: 'abc' })).toThrow(ConfigError);
    expect(() => parseEnv({ ...BASE_ENV, RAIS_HTTP_PORT: '70000' })).toThrow(/RAIS_HTTP_PORT/);
    expect(() => parseEnv({ ...BASE_ENV, CALENDAR_ADMIN_TELEGRAM_ID: 'abc' })).toThrow(/CALENDAR_ADMIN_TELEGRAM_ID/);
    expect(() => parseEnv({ ...BASE_ENV, CALENDAR_ACCOUNT_EMAIL: 'not an email' })).toThrow(/CALENDAR_ACCOUNT_EMAIL/);
  });

  it('stops the start on a malformed client file without quoting it', () => {
    const env = parseEnv({ ...BASE_ENV, ...ADMIN_ENV, CALENDAR_TOKEN_KEY: key });
    expect(() => loadCalendarConfig(env, files('{"web": {"client_secret": "leaky'))).toThrow(/must be readable JSON/);
    try {
      loadCalendarConfig(env, files('{"web": {"client_secret": "leaky'));
    } catch (error) {
      expect((error as Error).message).not.toContain('leaky');
    }
    const web = JSON.parse(CLIENT_JSON) as { web: Record<string, unknown> };
    const broken = [
      { ...web.web, client_id: undefined },
      { ...web.web, redirect_uris: ['http://rais.studentsunion.uz/oauth/google/callback'] },
      { ...web.web, redirect_uris: ['https://rais.studentsunion.uz/other'] },
      { ...web.web, token_uri: 'https://evil.example/token' },
      { ...web.web, auth_uri: 'https://evil.example/auth' },
    ];
    for (const entry of broken) {
      expect(() => loadCalendarConfig(env, files(JSON.stringify({ web: entry })))).toThrow(ConfigError);
    }
    expect(() => loadCalendarConfig(env, files(JSON.stringify({ installed: web.web })))).toThrow(/web/);
  });
});

describe('Google client', () => {
  function setup() {
    const settings = testSettings();
    const store = new MemoryStore();
    const google = new FakeGoogle();
    const now = { value: NOW };
    const logs: string[] = [];
    const logger = createLogger('info', { write: (line: string) => logs.push(line) });
    const client = new GoogleClient({ client: settings.client, fetch: google.fetch, store, key: settings.key, accountEmail: settings.accountEmail, clock: () => now.value, logger });
    const link = async (refreshToken: string): Promise<void> =>
      store.saveCalendarAccount({
        telegramUserId: USER,
        googleEmail: ACCOUNT_EMAIL,
        refreshTokenEnc: encryptForUser(settings.key, USER, refreshToken),
        scopes: 'x',
        connectedAt: NOW,
        updatedAt: NOW,
      });
    return { store, google, now, client, link, logs, settings };
  }

  it('caches the access token until a minute before it expires', async () => {
    const { google, now, client, link } = setup();
    await link('refresh-live');
    const first = await client.accountFetch('calendar', '/users/me/calendarList');
    expect(first.kind).toBe('response');
    await client.accountFetch('calendar', '/users/me/calendarList');
    const refreshes = (): number => google.calls.filter((call) => call.body?.get('grant_type') === 'refresh_token').length;
    expect(refreshes()).toBe(1);
    now.value = new Date(NOW.getTime() + (3600 - 61) * 1000);
    await client.accountFetch('calendar', '/freeBusy', { method: 'POST' });
    expect(refreshes()).toBe(1);
    now.value = new Date(NOW.getTime() + (3600 - 59) * 1000);
    await client.accountFetch('calendar', '/users/me/calendarList');
    expect(refreshes()).toBe(2);
    const apiCalls = google.calls.filter((call) => call.url.startsWith('https://www.googleapis.com/calendar/v3/'));
    expect(apiCalls.map((call) => call.authorization)).toEqual(['Bearer access-1', 'Bearer access-1', 'Bearer access-1', 'Bearer access-2']);
  });

  it('deletes the account on invalid_grant and answers not connected', async () => {
    const { store, google, client, link, logs } = setup();
    await link('refresh-dead');
    google.deadRefreshTokens.add('refresh-dead');
    expect(await client.accountFetch('calendar', '/users/me/calendarList')).toEqual({ kind: 'not_connected' });
    expect(await store.getCalendarAccount()).toBeNull();
    expect(await client.accountFetch('calendar', '/users/me/calendarList')).toEqual({ kind: 'not_connected' });
    expect(logs.join('')).not.toContain('refresh-dead');
  });

  it('answers not connected, without calling Google, when the stored account is not the configured one', async () => {
    const { store, google, client } = setup();
    await store.saveCalendarAccount({
      telegramUserId: USER,
      googleEmail: 'someone.else@example.org',
      refreshTokenEnc: encryptForUser(testSettings().key, USER, 'refresh-other'),
      scopes: 'x',
      connectedAt: NOW,
      updatedAt: NOW,
    });
    expect(await client.accountFetch('calendar', '/users/me/calendarList')).toEqual({ kind: 'not_connected' });
    expect(google.calls).toHaveLength(0);
  });

  it('refreshes and retries once when Google refuses the cached access token with 401', async () => {
    const { google, client, link } = setup();
    await link('refresh-live');
    await client.accountFetch('calendar', '/users/me/calendarList');
    google.refuseAccessTokens.add('access-1');
    const result = await client.accountFetch('calendar', '/users/me/calendarList');
    // The retried call gets the fake's own answer for this path (404), not the 401.
    expect(result.kind === 'response' && result.response.status).toBe(404);
    const apiCalls = google.calls.filter((call) => call.url.startsWith('https://www.googleapis.com/calendar/v3/'));
    expect(apiCalls.map((call) => call.authorization)).toEqual(['Bearer access-1', 'Bearer access-1', 'Bearer access-2']);
    expect(google.calls.filter((call) => call.body?.get('grant_type') === 'refresh_token')).toHaveLength(2);
  });

  it('tells the admin once when Google drops the account', async () => {
    const { store, google, link, settings, now, logs } = setup();
    const notices: string[] = [];
    const logger = createLogger('info', { write: (line: string) => logs.push(line) });
    const client = new GoogleClient({
      client: settings.client, fetch: google.fetch, store, key: settings.key, accountEmail: settings.accountEmail, clock: () => now.value, logger,
      onAccountDropped: () => {
        notices.push(calendarCopy.accountDropped);
        return Promise.resolve();
      },
    });
    await link('refresh-dead');
    google.deadRefreshTokens.add('refresh-dead');
    expect(await client.accountFetch('calendar', '/users/me/calendarList')).toEqual({ kind: 'not_connected' });
    expect(await client.accountFetch('calendar', '/users/me/calendarList')).toEqual({ kind: 'not_connected' });
    expect(notices).toEqual(['Google Calendar disconnected: Google no longer accepts the Rais sign-in. Send /calendar connect to connect it again.']);
  });

  it('calls the Meet API under its own base', async () => {
    const { google, client, link } = setup();
    await link('refresh-live');
    google.spaces.set('spaces/abc123', 'RESTRICTED');
    const result = await client.accountFetch('meet', '/spaces/abc123');
    expect(result.kind).toBe('response');
    expect(google.calls.at(-1)!.url).toBe('https://meet.googleapis.com/v2/spaces/abc123');
  });

  it('answers not connected without an account', async () => {
    const { client } = setup();
    expect(await client.accountFetch('calendar', '/users/me/calendarList')).toEqual({ kind: 'not_connected' });
  });

  it('refuses a path outside the API base', async () => {
    const { client, link } = setup();
    await link('refresh-live');
    for (const path of ['users/me', '//evil.example/x', '/../../oauth2/v1', '/a/%2e%2e/b', '/a#b']) {
      await expect(client.accountFetch('calendar', path)).rejects.toThrow(TypeError);
    }
  });
});
