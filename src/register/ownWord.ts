import type { LinearClient } from '../linear/types';
import { EMAIL_WRITER_UNKNOWN, type RegisterPerson } from '../store/types';

type Addressed = Pick<RegisterPerson, 'telegramId' | 'email' | 'emailBy' | 'linearId'>;

const wroteIt = ({ telegramId, email, emailBy }: Addressed): boolean => telegramId !== null && email !== null && emailBy === telegramId;

/**
 * Whether the address of this register entry is proven to be the person's, the one answer for everybody who asks. An
 * address that somebody else wrote is, and one of an unknown writer counts as before. One the person wrote stands for a
 * Linear account by their link alone, as long as Linear holds the linked account under that very address, suspended or
 * not. That opens no team: for one the account has to be active (`TeamAccess`). Rejects when Linear does not answer.
 */
export async function isAddressProven(person: Addressed, linear: Pick<LinearClient, 'account'>): Promise<boolean> {
  if (!wroteIt(person)) return true;
  if (person.linearId === null) return false;
  const account = await linear.account(person.linearId);
  return account !== null && account.email.toLowerCase() === person.email!.toLowerCase();
}

/** What can be told of it without Linear: the person wrote the address, and there is no link that could prove it. */
export const isOwnWord = (person: Addressed): boolean => wroteIt(person) && person.linearId === null;

/**
 * Whether the address an entry holds means something new when `writer` writes it once more: it had no known writer, or
 * only the person wrote it and somebody else confirms it now, beside a link too, since that one may go.
 */
export function confirmsAddress(person: Addressed, writer: number): boolean {
  return person.emailBy === EMAIL_WRITER_UNKNOWN || (wroteIt(person) && writer !== person.telegramId);
}
