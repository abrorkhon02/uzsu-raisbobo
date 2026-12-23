import type { Message, UserFromGetMe } from 'grammy/types';
import { COUNTRY_LABELS, KIND_LABELS } from './copy';
import { holdsKey } from './keys';

// Which messages belong to feedback. Decided here and nowhere else: what belongs to it never reaches the recorder, the
// model, a note, the search or a log.

/** What Rais asked this person for, and which of their messages it took as the answer. */
export interface Expected {
  /** Rais waits for the text of a case. */
  text: boolean;
  /** Rais waits for the name of a person the open card is about. */
  name: boolean;
  /** The ids of messages taken before that nothing in them marks as feedback. */
  taken: readonly number[];
}

export type Belonging =
  /** `text` is what stands after the command; null when it came as the caption of a file. */
  | { as: 'command'; text: string | null }
  /** The answer to a question of Rais; null when it is not a text. */
  | { as: 'text' | 'name'; text: string | null }
  /** Answers or passes on a message of feedback, or holds the key of a case, which must not be kept beside its sender. */
  | { as: 'reply' }
  /** Not feedback. Another command also ends the wait for a text or a name. */
  | { as: 'none'; otherCommand: boolean };

const COMMAND = /^\/feedback(?:@(\w+))?(?!\w)/i;
/** What may stand between the command and the text. */
const SEPARATORS = /^[\s:;,.!?\-\u2013\u2014]+/;

const oneOf = (labels: Record<string, string>): string => `(?:${Object.values(labels).join('|')})`;
/** The first line of a draft card and of a reader's card, up to the country; an emoji may come back in another form. */
const HEAD = `^\\S+ ${oneOf(Object.fromEntries(Object.entries(KIND_LABELS).map(([kind, label]) => [kind, label.slice(label.indexOf(' ') + 1)])))} · ${oneOf(COUNTRY_LABELS)}`;
const REFERENCE = 'UZ-[0-9A-Z]{4}';
/** The messages of Rais that hold a case: its card, the card of a draft, the line after Send with or without a key. */
const FROM_RAIS = [new RegExp(`${HEAD} · ${REFERENCE}(?:\\n|$)`), new RegExp(`${HEAD}\\nConcerns: `), new RegExp(`^Sent\\. Your case is ${REFERENCE}\\.$`), /^Sent anonymously\. Your access key,/];

/** What a message, new or edited, is to feedback. Without `expected` only what its own words or the message it answers show counts. */
export function belongingOf(message: Message, me: Pick<UserFromGetMe, 'username'>, expected: Expected = { text: false, name: false, taken: [] }): Belonging {
  const inPrivate = message.chat.type === 'private';
  const words = (message.text ?? message.caption)?.trim();
  const command = commandIn(words, inPrivate, me);
  const passedOn = message.forward_origin !== undefined;
  // A card forwarded without the name of its author looks like a message of the person's own.
  if (isOfCase(words) || (passedOn && command !== null)) return { as: 'reply' };
  if (command !== null) return { as: 'command', text: message.text === undefined ? null : command };
  const otherCommand = words?.startsWith('/') === true;
  if (!otherCommand && (expected.text || expected.name)) return { as: expected.text ? 'text' : 'name', text: message.text?.trim() ?? null };
  const replied = message.reply_to_message;
  if (replied !== undefined) {
    const answered = replied.text ?? replied.caption;
    if (isOfCase(answered) || commandIn(answered, inPrivate, me) !== null || expected.taken.includes(replied.message_id)) return { as: 'reply' };
  }
  return { as: 'none', otherCommand };
}

const isOfCase = (text: string | undefined): boolean => text !== undefined && (holdsKey(text) || FROM_RAIS.some((mark) => mark.test(text)));

/** The text after the command, null without it. In a group the command may be meant for another bot. */
function commandIn(text: string | undefined, inPrivate: boolean, me: Pick<UserFromGetMe, 'username'>): string | null {
  const trimmed = text?.trim() ?? '';
  const [mention] = /^@\w+\s+/.exec(trimmed) ?? [''];
  const words = mention.trim().toLowerCase() === `@${me.username.toLowerCase()}` ? trimmed.slice(mention.length) : trimmed;
  const found = COMMAND.exec(words);
  if (found === null || (!inPrivate && found[1] !== undefined && found[1].toLowerCase() !== me.username.toLowerCase())) return null;
  return words.slice(found[0].length).replace(SEPARATORS, '').trim();
}
