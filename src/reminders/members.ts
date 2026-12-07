import type { Context } from 'grammy';
import type { People, Person } from '../people';
import type { Store } from '../store/types';
import type { PersonRecord } from './types';

/** A person of config/people.json with their stored reminder state. */
export interface Member {
  person: PersonRecord;
  entry: Person;
}

/**
 * The sender as a member: matched by Telegram id from config/people.json,
 * never by username. Removing the entry switches the person off.
 */
export async function identify(ctx: Context, store: Store, people: People): Promise<Member | null> {
  if (!ctx.from) return null;
  const entry = people.byTelegramId(ctx.from.id);
  if (!entry) return null;
  return { person: await store.ensurePerson(entry.linearEmail), entry };
}
