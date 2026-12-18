import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { ConfigError, describeIssues, type Env } from '../config';
import { parseTokenKey } from './crypto';

/** The path of the OAuth callback; the redirect URI in the client file must point at it. */
export const CALLBACK_PATH = '/oauth/google/callback';
/** The path the Telegram link opens. */
export const START_PATH = '/oauth/google/start';

/** Google's sign-in page host. */
const AUTH_HOSTS = new Set(['accounts.google.com']);
/** Google's token endpoint hosts: the current one and the older form some client files still carry. */
const TOKEN_HOSTS = new Set(['oauth2.googleapis.com', 'accounts.google.com']);

/** The OAuth web client of the Google project. Never log or print the secret. */
export interface GoogleOAuthClient {
  clientId: string;
  clientSecret: string;
  /** The first entry of web.redirect_uris. */
  redirectUri: string;
  authUri: string;
  tokenUri: string;
}

/** Everything the calendar needs; present only when the feature is on. Never log the key or the client secret. */
export interface CalendarSettings {
  port: number;
  /** The AES-256-GCM key of the stored tokens. */
  key: Buffer;
  client: GoogleOAuthClient;
  /** The public origin of the web server, taken from the redirect URI: the Telegram link points here. */
  publicOrigin: string;
  /** The one Telegram user who may use /calendar, in a private chat only. */
  adminTelegramId: number;
  /** The only Google account the callback accepts, lower-cased. */
  accountEmail: string;
}

export type CalendarOffReason = 'http_port_zero' | 'no_token_key' | 'no_admin' | 'no_account_email' | 'no_client_file';

export type CalendarConfig = { on: true; settings: CalendarSettings } | { on: false; reason: CalendarOffReason };

function httpsUrl(value: string, hosts: ReadonlySet<string> | null): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hash !== '') return null;
    if (hosts !== null && !hosts.has(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

const credential = z.string({ error: 'is required' }).regex(/^\S{8,}$/, 'must be a value without spaces');

const clientFileSchema = z.object({
  web: z.object(
    {
      client_id: credential,
      client_secret: credential,
      redirect_uris: z
        .array(z.string(), { error: 'must be a list' })
        .min(1, 'must list the callback URL')
        .refine((uris) => {
          const url = httpsUrl(uris[0] ?? '', null);
          return url !== null && url.pathname === CALLBACK_PATH && url.search === '';
        }, `the first entry must be an https URL whose path is ${CALLBACK_PATH}`),
      auth_uri: z.string({ error: 'is required' }).refine((uri) => httpsUrl(uri, AUTH_HOSTS) !== null, 'must be https://accounts.google.com/...'),
      token_uri: z
        .string({ error: 'is required' })
        .refine((uri) => httpsUrl(uri, TOKEN_HOSTS) !== null, 'must be Google token endpoint over https'),
    },
    { error: 'is required (a web application client)' },
  ),
});

/** Validates the parsed client JSON; problems name the field, never the value. */
export function parseOAuthClient(raw: unknown, file: string): GoogleOAuthClient {
  const result = clientFileSchema.safeParse(raw);
  if (!result.success) throw new ConfigError(`invalid ${file}: ${describeIssues(result.error)}`);
  const web = result.data.web;
  return {
    clientId: web.client_id,
    clientSecret: web.client_secret,
    redirectUri: web.redirect_uris[0]!,
    authUri: web.auth_uri,
    tokenUri: web.token_uri,
  };
}

export interface CalendarFiles {
  exists: (path: string) => boolean;
  read: (path: string) => string;
}

const realFiles: CalendarFiles = { exists: existsSync, read: (path) => readFileSync(path, 'utf8') };

/**
 * The calendar is on only when the port is not 0, the token key, the admin
 * and the account email are set and the client file exists. A missing
 * setting turns it off; a malformed client file stops the start with a
 * ConfigError that names fields only. The env values themselves were
 * validated by parseEnv.
 */
export function loadCalendarConfig(
  env: Pick<Env, 'RAIS_HTTP_PORT' | 'CALENDAR_TOKEN_KEY' | 'GOOGLE_OAUTH_CLIENT_FILE' | 'CALENDAR_ADMIN_TELEGRAM_ID' | 'CALENDAR_ACCOUNT_EMAIL'>,
  files: CalendarFiles = realFiles,
): CalendarConfig {
  if (env.RAIS_HTTP_PORT === 0) return { on: false, reason: 'http_port_zero' };
  if (env.CALENDAR_TOKEN_KEY === undefined) return { on: false, reason: 'no_token_key' };
  const key = parseTokenKey(env.CALENDAR_TOKEN_KEY);
  if (key === null) throw new ConfigError('invalid environment: CALENDAR_TOKEN_KEY: must be exactly 32 bytes in standard base64');
  const adminTelegramId = env.CALENDAR_ADMIN_TELEGRAM_ID;
  if (adminTelegramId === undefined) return { on: false, reason: 'no_admin' };
  const accountEmail = env.CALENDAR_ACCOUNT_EMAIL;
  if (accountEmail === undefined) return { on: false, reason: 'no_account_email' };
  const file = env.GOOGLE_OAUTH_CLIENT_FILE;
  if (!files.exists(file)) return { on: false, reason: 'no_client_file' };
  let raw: unknown;
  try {
    raw = JSON.parse(files.read(file));
  } catch {
    // The parser's message can quote the file, so it is dropped.
    throw new ConfigError(`invalid ${file}: must be readable JSON`);
  }
  const client = parseOAuthClient(raw, file);
  return {
    on: true,
    settings: { port: env.RAIS_HTTP_PORT, key, client, publicOrigin: new URL(client.redirectUri).origin, adminTelegramId, accountEmail },
  };
}
