import type { AccessRegister } from '../accessRegister';
import type { People } from '../people';
import type { RegisterPerson, Store } from '../store/types';
import type { RegisterField } from './fields';

export interface OwnCountryDeps {
  store: Pick<Store, 'findRegisterPersonByContact'>;
  people?: Pick<People, 'byTelegramId'> | undefined;
  register?: Pick<AccessRegister, 'owner'> | undefined;
}

/** The address people.json lists for a person, and their register entries: the one with their Telegram id, however it got there, and the one with that address. */
export async function ownEntries({ store, people }: Pick<OwnCountryDeps, 'store' | 'people'>, telegramId: number): Promise<{ email: string | undefined; entries: RegisterPerson[] }> {
  const email = people?.byTelegramId(telegramId)?.linearEmail.toLowerCase();
  const found = await Promise.all([store.findRegisterPersonByContact({ telegramId }), email === undefined ? null : store.findRegisterPersonByContact({ email })]);
  return { email, entries: found.filter((entry) => entry !== null) };
}

/**
 * Whether a register card sets the country of the asker's own entry. That country decides in which Linear workspaces an
 * exec may act, so nobody but the owner of the access register gives it to themselves. An entry is also the own one when
 * the card itself writes the address people.json lists for them.
 */
export async function setsOwnCountry({ store, people, register }: OwnCountryDeps, askerId: number, card: { personId: string | null; changes: readonly { field: RegisterField; after: string | null }[] }): Promise<boolean> {
  if (register?.owner === askerId || !card.changes.some(({ field }) => field === 'country')) return false;
  const { email, entries } = await ownEntries({ store, people }, askerId);
  if (email !== undefined && card.changes.some(({ field, after }) => field === 'email' && after?.toLowerCase() === email)) return true;
  return entries.some((entry) => entry.id === card.personId);
}
