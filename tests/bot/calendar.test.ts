import { afterEach, describe, expect, it } from 'vitest';
import { decryptForUser, pkceChallenge, sha256Hex } from '../../src/calendar/crypto';
import { SCOPE_EVENTS } from '../../src/calendar/google';
import type { CalendarSettings } from '../../src/calendar/config';
import { berlinDateTime } from '../../src/clock';
import { execMenu, memberMenu, syncPrivateMenus } from '../../src/commandMenu';
import { assistantHelp } from '../../src/copy';
import { createLogger } from '../../src/logger';
import { STATE_COOKIE, startWebServer, type WebServer } from '../../src/web/server';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, HOUR, MINUTE, TG, type Harness } from '../helpers/harness';
import { ACCOUNT_EMAIL, FakeGoogle, idToken, rawRequest, testSettings, type RawResponse } from '../helpers/fakeGoogle';
import { HOME_PAGE } from '../helpers/homePage';
import { groupText, privateText } from '../helpers/telegram';

interface Rig {
  h: Harness;
  google: FakeGoogle;
  settings: CalendarSettings;
  web: WebServer;
}

let rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs) await rig.web.close();
  rigs = [];
});

async function rig(): Promise<Rig> {
  const google = new FakeGoogle();
  const settings = testSettings();
  const h = await createHarness({ calendar: { settings, fetch: google.fetch } });
  const web = await startWebServer({ port: 0, home: HOME_PAGE, logger: h.logger, calendar: h.app.calendar });
  const made = { h, google, settings, web };
  rigs.push(made);
  return made;
}

/** The last message the bot sent to a chat. */
function lastIn(h: Harness, chatId: number) {
  const shown = h.tg.visible(chatId);
  return shown[shown.length - 1];
}

/** Sends /calendar connect and returns the link secret of the button. */
async function connectLink(r: Rig, who = TG.amina): Promise<string> {
  await r.h.send(privateText(who, '/calendar connect'));
  const message = lastIn(r.h, who.id)!;
  expect(message.text).toBe('Open the link to connect the Rais Google account. It works once, for 15 minutes.');
  expect(message.buttons).toHaveLength(1);
  const url = new URL(message.buttons[0]!.url!);
  expect(`${url.origin}${url.pathname}`).toBe('https://rais.studentsunion.uz/oauth/google/start');
  expect(message.buttons[0]!.text).toBe('Connect Google account');
  return url.searchParams.get('t')!;
}

async function start(r: Rig, secret: string): Promise<RawResponse> {
  return rawRequest(r.web.port, 'GET', `/oauth/google/start?t=${encodeURIComponent(secret)}`);
}

/** Opens the link and returns Google's sign-in URL and the state cookie. */
async function opened(r: Rig, secret: string): Promise<{ location: URL; state: string }> {
  const answer = await start(r, secret);
  expect(answer.status).toBe(302);
  const location = new URL(answer.headers.location!);
  const state = location.searchParams.get('state')!;
  expect(answer.headers['set-cookie']).toBe(`${STATE_COOKIE}=${state}; Path=/; Max-Age=900; HttpOnly; Secure; SameSite=Lax`);
  return { location, state };
}

function callback(r: Rig, query: string, cookieState?: string): Promise<RawResponse> {
  return rawRequest(r.web.port, 'GET', `/oauth/google/callback?${query}`, cookieState === undefined ? {} : { cookie: `${STATE_COOKIE}=${cookieState}` });
}

async function connect(r: Rig, code: string, who = TG.amina): Promise<RawResponse> {
  const { state } = await opened(r, await connectLink(r, who));
  return callback(r, `state=${state}&code=${code}`, state);
}

/**
 * How many link requests the store holds, read through the Store interface
 * only: a prune with a cutoff in the future deletes every row and counts
 * them, so call it last in a test.
 */
async function drainRequests(h: Harness): Promise<number> {
  return h.rawStore.pruneCalendarLinkRequests(new Date(h.now.value.getTime() + 365 * 24 * HOUR));
}

describe('calendar start', () => {
  it('redirects a valid link to Google with every required parameter', async () => {
    const r = await rig();
    const { location, state } = await opened(r, await connectLink(r));
    expect(`${location.origin}${location.pathname}`).toBe('https://accounts.google.com/o/oauth2/auth');
    const params = Object.fromEntries(location.searchParams);
    expect(params).toEqual({
      client_id: 'test-client-id.apps.googleusercontent.com',
      redirect_uri: 'https://rais.studentsunion.uz/oauth/google/callback',
      response_type: 'code',
      scope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/meetings.space.settings',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
      code_challenge: params.code_challenge,
      code_challenge_method: 'S256',
      login_hint: 'rais.account@studentsunion.uz',
    });
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The verifier Google receives at the exchange matches the challenge of the redirect.
    r.google.grant('code-1');
    await callback(r, `state=${state}&code=code-1`, state);
    expect(pkceChallenge(r.google.verifiers.get('code-1')!)).toBe(params.code_challenge);
  });

  it('stores only hashes of the secret and the state', async () => {
    const r = await rig();
    const secret = await connectLink(r);
    const fresh = await r.h.rawStore.findOpenCalendarLinkRequest(sha256Hex(secret), r.h.now.value);
    expect(fresh!.secretHash).toBe(sha256Hex(secret));
    expect(JSON.stringify(fresh)).not.toContain(secret);
    const { state } = await opened(r, secret);
    const row = await r.h.rawStore.consumeCalendarLinkRequest(sha256Hex(state), r.h.now.value);
    expect(row!.stateHash).toBe(sha256Hex(state));
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(JSON.stringify(row)).not.toContain(state);
    expect(row!.pkceVerifierEnc).toMatch(/^v1:/);
  });

  it('refuses an unknown, expired, replaced or already opened link', async () => {
    const r = await rig();
    expect((await start(r, 'unknown-secret')).status).toBe(400);
    expect((await rawRequest(r.web.port, 'GET', '/oauth/google/start')).status).toBe(400);

    const expired = await connectLink(r);
    r.h.now.value = new Date(r.h.now.value.getTime() + 15 * MINUTE + 1);
    const late = await start(r, expired);
    expect(late.status).toBe(400);
    expect(late.body).toContain('This link has expired or was already used.');
    expect(late.headers['cache-control']).toBe('no-store');

    const replaced = await connectLink(r);
    const newer = await connectLink(r);
    expect((await start(r, replaced)).status).toBe(400);

    await opened(r, newer);
    expect((await start(r, newer)).status).toBe(400);
  });

  it('refuses a link whose sign-in finished', async () => {
    const r = await rig();
    r.google.grant('code-1');
    const secret = await connectLink(r);
    const { state } = await opened(r, secret);
    expect((await callback(r, `state=${state}&code=code-1`, state)).status).toBe(200);
    expect((await start(r, secret)).status).toBe(400);
  });
});

describe('calendar callback', () => {
  it('connects: stores the token encrypted, says so on the page and in Telegram', async () => {
    const r = await rig();
    r.google.grant('code-1');
    const page = await connect(r, 'code-1');
    expect(page.status).toBe(200);
    expect(page.body).toContain('Connected. You can close this tab.');
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['set-cookie']).toContain(`${STATE_COOKIE}=; Path=/; Max-Age=0`);
    expect(lastIn(r.h, TG.amina.id)!.text).toBe(`Google Calendar connected as ${ACCOUNT_EMAIL}.`);
    const account = await r.h.store.getCalendarAccount();
    expect(account).toMatchObject({ telegramUserId: TG.amina.id, googleEmail: ACCOUNT_EMAIL });
    expect(account!.refreshTokenEnc).not.toContain('refresh-code-1');
    expect(decryptForUser(r.settings.key, TG.amina.id, account!.refreshTokenEnc)).toBe('refresh-code-1');
    expect(r.h.logs.join('')).not.toMatch(/refresh-code-1|access-1|rais\.account/);
  });

  it('refuses a state mismatch: unknown state, missing cookie, cookie of another state', async () => {
    const r = await rig();
    r.google.grant('code-1');
    const { state } = await opened(r, await connectLink(r));
    expect((await callback(r, `state=forged&code=code-1`, 'forged')).status).toBe(400);
    expect((await callback(r, `state=${state}&code=code-1`)).status).toBe(400);
    expect((await callback(r, `state=${state}&code=code-1`, 'other-state')).status).toBe(400);
    expect((await callback(r, `code=code-1`)).status).toBe(400);
    expect(r.google.calls).toHaveLength(0);
    // The real browser can still finish.
    expect((await callback(r, `state=${state}&code=code-1`, state)).status).toBe(200);
  });

  it('refuses a replayed state', async () => {
    const r = await rig();
    r.google.grant('code-1');
    r.google.grant('code-2');
    const { state } = await opened(r, await connectLink(r));
    expect((await callback(r, `state=${state}&code=code-1`, state)).status).toBe(200);
    const replay = await callback(r, `state=${state}&code=code-2`, state);
    expect(replay.status).toBe(400);
    expect(replay.body).toContain('This link has expired or was already used.');
    expect(r.google.codes.has('code-2')).toBe(true);
  });

  it('refuses a grant without a refresh token and leaves the grant alone', async () => {
    const r = await rig();
    r.google.grant('code-1', { refresh_token: undefined });
    r.google.codes.set('code-1', { scope: r.google.codes.get('code-1')!.scope, id_token: idToken() });
    const page = await connect(r, 'code-1');
    expect(page.status).toBe(400);
    expect(page.body).toContain('Google did not grant lasting access.');
    expect(r.google.revoked).toEqual([]);
    expect(await r.h.store.getCalendarAccount()).toBeNull();
  });

  it('refuses a grant without the Meet settings scope, names it and leaves the grant alone', async () => {
    const r = await rig();
    r.google.grant('code-1', { scope: `openid email ${SCOPE_EVENTS}` });
    const page = await connect(r, 'code-1');
    expect(page.status).toBe(400);
    expect(page.body).toContain('Rais needs this permission to connect: Edit and view settings for Google Meet calls Rais creates.');
    expect(r.google.revoked).toEqual([]);
    expect(await r.h.store.getCalendarAccount()).toBeNull();
  });

  it('keeps the existing connection when a later sign-in of the same account is refused for a missing scope', async () => {
    const r = await rig();
    r.google.grant('code-1');
    expect((await connect(r, 'code-1')).status).toBe(200);
    r.google.grant('code-2', { scope: `openid email ${SCOPE_EVENTS}` });
    expect((await connect(r, 'code-2')).status).toBe(400);
    expect(r.google.revoked).toEqual([]);
    const account = await r.h.store.getCalendarAccount();
    expect(decryptForUser(r.settings.key, TG.amina.id, account!.refreshTokenEnc)).toBe('refresh-code-1');
  });

  it('refuses an id_token of another client or with an unverified email like a wrong account and leaves the grant alone', async () => {
    const r = await rig();
    r.google.grant('code-1', { id_token: idToken({ aud: 'other-client.apps.googleusercontent.com' }) });
    expect((await connect(r, 'code-1')).status).toBe(403);
    r.google.grant('code-2', { id_token: idToken({ email_verified: false }) });
    expect((await connect(r, 'code-2')).status).toBe(403);
    expect(r.google.revoked).toEqual([]);
    expect(await r.h.store.getCalendarAccount()).toBeNull();
  });

  it('says not connected when the admin declines on the Google screen', async () => {
    const r = await rig();
    const { state } = await opened(r, await connectLink(r));
    const page = await callback(r, `state=${state}&error=access_denied`, state);
    expect(page.status).toBe(200);
    expect(page.body).toContain('Google Calendar was not connected.');
    expect(lastIn(r.h, TG.amina.id)!.text).toBe('Google Calendar was not connected.');
    expect(r.google.calls).toHaveLength(0);
  });

  it('refuses another Google account with a 403, revokes its grant and stores nothing', async () => {
    const r = await rig();
    r.google.grant('code-1', { id_token: idToken({ email: 'someone.else@gmail.com' }) });
    const page = await connect(r, 'code-1');
    expect(page.status).toBe(403);
    expect(page.body).toContain('This account cannot be connected.');
    expect(page.body).not.toContain('someone.else');
    expect(page.headers['cache-control']).toBe('no-store');
    expect(r.google.revoked).toEqual(['refresh-code-1']);
    expect(await r.h.store.getCalendarAccount()).toBeNull();
    expect(r.h.logs.join('')).not.toMatch(/someone\.else|refresh-code-1/);
    // The same link cannot be reused, and the right account can still connect with a new one.
    r.google.grant('code-2');
    expect((await connect(r, 'code-2')).status).toBe(200);
    expect(await r.h.store.getCalendarAccount()).toMatchObject({ googleEmail: ACCOUNT_EMAIL });
  });

  it('accepts the account email in any letter case', async () => {
    const r = await rig();
    r.google.grant('code-1', { id_token: idToken({ email: ACCOUNT_EMAIL.toUpperCase() }) });
    expect((await connect(r, 'code-1')).status).toBe(200);
    expect(await r.h.store.getCalendarAccount()).toMatchObject({ googleEmail: ACCOUNT_EMAIL });
  });

  it('refuses a link made by an earlier admin once the setting changed', async () => {
    const google = new FakeGoogle();
    const settings = testSettings();
    const h = await createHarness({ calendar: { settings, fetch: google.fetch } });
    const web = await startWebServer({ port: 0, home: HOME_PAGE, logger: h.logger, calendar: h.app.calendar });
    const made = { h, google, settings, web };
    rigs.push(made);
    const { state } = await opened(made, await connectLink(made));
    settings.adminTelegramId = TG.bek.id;
    google.grant('code-1');
    expect((await callback(made, `state=${state}&code=code-1`, state)).status).toBe(400);
    expect(google.calls).toHaveLength(0);
    expect(await h.store.getCalendarAccount()).toBeNull();
  });

  it('keeps the grant when the same Google account connects again', async () => {
    const r = await rig();
    r.google.grant('code-1');
    await connect(r, 'code-1');
    r.google.grant('code-2');
    await connect(r, 'code-2');
    expect(r.google.revoked).toEqual([]);
    const account = await r.h.store.getCalendarAccount();
    expect(decryptForUser(r.settings.key, TG.amina.id, account!.refreshTokenEnc)).toBe('refresh-code-2');
  });
});

describe('calendar commands', () => {
  it('shows status in both states and disconnects with a revoke', async () => {
    const r = await rig();
    await r.h.send(privateText(TG.amina, '/calendar status'));
    expect(lastIn(r.h, TG.amina.id)!.text).toBe('Google Calendar is not connected.');
    r.google.grant('code-1');
    await connect(r, 'code-1');
    await r.h.send(privateText(TG.amina, '/calendar status'));
    const account = await r.h.store.getCalendarAccount();
    expect(lastIn(r.h, TG.amina.id)!.text).toBe(
      `Connected as ${ACCOUNT_EMAIL}.\nAccess: openid, calendar.events, meetings.space.settings, userinfo.email.\nSince ${berlinDateTime(account!.connectedAt)} (Berlin).`,
    );
    await r.h.send(privateText(TG.amina, '/calendar disconnect'));
    expect(lastIn(r.h, TG.amina.id)!.text).toBe('Google Calendar disconnected.');
    expect(r.google.revoked).toEqual(['refresh-code-1']);
    expect(await r.h.store.getCalendarAccount()).toBeNull();
    await r.h.send(privateText(TG.amina, '/calendar disconnect'));
    expect(lastIn(r.h, TG.amina.id)!.text).toBe('Google Calendar is not connected.');
    expect(r.h.model.requests).toHaveLength(0);
  });

  it('cancels pending sign-in links on disconnect even when nothing is connected', async () => {
    const r = await rig();
    r.google.grant('code-1');
    const { state } = await opened(r, await connectLink(r));
    await r.h.send(privateText(TG.amina, '/calendar disconnect'));
    expect(lastIn(r.h, TG.amina.id)!.text).toBe('Google Calendar is not connected.');
    expect((await callback(r, `state=${state}&code=code-1`, state)).status).toBe(400);
    expect(await r.h.store.getCalendarAccount()).toBeNull();
  });

  it('cancels pending sign-in links on disconnect, so an issued link cannot connect afterwards', async () => {
    const r = await rig();
    r.google.grant('code-1');
    r.google.grant('code-2');
    await connect(r, 'code-1');
    const unopened = await connectLink(r);
    const { state } = await opened(r, await connectLink(r));
    await r.h.send(privateText(TG.amina, '/calendar disconnect'));
    expect(lastIn(r.h, TG.amina.id)!.text).toBe('Google Calendar disconnected.');
    expect((await start(r, unopened)).status).toBe(400);
    const late = await callback(r, `state=${state}&code=code-2`, state);
    expect(late.status).toBe(400);
    expect(late.body).toContain('This link has expired or was already used.');
    expect(await r.h.store.getCalendarAccount()).toBeNull();
    expect(r.google.codes.has('code-2')).toBe(true);
  });

  it('stores nothing and leaves the grant alone when a disconnect lands while the code exchange is in flight', async () => {
    const r = await rig();
    r.google.grant('code-1');
    const { state } = await opened(r, await connectLink(r));
    const hold = r.google.holdNextExchange();
    const page = callback(r, `state=${state}&code=code-1`, state);
    await hold.arrived;
    await r.h.send(privateText(TG.amina, '/calendar disconnect'));
    expect(lastIn(r.h, TG.amina.id)!.text).toBe('Google Calendar is not connected.');
    hold.release();
    const answer = await page;
    expect(answer.status).toBe(400);
    expect(answer.body).toContain('This link has expired or was already used.');
    expect(await r.h.store.getCalendarAccount()).toBeNull();
    expect(r.google.revoked).toEqual([]);
    expect(r.h.tg.textsTo(TG.amina.id)).not.toContain(`Google Calendar connected as ${ACCOUNT_EMAIL}.`);
  });

  it('reports a failed revocation: the local token is deleted, the reply says Google did not confirm', async () => {
    const message =
      'Google Calendar disconnected here, but Google did not confirm the access was removed. Remove Rais at myaccount.google.com/permissions.';
    for (const answer of [500, 'throw'] as const) {
      const r = await rig();
      r.google.grant('code-1');
      await connect(r, 'code-1');
      r.google.revokeAnswer = answer;
      await r.h.send(privateText(TG.amina, '/calendar disconnect'));
      expect(lastIn(r.h, TG.amina.id)!.text).toBe(message);
      expect(await r.h.store.getCalendarAccount()).toBeNull();
    }
  });

  it('reports a bare 400 from Google as not confirmed and an explicit invalid_token as disconnected', async () => {
    const failedMessage =
      'Google Calendar disconnected here, but Google did not confirm the access was removed. Remove Rais at myaccount.google.com/permissions.';
    for (const [body, expected] of [['', failedMessage], ['{"error":"invalid_request"}', failedMessage], ['{"error":"invalid_token"}', 'Google Calendar disconnected.']] as const) {
      const r = await rig();
      r.google.grant('code-1');
      await connect(r, 'code-1');
      r.google.revokeAnswer = 400;
      r.google.revokeBody = body;
      await r.h.send(privateText(TG.amina, '/calendar disconnect'));
      expect(lastIn(r.h, TG.amina.id)!.text).toBe(expected);
      expect(await r.h.store.getCalendarAccount()).toBeNull();
    }
  });

  it('treats a stored grant of another account as not connected', async () => {
    const r = await rig();
    r.google.grant('code-1');
    await connect(r, 'code-1');
    const account = (await r.h.store.getCalendarAccount())!;
    await r.h.store.saveCalendarAccount({ ...account, googleEmail: 'someone.else@example.org' });
    await r.h.send(privateText(TG.amina, '/calendar status'));
    expect(lastIn(r.h, TG.amina.id)!.text).toBe('Google Calendar is not connected.');
  });

  it('answers the bare command with the help line', async () => {
    const r = await rig();
    await r.h.send(privateText(TG.amina, '/calendar'));
    expect(lastIn(r.h, TG.amina.id)!.text).toBe('Google Calendar: /calendar connect, /calendar status, /calendar disconnect.');
  });

  it('lets a non-admin exec through to the normal reply, creating nothing', async () => {
    const r = await rig();
    r.h.model.script(text('Normal answer.'));
    await r.h.send(privateText(TG.bek, '/calendar connect'));
    expect(r.h.model.requests).toHaveLength(1);
    expect(r.h.tg.textsTo(TG.bek.id)).toEqual(['Normal answer.']);
    r.h.model.script(text('Normal status.'));
    await r.h.send(privateText(TG.bek, '/calendar disconnect'));
    expect(r.h.tg.textsTo(TG.bek.id)).toEqual(['Normal answer.', 'Normal status.']);
    expect(await drainRequests(r.h)).toBe(0);
  });

  it('lets the admin through to the normal path in a group', async () => {
    const r = await rig();
    await r.h.send(groupText(TG.amina, GROUP_ID, '/calendar connect'));
    expect(r.h.tg.visible(GROUP_ID).map((m) => m.text).join('\n')).not.toMatch(/calendar|Calendar/);
    expect(await drainRequests(r.h)).toBe(0);
  });

  it('is not installed while the calendar is off', async () => {
    const h = await createHarness();
    expect(h.app.calendar).toBeNull();
    h.model.script(text('Normal answer.'));
    await h.send(privateText(TG.amina, '/calendar connect'));
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Normal answer.']);
  });

  it('lists /calendar in the help of the admin only', async () => {
    const r = await rig();
    await r.h.send(privateText(TG.amina, '/help'));
    await r.h.send(privateText(TG.bek, '/help'));
    const adminHelp = r.h.tg.messagesTo(TG.amina.id)[0]!.payload.text;
    expect(adminHelp).toBe(assistantHelp(false, true));
    expect(adminHelp).toContain('/calendar: connect or check the Rais Google account');
    expect(r.h.tg.messagesTo(TG.bek.id)[0]!.payload.text).toBe(assistantHelp(false, false));
    expect(assistantHelp(false)).not.toContain('/calendar');
  });

  it('puts /calendar in the admin menu: exec menu for an exec, member menu for anyone else', async () => {
    const h = await createHarness();
    const logger = createLogger('silent');
    await syncPrivateMenus(h.app.bot.api, logger, { exec: [TG.amina.id, TG.bek.id], brief: [], reminders: false, calendarAdmin: TG.amina.id });
    expect(h.tg.commands[`chat:${TG.amina.id}`]!.map((c) => c.command)).toEqual(['start', 'deep', 'calendar', 'whatsnew', 'help']);
    expect(h.tg.commands[`chat:${TG.bek.id}`]!.map((c) => c.command)).toEqual(['start', 'deep', 'whatsnew', 'help']);
    expect(execMenu(false, false, true).map((c) => c.command)).toContain('calendar');
    expect(execMenu(false, false).map((c) => c.command)).not.toContain('calendar');

    await syncPrivateMenus(h.app.bot.api, logger, { exec: [TG.bek.id], brief: [], reminders: false, calendarAdmin: TG.member.id });
    expect(h.tg.commands[`chat:${TG.member.id}`]).toEqual([...memberMenu, { command: 'calendar', description: 'Rais Google account' }]);
    expect(h.tg.commands.all_private_chats).toEqual(memberMenu);
  });

  it('deletes link requests older than a day in the minute sweep', async () => {
    const r = await rig();
    await connectLink(r);
    await r.h.advance(23 * HOUR);
    await connectLink(r);
    await r.h.advance(HOUR + 1);
    // The first request is over a day old and gone; the second, an hour old, is still held.
    expect(await drainRequests(r.h)).toBe(1);
  });
});
