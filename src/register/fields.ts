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

/** The stored form of one field value. */
export function normalizeField(field: RegisterField, value: string | null): string | null {
  if (value === null) return null;
  if (field === 'email') return normalizeEmail(value);
  if (field === 'telegramUsername') return normalizeUsername(value);
  return value.trim();
}
