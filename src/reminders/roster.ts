import { logError, type Logger } from '../logger';
import type { People, Person } from '../people';
import type { Store } from '../store/types';
import type { PersonRecord } from './types';

/** A person of config/people.json with their stored reminder state. */
export interface RosterMember {
  person: PersonRecord;
  entry: Person;
}

export interface Roster {
  members: RosterMember[];
  /** Entries whose stored state could not be read; tried again at the next run. */
  failures: number;
}

/**
 * Everyone in config/people.json. A person's stored state (pause, seeding,
 * claims) is keyed by their Linear email and created on first use; their
 * Telegram id comes from the file, so nobody has to press Start first.
 */
export async function loadRoster(deps: { store: Store; people: People; logger: Logger }): Promise<Roster> {
  const roster: Roster = { members: [], failures: 0 };
  for (const entry of deps.people.all) {
    try {
      roster.members.push({ person: await deps.store.ensurePerson(entry.linearEmail), entry });
    } catch (error) {
      logError(deps.logger, error, 'roster_person_failed');
      roster.failures += 1;
    }
  }
  return roster;
}
