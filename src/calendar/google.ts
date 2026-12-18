import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import type { GoogleOAuthClient } from './config';
import { CalendarCryptoError, decryptForUser } from './crypto';

/** The fetch the Google client uses; tests pass a fake Google. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const SCOPE_PREFIX = 'https://www.googleapis.com/auth/';
export const SCOPE_EVENTS = `${SCOPE_PREFIX}calendar.events`;
export const SCOPE_MEET_SETTINGS = `${SCOPE_PREFIX}meetings.space.settings`;
/** The API scopes the account needs; the sign-in asks for these plus openid and email. */
export const API_SCOPES = [SCOPE_EVENTS, SCOPE_MEET_SETTINGS] as const;
export const REQUESTED_SCOPES = ['openid', 'email', ...API_SCOPES].join(' ');

export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';
export const MEET_API_BASE = 'https://meet.googleapis.com/v2';
const API_BASES = { calendar: CALENDAR_API_BASE, meet: MEET_API_BASE } as const;
export type GoogleApi = keyof typeof API_BASES;
/** Every Google request gives up after this long. */
export const GOOGLE_TIMEOUT_MS = 10_000;
/** A cached access token is used until this long before it expires. */
export const ACCESS_TOKEN_MARGIN_MS = 60_000;

const ID_TOKEN_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
/** Clock difference allowed when the id_token expiry is checked. */
const ID_TOKEN_LEEWAY_SEC = 300;

/**
 * A failed Google call, by class only: `invalid_grant` (the refresh token is
 * dead), `http_<status>` for another refusal, `bad_response` for an answer
 * that is not the expected JSON. Never carries a token or a response body.
 */
export class GoogleError extends Error {
  override readonly name = 'GoogleError';
  constructor(readonly code: string) {
    super(`google ${code}`);
  }
}

/** What the token endpoint returned for an authorization code. */
export interface CodeTokens {
  accessToken: string;
  refreshToken: string | null;
  /** The granted scopes, space-separated. */
  scope: string;
  idToken: string | null;
}

export interface AccessToken {
  accessToken: string;
  expiresAt: number;
}

export type RevokeOutcome = 'revoked' | 'invalid_token' | 'failed';

/** The answer of accountFetch: Google's response, or no working account is connected (a dead one was deleted). */
export type AccountFetchResult = { kind: 'response'; response: Response } | { kind: 'not_connected' };

export interface GoogleClientOptions {
  client: GoogleOAuthClient;
  fetch: FetchLike;
  store: Pick<Store, 'getCalendarAccount' | 'deleteCalendarAccount'>;
  /** CALENDAR_ACCOUNT_EMAIL: a stored grant of any other account is treated as not connected. */
  accountEmail: string;
  /** The token key; decrypts the stored refresh tokens. */
  key: Buffer;
  clock: Clock;
  logger: Logger;
  timeoutMs?: number;
  /** Called once each time Google refuses the stored refresh token and the account is deleted; a failure is logged. */
  onAccountDropped?: () => Promise<unknown>;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function scopeList(granted: string): string[] {
  return granted.split(/\s+/).filter((scope) => scope.length > 0);
}

/** The API scopes missing from a granted scope string. */
export function missingScopes(granted: string): string[] {
  const scopes = new Set(scopeList(granted));
  return API_SCOPES.filter((scope) => !scopes.has(scope));
}

/** A scope without Google's URL prefix: `calendar.events`, `openid`. */
export function shortScopeName(scope: string): string {
  return scope.startsWith(SCOPE_PREFIX) ? scope.slice(SCOPE_PREFIX.length) : scope;
}

/** The granted scopes of a stored scope string, in short names. */
export function shortScopeNames(granted: string): string[] {
  return scopeList(granted).map(shortScopeName);
}

/**
 * The verified email of an id_token. Only the payload is decoded, without a
 * signature check, which is sound only because the token came straight from
 * Google's token endpoint over TLS. The audience must be this client, the
 * issuer Google, the email verified and the token not expired. Null otherwise.
 */
export function emailFromIdToken(idToken: string, clientId: string, now: Date): string | null {
  const parts = idToken.split('.');
  if (parts.length !== 3 || parts[1] === undefined) return null;
  let payload: Record<string, unknown> | null;
  try {
    payload = record(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
  } catch {
    return null;
  }
  if (payload === null) return null;
  if (payload.aud !== clientId) return null;
  if (typeof payload.iss !== 'string' || !ID_TOKEN_ISSUERS.has(payload.iss)) return null;
  if (payload.email_verified !== true) return null;
  if (typeof payload.exp !== 'number' || payload.exp + ID_TOKEN_LEEWAY_SEC < now.getTime() / 1000) return null;
  const email = payload.email;
  if (typeof email !== 'string' || email.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(email)) return null;
  return email;
}

/** An API path: absolute, no dot segments, no fragment, no backslash or whitespace. */
function safeApiPath(path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//')) return false;
  if (/[\s#\\]/.test(path)) return false;
  const pathname = path.split('?')[0] ?? '';
  return !pathname.split('/').some((segment) => segment === '.' || segment === '..' || /^%2e/i.test(segment));
}

/**
 * Google OAuth, the Calendar API and the Meet API as the one connected
 * account. One access token is cached in memory, keyed by the stored refresh
 * token, so a reconnected account never reuses the old token.
 */
export class GoogleClient {
  private cache: (AccessToken & { tokenEnc: string }) | null = null;
  private readonly timeoutMs: number;

  constructor(private readonly options: GoogleClientOptions) {
    this.timeoutMs = options.timeoutMs ?? GOOGLE_TIMEOUT_MS;
  }

  /** Google's sign-in URL for one opened link. */
  authUrl(state: string, codeChallenge: string): string {
    const client = this.options.client;
    const url = new URL(client.authUri);
    const params: Record<string, string> = {
      client_id: client.clientId,
      redirect_uri: client.redirectUri,
      response_type: 'code',
      scope: REQUESTED_SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      login_hint: this.options.accountEmail,
    };
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    return url.toString();
  }

  /** Exchanges an authorization code with its PKCE verifier. Throws GoogleError on any refusal. */
  async exchangeCode(code: string, verifier: string): Promise<CodeTokens> {
    const client = this.options.client;
    const body = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: client.redirectUri,
    });
    if (typeof body.access_token !== 'string' || body.access_token === '') throw new GoogleError('bad_response');
    return {
      accessToken: body.access_token,
      refreshToken: typeof body.refresh_token === 'string' && body.refresh_token !== '' ? body.refresh_token : null,
      scope: typeof body.scope === 'string' ? body.scope : '',
      idToken: typeof body.id_token === 'string' ? body.id_token : null,
    };
  }

  /** A fresh access token for a refresh token. Throws GoogleError('invalid_grant') when Google no longer honours it. */
  async refreshAccessToken(refreshToken: string): Promise<AccessToken> {
    const client = this.options.client;
    const body = await this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    });
    if (typeof body.access_token !== 'string' || body.access_token === '' || typeof body.expires_in !== 'number') {
      throw new GoogleError('bad_response');
    }
    return { accessToken: body.access_token, expiresAt: this.options.clock().getTime() + body.expires_in * 1000 };
  }

  /** Revokes a token at Google. Never throws: the outcome class is returned for the log. */
  async revoke(token: string): Promise<RevokeOutcome> {
    try {
      const response = await this.send(REVOKE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }).toString(),
      });
      if (response.ok) return 'revoked';
      if (response.status !== 400) return 'failed';
      // Only Google's explicit answer that the token is already invalid counts as removed.
      const body: unknown = await response.json().catch(() => null);
      const error = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
      return error === 'invalid_token' ? 'invalid_token' : 'failed';
    } catch {
      return 'failed';
    }
  }

  /**
   * Calls the Calendar or Meet API as the connected account: `path` is under
   * the API's base. Loads and decrypts the stored refresh token, reuses the
   * cached access token until a minute before it expires, and retries once
   * with a fresh token when Google answers 401. When Google refuses the
   * refresh token (invalid_grant) the account is deleted and the answer is
   * not connected.
   */
  async accountFetch(api: GoogleApi, path: string, init: RequestInit = {}): Promise<AccountFetchResult> {
    if (!safeApiPath(path)) throw new TypeError('api path must be an absolute path under the API base');
    const account = await this.options.store.getCalendarAccount();
    if (account === null || account.googleEmail !== this.options.accountEmail) return { kind: 'not_connected' };
    const call = (accessToken: string): Promise<Response> => {
      const headers = new Headers(init.headers);
      headers.set('authorization', `Bearer ${accessToken}`);
      return this.send(`${API_BASES[api]}${path}`, { ...init, headers });
    };
    const cached = this.cache;
    const now = this.options.clock().getTime();
    if (cached !== null && cached.tokenEnc === account.refreshTokenEnc && cached.expiresAt - ACCESS_TOKEN_MARGIN_MS > now) {
      const response = await call(cached.accessToken);
      if (response.status !== 401) return { kind: 'response', response };
      this.cache = null;
    }
    let refreshToken: string;
    try {
      refreshToken = decryptForUser(this.options.key, account.telegramUserId, account.refreshTokenEnc);
    } catch (error) {
      if (!(error instanceof CalendarCryptoError)) throw error;
      this.options.logger.warn({ event: 'calendar_token_unreadable' }, 'stored calendar token does not decrypt');
      return { kind: 'not_connected' };
    }
    let fresh: AccessToken;
    try {
      fresh = await this.refreshAccessToken(refreshToken);
    } catch (error) {
      if (!(error instanceof GoogleError) || error.code !== 'invalid_grant') throw error;
      this.cache = null;
      const dropped = await this.options.store.deleteCalendarAccount(account.refreshTokenEnc);
      if (dropped) {
        this.options.logger.info({ event: 'calendar_account_dropped', reason: 'invalid_grant' }, 'calendar account dropped');
        await this.options.onAccountDropped?.().catch((failure: unknown) => logError(this.options.logger, failure, 'calendar_dropped_notice_failed'));
      }
      return { kind: 'not_connected' };
    }
    this.cache = { ...fresh, tokenEnc: account.refreshTokenEnc };
    return { kind: 'response', response: await call(fresh.accessToken) };
  }

  /** Drops the cached access token, after a disconnect or a new connection. */
  forget(): void {
    this.cache = null;
  }

  private async tokenRequest(params: Record<string, string>): Promise<Record<string, unknown>> {
    const response = await this.send(this.options.client.tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(params).toString(),
    });
    let body: Record<string, unknown> | null;
    try {
      body = record(await response.json());
    } catch {
      body = null;
    }
    if (!response.ok) {
      if (body?.error === 'invalid_grant') throw new GoogleError('invalid_grant');
      throw new GoogleError(`http_${response.status}`);
    }
    if (body === null) throw new GoogleError('bad_response');
    return body;
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    try {
      return await this.options.fetch(url, { ...init, signal, redirect: 'error' });
    } catch (error) {
      logError(this.options.logger, error, 'google_request_failed');
      throw error;
    }
  }
}
