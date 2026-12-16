import type { RegisterFields } from '../store/types';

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

/** A name never holds an @: an email must not pass for a display name. */
export function isValidName(name: string): boolean {
  return !name.includes('@');
}

const EMAIL_LIKE = /[^\s@<>]+@[^\s@<>]+/g;

/** The text with every email-like string replaced, for output that may reach a group. */
export function hideEmails(text: string): string {
  return text.replace(EMAIL_LIKE, '[hidden]');
}

/** The stored form of one field value. */
export function normalizeField(field: RegisterField, value: string | null): string | null {
  if (value === null) return null;
  if (field === 'email') return normalizeEmail(value);
  if (field === 'telegramUsername') return normalizeUsername(value);
  return value.trim();
}
