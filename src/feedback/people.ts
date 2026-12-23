import type { RegisterPerson, Store } from '../store/types';
import { feedbackCopy } from './copy';
import type { Subject } from './routes';

/** A person a case is about, as the sender sees them. One person can be two subjects, see `subjectsOf`. */
export interface Concerned {
  name: string;
  subjects: Subject[];
}

type Register = Pick<Store, 'findRegisterPeople' | 'matchRegisterPeople'>;

/** More people than the register holds. */
const EVERYBODY = 10_000;
const MATCHES_SHOWN = 6;
export const NAME_MIN = 3;

/** A Telegram id that came from a username does not prove who the person is, so such a person also counts as not resolved: the narrower audience reads. */
export function concerned({ name, telegramId, telegramIdByUsername, country }: RegisterPerson): Concerned {
  const known: Subject[] = telegramId === null ? [] : [{ telegramId, country }];
  return { name, subjects: telegramId === null || telegramIdByUsername ? [...known, { telegramId: null, country }] : known };
}

export const asWritten = (name: string): Concerned => ({ name, subjects: [{ telegramId: null, country: null }] });

/** The register entries a written name may mean; an exact name or username beats a part of one. */
export async function peopleNamed(register: Register, name: string): Promise<RegisterPerson[]> {
  const exact = await register.matchRegisterPeople(name, { email: false });
  if (exact.length > 0) return exact.slice(0, MATCHES_SHOWN);
  return register.findRegisterPeople({ text: name.replace(/^@/, ''), limit: MATCHES_SHOWN });
}

export async function registeredIds(register: Register): Promise<number[]> {
  return (await register.findRegisterPeople({ limit: EVERYBODY })).flatMap(({ telegramId }) => telegramId ?? []);
}

/** The names of these people, in their order; one the register does not hold is asked of Telegram. */
export async function namesOf(register: Register, ids: readonly number[], telegramName: (id: number) => Promise<string | null>): Promise<string[]> {
  if (ids.length === 0) return [];
  const known = new Map((await register.findRegisterPeople({ telegramIds: ids, limit: ids.length * 2 })).map((person) => [person.telegramId, person.name]));
  return Promise.all(ids.map(async (id) => known.get(id) ?? (await telegramName(id)) ?? feedbackCopy.unnamedReader));
}
