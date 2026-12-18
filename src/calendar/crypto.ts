import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/** Bytes of a link secret and of an OAuth state. */
const SECRET_BYTES = 32;
/** Bytes of the random IV of one AES-256-GCM value. */
const IV_BYTES = 12;
/** Bytes of the GCM authentication tag. */
const TAG_BYTES = 16;
/** Bytes of the calendar token key. */
export const TOKEN_KEY_BYTES = 32;
const VERSION = 'v1';

/** A stored value that does not decrypt: tampered, moved to another user, or written with another key. */
export class CalendarCryptoError extends Error {
  override readonly name = 'CalendarCryptoError';
}

/** 32 random bytes as base64url: a link secret, an OAuth state or a PKCE verifier. */
export function randomSecret(): string {
  return randomBytes(SECRET_BYTES).toString('base64url');
}

/** Lowercase hex SHA-256 of a string; the only form in which link secrets and states are stored. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** The S256 PKCE challenge of a verifier. */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

/** The 32-byte key from standard base64, or null when the text is not exactly that. */
export function parseTokenKey(value: string): Buffer | null {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
  const key = Buffer.from(value, 'base64');
  return key.length === TOKEN_KEY_BYTES ? key : null;
}

/** The associated data of a value: the Telegram user id, so a row's ciphertext cannot be moved to another user. */
function associatedData(telegramUserId: number): Buffer {
  return Buffer.from(`telegram:${telegramUserId}`, 'utf8');
}

/** AES-256-GCM with a random 12-byte IV, stored as `v1:<iv>:<tag>:<ciphertext>`, each part base64url. */
export function encryptForUser(key: Buffer, telegramUserId: number, plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(associatedData(telegramUserId));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(':');
}

/** The plaintext of a value written by `encryptForUser` for the same user and key; anything else throws CalendarCryptoError. */
export function decryptForUser(key: Buffer, telegramUserId: number, stored: string): string {
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) throw new CalendarCryptoError('unknown format');
  const [, ivText, tagText, bodyText] = parts as [string, string, string, string];
  const iv = Buffer.from(ivText, 'base64url');
  const tag = Buffer.from(tagText, 'base64url');
  const body = Buffer.from(bodyText, 'base64url');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new CalendarCryptoError('bad envelope');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(associatedData(telegramUserId));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    throw new CalendarCryptoError('does not authenticate');
  }
}
