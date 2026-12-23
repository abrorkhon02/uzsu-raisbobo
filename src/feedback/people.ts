import type { RegisterPerson, Store } from '../store/types';
import { nameWords } from '../text';
import type { Subject } from './routes';

/** A person a case is about, as the sender sees them. One person can be two subjects, see `subjectsOf`. */
export interface Concerned {
  name: string;
  subjects: Subject[];
  /** The name goes with the case, for a person whose account does not say who is meant. */
  nameTravels: boolean;
}

export interface NamedPerson {
  telegramId: number;
  /** Null when neither the register nor Telegram gives one. */
  name: string | null;
}

/** The people a written name is compared with. */
export interface Leaders {
  global: readonly NamedPerson[];
  /** Those who read feedback about UzSU Global, of every country. */
  aboutGlobal: readonly NamedPerson[];
}

type Register = Pick<Store, 'findRegisterPeople' | 'matchRegisterPeople'>;

/** More people than the register holds. */
const EVERYBODY = 10_000;
const MATCHES_SHOWN = 6;
export const NAME_MIN = 3;

/**
 * A Telegram id that came from a username does not prove who the person is, so such a person also counts as whom of the
 * leaders the name may mean, or else as not resolved: the narrower audience reads.
 */
export function concerned({ name, telegramId, telegramIdByUsername, country }: RegisterPerson, leaders: Leaders): Concerned {
  const unresolved: Subject = { telegramId: null, country };
  const account: Subject = { telegramId, country };
  if (telegramId !== null && !telegramIdByUsername) return { name, subjects: [account], nameTravels: false };
  const meant = leadersMeant(name, leaders);
  // The card must not list the leaders the name only may mean.
  return { name, subjects: [...(telegramId === null ? [] : [account]), ...(meant ?? [unresolved])], nameTravels: telegramId === null || meant !== null };
}

/** A name nobody looked up in the register. */
export function asWritten(written: string, leaders: Leaders): Concerned {
  const name = written.replace(/\s+/g, ' ').trim();
  return { name, subjects: leadersMeant(name, leaders) ?? [{ telegramId: null, country: null }], nameTravels: true };
}

/**
 * Whom of the leaders a name without a proven account may mean; null when it is nobody of UzSU Global. Without this a case
 * about one of them would go to them. A leader whose own name is not known now may always be meant. The case then goes to
 * the readers of feedback about UzSU Global, so the same holds for each of them.
 */
function leadersMeant(name: string, { global, aboutGlobal }: Leaders): Subject[] | null {
  const fits = (person: NamedPerson): boolean => person.name === null || mayMean(name, person.name);
  if (!global.some(fits)) return null;
  return [...global, ...aboutGlobal].filter(fits).map(({ telegramId }) => ({ telegramId, country: null }));
}

/** One word is enough, since people write "Amina opa". */
function mayMean(written: string, name: string): boolean {
  const words = nameWords(written).filter((word) => [...word].length >= NAME_MIN);
  return nameWords(name).some((part) => words.some((word) => part.startsWith(word)));
}

/** The register entries a written name may mean; an exact name or username beats a part of one. */
export async function peopleNamed(register: Register, name: string): Promise<RegisterPerson[]> {
  const exact = await register.matchRegisterPeople(name, { email: false });
  if (exact.length > 0) return exact.slice(0, MATCHES_SHOWN);
  return register.findRegisterPeople({ text: name.replace(/^@/, ''), limit: MATCHES_SHOWN });
}

export async function registeredIds(register: Register): Promise<number[]> {
  return (await register.findRegisterPeople({ limit: EVERYBODY })).flatMap(({ telegramId }) => telegramId ?? []);
}

/** These people with their names, in their order; one the register does not hold is asked of Telegram. */
export async function named(register: Register, ids: readonly number[], telegramName: (id: number) => Promise<string | null>): Promise<NamedPerson[]> {
  if (ids.length === 0) return [];
  const known = new Map((await register.findRegisterPeople({ telegramIds: ids, limit: ids.length * 2 })).map((person) => [person.telegramId, person.name]));
  return Promise.all(ids.map(async (id) => ({ telegramId: id, name: known.get(id) ?? (await telegramName(id)) })));
}
