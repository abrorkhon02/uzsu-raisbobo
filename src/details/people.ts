import type { MemberDetails, RegisterPerson, Store } from '../store/types';

/**
 * How a person is shown and invited: what they typed into the details form first, then what the register holds. Never
 * read it to decide access, a role, a team or a Linear link: a typed value is a claim, and those follow the register alone.
 */
export interface ShownPerson extends Pick<RegisterPerson, 'name' | 'email' | 'role' | 'country' | 'team' | 'telegramUsername' | 'telegramId'> {
  /** The register's name for this person; null without a register entry. */
  registerName: string | null;
  /** The register's address, which an earlier invitation may have gone to; null when it may be another person's. */
  registerEmail: string | null;
}

/** Submitted forms by Telegram id. */
export type Forms = ReadonlyMap<number, MemberDetails>;

export async function formsOf(store: Pick<Store, 'listMemberDetails'>, telegramIds?: readonly number[]): Promise<Forms> {
  const forms = await store.listMemberDetails(telegramIds === undefined ? {} : { telegramIds });
  return new Map(forms.map((form) => [form.telegramId, form]));
}

/** The form of the person a register entry names; none while only a username ties the entry to the account that typed it. */
export function formOfEntry(entry: RegisterPerson, forms: Forms): MemberDetails | undefined {
  return entry.telegramId === null || entry.telegramIdByUsername ? undefined : forms.get(entry.telegramId);
}

/** A person by register entry and form. The caller decides that both are the same person. */
export function shownPerson(entry: RegisterPerson, form: MemberDetails | null | undefined): ShownPerson {
  return {
    name: form?.fullName ?? entry.name,
    email: form?.email ?? entry.email,
    role: form?.position ?? entry.role,
    country: entry.country,
    team: entry.team,
    telegramUsername: entry.telegramUsername,
    telegramId: entry.telegramId,
    registerName: entry.name,
    registerEmail: form && entry.telegramIdByUsername ? null : entry.email,
  };
}

/** The person behind a Telegram account, from the form they submitted and the entry of their id; null when there is neither. */
export function shownAccount(entry: RegisterPerson | null | undefined, form: MemberDetails | null | undefined): ShownPerson | null {
  if (entry) return shownPerson(entry, form);
  if (!form) return null;
  return { name: form.fullName, email: form.email, role: form.position, country: null, team: null, telegramUsername: null, telegramId: form.telegramId, registerName: null, registerEmail: null };
}
