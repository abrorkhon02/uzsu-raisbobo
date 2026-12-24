import { INVITEE_REGISTER_SCAN, holdsAll, matchByName, nameable, namesMatch } from '../calendar/invitees';
import { tellApart } from '../details/people';
import type { LinearClient, LinearTeam, LinearUser } from '../linear/types';
import type { People, Person } from '../people';
import type { RegisterPerson, Store } from '../store/types';
import { nameWords, truncate } from '../text';

/** Why nobody can be given a task under a name; `name` is the name to say, never an address. */
export type AssigneeMiss =
  | { reason: 'unknown' | 'no_account'; name: string }
  | { reason: 'several'; name: string; candidates: string[] };

export type AssigneeResult = { user: LinearUser; name: string } | { miss: AssigneeMiss };

/** The most candidates a refusal names. */
const MAX_CANDIDATES = 5;

/** Someone config/people.json or the people register holds. */
interface Known {
  id: string | null;
  /** The fullest name held for them; null when only an address or a self-chosen Telegram profile name is held. */
  name: string | null;
  /** How they are named to the asker. */
  shown: string;
  registerName: string;
  telegramUsername: string | null;
  country: RegisterPerson['country'];
  linearId: string | null;
  emails: string[];
}

/**
 * Finds the Linear user a leadership member names, by config/people.json, then the people register, then the names in
 * Linear. The details form is never read: what somebody typed there is a claim. A name several people could carry is
 * refused, never guessed. One instance serves one tool call and reads the register and the list of Linear users once.
 */
export class AssigneeFinder {
  private known: Promise<Known[] | null> | undefined;
  private users: Promise<LinearUser[]> | undefined;

  constructor(
    private readonly deps: {
      people: People;
      store: Pick<Store, 'findRegisterPeople' | 'findRegisterPersonByContact'>;
      linear: Pick<LinearClient, 'findUserByEmail' | 'findUserInWorkspace' | 'listUsers'>;
    },
  ) {}

  /** The person `written` names, with their active account in the workspace of `team`, or in any workspace without one. */
  async find(asked: string, team: LinearTeam | null): Promise<AssigneeResult> {
    const { people, store, linear } = this.deps;
    const written = truncate(asked.trim(), 64);
    const account = (email: string): Promise<LinearUser | null> => (team === null ? linear.findUserByEmail(email) : linear.findUserInWorkspace(email, team.id));
    const handle = handleOf(written);
    const listed = handle === null ? people.byPersonName(written) : personWithHandle(people, handle);
    if (listed !== undefined) {
      const user = await account(listed.linearEmail);
      return user === null ? miss('no_account', listed.name) : { user, name: listed.name };
    }
    // An address holds words that could pass for a name.
    if (handle === null && written.includes('@')) return miss('unknown', 'that address');
    const known = await this.everyone();
    if (known === null) return miss('unknown', written);

    let person: Known | null;
    if (handle === null) {
      const matches = matchByName(written, named(known), null);
      if (matches.length > 1) return several(written, tellApart(matches));
      person = matches[0] ?? null;
    } else {
      const entry = handle === '' ? null : await store.findRegisterPersonByContact({ telegramUsername: handle });
      person = known.find(({ id }) => entry !== null && id === entry.id) ?? null;
      if (person === null) return miss('unknown', written);
    }
    const found = (user: LinearUser): AssigneeResult => ({ user, name: people.byEmail(user.email)?.name ?? person?.shown ?? knownBy(user, known)?.shown ?? user.name });

    for (const email of person?.emails ?? []) {
      const user = await account(email);
      if (user === null) continue;
      if (handle === null && otherSurname(written, person!.name!, user.name)) {
        person = null;
        break;
      }
      return found(user);
    }

    const users = await (this.users ??= linear.listUsers());
    const linked = person?.linearId == null ? undefined : users.find(({ id }) => id === person.linearId);
    if (linked !== undefined) {
      const user = await account(linked.email);
      return user === null ? miss('no_account', person!.shown) : found(user);
    }
    // The fuller of the two names, so that "Amina" for Amina Karimova never takes the account of Amina Sabirova.
    const wanted = handle === null ? fullest([written, person?.name ?? null])! : person!.name;
    if (wanted === null) return miss('no_account', person!.shown);
    const matches = matchByName(wanted, namedUsers(users, known, person), null);
    if (matches.length === 0) return person === null ? miss('unknown', written) : miss('no_account', person.shown);
    const here = (await Promise.all(matches.map(async ({ name, email }) => ({ name, user: await account(email) })))).flatMap(({ name, user }) => (user === null ? [] : [{ name, user }]));
    if (here.length === 0) return miss('no_account', person?.shown ?? written);
    if (here.length > 1) return several(written, here.map(({ name }) => name));
    const { name, user } = here[0]!;
    if (!holdsAll(wanted, name)) {
      // A first name alone in Linear may be the account of anyone known by that name who has none yet.
      const others = named(known).filter((other) => other !== person && namesMatch(name, other.name) && !users.some(({ email }) => holdsEmail(other, email)));
      if (others.length > 0) return person === null ? miss('unknown', written) : several(written, tellApart([{ ...person, name: person.shown }, ...others]));
    }
    return found(user);
  }

  /** The register, and those of people.json it does not hold; null when the register is too large to match a name in. */
  private everyone(): Promise<Known[] | null> {
    this.known ??= this.deps.store.findRegisterPeople({ limit: INVITEE_REGISTER_SCAN }).then((entries) => {
      if (entries.length >= INVITEE_REGISTER_SCAN) return null;
      const listed = new Set<Person>();
      const known = entries.map((entry) => {
        const person = (entry.telegramId === null ? undefined : this.deps.people.byTelegramId(entry.telegramId)) ?? (entry.email === null ? undefined : this.deps.people.byEmail(entry.email));
        if (person !== undefined) listed.add(person);
        return ofEntry(entry, person);
      });
      return [...known, ...this.deps.people.all.filter((person) => !listed.has(person)).map(ofPerson)];
    });
    return this.known;
  }
}

const miss = (reason: 'unknown' | 'no_account', name: string): AssigneeResult => ({ miss: { reason, name } });

function several(name: string, candidates: readonly string[]): AssigneeResult {
  const more = candidates.length - MAX_CANDIDATES;
  return { miss: { reason: 'several', name, candidates: [...candidates.slice(0, MAX_CANDIDATES), ...(more > 0 ? [`${more} more`] : [])] } };
}

function ofEntry(entry: RegisterPerson, person: Person | undefined): Known {
  const own = nameable(entry) && !entry.name.includes('@') ? entry.name : null;
  return {
    id: entry.id,
    name: fullest([own, person?.name ?? null]),
    shown: person?.name ?? (!entry.name.includes('@') ? entry.name : entry.telegramUsername === null ? 'That person' : `@${entry.telegramUsername}`),
    registerName: entry.name,
    telegramUsername: entry.telegramUsername,
    country: entry.country,
    linearId: entry.linearId,
    emails: [...new Set([person?.linearEmail, entry.email].flatMap((email) => email?.toLowerCase() ?? []))],
  };
}

const ofPerson = ({ name, telegramUsername, linearEmail }: Person): Known => ({
  id: null,
  name,
  shown: name,
  registerName: name,
  telegramUsername: telegramUsername?.replace(/^@/, '') ?? null,
  country: null,
  linearId: null,
  emails: [linearEmail.toLowerCase()],
});

/** Those a written name may mean. */
const named = (known: readonly Known[]): (Known & { name: string })[] => known.filter((person): person is Known & { name: string } => person.name !== null);

/** The name with the most words, the first of equal ones. */
function fullest(names: readonly (string | null)[]): string | null {
  return names.reduce((best, name) => (name !== null && (best === null || nameWords(name).length > nameWords(best).length) ? name : best), null);
}

const holdsEmail = (person: Known, email: string): boolean => person.emails.includes(email.toLowerCase());
const knownBy = (user: LinearUser, known: readonly Known[]): Known | undefined => known.find((person) => holdsEmail(person, user.email));

/** The Linear users with the fullest name held for each, without those that are somebody else than `person`. */
function namedUsers(users: readonly LinearUser[], known: readonly Known[], person: Known | null): { name: string; email: string; country: null }[] {
  return users.flatMap((user) => {
    const owner = knownBy(user, known);
    if (person !== null && owner !== undefined && owner !== person) return [];
    // Linear gives the address when a user has no name.
    const name = fullest([owner?.name ?? null, user.name.includes('@') ? null : user.name]);
    return name === null ? [] : [{ name, email: user.email, country: null }];
  });
}

/** Whether the account found under a first name alone belongs to a namesake: its name shares a word with the written one, and each has a word the other lacks. An initial decides nothing. */
function otherSurname(written: string, matched: string, account: string): boolean {
  if (holdsAll(written, matched) || account.includes('@')) return false;
  const words = (name: string): string[] => nameWords(name).filter((word) => word.length > 1);
  const [asked, held] = [words(written), words(account)];
  return asked.some((word) => held.includes(word)) && asked.some((word) => !held.includes(word)) && held.some((word) => !asked.includes(word));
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
