import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CALLBACK_PATH, START_PATH } from '../calendar/config';
import { SCOPE_EVENTS, SCOPE_MEET_SETTINGS } from '../calendar/google';
import type { CalendarService, CallbackOutcome } from '../calendar/service';
import { logError, type Logger } from '../logger';
import { homePage, type HomePage } from './home';
import { PAGES, privacyPage } from './pages';

/** Headers on every response. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};

/**
 * The cookie that binds Google's redirect to the browser that opened the link:
 * its value is the OAuth state, and the callback refuses a state the browser
 * does not hold.
 */
export const STATE_COOKIE = '__Host-rais_oauth_state';
const STATE_COOKIE_MAX_AGE_SEC = 15 * 60;

/** The name Google's consent screen gives each calendar permission. */
const PERMISSION_NAMES: Readonly<Record<string, string>> = {
  [SCOPE_EVENTS]: 'View and edit events on all your calendars',
  [SCOPE_MEET_SETTINGS]: 'Edit and view settings for Google Meet calls Rais creates',
};

type Route = 'home' | 'privacy' | 'start' | 'callback';

const ROUTES: Readonly<Record<string, Route>> = {
  '/': 'home',
  '/privacy': 'privacy',
  [START_PATH]: 'start',
  [CALLBACK_PATH]: 'callback',
};

export interface WebOptions {
  logger: Logger;
  /** Null while the calendar is off; the server does not start then, and tests may still use the handler. */
  calendar: CalendarService | null;
  /** Directory holding the site source (index.src.html and fonts); defaults to the repository's site/. */
  siteDir?: string;
}

interface Reply {
  status: number;
  body: string;
  headers?: Record<string, string>;
  contentType?: string;
}

function stateCookie(state: string, maxAgeSec: number): string {
  return `${STATE_COOKIE}=${state}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Lax`;
}

function cookieValue(request: IncomingMessage, name: string): string | null {
  const header = request.headers.cookie;
  if (header === undefined) return null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

function callbackReply(outcome: CallbackOutcome): Reply {
  switch (outcome.kind) {
    case 'connected':
      return { status: 200, body: PAGES.connected() };
    case 'declined':
      return { status: 200, body: PAGES.notConnected() };
    case 'link_invalid':
      return { status: 400, body: PAGES.linkInvalid() };
    case 'wrong_account':
      return { status: 403, body: PAGES.wrongAccount() };
    case 'missing_scopes':
      return { status: 400, body: PAGES.missingScopes(outcome.missing.map((scope) => PERMISSION_NAMES[scope] ?? scope)) };
    case 'no_refresh_token':
      return { status: 400, body: PAGES.noRefreshToken() };
    case 'failed':
      return { status: 502, body: PAGES.failed() };
  }
}

async function routeReply(route: Route, url: URL, request: IncomingMessage, calendar: CalendarService | null, home: HomePage | null): Promise<Reply> {
  if (route === 'home') {
    if (home === null) {
      return { status: 503, body: 'The home page is temporarily unavailable.\n', contentType: 'text/plain; charset=utf-8' };
    }
    return { status: 200, body: home.html, headers: { 'content-security-policy': home.csp } };
  }
  if (route === 'privacy') return { status: 200, body: privacyPage() };
  if (calendar === null) return { status: 404, body: PAGES.notFound() };
  if (route === 'start') {
    const outcome = await calendar.start(url.searchParams.get('t'));
    if (outcome.kind === 'link_invalid') return { status: 400, body: PAGES.linkInvalid() };
    return { status: 302, body: '', headers: { location: outcome.location, 'set-cookie': stateCookie(outcome.state, STATE_COOKIE_MAX_AGE_SEC) } };
  }
  const state = url.searchParams.get('state');
  const clear = { 'set-cookie': stateCookie('', 0) };
  // A state this browser did not start is refused before the link is touched.
  // It does not clear the cookie: a stray request must not wipe the state of a sign-in in progress.
  if (state === null || cookieValue(request, STATE_COOKIE) !== state) return { status: 400, body: PAGES.linkInvalid() };
  const outcome = await calendar.callback({ state, code: url.searchParams.get('code'), error: url.searchParams.get('error') });
  return { ...callbackReply(outcome), headers: clear };
}

/**
 * The request handler: GET on four routes, 405 for another method on them,
 * 404 for anything else. Every response carries the security headers, the
 * OAuth routes also no-store. A failing route gives the error page and a log
 * line with the error class only; the request URL, query, headers and client
 * address are never logged, and no proxy header is read.
 */
export function createWebHandler(
  options: WebOptions,
  home: HomePage | null,
): (request: IncomingMessage, response: ServerResponse) => void {
  const { logger } = options;
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    let route: Route | undefined;
    let reply: Reply;
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      route = ROUTES[url.pathname];
      if (route === undefined) reply = { status: 404, body: PAGES.notFound() };
      else if (request.method !== 'GET') reply = { status: 405, body: PAGES.methodNotAllowed(), headers: { allow: 'GET' } };
      else reply = await routeReply(route, url, request, options.calendar, home);
    } catch (error) {
      logError(logger, error, 'http_handler_failed');
      reply = { status: 500, body: PAGES.error() };
    }
    if (response.headersSent) {
      response.end();
      return;
    }
    response.statusCode = reply.status;
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
    if (route === 'start' || route === 'callback') response.setHeader('cache-control', 'no-store');
    for (const [name, value] of Object.entries(reply.headers ?? {})) response.setHeader(name, value);
    response.setHeader('content-type', reply.contentType ?? 'text/html; charset=utf-8');
    response.end(reply.body);
    logger.info({ event: 'http_request', route: route ?? 'unknown', status: reply.status }, 'http request');
  };
  return (request, response) => {
    handle(request, response).catch((error: unknown) => {
      logError(logger, error, 'http_response_failed');
      if (!response.writableEnded) response.destroy();
    });
  };
}

export interface WebServer {
  port: number;
  close: () => Promise<void>;
}

/** Starts the server on 127.0.0.1 only; nginx with TLS is the one proxy in front of it. */
export async function startWebServer(options: WebOptions & { port: number }): Promise<WebServer> {
  // A home page that cannot be built leaves the rest of the site up; the failure is logged once here, not per request.
  let home: HomePage | null;
  try {
    home = homePage(options.siteDir);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    options.logger.error({ event: 'home_page_unavailable' }, message);
    home = null;
  }
  const server: Server = createServer(createWebHandler(options, home));
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.on('error', (error) => logError(options.logger, error, 'http_server_error'));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
