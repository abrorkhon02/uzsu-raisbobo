import { randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import type { CalendarSettings, GoogleOAuthClient } from '../../src/calendar/config';
import { CALENDAR_API_BASE, MEET_API_BASE, REVOKE_URL, SCOPE_EVENTS, SCOPE_MEET_SETTINGS, type FetchLike } from '../../src/calendar/google';

/** An invented OAuth client; never the real config/google-oauth.json. */
export const TEST_CLIENT: GoogleOAuthClient = {
  clientId: 'test-client-id.apps.googleusercontent.com',
  clientSecret: 'test-client-secret-not-real',
  redirectUri: 'https://rais.studentsunion.uz/oauth/google/callback',
  authUri: 'https://accounts.google.com/o/oauth2/auth',
  tokenUri: 'https://oauth2.googleapis.com/token',
};

export const FULL_SCOPE = `openid ${SCOPE_EVENTS} ${SCOPE_MEET_SETTINGS} https://www.googleapis.com/auth/userinfo.email`;

/** The Telegram id of the calendar admin in tests (the same as TG.amina). */
export const ADMIN_ID = 7001;
/** The Rais Google account of tests: the only one the callback accepts. */
export const ACCOUNT_EMAIL = 'rais.account@studentsunion.uz';

export function testSettings(over: Partial<CalendarSettings> = {}): CalendarSettings {
  return {
    port: 0,
    key: randomBytes(32),
    client: TEST_CLIENT,
    publicOrigin: 'https://rais.studentsunion.uz',
    adminTelegramId: ADMIN_ID,
    accountEmail: ACCOUNT_EMAIL,
    ...over,
  };
}

/** An unsigned id_token with the given payload fields over a valid default. */
export function idToken(over: Record<string, unknown> = {}, nowSec = Math.floor(Date.now() / 1000)): string {
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  const payload = {
    iss: 'https://accounts.google.com',
    aud: TEST_CLIENT.clientId,
    sub: '1234567890',
    email: ACCOUNT_EMAIL,
    email_verified: true,
    iat: nowSec,
    exp: nowSec + 3600,
    ...over,
  };
  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(payload)}.c2lnbmF0dXJl`;
}

export interface CodeGrant {
  refresh_token?: string;
  scope?: string;
  id_token?: string;
}

export interface FetchCall {
  url: string;
  method: string;
  body: URLSearchParams | null;
  /** The body as sent, for JSON requests. */
  rawBody: string | null;
  authorization: string | null;
  /** The If-Match header, when one was sent. */
  ifMatch: string | null;
}

/** Google's token, revoke and Calendar endpoints, scripted per test. Unknown URLs fail the call. */
export class FakeGoogle {
  readonly calls: FetchCall[] = [];
  /** Grants by authorization code; a code is good once. */
  readonly codes = new Map<string, CodeGrant>();
  /** The PKCE verifier each exchanged code arrived with. */
  readonly verifiers = new Map<string, string>();
  /** Access tokens the Calendar and Meet APIs refuse with 401, once each. */
  readonly refuseAccessTokens = new Set<string>();
  /** While set, the authorization-code exchange waits for this promise before it answers. */
  holdExchange: Promise<void> | null = null;
  /** Resolves when an authorization-code exchange arrives; replaced by each `holdNextExchange`. */
  exchangeArrived: Promise<void> = Promise.resolve();
  /** Refresh tokens Google refuses with invalid_grant. */
  readonly deadRefreshTokens = new Set<string>();
  readonly revoked: string[] = [];
  /** Meet access type per space name; `spaces/<code>` starts RESTRICTED. */
  readonly spaces = new Map<string, string>();
  /** Events created on the calendar by id, and the ones deleted. */
  readonly events = new Map<string, Record<string, unknown>>();
  readonly deletedEvents: string[] = [];
  /** How many reads of a new event answer a pending conference before it is ready. */
  pendingReads = 0;
  /** The accessType Google reports after a PATCH to OPEN; null keeps what the PATCH set. */
  forceAccessType: string | null = null;
  /** Makes the next Meet PATCH fail with this HTTP status. */
  failMeetPatchWith: number | null = null;
  /** Makes the next event DELETE fail with this HTTP status, or throw for 'throw'. */
  failDeleteWith: number | 'throw' | null = null;
  /** Makes the next event insert succeed at Google while its answer is lost (the request throws). */
  loseNextInsertAnswer = false;
  /** Makes the next event read answer a body that is not JSON, or an event without its etag. */
  breakNextRead: 'json' | 'no_etag' | 'omitted' | 'bad_attendee' | null = null;
  /** Runs before an event insert is applied, for running cleanup while the event does not exist yet. */
  beforeInsert: (() => Promise<void>) | null = null;
  /** Runs before an event PATCH or DELETE is applied, for looking at the database at that moment. */
  beforeWrite: (() => Promise<void>) | null = null;
  /** The message of every Meet error body. */
  meetErrorMessage = 'The caller does not have permission';
  meetErrorStatus = 'PERMISSION_DENIED';
  /** Makes the revoke endpoint answer this HTTP status, or throw for 'throw'. */
  revokeAnswer: number | 'throw' | null = null;
  /** The body sent with `revokeAnswer`. */
  revokeBody = '';
  private eventCount = 0;
  private etagCount = 0;
  private pendingLeft = 0;
  private accessCount = 0;
  expiresIn = 3600;

  /** Holds the next code exchange until the returned release is called; `arrived` resolves when it reaches Google. */
  holdNextExchange(): { arrived: Promise<void>; release: () => void } {
    let release = (): void => undefined;
    let arrive = (): void => undefined;
    this.holdExchange = new Promise((resolve) => (release = resolve));
    this.exchangeArrived = new Promise((resolve) => (arrive = resolve));
    this.onExchange = arrive;
    return { arrived: this.exchangeArrived, release };
  }

  private onExchange: () => void = () => undefined;

  /** A change made in Google outside Rais, for example an attendee added in the calendar: the event's etag moves on. */
  touch(id: string, change: Record<string, unknown>): void {
    const event = this.events.get(id);
    if (event === undefined) throw new Error(`no event ${id}`);
    this.events.set(id, { ...event, ...change, etag: this.nextEtag() });
  }

  private nextEtag(): string {
    this.etagCount += 1;
    return `"etag-${this.etagCount}"`;
  }

  grant(code: string, grant: CodeGrant = {}): void {
    this.codes.set(code, { refresh_token: `refresh-${code}`, scope: FULL_SCOPE, id_token: idToken(), ...grant });
  }

  readonly fetch: FetchLike = (input, init) => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? new URLSearchParams(init.body) : null;
    const authorization = new Headers(init?.headers).get('authorization');
    const ifMatch = new Headers(init?.headers).get('if-match');
    this.calls.push({ url: input, method, body, rawBody: typeof init?.body === 'string' ? init.body : null, authorization, ifMatch });
    const json = (status: number, value: unknown): Promise<Response> =>
      Promise.resolve(new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } }));
    if (input === TEST_CLIENT.tokenUri && method === 'POST' && body !== null) {
      if (body.get('client_id') !== TEST_CLIENT.clientId || body.get('client_secret') !== TEST_CLIENT.clientSecret) {
        return json(401, { error: 'invalid_client' });
      }
      if (body.get('grant_type') === 'authorization_code') {
        const code = body.get('code') ?? '';
        const grant = this.codes.get(code);
        if (grant === undefined || body.get('redirect_uri') !== TEST_CLIENT.redirectUri || !body.get('code_verifier')) {
          return json(400, { error: 'invalid_grant' });
        }
        this.codes.delete(code);
        this.verifiers.set(code, body.get('code_verifier') ?? '');
        this.accessCount += 1;
        const accessToken = `access-${this.accessCount}`;
        const held = this.holdExchange;
        this.holdExchange = null;
        this.onExchange();
        const answer = (): Promise<Response> => json(200, {
          access_token: accessToken,
          expires_in: this.expiresIn,
          token_type: 'Bearer',
          ...(grant.scope === undefined ? {} : { scope: grant.scope }),
          ...(grant.refresh_token === undefined ? {} : { refresh_token: grant.refresh_token }),
          ...(grant.id_token === undefined ? {} : { id_token: grant.id_token }),
        });
        return held === null ? answer() : held.then(answer);
      }
      if (body.get('grant_type') === 'refresh_token') {
        const token = body.get('refresh_token') ?? '';
        if (this.deadRefreshTokens.has(token)) return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        this.accessCount += 1;
        return json(200, { access_token: `access-${this.accessCount}`, expires_in: this.expiresIn, token_type: 'Bearer' });
      }
    }
    if (input === REVOKE_URL && method === 'POST' && body !== null) {
      this.revoked.push(body.get('token') ?? '');
      if (this.revokeAnswer === 'throw') return Promise.reject(new Error('network down'));
      if (this.revokeAnswer !== null) return Promise.resolve(new Response(this.revokeBody, { status: this.revokeAnswer }));
      return Promise.resolve(new Response('', { status: 200 }));
    }
    const refused = authorization?.startsWith('Bearer ') === true && this.refuseAccessTokens.delete(authorization.slice('Bearer '.length));
    if (refused) return json(401, { error: { code: 401, status: 'UNAUTHENTICATED' } });
    if (input.startsWith(`${CALENDAR_API_BASE}/`)) {
      if (authorization === null) return json(401, { error: { code: 401 } });
      return this.calendar(method, input.slice(CALENDAR_API_BASE.length), init, json);
    }
    if (input.startsWith(`${MEET_API_BASE}/`)) {
      if (authorization === null) return json(401, { error: { code: 401 } });
      return this.meet(method, input.slice(MEET_API_BASE.length), init, json);
    }
    return Promise.reject(new Error(`unexpected request: ${method} ${input}`));
  };

  private calendar(method: string, path: string, init: RequestInit | undefined, json: (status: number, value: unknown) => Promise<Response>): Promise<Response> {
    const [pathname = ''] = path.split('?');
    if (method === 'POST' && pathname === '/calendars/primary/events' && this.beforeInsert !== null) {
      const hook = this.beforeInsert;
      this.beforeInsert = null;
      return hook().then(() => this.calendar(method, path, init, json));
    }
    if (method === 'POST' && pathname === '/calendars/primary/events') {
      this.eventCount += 1;
      const sent = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>;
      // A client-chosen id is honoured, as Calendar does; a second insert under the same id is refused.
      const id = typeof sent.id === 'string' ? sent.id : `event${this.eventCount}`;
      if (this.events.has(id) || this.deletedEvents.includes(id)) return json(409, { error: { code: 409, status: 'ALREADY_EXISTS', message: 'The requested identifier already exists.' } });
      const event = { ...sent, id, etag: this.nextEtag(), conferenceData: { createRequest: { status: { statusCode: 'pending' } } } };
      this.events.set(id, event);
      this.pendingLeft = this.pendingReads;
      if (this.loseNextInsertAnswer) {
        this.loseNextInsertAnswer = false;
        return Promise.reject(new TypeError('socket hang up'));
      }
      return json(200, this.pendingLeft > 0 ? event : this.ready(event));
    }
    const match = pathname.match(/^\/calendars\/primary\/events\/([^/]+)$/);
    const id = match?.[1];
    const event = id === undefined ? undefined : this.events.get(id);
    if (id === undefined || event === undefined) return json(404, { error: { code: 404, status: 'NOT_FOUND', message: 'Not Found' } });
    const ifMatch = new Headers(init?.headers).get('if-match');
    if ((method === 'PATCH' || method === 'DELETE') && this.beforeWrite !== null) {
      const hook = this.beforeWrite;
      this.beforeWrite = null;
      return hook().then(() => this.calendar(method, path, init, json));
    }
    if ((method === 'PATCH' || method === 'DELETE') && ifMatch !== null && ifMatch !== event.etag) {
      return json(412, { error: { code: 412, status: 'FAILED_PRECONDITION', message: 'Precondition Failed' } });
    }
    if (method === 'DELETE') {
      if (this.failDeleteWith === 'throw') return Promise.reject(new TypeError('socket hang up at abc-defg-hij'));
      if (this.failDeleteWith !== null) return json(this.failDeleteWith, { error: { code: this.failDeleteWith, status: 'INTERNAL', message: 'delete failed' } });
      this.events.delete(id);
      this.deletedEvents.push(id);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (method === 'GET') {
      const broken = this.breakNextRead;
      this.breakNextRead = null;
      if (broken === 'json') return Promise.resolve(new Response('<html>busy</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
      if (broken === 'omitted') return json(200, { ...this.ready(event), attendeesOmitted: true });
      if (broken === 'bad_attendee') return json(200, { ...this.ready(event), attendees: [...((event.attendees as unknown[] | undefined) ?? []), { displayName: 'No address' }] });
      if (broken === 'no_etag') return json(200, Object.fromEntries(Object.entries(this.ready(event)).filter(([key]) => key !== 'etag')));
      if (this.pendingLeft > 0) {
        this.pendingLeft -= 1;
        if (this.pendingLeft > 0) return json(200, event);
      }
      return json(200, this.ready(event));
    }
    if (method === 'PATCH') {
      const sent = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>;
      const merged = { ...event, ...sent, etag: this.nextEtag() };
      this.events.set(id, merged);
      return json(200, this.ready(merged));
    }
    return json(200, { items: [] });
  }

  private ready(event: Record<string, unknown>): Record<string, unknown> {
    this.spaces.set('spaces/abc123', this.spaces.get('spaces/abc123') ?? 'RESTRICTED');
    return { ...event, conferenceData: { conferenceId: 'abc-defg-hij', createRequest: { status: { statusCode: 'success' } } } };
  }

  private meet(method: string, path: string, init: RequestInit | undefined, json: (status: number, value: unknown) => Promise<Response>): Promise<Response> {
    const [pathname = '', query = ''] = path.split('?');
    const name = pathname.startsWith('/spaces/') ? pathname.slice(1) : '';
    const code = name === 'spaces/abc-defg-hij' ? 'spaces/abc123' : name;
    const access = this.spaces.get(code);
    if (access === undefined) return json(404, { error: { code: 404, status: 'NOT_FOUND', message: 'Space not found' } });
    if (method === 'GET') return json(200, { name: 'spaces/abc123', config: { accessType: access } });
    if (method === 'PATCH' && code === name && query === 'updateMask=config.accessType') {
      if (this.failMeetPatchWith !== null) {
        return json(this.failMeetPatchWith, { error: { code: this.failMeetPatchWith, status: this.meetErrorStatus, message: this.meetErrorMessage } });
      }
      const sent = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { config?: { accessType?: string } };
      this.spaces.set(code, this.forceAccessType ?? sent.config?.accessType ?? access);
      return json(200, { name: code, config: { accessType: this.spaces.get(code) } });
    }
    return json(400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'bad request' } });
  }
}

export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/**
 * One HTTP/1.0 request over a loopback socket. node:http's client is blocked
 * in tests, and HTTP/1.0 keeps the answer free of chunked encoding.
 */
export function rawRequest(port: number, method: string, path: string, headers: Record<string, string> = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('error', reject);
    socket.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const split = text.indexOf('\r\n\r\n');
      const head = text.slice(0, split).split('\r\n');
      const status = Number(head[0]?.split(' ')[1]);
      const parsed: Record<string, string> = {};
      for (const line of head.slice(1)) {
        const at = line.indexOf(':');
        parsed[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
      }
      resolve({ status, headers: parsed, body: text.slice(split + 4) });
    });
    const lines = [`${method} ${path} HTTP/1.0`, 'Host: 127.0.0.1', ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`)];
    // write, not end: a half-close can cut the answer short on the database-config runs.
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
  });
}
