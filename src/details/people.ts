import { normalizeUsername } from '../register/fields';
import type { MemberDetails, RegisterCountry, RegisterPerson, Store } from '../store/types';
import { nameWords } from '../text';

/**
 * A person as Rais shows and invites them: what they typed into the details form first, then what the register holds.
 * Never read it to decide access, a role, a team or a Linear link: a typed value is a claim, and those follow the
 * register alone.
 */
export interface KnownPerson extends Pick<RegisterPerson, 'name' | 'email' | 'role' | 'country' | 'team' | 'telegramUsername' | 'telegramId'> {
  /** The name of the register entry tied to this person, by a username alone included; null without one. */
  registerName: string | null;
  /** The register's role for this person; null without an entry that is surely theirs. */
  registerRole: string | null;
  /** The register's address, which an earlier invitation may have gone to; null when it may be another person's. */
  registerEmail: string | null;
  /** The register entry that is surely this person's; null when there is none, or when only a username ties it to the account. */
  entry: RegisterPerson | null;
  /** The form this person submitted. */
  form: MemberDetails | null;
  /** The Telegram account this person speaks for: one person at most per account. */
  account: number | null;
}

/** What tells a person from a namesake. */
type NamedPerson = Pick<KnownPerson, 'name' | 'registerName' | 'telegramUsername'>;

/** Submitted forms by Telegram id. */
export type Forms = ReadonlyMap<number, MemberDetails>;

export async function formsOf(store: Pick<Store, 'listMemberDetails'>, telegramIds?: readonly number[]): Promise<Forms> {
  const forms = await store.listMemberDetails(telegramIds === undefined ? {} : { telegramIds });
  return new Map(forms.map((form) => [form.telegramId, form]));
}

/**
 * Everyone the given entries and forms tell of, each once: an entry with the form of its account, an entry alone, and a
 * form alone. An entry tied to its account by username alone may be someone else's, so once that account submitted a
 * form the two are two people: the entry as the register holds it, and the account as it typed itself, with nothing of
 * the entry but its name.
 */
export function knownPeople(entries: readonly RegisterPerson[], forms: Forms): KnownPerson[] {
  const withEntry = new Set<number>();
  const people = entries.flatMap((entry) => {
    const form = entry.telegramId === null ? undefined : forms.get(entry.telegramId);
    if (form === undefined) return [ofEntry(entry, null, entry.telegramId)];
    withEntry.add(form.telegramId);
    if (!entry.telegramIdByUsername) return [ofEntry(entry, form, form.telegramId)];
    return [ofEntry(entry, null, null), { ...ofForm(form), telegramUsername: entry.telegramUsername, registerName: entry.name }];
  });
  return [...people, ...[...forms.values()].filter((form) => !withEntry.has(form.telegramId)).map(ofForm)];
}

function ofEntry(entry: RegisterPerson, form: MemberDetails | null, account: number | null): KnownPerson {
  return {
    name: form?.fullName ?? entry.name,
    email: form?.email ?? entry.email,
    role: form?.position ?? entry.role,
    country: entry.country,
    team: entry.team,
    telegramUsername: entry.telegramUsername,
    telegramId: entry.telegramId,
    registerName: entry.name,
    registerRole: entry.role,
    registerEmail: entry.email,
    entry,
    form,
    account,
  };
}

function ofForm(form: MemberDetails): KnownPerson {
  return {
    name: form.fullName,
    email: form.email,
    role: form.position,
    country: null,
    team: null,
    telegramUsername: null,
    telegramId: form.telegramId,
    registerName: null,
    registerRole: null,
    registerEmail: null,
    entry: null,
    form,
    account: form.telegramId,
  };
}

/** The people an address belongs to, typed or in the register. */
export function holdersOf(email: string, people: readonly KnownPerson[]): KnownPerson[] {
  const wanted = email.toLowerCase();
  return people.filter((person) => [person.email, person.registerEmail].some((held) => held?.toLowerCase() === wanted));
}

/** The names to show for several people, in order: equal ones carry the register's name or the @username, never an email. */
export function tellApart(people: readonly NamedPerson[]): string[] {
  const plain = people.map((person) => nameWords(person.name).join(' '));
  return people.map((person, index) => (plain.filter((name) => name === plain[index]).length > 1 ? markedName(person) : person.name));
}

/** The name with what tells the person from a namesake: no register entry, the register's name or the @username. */
function markedName(person: NamedPerson): string {
  const mark = markOf(person);
  return mark === null ? person.name : `${person.name} (${mark})`;
}

/**
 * The accounts that are in a team group now, by the stored memberships: a form without a sure register entry is found
 * by name only for them.
 */
export async function teamMembersOf(store: Pick<Store, 'listGroupMemberships'>, teamChats: readonly number[]): Promise<ReadonlySet<number>> {
  const rows = await store.listGroupMemberships();
  return new Set(rows.filter((row) => row.status === 'member' && teamChats.includes(row.chatId)).map((row) => row.telegramId));
}

/** What people are looked up by; without any of it everyone is meant. */
export interface PeopleFilter {
  /** Part of a typed or register name, or of a Telegram username. */
  query?: string | undefined;
  team?: string | undefined;
  role?: string | undefined;
  country?: RegisterCountry | undefined;
  limit: number;
}

/**
 * The people find_people and the "@" list may name: register entries, shown as they typed themselves into the details
 * form first, and members of a team group known by their form alone. A search matches the typed or the register name and
 * position, and lists the register's own matches first, so typed ones never push them over the limit. Those known by
 * their form alone come last, and not at all under a team or country filter: a form has neither.
 */
export async function findablePeople(
  store: Pick<Store, 'findRegisterPeople' | 'listMemberDetails' | 'listGroupMemberships'>,
  teamChats: readonly number[],
  { query, team, role, country, limit }: PeopleFilter,
): Promise<KnownPerson[]> {
  const within = { ...(team === undefined ? {} : { team }), ...(country === undefined ? {} : { country }) };
  const placeless = team === undefined && country === undefined;
  const everyone = placeless && query === undefined && role === undefined;
  const found = await store.findRegisterPeople({ ...within, ...(query === undefined ? {} : { text: query }), ...(role === undefined ? {} : { role }), limit });
  const forms = await formsOf(store);
  const holds = (value: string | null | undefined, part: string): boolean => value?.toLowerCase().includes(part.toLowerCase()) === true;
  const named = (form: MemberDetails): boolean => query !== undefined && holds(form.fullName, query);
  const placed = (form: MemberDetails): boolean => role !== undefined && holds(form.position, role);
  const typedIds = [...forms.values()].filter((form) => everyone || named(form) || placed(form)).map((form) => form.telegramId);
  const listed = new Set(found.map((person) => person.id));
  const typed = typedIds.length === 0 ? [] : await store.findRegisterPeople({ ...within, telegramIds: typedIds, limit: typedIds.length });
  const known = knownPeople([...found, ...typed.filter((person) => !listed.has(person.id))], forms);
  const people = known.filter((person) => {
    if (person.entry === null) return false;
    if (listed.has(person.entry.id)) return true;
    if (person.form === null) return false;
    const nameFits = query === undefined || named(person.form) || holds(person.registerName, query) || holds(person.telegramUsername, normalizeUsername(query));
    return nameFits && (role === undefined || placed(person.form) || holds(person.registerRole, role));
  });
  const byForm =
    typedIds.length === 0 || !placeless
      ? []
      : known.filter((person) => person.entry === null && person.form !== null && (query === undefined || named(person.form)) && (role === undefined || placed(person.form)));
  const teamMembers = byForm.length === 0 ? new Set<number>() : await teamMembersOf(store, teamChats);
  return [...people, ...byForm.filter(({ account }) => account !== null && teamMembers.has(account))].slice(0, limit);
}

function markOf(person: NamedPerson): string | null {
  if (person.registerName === null) return 'not in the register';
  if (person.registerName !== person.name) return `registered as ${person.registerName}`;
  return person.telegramUsername === null ? null : `@${person.telegramUsername}`;
}
