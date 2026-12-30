import { berlinDate, type Clock } from '../clock';
import type { LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import { isUniqueViolation } from '../store/uniqueViolation';
import { isValidName, MAX_NAME, normalizeEmail, normalizeUsername } from './fields';

// The first roster of the people register: the people of config/people.json at
// startup, and the active Linear users once a day. Both only fill gaps: an entry
// that exists keeps every value it holds, so a field a card set is never undone.

/** The JobRun key of the Linear roster sync of one Berlin day. */
export function peopleLinearJobKey(date: string): string {
  return `people-linear:${date}`;
}

/**
 * Adds every person of config/people.json that the register does not hold yet
 * (matched by Telegram id, then by email), and fills the empty Telegram id,
 * username and email of one it does hold. An email match owned by another
 * Telegram id is skipped, and a unique clash on one person skips that person;
 * both are logged as counts only. Returns how many entries were added.
 */
export async function seedRegisterFromPeople(store: Store, people: People, now: Date, logger?: Logger): Promise<number> {
  let added = 0;
  let foreign = 0;
  let clashed = 0;
  for (const person of people.all) {
    try {
      const existing = await store.findRegisterPersonByContact({ telegramId: person.telegramId, email: person.linearEmail });
      if (existing) {
        if (existing.telegramId !== null && existing.telegramId !== person.telegramId) {
          foreign += 1;
          continue;
        }
        await store.fillRegisterPerson(
          existing.id,
          {
            telegramId: person.telegramId,
            email: person.linearEmail,
            ...(person.telegramUsername === undefined ? {} : { telegramUsername: person.telegramUsername }),
            ...(existing.telegramId === null ? { expectEmail: person.linearEmail } : {}),
          },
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
      if (inserted === null) {
        clashed += 1;
        continue;
      }
      added += 1;
      if (person.telegramUsername !== undefined) await store.fillRegisterPerson(inserted.id, { telegramUsername: normalizeUsername(person.telegramUsername) }, now);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      clashed += 1;
    }
  }
  if (foreign > 0 || clashed > 0) logger?.warn({ event: 'people_seed_skipped', otherTelegramId: foreign, clashed }, 'people register seed skipped entries');
  return added;
}

export interface LinearRosterOptions {
  store: Store;
  linear: LinearClient;
  clock: Clock;
  logger: Logger;
}

/**
 * Inserts the active Linear users the register does not hold, once per Berlin
 * day (a failed run of the day is retried by the next tick). A user matches by
 * Linear id first, then by email; an email match only gains its Linear id, unless the person wrote that email themselves
 * (counted, never logged). A user
 * whose name is blank or holds an @ is skipped, never named by their email, and so is one whose name already
 * belongs to another entry (counted, never logged). The Linear id attaches only while the entry still holds the email it matched on.
 * Other fields of existing entries are never touched. A Linear failure logs one error event and leaves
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
    let skipped = 0;
    let clashed = 0;
    let unproven = 0;
    for (const user of users) {
      const email = normalizeEmail(user.email);
      if (email === bot) continue;
      const name = user.name.trim();
      if (name.length === 0 || !isValidName(name)) {
        skipped += 1;
        continue;
      }
      try {
        if (await store.findRegisterPersonByContact({ linearId: user.id })) continue;
        const byEmail = await store.findRegisterPersonByContact({ email });
        if (byEmail) {
          // A card entry's Telegram id came from a matching username, not from people.json: it never earns a Linear link,
          // because the link decides an officer's Linear scope.
          if (byEmail.source === 'card' && byEmail.telegramId !== null) {
            skipped += 1;
            continue;
          }
          if (byEmail.linearId !== null) continue;
          // An address the person gave themselves proves no account and so opens no team (TeamAccess). What does prove one is
          // the link of a confirmed position, which writes the Linear id itself, and config/people.json, which needs none.
          if (byEmail.telegramId !== null && byEmail.emailBy === byEmail.telegramId) unproven += 1;
          else await store.fillRegisterPerson(byEmail.id, { linearId: user.id, expectEmail: email }, now);
          continue;
        }
        if (await store.insertRegisterPerson({ name: name.slice(0, MAX_NAME), email, linearId: user.id, source: 'linear', now })) added += 1;
        else clashed += 1;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        clashed += 1;
      }
    }
    await store.finishJobRun(key, now);
    logger.info({ event: 'people_linear_synced', added, skippedName: skipped, clashed, unproven }, 'people register synced from Linear');
    return true;
  } catch (error) {
    await store.failJobRun(key).catch((failError: unknown) => logError(logger, failError, 'people_linear_sync_failed'));
    logError(logger, error, 'people_linear_sync_failed');
    return false;
  }
}
