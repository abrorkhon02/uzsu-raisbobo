import { isValidName, normalizeUsername, STORED_USERNAME_PATTERN } from '../register/fields';
import type { MembershipProfile } from '../store/types';

/** Longest name the register holds, as in the register seed. */
export const MAX_PROFILE_NAME = 64;

/**
 * The name a profile gives, trimmed and with runs of spaces collapsed, or null
 * when it is empty or fails the register name rule. A Telegram profile has a
 * first and an optional last name; the import gives the whole name at once.
 */
export function profileName(profile: MembershipProfile): string | null {
  const raw =
    profile.name ??
    [profile.firstName, profile.lastName].filter((part): part is string => typeof part === 'string' && part.trim() !== '').join(' ');
  const normalized = raw.trim().replace(/\s+/g, ' ');
  if (normalized.length === 0 || !isValidName(normalized)) return null;
  const cut = normalized.slice(0, MAX_PROFILE_NAME).trim();
  return cut.length > 0 && isValidName(cut) ? cut : null;
}

/** The stored form of the profile's username, or null when it has none or it is not a stored username. */
export function profileUsername(profile: MembershipProfile): string | null {
  if (typeof profile.username !== 'string' || profile.username.trim() === '') return null;
  const normalized = normalizeUsername(profile.username);
  return STORED_USERNAME_PATTERN.test(normalized) ? normalized : null;
}
