import type { Context } from 'grammy';
import type { AccessStatus } from '../access';
import type { People, Person } from '../people';
import type { Store } from '../store/types';
import type { PersonRecord } from './types';

/**
 * The exec rule of the access register in one chat, with three outcomes:
 * `allowed` only for an exec in a private chat or an exec group, `denied` for
 * anyone else, and `unknown` when a membership lookup failed. Interactive
 * callers treat anything but `allowed` as no access; the scheduled rosters
 * count `unknown` as a failure so the run is tried again. With `replay`, for
 * a command that waited, the person is admitted as for a new message: asked of
 * Telegram past the cached answer and, in a group, in that very group; a failed
 * lookup is `denied`. `fresh` asks Telegram past the cached answer and keeps
 * `unknown`. Present only while config/access.json exists; without it
 * the people.json rules stand.
 */
export type ExecGate = (userId: number, chatId: number, options?: { replay?: boolean; fresh?: boolean }) => Promise<AccessStatus>;

/** A person of config/people.json with their stored reminder state. */
export interface Member {
  person: PersonRecord;
  entry: Person;
}

/** A people-file entry with its stored state, created on first use and keyed by the Linear email. */
export async function memberOf(store: Store, entry: Person): Promise<Member> {
  return { person: await store.ensurePerson(entry.linearEmail), entry };
}

/** The person with this Linear email as a member, or null when the people file does not list them. */
export async function memberByEmail(store: Store, people: People, email: string): Promise<Member | null> {
  const entry = people.byEmail(email);
  return entry ? memberOf(store, entry) : null;
}

/**
 * The sender as a member: matched by Telegram id from config/people.json,
 * never by username. Removing the entry switches the person off.
 */
export async function identify(ctx: Context, store: Store, people: People): Promise<Member | null> {
  if (!ctx.from) return null;
  const entry = people.byTelegramId(ctx.from.id);
  return entry ? memberOf(store, entry) : null;
}
