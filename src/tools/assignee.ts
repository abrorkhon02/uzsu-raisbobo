import { INVITEE_REGISTER_SCAN, nameable } from '../calendar/invitees';
import { tellApart } from '../details/people';
import { shownName } from '../linear/comments';
import type { LinearClient, LinearTeam, LinearUser } from '../linear/types';
import type { People, Person } from '../people';
import { isAddressProven } from '../register/ownWord';
import type { RegisterPerson, Store } from '../store/types';
import { nameWords, truncate } from '../text';

/** Why nobody can be given a task under a name; `name` is the name to say, never an address. */
export type AssigneeMiss =
  | { reason: 'unknown' | 'no_account'; name: string }
  | { reason: 'several'; name: string; candidates: string[] };

export type AssigneeResult = { user: LinearUser; name: string } | { miss: AssigneeMiss };

/** The most candidates a refusal names. */
const MAX_CANDIDATES = 5;

/** Someone who may be given a task, as config/people.json, the people register and Linear hold them together. */
interface Known {
  /** The register entry; null for somebody it does not hold. */
  id: string | null;
  /** Every name held for them. A self-chosen Telegram profile name is none: it is a claim. */
  names: string[];
  /** How they are named to the asker. */
  shown: string;
  registerName: string | null;
  telegramUsername: string | null;
  telegramId: number | null;
  linearId: string | null;
  emails: string[];
  /** On config/people.json, so a first name alone means them before somebody who could not be given the task. */
  listed: boolean;
  /** Whether the address is proven to be theirs, asked only of whom the card is to name. */
  proven: () => Promise<boolean>;
}

type Account = (email: string) => Promise<LinearUser | null>;

/**
 * Finds the Linear user a leadership member names, by config/people.json, then the people register, then the names in
 * Linear. The details form is never read: what somebody typed there is a claim. A name several people could carry is
 * refused, never guessed. One instance serves one tool call and reads the
 * register and the list of Linear users once.
 */
export class AssigneeFinder {
  private known: Promise<Known[]> | undefined;
  private joined: Promise<Known[]> | undefined;

  constructor(
    private readonly deps: {
      people: People;
      store: Pick<Store, 'findRegisterPeople' | 'findRegisterPersonByContact'>;
      linear: Pick<LinearClient, 'findUserByEmail' | 'findUserInWorkspace' | 'listUsers' | 'account'>;
    },
  ) {}

  /**
   * The people of people.json and the register whom `asked` may mean, matched as `find` matches them but without looking
   * for a Linear account: one, several to ask back about, or none. Telegram is how each is reached.
   */
  async meant(asked: string): Promise<{ person: { name: string; telegramId: number | null } } | { several: string[] } | { unknown: true }> {
    const written = truncate(asked.trim(), 64);
    const handle = handleOf(written);
    let fitting: Known[];
    if (handle !== null) {
      const listed = personWithHandle(this.deps.people, handle);
      if (listed !== undefined) return { person: { name: listed.name, telegramId: listed.telegramId } };
      const entry = handle === '' ? null : await this.deps.store.findRegisterPersonByContact({ telegramUsername: handle });
      fitting = entry === null ? [] : (await this.everyone()).filter(({ id }) => id === entry.id);
    } else {
      // An address holds words that could pass for a name.
      if (written.includes('@')) return { unknown: true };
      const everyone = await this.everyone();
      const carrying = everyone.filter((person) => carries(person, written));
      const exact = carrying.filter((person) => isCalled(person, written));
      fitting = exact.length === 1 ? exact : carrying.length > 0 ? carrying : everyone.filter((person) => mayBe(person, written));
    }
    // One person may be held twice.
    const distinct = fitting.filter((person, index) => !fitting.slice(0, index).some((other) => (person.telegramId !== null && other.telegramId === person.telegramId) || samePerson(other, person)));
    const [first] = distinct;
    if (first === undefined) return { unknown: true };
    if (distinct.length === 1) return { person: { name: first.shown, telegramId: first.telegramId ?? fitting.find((other) => other.telegramId !== null)?.telegramId ?? null } };
    const told = several(written, distinct);
    return { several: 'miss' in told && told.miss.reason === 'several' ? told.miss.candidates : [] };
  }

  /** The person `asked` names, with their active account in the workspace of `team`, or in any workspace without one. */
  async find(asked: string, team: LinearTeam | null): Promise<AssigneeResult> {
    const { linear } = this.deps;
    const written = truncate(asked.trim(), 64);
    const account: Account = (email) => (team === null ? linear.findUserByEmail(email) : linear.findUserInWorkspace(email, team.id));
    const handle = handleOf(written);
    if (handle !== null) return this.byHandle(written, handle, account);
    // An address holds words that could pass for a name.
    if (written.includes('@')) return miss('unknown', 'that address');
    return this.byName(written, account);
  }

  private async byHandle(written: string, handle: string, account: Account): Promise<AssigneeResult> {
    const listed = personWithHandle(this.deps.people, handle);
    if (listed !== undefined) {
      const user = await account(listed.linearEmail);
      return user === null ? miss('no_account', listed.name) : { user, name: listed.name };
    }
    const entry = handle === '' ? null : await this.deps.store.findRegisterPersonByContact({ telegramUsername: handle });
    if (entry === null) return miss('unknown', written);
    const isThem = ({ id }: Known): boolean => id === entry.id;
    const person = (await this.everyone()).find(isThem);
    if (person === undefined) return miss('unknown', written);
    const known = await accountOf(person, account);
    if (known !== null) return { user: known, name: await givenName(person, known) };
    const everyone = await this.withLinear();
    const joined = await accountOf(everyone.find(isThem)!, account);
    if (joined !== null) return { user: joined, name: await givenName(person, joined) };
    // Linear may hold them under an address nobody told Rais. Only their full name proves that, when nobody else Rais knows carries it.
    const full = person.names.filter((name) => fullWords(name).length > 1);
    const named = everyone.filter((other) => !isThem(other) && full.some((name) => isCalled(other, name)));
    if (named.some(({ id, listed }) => id !== null || listed)) return miss('no_account', person.shown);
    return (await settle(written, named, account)) ?? miss('no_account', person.shown);
  }

  /** Looks among people.json and the register first; the names in Linear are read only when that finds no account. */
  private async byName(written: string, account: Account): Promise<AssigneeResult> {
    const known = (await this.everyone()).filter((person) => carries(person, written));
    const settled = await settle(written, known, account);
    if (settled !== null) return settled;
    const everyone = await this.withLinear();
    const fitting = everyone.filter((person) => carries(person, written));
    const found = await settle(written, fitting, account);
    if (found !== null) return found;
    if (fitting.length > 0) return miss('no_account', fitting.length === 1 ? fitting[0]!.shown : written);
    // Many are known by a first name alone: the only one of that name is meant, unless nothing but a Linear account carries it.
    const partly = everyone.filter((person) => mayBe(person, written));
    if (partly.length === 0) return miss('unknown', written);
    if (partly.every(({ id, listed }) => id === null && !listed)) return several(written, partly);
    return (await settle(written, partly, account)) ?? miss('no_account', partly.length === 1 ? partly[0]!.shown : written);
  }

  /** The register, and those of people.json it does not hold; people.json alone when the register is too large to match a name in. */
  private everyone(): Promise<Known[]> {
    this.known ??= this.deps.store.findRegisterPeople({ limit: INVITEE_REGISTER_SCAN }).then(async (entries) => {
      const { people, linear } = this.deps;
      if (entries.length >= INVITEE_REGISTER_SCAN) return people.all.map(ofPerson);
      const listed = new Set<Person>();
      const known: Known[] = [];
      for (const entry of entries) {
        const proven = (): Promise<boolean> => isAddressProven(entry, linear);
        const byAddress = entry.email === null ? undefined : people.byEmail(entry.email);
        const person = (entry.telegramId === null ? undefined : people.byTelegramId(entry.telegramId)) ?? (byAddress !== undefined && (await proven()) ? byAddress : undefined);
        if (person !== undefined) listed.add(person);
        known.push(ofEntry(entry, person, person === undefined ? proven : yes));
      }
      return [...known, ...people.all.filter((person) => !listed.has(person)).map(ofPerson)];
    });
    return this.known;
  }

  /** Everyone with the name and the address of their Linear user, and the Linear users nobody else holds. */
  private withLinear(): Promise<Known[]> {
    this.joined ??= Promise.all([this.everyone(), this.deps.linear.listUsers()]).then(([known, users]) => {
      const owned = new Set<LinearUser>();
      const joined = known.map((person) => {
        const own = users.filter(({ id, email }) => id === person.linearId || person.emails.includes(email.toLowerCase()));
        for (const user of own) owned.add(user);
        return { ...person, names: [...person.names, ...own.flatMap(namesOf)], emails: [...new Set([...person.emails, ...own.map(({ email }) => email.toLowerCase())])] };
      });
      return [...joined, ...users.filter((user) => !owned.has(user)).map(ofUser)];
    });
    return this.joined;
  }
}

const miss = (reason: 'unknown' | 'no_account', name: string): AssigneeResult => ({ miss: { reason, name } });

/** Each candidate under the fullest name held for them, namesakes told apart by their username. */
function several(name: string, candidates: readonly Known[]): AssigneeResult {
  // The username is what the asker can answer with when one name is part of another.
  const told = tellApart(candidates.map((person) => ({ ...person, name: fullest(person) })));
  const names = candidates.map((person, index) => (person.telegramUsername === null ? told[index]! : `${fullest(person)} (@${person.telegramUsername})`));
  const more = names.length - MAX_CANDIDATES;
  return { miss: { reason: 'several', name, candidates: [...names.slice(0, MAX_CANDIDATES), ...(more > 0 ? [`${more} more`] : [])] } };
}

/** The one of these who can be given the task, or the question which of them is meant; null when none has an account. */
async function settle(written: string, fitting: readonly Known[], account: Account): Promise<AssigneeResult | null> {
  const found = await withAccounts(fitting, account);
  const [first] = found;
  if (first === undefined) return null;
  if (found.length > 1) return several(written, found.map(({ person }) => person));
  const others = first.person.listed ? [] : fitting.filter((person) => person !== first.person && !samePerson(person, first.person));
  // Somebody Rais knows by exactly this name is meant, or asking for them could never succeed.
  const exact = first.person.id !== null && isCalled(first.person, written) && !others.some((person) => isCalled(person, written));
  return others.length > 0 && !exact ? several(written, [first.person, ...others]) : { user: first.user, name: await givenName(first.person, first.user) };
}

const yes = (): Promise<boolean> => Promise.resolve(true);

/** Whom the card names: the person, or the account that gets the task while neither the link nor a proven address says that it is theirs. */
const givenName = async ({ linearId, proven, shown }: Known, account: LinearUser): Promise<string> =>
  account.id === linearId || (await proven()) ? shown : (shownName(account.name) ?? shown);

/** Those with an active account, each account once: one person may be held twice. */
async function withAccounts(people: readonly Known[], account: Account): Promise<{ person: Known; user: LinearUser }[]> {
  const found = await Promise.all(people.map(async (person) => ({ person, user: await accountOf(person, account) })));
  const byAccount = new Map<string, { person: Known; user: LinearUser }>();
  for (const { person, user } of found) if (user !== null && !byAccount.has(user.id)) byAccount.set(user.id, { person, user });
  return [...byAccount.values()];
}

async function accountOf({ emails }: Known, account: Account): Promise<LinearUser | null> {
  for (const email of emails) {
    const user = await account(email);
    if (user !== null) return user;
  }
  return null;
}

function ofEntry(entry: RegisterPerson, person: Person | undefined, proven: Known['proven']): Known {
  return {
    id: entry.id,
    names: [...(person === undefined ? [] : [person.name]), ...(nameable(entry) ? [entry.name] : [])],
    shown: person?.name ?? entry.name,
    registerName: entry.name,
    telegramUsername: entry.telegramUsername ?? person?.telegramUsername?.replace(/^@/, '') ?? null,
    telegramId: entry.telegramId ?? person?.telegramId ?? null,
    linearId: entry.linearId,
    emails: [...new Set([person?.linearEmail, entry.email].flatMap((email) => email?.toLowerCase() ?? []))],
    listed: person !== undefined,
    proven,
  };
}

const ofPerson = ({ name, telegramId, telegramUsername, linearEmail }: Person): Known => ({
  id: null,
  names: [name],
  shown: name,
  registerName: name,
  telegramUsername: telegramUsername?.replace(/^@/, '') ?? null,
  telegramId,
  linearId: null,
  emails: [linearEmail.toLowerCase()],
  listed: true,
  proven: yes,
});

/** Linear gives the address when a user has no name. */
const namesOf = ({ name }: LinearUser): string[] => (name.includes('@') ? [] : [name]);

const ofUser = (user: LinearUser): Known => ({
  id: null,
  names: namesOf(user),
  shown: user.name,
  registerName: null,
  telegramUsername: null,
  telegramId: null,
  linearId: user.id,
  emails: [user.email.toLowerCase()],
  listed: false,
  proven: yes,
});

/** The name with the most words, the first of equal ones. */
const fullest = ({ names, shown }: Known): string => names.reduce((best, name) => (nameWords(name).length > nameWords(best).length ? name : best), names[0] ?? shown);

/** Whether the outer name has every word of the inner one; an initial stands for the start of a word. */
function within(inner: string, outer: string): boolean {
  const [words, held] = [nameWords(inner), nameWords(outer)];
  return words.some((word) => word.length > 1) && words.every((word) => held.includes(word) || (word.length === 1 && held.some((other) => other.startsWith(word))));
}

/** Whether one name held for them has every word of the written one. */
const carries = ({ names }: Known, written: string): boolean => names.some((name) => within(written, name));

/** Whether the written name only adds to every name held for them: another surname makes another person. */
const mayBe = ({ names }: Known, written: string): boolean => names.length > 0 && names.every((name) => within(name, written));

/** The words of a name without initials. */
const fullWords = (name: string): string[] => nameWords(name).filter((word) => word.length > 1);

/** Whether a name held for them is the written one and nothing more. */
const isCalled = ({ names }: Known, written: string): boolean => names.some((name) => within(name, written) && within(written, name));

/** Whether a full name of one is also held for the other: the same person, held twice. Two Telegram accounts are two people. */
function samePerson(one: Known, other: Known): boolean {
  if (one.telegramId !== null && other.telegramId !== null && one.telegramId !== other.telegramId) return false;
  const shares = (from: Known, to: Known): boolean => from.names.some((name) => fullWords(name).length > 1 && to.names.some((held) => within(name, held)));
  return shares(one, other) || shares(other, one);
}

/** "A", "A or B", "A, B or C". */
export function joinedNames(names: readonly string[], last: 'and' | 'or'): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} ${last} ${names.at(-1)}`;
}

/** One clause per reason, each person named once, without a full stop. */
export function missClauses(misses: readonly AssigneeMiss[], workspace: boolean): string[] {
  const of = (reason: AssigneeMiss['reason']): AssigneeMiss[] => [...new Map(misses.filter((entry) => entry.reason === reason).map((entry) => [entry.name.toLowerCase(), entry])).values()];
  const names = (reason: AssigneeMiss['reason']): string[] => of(reason).map(({ name }) => name);
  const unknown = names('unknown');
  const several = of('several').flatMap((entry) => (entry.reason === 'several' ? [`${entry.name} could be ${joinedNames(entry.candidates, 'or')}`] : []));
  const without = names('no_account');
  return [
    ...(unknown.length === 0 ? [] : [`I could not find ${joinedNames(unknown, 'or')} among the people I know`]),
    ...(several.length === 0 ? [] : [several.join(', and ')]),
    ...(without.length === 0 ? [] : [`${joinedNames(without, 'and')} ${without.length === 1 ? 'has' : 'have'} no active ${workspace ? 'account in that Linear workspace' : 'Linear account'}`]),
  ];
}

/** The lower-case username of a written `@handle`, else null. */
export function handleOf(written: string): string | null {
  const trimmed = written.trim();
  return trimmed.startsWith('@') ? trimmed.slice(1).toLowerCase() : null;
}

/** The people.json entry whose Telegram username is this handle. */
export function personWithHandle(people: People, handle: string): Person | undefined {
  return people.all.find((p) => p.telegramUsername?.replace(/^@/, '').toLowerCase() === handle);
}
