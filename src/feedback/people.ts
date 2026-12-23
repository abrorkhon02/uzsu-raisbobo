import type { RegisterPerson, Store } from '../store/types';
import { nameWords } from '../text';
import type { Subject } from './routes';

/** A person a case is about, as the sender sees them. One person can be two subjects, see `subjectsOf`. */
export interface Concerned {
  name: string;
  subjects: Subject[];
  /** The name goes with the case, for a person whose account does not say who is meant. */
  kept: boolean;
}

export interface NamedPerson {
  telegramId: number;
  /** Null when neither the register nor Telegram gives one. */
  name: string | null;
}

type Register = Pick<Store, 'findRegisterPeople' | 'matchRegisterPeople'>;

/** More people than the register holds. */
const EVERYBODY = 10_000;
const MATCHES_SHOWN = 6;
export const NAME_MIN = 3;

/** A Telegram id that came from a username does not prove who the person is, so such a person also counts as not resolved: the narrower audience reads. */
export function concerned({ name, telegramId, telegramIdByUsername, country }: RegisterPerson): Concerned {
  const known: Subject[] = telegramId === null ? [] : [{ telegramId, country }];
  return { name, subjects: telegramId === null || telegramIdByUsername ? [...known, { telegramId: null, country }] : known, kept: telegramId === null };
}

/**
 * A name nobody looked up in the register. It is compared with the names of UzSU Global alone, or a case about one of
 * them would go to them. One word that begins a word of such a name is enough, since people write "Amina opa": a wrong
 * match only moves the case to the readers of feedback about UzSU Global.
 */
export function asWritten(written: string, global: readonly NamedPerson[]): Concerned {
  const name = written.replace(/\s+/g, ' ').trim();
  const words = nameWords(name).filter((word) => [...word].length >= NAME_MIN);
  const meant = global.filter((person) => nameWords(person.name ?? '').some((part) => words.some((word) => part.startsWith(word))));
  return { name, subjects: meant.length > 0 ? meant.map(({ telegramId }) => ({ telegramId, country: null })) : [{ telegramId: null, country: null }], kept: true };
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
