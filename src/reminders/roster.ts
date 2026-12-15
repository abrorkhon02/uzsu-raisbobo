import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import { memberOf, type ExecGate, type Member } from './members';

export interface Roster {
  members: Member[];
  /** Entries whose stored state could not be read, or whose exec check failed a lookup or threw; tried again at the next run. */
  failures: number;
  /** Entries left out because the access register denies them as an exec in the reminders group right now. */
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
 * is created. A refusal leaves the person out as `withheld`; a failed
 * membership lookup leaves them out as a failure, so a scheduled run that
 * counts failures is tried again.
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
      const status = deps.gate ? await deps.gate.execGate(entry.telegramId, deps.gate.chatId) : 'allowed';
      if (status === 'denied') {
        roster.withheld += 1;
        continue;
      }
      if (status === 'unknown') {
        roster.failures += 1;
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
