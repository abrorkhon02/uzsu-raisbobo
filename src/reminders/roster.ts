import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import { memberOf, type ExecGate, type Member } from './members';

export interface Roster {
  members: Member[];
  /** Entries whose stored state could not be read, or whose exec check threw; tried again at the next run. */
  failures: number;
  /** Entries left out because the access register does not pass them as an exec in the reminders group right now. */
  withheld: number;
}

/**
 * Everyone in config/people.json. A person's stored state (pause, seeding,
 * claims) is keyed by their Linear email and created on first use; their
 * Telegram id comes from the file, so nobody has to press Start first.
 *
 * With the access register (`gate`), only people who are an exec in the
 * reminders group right now are on the roster, so neither Linear nor the
 * group is touched for anyone else. The check runs before any stored state
 * is created; a refusal or a failed membership lookup leaves the person out
 * of this run only.
 */
export async function loadRoster(deps: {
  store: Store;
  people: People;
  logger: Logger;
  gate?: { execGate: ExecGate; chatId: number };
}): Promise<Roster> {
  const roster: Roster = { members: [], failures: 0, withheld: 0 };
  for (const entry of deps.people.all) {
    try {
      if (deps.gate && !(await deps.gate.execGate(entry.telegramId, deps.gate.chatId))) {
        roster.withheld += 1;
        continue;
      }
      roster.members.push(await memberOf(deps.store, entry));
    } catch (error) {
      logError(deps.logger, error, 'roster_person_failed');
      roster.failures += 1;
    }
  }
  return roster;
}
