import type { RegisterPerson, Store } from '../store/types';

export type Country = 'DE' | 'UK';

/**
 * The country a register person belongs to: the entry's own, else, for an entry that holds none (a head taken over from
 * Linear), the branch of their Structure roles when all of them name the same one. Null for Global, for roles that
 * disagree and without an entry. The one rule for whose pages come first and whose times show the UK.
 */
export async function registeredCountry(
  entry: Pick<RegisterPerson, 'id' | 'country'> | null | undefined,
  store: Pick<Store, 'listStructureRoles'>,
): Promise<Country | null> {
  if (!entry) return null;
  let named: string | null = entry.country;
  if (!named) {
    const branches = new Set((await store.listStructureRoles()).filter((role) => role.registerPersonId === entry.id).map((role) => role.branch));
    named = branches.size === 1 ? [...branches][0]! : null;
  }
  return named === 'DE' || named === 'UK' ? named : null;
}
