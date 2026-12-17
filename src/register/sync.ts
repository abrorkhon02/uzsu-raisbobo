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
   * Whether the profile name already belongs to another entry: any entry for
   * a create, every entry except the target entry (existing, or the username
   * holder being attached) otherwise.
   */
  nameTaken: boolean;
}

export type RegisterSyncAction =
  | { action: 'none' }
  | { action: 'create'; name: string; username: string | null; clearUsernameId: string | null }
  | { action: 'attach'; targetId: string; name: string | null }
  | { action: 'update'; targetId: string; name: string | null; username: string | null; clearUsernameId: string | null };

/** Decides what one profile event does to the register, without touching any store. */
export function planRegisterSync(input: RegisterSyncInput): RegisterSyncAction {
  const { telegramId, profile, allowNewPerson, existing, usernameHolder, nameTaken } = input;
  const name = profileName(profile);
  const username = profileUsername(profile);

  if (existing !== null) {
    const updateName = existing.source === 'telegram' && name !== null && name !== existing.name && !nameTaken ? name : null;
    let updateUsername: string | null = null;
    let clearUsernameId: string | null = null;
    if (username !== null && username !== existing.telegramUsername) {
      if (usernameHolder === null) {
        updateUsername = username;
      } else if (usernameHolder.id !== existing.id) {
        if (usernameHolder.telegramId === null) {
          // A curated entry without a Telegram id owns this username: leave both entries as they are.
        } else if (usernameHolder.telegramId !== telegramId) {
          clearUsernameId = usernameHolder.id;
          updateUsername = username;
        }
      }
    }
    if (updateName === null && updateUsername === null && clearUsernameId === null) return { action: 'none' };
    return { action: 'update', targetId: existing.id, name: updateName, username: updateUsername, clearUsernameId };
  }

  if (username !== null && usernameHolder !== null && usernameHolder.telegramId === null) {
    // A username can be claimed by anyone once it is free, so it attaches a Telegram id only inside a team chat
    // and never to an entry linked to Linear, whose Telegram id decides an officer's Linear scope.
    if (!allowNewPerson || usernameHolder.linearId !== null) return { action: 'none' };
    return { action: 'attach', targetId: usernameHolder.id, name: null };
  }

  if (!allowNewPerson || name === null || nameTaken) return { action: 'none' };
  const clearUsernameId =
    username !== null && usernameHolder !== null && usernameHolder.telegramId !== null && usernameHolder.telegramId !== telegramId
      ? usernameHolder.id
      : null;
  return { action: 'create', name, username, clearUsernameId };
}
