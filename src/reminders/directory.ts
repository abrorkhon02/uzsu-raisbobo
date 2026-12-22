import type { LinearUser } from '../linear/types';
import type { People, Person } from '../people';
import type { RegisterPerson, Store } from '../store/types';

/** More than the register will hold; the read is one query. */
const REGISTER_LIMIT = 5000;

/** Someone the daily run may write to. */
export interface Recipient {
  /** `linearEmail` keys the stored state (pause, mutes, claims), so it never depends on a Linear read. */
  entry: Person;
  /** The lower-case email of the person's tasks in Linear; differs from the entry's when one of the two was edited. */
  assigneeEmail: string;
}

export interface Directory {
  recipients: Recipient[];
  /** People left out because two of them match one Linear user, or because only a username ties the Telegram id to the entry. */
  unproven: number;
}

/**
 * Everyone with a Telegram id and a Linear user, from the people register,
 * matched by Linear id first and by email second. A person of
 * config/people.json whom the register does not hold is added, so nobody
 * the Deadline Goose served is lost. A Linear user belongs to one person: a
 * match by Linear id beats one by email, and two matches of the same strength
 * are left out, because a task must never reach the wrong person. `users`
 * are the active Linear users of every workspace.
 */
export async function reminderDirectory(deps: { store: Pick<Store, 'findRegisterPeople'>; people: People; users: readonly LinearUser[] }): Promise<Directory> {
  const { store, people, users } = deps;
  const register = await store.findRegisterPeople({ limit: REGISTER_LIMIT });
  const emailOfUser = new Map(users.map((user) => [user.id, user.email.toLowerCase()]));
  const active = new Set(emailOfUser.values());

  const byLinearId = new Map<string, Person[]>();
  const byEmail = new Map<string, Person[]>();
  const add = (map: Map<string, Person[]>, email: string, entry: Person): void => {
    map.set(email, [...(map.get(email) ?? []), entry]);
  };

  let unproven = 0;
  for (const person of register) {
    const entry = entryOf(person, people);
    if (entry === null) continue;
    const linked = person.linearId === null ? undefined : emailOfUser.get(person.linearId);
    const email = linked ?? entry.linearEmail.toLowerCase();
    if (!active.has(email)) continue;
    if (person.telegramIdByUsername && people.byTelegramId(entry.telegramId) === undefined) {
      unproven += 1;
      continue;
    }
    add(linked === undefined ? byEmail : byLinearId, email, entry);
  }
  const held = new Set(register.map((person) => person.telegramId));
  for (const entry of people.all) {
    const email = entry.linearEmail.toLowerCase();
    if (!held.has(entry.telegramId) && active.has(email)) add(byEmail, email, entry);
  }

  const recipients: Recipient[] = [];
  for (const email of active) {
    const matches = byLinearId.get(email) ?? byEmail.get(email) ?? [];
    if (matches.length === 1) recipients.push({ entry: matches[0]!, assigneeEmail: email });
    else unproven += matches.length;
  }
  return { recipients, unproven };
}

/** The register entry as a person; config/people.json keeps the state key of those it lists. Null without a Telegram id or an email. */
function entryOf(person: RegisterPerson, people: People): Person | null {
  if (person.telegramId === null) return null;
  const listed = people.byTelegramId(person.telegramId);
  if (listed) return listed;
  return person.email === null ? null : { name: person.name, telegramId: person.telegramId, linearEmail: person.email };
}
