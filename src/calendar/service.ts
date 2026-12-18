import { berlinDateTime, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { CalendarAccount, Store } from '../store/types';
import type { CalendarSettings } from './config';
import { START_PATH } from './config';
import * as copy from './copy';
import { decryptForUser, encryptForUser, pkceChallenge, randomSecret, sha256Hex } from './crypto';
import { emailFromIdToken, GoogleError, missingScopes, shortScopeNames, type GoogleClient, type RevokeOutcome } from './google';

/** How long a /calendar connect link works, from the command to the callback. */
export const LINK_TTL_MS = 15 * 60 * 1000;
/** Link requests older than this are deleted by the sweep. */
export const LINK_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Meetings that ended longer ago than this are deleted by the sweep. */
export const MEETING_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export type StartOutcome = { kind: 'redirect'; location: string; state: string } | { kind: 'link_invalid' };

export type CallbackOutcome =
  | { kind: 'connected' }
  | { kind: 'declined' }
  | { kind: 'link_invalid' }
  | { kind: 'wrong_account' }
  | { kind: 'missing_scopes'; missing: string[] }
  | { kind: 'no_refresh_token' }
  | { kind: 'failed' };

export interface CallbackParams {
  state: string | null;
  code: string | null;
  error: string | null;
}

export type CalendarStatus = { connected: false } | { connected: true; email: string; scopes: string[]; since: string };

export interface CalendarServiceOptions {
  settings: CalendarSettings;
  store: Store;
  google: GoogleClient;
  clock: Clock;
  logger: Logger;
  /** Sends a plain private message; a failure is logged by the caller of this service. */
  sendPrivate: (telegramUserId: number, text: string) => Promise<unknown>;
  /** Random secrets; tests may fix them. */
  newSecret?: () => string;
}

/**
 * The connection of the one Rais Google account (CALENDAR_ACCOUNT_EMAIL),
 * made by the admin: one-time links, the OAuth start and callback, status and
 * disconnect. A grant of any other Google account is revoked and never
 * stored. Logs carry event names and outcome classes only, never ids, emails
 * or tokens.
 */
export class CalendarService {
  private readonly newSecret: () => string;

  constructor(private readonly options: CalendarServiceOptions) {
    this.newSecret = options.newSecret ?? randomSecret;
  }

  /** A new one-time link for the admin; any earlier unconsumed link of the same user stops working. */
  async createLink(telegramUserId: number): Promise<string> {
    const secret = this.newSecret();
    const now = this.options.clock();
    await this.options.store.createCalendarLinkRequest({
      telegramUserId,
      secretHash: sha256Hex(secret),
      createdAt: now,
      expiresAt: new Date(now.getTime() + LINK_TTL_MS),
    });
    this.options.logger.info({ event: 'calendar_link_created' }, 'calendar link created');
    const url = new URL(START_PATH, this.options.settings.publicOrigin);
    url.searchParams.set('t', secret);
    return url.toString();
  }

  /** Opens a link once: stores the state hash and the encrypted PKCE verifier and returns Google's sign-in URL. */
  async start(secret: string | null): Promise<StartOutcome> {
    if (secret === null || secret === '' || secret.length > 128) return { kind: 'link_invalid' };
    const now = this.options.clock();
    const request = await this.options.store.findOpenCalendarLinkRequest(sha256Hex(secret), now);
    if (request === null) return { kind: 'link_invalid' };
    const state = this.newSecret();
    const verifier = this.newSecret();
    const verifierEnc = encryptForUser(this.options.settings.key, request.telegramUserId, verifier);
    const opened = await this.options.store.openCalendarLinkRequest(request.id, sha256Hex(state), verifierEnc, now);
    if (!opened) return { kind: 'link_invalid' };
    return { kind: 'redirect', location: this.options.google.authUrl(state, pkceChallenge(verifier)), state };
  }

  /** Google's redirect back: consumes the link once, exchanges the code, checks the account and the grant, and stores it. */
  async callback(params: CallbackParams): Promise<CallbackOutcome> {
    const { state, code, error } = params;
    if (state === null || state === '' || state.length > 128) return { kind: 'link_invalid' };
    const now = this.options.clock();
    const request = await this.options.store.consumeCalendarLinkRequest(sha256Hex(state), now);
    if (request === null) return this.outcome({ kind: 'link_invalid' });
    const userId = request.telegramUserId;
    // A link made by an earlier admin stops working when the setting changes.
    if (userId !== this.options.settings.adminTelegramId) return this.outcome({ kind: 'link_invalid' });
    if (error !== null) {
      await this.tell(userId, copy.declined);
      return this.outcome({ kind: 'declined' });
    }
    if (code === null || code === '' || request.pkceVerifierEnc === null) return this.outcome({ kind: 'failed' });
    const { key, client, accountEmail } = this.options.settings;
    const google = this.options.google;
    let tokens;
    try {
      const verifier = decryptForUser(key, userId, request.pkceVerifierEnc);
      tokens = await google.exchangeCode(code, verifier);
    } catch (failure) {
      if (!(failure instanceof GoogleError)) logError(this.options.logger, failure, 'calendar_exchange_failed');
      return this.outcome({ kind: 'failed' });
    }
    // Only the configured account may connect. A grant verified as another account is revoked at Google; a grant whose
    // account cannot be verified may be the Rais account itself, so it is dropped, never revoked. Nothing is stored.
    const email = tokens.idToken === null ? null : emailFromIdToken(tokens.idToken, client.clientId, now);
    if (email === null) return this.outcome({ kind: 'wrong_account' });
    if (email.toLowerCase() !== accountEmail) {
      await this.revoke(tokens.refreshToken ?? tokens.accessToken, 'wrong_account');
      return this.outcome({ kind: 'wrong_account' });
    }
    // From here the grant belongs to the Rais account. A refused grant is dropped, never revoked: Google revokes the
    // whole grant of the account, which would also end the connection Rais already holds.
    if (tokens.refreshToken === null) return this.outcome({ kind: 'no_refresh_token' });
    const refreshToken = tokens.refreshToken;
    const missing = missingScopes(tokens.scope);
    if (missing.length > 0) return this.outcome({ kind: 'missing_scopes', missing });
    const account: CalendarAccount = {
      telegramUserId: userId,
      googleEmail: accountEmail,
      refreshTokenEnc: encryptForUser(key, userId, refreshToken),
      scopes: tokens.scope,
      connectedAt: now,
      updatedAt: now,
    };
    // A disconnect since the link was consumed revoked it: nothing is stored and the token is dropped, for the same
    // reason a newer connection made while this exchange was in flight stays alive.
    if (!(await this.options.store.saveCalendarAccountFromLink(request.id, account))) {
      this.options.logger.info({ event: 'calendar_link_revoked_in_flight' }, 'calendar sign-in cancelled by a disconnect');
      return this.outcome({ kind: 'link_invalid' });
    }
    google.forget();
    this.options.logger.info({ event: 'calendar_connected' }, 'calendar connected');
    await this.tell(userId, copy.connectedAs(accountEmail));
    return { kind: 'connected' };
  }

  /**
   * Cancels every sign-in link, a sign-in already past Google's redirect included, revokes the account's token at
   * Google and deletes it. The local token is deleted even when Google does not confirm the revocation; that case is
   * reported as 'revoke_failed'.
   */
  async disconnect(): Promise<'disconnected' | 'revoke_failed' | 'not_connected'> {
    await this.options.store.revokeCalendarLinkRequests(this.options.clock());
    const account = await this.options.store.getCalendarAccount();
    if (account === null) return 'not_connected';
    const outcome = await this.revokeStored(account, 'disconnect');
    await this.options.store.deleteCalendarAccount();
    this.options.google.forget();
    this.options.logger.info({ event: 'calendar_disconnected', revoke: outcome }, 'calendar disconnected');
    return outcome === 'failed' ? 'revoke_failed' : 'disconnected';
  }

  async status(): Promise<CalendarStatus> {
    const account = await this.options.store.getCalendarAccount();
    return account === null || account.googleEmail !== this.options.settings.accountEmail
      ? { connected: false }
      : { connected: true, email: account.googleEmail, scopes: shortScopeNames(account.scopes), since: berlinDateTime(account.connectedAt) };
  }

  /** Deletes link requests older than a day and meetings that ended more than 90 days ago. */
  async sweep(): Promise<void> {
    const now = this.options.clock().getTime();
    await this.options.store.pruneCalendarLinkRequests(new Date(now - LINK_RETENTION_MS));
    await this.options.store.pruneCalendarMeetings(new Date(now - MEETING_RETENTION_MS));
  }

  private outcome<T extends CallbackOutcome>(result: T): T {
    this.options.logger.info({ event: 'calendar_connect_refused', reason: result.kind }, 'calendar connect refused');
    return result;
  }

  private async revoke(token: string, reason: string): Promise<RevokeOutcome> {
    const outcome = await this.options.google.revoke(token);
    this.options.logger.info({ event: 'calendar_token_revoked', reason, outcome }, 'calendar token revoked');
    return outcome;
  }

  private async revokeStored(account: CalendarAccount, reason: string): Promise<RevokeOutcome> {
    let token: string;
    try {
      token = decryptForUser(this.options.settings.key, account.telegramUserId, account.refreshTokenEnc);
    } catch {
      this.options.logger.warn({ event: 'calendar_token_revoked', reason, outcome: 'unreadable' }, 'stored calendar token does not decrypt');
      // Google cannot be asked to revoke a token that cannot be read: not confirmed.
      return 'failed';
    }
    return this.revoke(token, reason);
  }

  private async tell(telegramUserId: number, text: string): Promise<void> {
    try {
      await this.options.sendPrivate(telegramUserId, text);
    } catch (error) {
      logError(this.options.logger, error, 'calendar_message_failed');
    }
  }
}
