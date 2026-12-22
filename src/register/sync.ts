import { profileName, profileUsername } from '../membership/profile';
import type { MembershipProfile } from '../store/types';

// The one decision of which register write a Telegram profile causes. Both
// stores call this under the register lock and only execute the returned
// action. A curated entry (card, Linear, people seed) that carries a username
// and has no Telegram id owns that username: the first Telegram profile with
// it attaches to that entry instead of creating a duplicate. A username moves
// away from another entry only when that entry belongs to a different,
// non-null Telegram id.

/** The entry fields the decision needs. */
export interface RegisterSyncPerson {
  id: string;
  name: string;
  telegramId: number | null;
  telegramUsername: string | null;
  /** A Linear link: the register entry then decides an officer's Linear scope, so a username alone never claims it. */
  linearId: string | null;
  email: string | null;
  role: string | null;
  source: string;
}

export interface RegisterSyncInput {
  telegramId: number;
  profile: MembershipProfile;
  /** Whether a new entry may be created when none matches; member chats and the door pass false. */
  allowNewPerson: boolean;
  /** The entry matched by telegramId, or null when there is none. */
  existing: RegisterSyncPerson | null;
  /** The entry holding the normalized profile username, or null when none does. */
  usernameHolder: RegisterSyncPerson | null;
  /**
   * The ids of the entries whose name matches the profile name ignoring case
   * and surrounding spaces. The planner excludes the entry being updated when
   * deciding whether the name is taken.
   */
  nameHolderIds: readonly string[];
}

export type RegisterSyncAction =
  | { action: 'none' }
  | { action: 'create'; name: string; username: string | null; clearUsernameId: string | null }
  | { action: 'attach'; targetId: string }
  | {
      action: 'update';
      targetId: string;
      name: string | null;
      username: string | null;
      clearUsernameId: string | null;
      /** True when the Telegram entry dropped its old username because a curated entry holds the new one. */
      clearOwnUsername?: true;
    };

/**
 * Whether the entry is still only what its Telegram profile says. An email or a role was given to the person the entry
 * named then, so from there on a profile rename must not turn it into someone else.
 */
function followsProfileName(person: RegisterSyncPerson): boolean {
  return person.source === 'telegram' && person.email === null && person.role === null;
}

/** Decides what one profile event does to the register, without touching any store. */
export function planRegisterSync(input: RegisterSyncInput): RegisterSyncAction {
  const { telegramId, profile, allowNewPerson, existing, usernameHolder, nameHolderIds } = input;
  const name = profileName(profile);
  const username = profileUsername(profile);

  if (existing !== null) {
    const nameTaken = nameHolderIds.some((id) => id !== existing.id);
    const updateName = followsProfileName(existing) && name !== null && name !== existing.name && !nameTaken ? name : null;
    let updateUsername: string | null = null;
    let clearUsernameId: string | null = null;
    let clearOwnUsername = false;
    if (username !== null && username !== existing.telegramUsername) {
      if (usernameHolder === null) {
        updateUsername = username;
      } else if (usernameHolder.id !== existing.id) {
        if (usernameHolder.telegramId === null) {
          // A curated entry without a Telegram id owns this username: the Telegram entry drops its old one, if any.
          if (existing.telegramUsername !== null) clearOwnUsername = true;
        } else if (usernameHolder.telegramId !== telegramId) {
          clearUsernameId = usernameHolder.id;
          updateUsername = username;
        }
      }
    }
    if (updateName === null && updateUsername === null && clearUsernameId === null && !clearOwnUsername) return { action: 'none' };
    return {
      action: 'update',
      targetId: existing.id,
      name: updateName,
      username: updateUsername,
      clearUsernameId,
      ...(clearOwnUsername ? { clearOwnUsername: true as const } : {}),
    };
  }

  if (username !== null && usernameHolder !== null && usernameHolder.telegramId === null) {
    // A username can be claimed by anyone once it is free, so it attaches a Telegram id only inside a team chat
    // and never to an entry linked to Linear, whose Telegram id decides an officer's Linear scope.
    if (!allowNewPerson || usernameHolder.linearId !== null) return { action: 'none' };
    return { action: 'attach', targetId: usernameHolder.id };
  }

  if (!allowNewPerson || name === null || nameHolderIds.length > 0) return { action: 'none' };
  const clearUsernameId =
    username !== null && usernameHolder !== null && usernameHolder.telegramId !== null && usernameHolder.telegramId !== telegramId
      ? usernameHolder.id
      : null;
  return { action: 'create', name, username, clearUsernameId };
}
