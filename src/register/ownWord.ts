import { EMAIL_WRITER_UNKNOWN, type RegisterPerson } from '../store/types';

/**
 * Whether nothing but the person's own word says that the address of their register entry is theirs. Such an address
 * stands for no Linear account. A Linear link proves one, and so does the link of a confirmed position, which writes the
 * person as the writer of the address and the Linear id with it. An address of an unknown writer counts as before.
 */
export function isOwnWord(person: Pick<RegisterPerson, 'telegramId' | 'email' | 'emailBy' | 'linearId'>): boolean {
  return person.telegramId !== null && person.email !== null && person.emailBy === person.telegramId && person.linearId === null;
}

/**
 * Whether the address an entry holds means something new when `writer` writes it once more: it had no known writer, or
 * only the person's own word stood for it and somebody else confirms it now.
 */
export function confirmsAddress(person: Pick<RegisterPerson, 'telegramId' | 'email' | 'emailBy' | 'linearId'>, writer: number): boolean {
  return person.emailBy === EMAIL_WRITER_UNKNOWN || (isOwnWord(person) && writer !== person.telegramId);
}
