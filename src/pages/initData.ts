import { createHmac, timingSafeEqual } from 'node:crypto';

/** Oldest sign-in a page accepts, counted from its auth_date. */
export const INIT_DATA_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** How far an auth_date may lie ahead of the server clock before it is refused. */
export const INIT_DATA_FUTURE_SKEW_MS = 60 * 1000;

/** The Telegram user a verified Mini App sign-in names. */
export interface VerifiedUser {
  userId: number;
}

/** The names in initData that `verifyInitData` accepted, as Telegram signed them. */
export function namesIn(initData: string): { username: string | null; displayName: string } {
  const { username, first_name: first, last_name: last } = JSON.parse(new URLSearchParams(initData).get('user')!) as Record<string, unknown>;
  const words = (value: unknown): string => (typeof value === 'string' ? value : '');
  return { username: words(username) || null, displayName: [words(first), words(last)].filter(Boolean).join(' ') };
}

/**
 * Verifies Telegram Mini App initData as Telegram specifies it: the
 * data-check-string is every received field except `hash`, as key=value pairs
 * sorted by key and joined by newlines; the secret key is HMAC-SHA256 of the
 * bot token under the key "WebAppData"; the hex HMAC-SHA256 of the
 * data-check-string under that secret must equal `hash` (constant-time
 * compare). A sign-in older than INIT_DATA_MAX_AGE_MS, dated more than
 * INIT_DATA_FUTURE_SKEW_MS ahead, with a repeated field, or without a user id
 * is refused. Returns null on any failure and never logs: initData, the hash
 * and the token stay out of every log line.
 */
export function verifyInitData(initData: string, botToken: string, now: Date): VerifiedUser | null {
  if (initData.length === 0 || botToken.length === 0) return null;
  const fields = new Map<string, string>();
  for (const [key, value] of new URLSearchParams(initData)) {
    if (fields.has(key)) return null;
    fields.set(key, value);
  }
  const hash = fields.get('hash');
  if (hash === undefined || !/^[0-9a-f]{64}$/.test(hash)) return null;
  fields.delete('hash');
  const checkString = [...fields.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secret).update(checkString).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return null;

  const authDate = fields.get('auth_date');
  if (authDate === undefined || !/^\d{1,12}$/.test(authDate)) return null;
  const signedAt = Number(authDate) * 1000;
  const age = now.getTime() - signedAt;
  if (age > INIT_DATA_MAX_AGE_MS || -age > INIT_DATA_FUTURE_SKEW_MS) return null;

  const userJson = fields.get('user');
  if (userJson === undefined) return null;
  let user: unknown;
  try {
    user = JSON.parse(userJson);
  } catch {
    return null;
  }
  const id = typeof user === 'object' && user !== null ? (user as { id?: unknown }).id : undefined;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null;
  return { userId: id };
}
