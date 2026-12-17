import type { RegisterFields } from '../store/types';

/** Longest name the register holds. */
export const MAX_NAME = 64;

/** The register fields a card may change, in the order a card lists them. */
export const REGISTER_FIELDS = ['name', 'telegramUsername', 'email', 'country', 'team', 'role'] as const satisfies readonly (keyof RegisterFields)[];
export type RegisterField = (typeof REGISTER_FIELDS)[number];

/** Emails are stored lowercased and trimmed, so one address is one entry. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** A Telegram username as stored: lowercased, without the leading @. */
export function normalizeUsername(username: string): string {
  return username.trim().replace(/^@/, '').toLowerCase();
}

/** Only the email column may hold an @: a name, team or role never does. */
export function hasNoAt(text: string): boolean {
  return !text.includes('@');
}

/** A name never holds an @: an email must not pass for a display name. */
export function isValidName(name: string): boolean {
  return hasNoAt(name);
}

/** A stored Telegram username: lowercase letters, digits and underscores, 4 to 32 long. */
export const STORED_USERNAME_PATTERN = /^[a-z0-9_]{4,32}$/;

/** The plain reason a stored field value is refused, or null when the register may hold it. */
export function fieldProblem(field: RegisterField, stored: string | null): string | null {
  if (stored === null) return null;
  if ((field === 'name' || field === 'team' || field === 'role') && !hasNoAt(stored)) {
    return `A ${field} cannot contain an @. Only the email field holds one.`;
  }
  if (field === 'telegramUsername' && !STORED_USERNAME_PATTERN.test(stored)) {
    return 'That is not a Telegram username: 4 to 32 letters, digits or underscores, with an optional leading @.';
  }
  return null;
}

/** Whether every given field value, in its stored form, may be held by the register. */
export function fieldsAllowed(fields: Partial<RegisterFields>): boolean {
  return REGISTER_FIELDS.every((field) => {
    const value = fields[field];
    return value === undefined || fieldProblem(field, normalizeField(field, value)) === null;
  });
}

/** The stored form of one field value. */
export function normalizeField(field: RegisterField, value: string | null): string | null {
  if (value === null) return null;
  if (field === 'email') return normalizeEmail(value);
  if (field === 'telegramUsername') return normalizeUsername(value);
  return value.trim();
}
