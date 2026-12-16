import { berlinDate, type Clock } from '../clock';
import type { LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import { normalizeEmail, normalizeUsername } from './fields';

// The first roster of the people register: the people of config/people.json at
// startup, and the active Linear users once a day. Both only fill gaps: an entry
// that exists keeps every value it holds, so a field a card set is never undone.

const MAX_NAME = 64;

/** The JobRun key of the Linear roster sync of one Berlin day. */
export function peopleLinearJobKey(date: string): string {
  return `people-linear:${date}`;
}

/**
 * Adds every person of config/people.json that the register does not hold yet
 * (matched by Telegram id, then by email), and fills the empty Telegram id,
 * username and email of one it does hold. Returns how many entries were added.
 */
export async function seedRegisterFromPeople(store: Store, people: People, now: Date): Promise<number> {
  let added = 0;
  for (const person of people.all) {
    const existing = await store.findRegisterPersonByContact({ telegramId: person.telegramId, email: person.linearEmail });
    if (existing) {
      await store.fillRegisterPerson(
        existing.id,
        { telegramId: person.telegramId, email: person.linearEmail, ...(person.telegramUsername === undefined ? {} : { telegramUsername: person.telegramUsername }) },
        now,
      );
      continue;
    }
    const inserted = await store.insertRegisterPerson({
      name: person.name.slice(0, MAX_NAME),
      telegramId: person.telegramId,
      email: normalizeEmail(person.linearEmail),
      source: 'people',
      now,
    });
    if (inserted === null) continue;
    added += 1;
    if (person.telegramUsername !== undefined) await store.fillRegisterPerson(inserted.id, { telegramUsername: normalizeUsername(person.telegramUsername) }, now);
  }
  return added;
}

export interface LinearRosterOptions {
  store: Store;
  linear: LinearClient;
  clock: Clock;
  logger: Logger;
}

/**
 * Inserts the active Linear users whose email the register does not hold, once
 * per Berlin day (a failed run of the day is retried by the next tick). Existing
 * entries are never touched. A Linear failure logs one error event and leaves
 * the register as it was. Returns true when a run happened.
 */
export async function syncRegisterFromLinear(options: LinearRosterOptions): Promise<boolean> {
  const { store, linear, clock, logger } = options;
  const now = clock();
  const key = peopleLinearJobKey(berlinDate(now));
  try {
    if (!(await store.claimJobRun(key, now)) && !(await store.retryJobRun(key, now))) return false;
  } catch (error) {
    logError(logger, error, 'people_linear_sync_failed');
    return false;
  }
  try {
    const bot = (await linear.viewer()).email.toLowerCase();
    const users = await linear.listUsers();
    let added = 0;
    for (const user of users) {
      const email = normalizeEmail(user.email);
      if (email === bot) continue;
      if (await store.findRegisterPersonByContact({ email })) continue;
      const name = user.name.trim().slice(0, MAX_NAME) || email.slice(0, MAX_NAME);
      if (await store.insertRegisterPerson({ name, email, source: 'linear', now })) added += 1;
    }
    await store.finishJobRun(key, now);
    logger.info({ event: 'people_linear_synced', added }, 'people register synced from Linear');
    return true;
  } catch (error) {
    await store.failJobRun(key).catch((failError: unknown) => logError(logger, failError, 'people_linear_sync_failed'));
    logError(logger, error, 'people_linear_sync_failed');
    return false;
  }
}
