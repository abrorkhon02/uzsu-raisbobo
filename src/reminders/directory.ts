import { LinearError, type LinearClient, type LinearUser } from '../linear/types';
import type { People, Person } from '../people';
import { isAddressProven, isOwnWord } from '../register/ownWord';
import type { RegisterPerson, Store } from '../store/types';

/** More than the register will hold; the read is one query. */
const REGISTER_LIMIT = 5000;

/** Someone the daily run may write to. */
export interface Recipient {
  /** `linearEmail` keys the stored state (pause, mutes, claims), so it never depends on a Linear read. */
  entry: Person;
  /** The lower-case email of the person's tasks in Linear; differs from the entry's when one of the two was edited. */
  assigneeEmail: string;
  /** The Linear account the register entry is linked to, also when the match is by email; null without a link. */
  linearId: string | null;
}

export interface Directory {
  recipients: Recipient[];
  /** People left out because two of them match one Linear user, or because nothing proves the Telegram id or the address of the entry. */
  unproven: number;
  /** The Telegram ids of those left out because Linear did not say whether their address is proven. */
  unread: number[];
  /** Register people without an email whose Linear user has no other recipient: nothing can be stored for them, so nothing is sent. */
  noEmail: { id: string; name: string; telegramId: number; assigneeEmail: string }[];
}

/**
 * Everyone with a Telegram id and a Linear user, from the people register,
 * matched by Linear id first and by email second. A person of
 * config/people.json whom the register does not hold is added, so nobody
 * the Deadline Goose served is lost. A Linear user belongs to one person: a
 * match by Linear id beats one by email, and two matches of the same strength
 * are left out, because a task must never reach the wrong person. Without a
 * link to an active Linear user the address has to be proven. `users`
 * are the active Linear users of every workspace.
 */
export async function reminderDirectory(deps: { store: Pick<Store, 'findRegisterPeople'>; people: People; users: readonly LinearUser[]; linear: Pick<LinearClient, 'account'> }): Promise<Directory> {
  const { store, people, users, linear } = deps;
  const register = await store.findRegisterPeople({ limit: REGISTER_LIMIT });
  const emailOfUser = new Map(users.map((user) => [user.id, user.email.toLowerCase()]));
  const active = new Set(emailOfUser.values());

  const byLinearId = new Map<string, Recipient[]>();
  const byEmail = new Map<string, Recipient[]>();
  const add = (map: Map<string, Recipient[]>, recipient: Recipient): void => {
    map.set(recipient.assigneeEmail, [...(map.get(recipient.assigneeEmail) ?? []), recipient]);
  };

  let unproven = 0;
  const unread: number[] = [];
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
    const known = linked !== undefined || people.byTelegramId(entry.telegramId) !== undefined;
    const proven = known || (await isAddressProven(person, linear).catch(() => null));
    if (proven === null) unread.push(entry.telegramId);
    if (isUnproven(person, people, proven === true)) {
      unproven += 1;
      continue;
    }
    add(linked === undefined ? byEmail : byLinearId, { entry, assigneeEmail: email, linearId: person.linearId });
  }
  const held = new Set(register.map((person) => person.telegramId));
  for (const entry of people.all) {
    const email = entry.linearEmail.toLowerCase();
    if (!held.has(entry.telegramId) && active.has(email)) add(byEmail, { entry, assigneeEmail: email, linearId: null });
  }

  const recipients: Recipient[] = [];
  for (const email of active) {
    const matches = byLinearId.get(email) ?? byEmail.get(email) ?? [];
    if (matches.length === 1) recipients.push(matches[0]!);
    else unproven += matches.length;
  }
  const served = new Set(recipients.map((recipient) => recipient.assigneeEmail));
  return { recipients, unproven, unread, noEmail: noEmail.filter((person) => !served.has(person.assigneeEmail)) };
}

/**
 * The one way to find a person's tasks from their Telegram id, for the brief, the notices and the buttons. `users` may be
 * minutes old, so the linked account is read by its id now: a person stands for that account, not for whoever has its
 * former address. Rejects, for the caller to try again later, when Linear does not say whose the address is or says that
 * `users` is out of date. A `LinearError`, by which an undo knows that nothing was written and stays.
 */
export async function findRecipient(deps: Parameters<typeof reminderDirectory>[0], telegramId: number): Promise<Recipient | null> {
  const { users, linear } = deps;
  const read = new Map<string, ReturnType<LinearClient['account']>>();
  /** One read of an account serves the proof of its address and the check below. */
  const account: LinearClient['account'] = (id) => {
    const answer = read.get(id) ?? linear.account(id);
    read.set(id, answer);
    return answer;
  };
  const { recipients, unread } = await reminderDirectory({ ...deps, linear: { account } });
  if (unread.includes(telegramId)) throw new LinearError('the linked Linear account cannot be read', 'account_unread');
  const found = recipients.find(({ entry }) => entry.telegramId === telegramId) ?? null;
  if (found === null || found.linearId === null) return found;
  const now = await account(found.linearId);
  // Beside a link to an account that is suspended or gone the address stands for itself, and no newer list would change that.
  const listed = users.some(({ id }) => id === found.linearId);
  if (!listed && now?.active !== true) return found;
  if (now?.active !== true || now.email.toLowerCase() !== found.assigneeEmail) throw new LinearError('the linked Linear account is not the one of the list any more', 'account_moved');
  return found;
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
    return entry === null || isUnproven(person, people, !isOwnWord(person)) ? [] : [entry];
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

/** Only a username ties the Telegram id to the entry, or its address is not `proven`, and config/people.json does not confirm it. */
function isUnproven(person: RegisterPerson, people: People, proven: boolean): boolean {
  return person.telegramId !== null && (person.telegramIdByUsername || !proven) && people.byTelegramId(person.telegramId) === undefined;
}

/** The register entry as a person; config/people.json keeps the state key of those it lists. Null without a Telegram id or an email. */
function entryOf(person: RegisterPerson, people: People): Person | null {
  if (person.telegramId === null) return null;
  const listed = people.byTelegramId(person.telegramId);
  if (listed) return listed;
  return person.email === null ? null : { name: person.name, telegramId: person.telegramId, linearEmail: person.email };
}
