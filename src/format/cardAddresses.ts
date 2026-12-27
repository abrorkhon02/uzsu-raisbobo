import { redactEmails } from '../notion/write';

// The e-mail addresses on the cards of invites and meetings: the chat memory holds the card's text without them, the Mini
// App shows its asker the text with them.

/** Emails in a card's text, plain or as the link rule made them inert (`a[@]b[.]c`). */
const EMAIL_IN_TEXT = /[^\s<>(),;:"\\@]+(?:@|\[@\])[^\s<>(),;:"\\@]+/g;

/** The text as the chat memory holds it. */
export const redactAddresses = (text: string): string => text.replace(EMAIL_IN_TEXT, '[email]');

/** A redacted text in words for a person to read: no placeholder is left. */
export const withoutPlaceholders = (text: string): string =>
  text
    .replaceAll(' ([email])', '')
    .replace(/Invitees: \[email\](?:, \[email\])*(?=\n|$)/g, (list) => {
      const count = list.split('[email]').length - 1;
      return `${count} ${count === 1 ? 'invitee' : 'invitees'}`;
    })
    .replaceAll('[email]', 'someone');

/** A quote without the addresses that `held`, the text the chat memory keeps, does not hold itself. */
export function withoutUnheld(quote: string, held: string): string {
  const kept = quote.replace(EMAIL_IN_TEXT, (address) => (held.includes(address) ? address : '[email]'));
  return kept === quote ? quote : withoutPlaceholders(kept);
}

/** Leads the titles of a list that ended as one line, in the memory's text of its card only. */
const HELD_TITLES = '\nIt held: ';

/** The memory's text of a card whose line, `shown`, does not say what it held. The line may name new tasks, so it is kept without addresses. */
export const withHeldTitles = (shown: string, titles: string): string => `${redactEmails(shown)}${HELD_TITLES}${titles.replace(/\s+/g, ' ')}`;

/** Lead what the memory's text of a done Notion card says after the card's line: what it wrote or took away. */
export const HELD_WRITTEN = { added: 'The text added: ', removed: 'The text removed: ', changed: 'The line now reads: ' } as const;

/** Whether the memory's text of a card still says what `shown` does: each is compared as the memory wrote it, with what is held after it or without. */
export function keptFrom(text: string, shown: string): boolean {
  if (Object.values(HELD_WRITTEN).some((lead) => text.startsWith(`${shown}\n${lead}`))) return true;
  const at = text.lastIndexOf('\n');
  return at >= 0 && text.startsWith(HELD_TITLES, at) ? text.slice(0, at) === redactEmails(shown) : text === redactAddresses(shown);
}
