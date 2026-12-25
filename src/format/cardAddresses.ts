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
