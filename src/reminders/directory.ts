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
  /** People left out because two of them match one Linear user, or because nothing proves the Telegram id or the address of the entry. */
  unproven: number;
  /** Register people without an email whose Linear user has no other recipient: nothing can be stored for them, so nothing is sent. */
  noEmail: { id: string; name: string; telegramId: number; assigneeEmail: string }[];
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
  const noEmail: Directory['noEmail'] = [];
  for (const person of register) {
    const linked = person.linearId === null ? undefined : emailOfUser.get(person.linearId);
    const entry = entryOf(person, people);
    if (entry === null) {
      const { id, name, telegramId } = person;
      if (telegramId !== null && linked !== undefined && !person.telegramIdByUsername) noEmail.push({ id, name, telegramId, assigneeEmail: linked });
      continue;
    }
    const email = linked ?? entry.linearEmail.toLowerCase();
    if (!active.has(email)) continue;
    if (isUnproven(person, people)) {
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
  const served = new Set(recipients.map((recipient) => recipient.assigneeEmail));
  return { recipients, unproven, noEmail: noEmail.filter((person) => !served.has(person.assigneeEmail)) };
}

/** The one way to find a person's tasks from their Telegram id, for the brief, the notices and the buttons. */
export async function findRecipient(deps: Parameters<typeof reminderDirectory>[0], telegramId: number): Promise<Recipient | null> {
  return (await reminderDirectory(deps)).recipients.find(({ entry }) => entry.telegramId === telegramId) ?? null;
}

/**
 * Everyone who may have reminders, without a look at Linear: the register's
 * people whose Telegram id and address are proven, and those of
 * config/people.json it does not hold.
 */
async function registeredPeople(store: Pick<Store, 'findRegisterPeople'>, people: People): Promise<Person[]> {
  const register = await store.findRegisterPeople({ limit: REGISTER_LIMIT });
  const held = new Set(register.map((person) => person.telegramId));
  const entries = register.flatMap((person) => {
    const entry = entryOf(person, people);
    return entry === null || isUnproven(person, people) ? [] : [entry];
  });
  return [...entries, ...people.all.filter((entry) => !held.has(entry.telegramId))];
}

/** The person with this Telegram id, or null. */
export async function personByTelegramId(deps: { store: Pick<Store, 'findRegisterPeople'>; people: People }, telegramId: number): Promise<Person | null> {
  return (await registeredPeople(deps.store, deps.people)).find((entry) => entry.telegramId === telegramId) ?? null;
}

/** The person whose reminder state is kept under this email; null when nobody or more than one person has it. */
export async function personByStateEmail(deps: { store: Pick<Store, 'findRegisterPeople'>; people: People }, email: string): Promise<Person | null> {
  const matches = (await registeredPeople(deps.store, deps.people)).filter((entry) => entry.linearEmail.toLowerCase() === email.toLowerCase());
  return matches.length === 1 ? matches[0]! : null;
}

/** The names behind these state emails, in alphabetical order; an email nobody holds any more is left out. */
export async function stateNames(deps: { store: Pick<Store, 'findRegisterPeople'>; people: People }, emails: readonly string[]): Promise<string[]> {
  const wanted = new Set(emails.map((email) => email.toLowerCase()));
  const entries = await registeredPeople(deps.store, deps.people);
  return entries.filter((entry) => wanted.has(entry.linearEmail.toLowerCase())).map((entry) => entry.name).sort((a, b) => a.localeCompare(b, 'en'));
}

/**
 * Whether nothing but the person's own word says that the address of their register entry is theirs. Such an address
 * stands for no Linear account. A Linear link proves one, and so does the link of a confirmed position, which writes the
 * person as the writer of the address and the Linear id with it. An address of an unknown writer counts as before.
 */
export function isOwnWord(person: Pick<RegisterPerson, 'telegramId' | 'email' | 'emailBy' | 'linearId'>): boolean {
  return person.telegramId !== null && person.email !== null && person.emailBy === person.telegramId && person.linearId === null;
}

/** Only a username ties the Telegram id to the entry, or only the person's own word the address, and config/people.json does not confirm it. */
function isUnproven(person: RegisterPerson, people: People): boolean {
  return person.telegramId !== null && (person.telegramIdByUsername || isOwnWord(person)) && people.byTelegramId(person.telegramId) === undefined;
}

/** The register entry as a person; config/people.json keeps the state key of those it lists. Null without a Telegram id or an email. */
function entryOf(person: RegisterPerson, people: People): Person | null {
  if (person.telegramId === null) return null;
  const listed = people.byTelegramId(person.telegramId);
  if (listed) return listed;
  return person.email === null ? null : { name: person.name, telegramId: person.telegramId, linearEmail: person.email };
}
