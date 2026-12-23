import type { Message, UserFromGetMe } from 'grammy/types';
import { caseLines, COUNTRY_LABELS, feedbackCopy, KIND_LABELS, QUESTIONS, readerLines } from './copy';
import { candidateHashes, holdsKey } from './keys';
import type { AskedAction } from './types';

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

/** What only the store can say about the words of a message. */
export interface Stored {
  /** The digests of `askedOf` that are the key of a case. */
  keys: ReadonlySet<string>;
  /** The message quoted from elsewhere is the card of a case. */
  card: boolean;
}

export const NOTHING_STORED: Stored = { keys: new Set(), card: false };

export type Belonging =
  /** `text` is what stands after the command; null when it came as the caption of a file. */
  | { as: 'command'; text: string | null }
  /** The answer to a question of Rais; null when it is not a text. */
  | { as: 'text' | 'name'; text: string | null }
  /** The answer of a reader to a question of Rais about a case; `text` is null when it is not a text. */
  | { as: 'answer'; action: AskedAction; reference: string; text: string | null }
  /** Such an answer with the key of a case in it, so its words go nowhere. */
  | { as: 'answer_with_key'; reference: string }
  /** Answers a message of Rais to the readers of a case that asks nothing. */
  | { as: 'to_card' }
  /** Answers or passes on another message of feedback, or holds the key of a case, which must not be kept beside its sender. */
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
const SLOT = '\u0000';
/** The pattern of a line of Rais for every value it can hold. Made of the line itself, so that a new wording cannot miss it. */
const patternOf = (line: (value: string) => string, value = REFERENCE): string =>
  line(SLOT)
    .replace(/<[^>]*>/g, '')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll(SLOT, value);

/** The questions to a reader, under one line with the reader's name. Nothing else may stand there: a notice ends with words of the sender. */
const ASKED = (Object.keys(QUESTIONS) as AskedAction[]).map((action) => ({ action, mark: new RegExp(`^(?:[^\\n]*\\n)?${patternOf(QUESTIONS[action], `(${REFERENCE})`)}$`) }));
/** What Rais sends to the readers of a case and what names it: the card, the questions, the notices, the closed case. */
const TO_READERS = [
  new RegExp(`${HEAD} · ${REFERENCE}(?:\\n|$)`),
  ...ASKED.map(({ mark }) => mark),
  new RegExp(`^${patternOf(caseLines.added)}(?:\\n|$)`),
  new RegExp(`^${patternOf(caseLines.withdrew)}$`),
  new RegExp(`^${patternOf(caseLines.closed)}$`),
];
/** The lines to a reader that name no case. Anybody may write the same words, so they count only in a message of Rais. */
const LINES = Object.values(readerLines).map((line) => new RegExp(`^${typeof line === 'string' ? patternOf(() => line) : patternOf(line, '\\d+')}$`));
/** The other messages of Rais that hold a case: the card of a draft, the line after Send with or without a key, the lines to the operator. */
const TO_OTHERS = [
  new RegExp(`${HEAD}\\nConcerns: `),
  new RegExp(`^${patternOf(feedbackCopy.sent)}$`),
  new RegExp(`^${patternOf(feedbackCopy.sentAnonymously, '\\S+')}$`),
  new RegExp(`^${patternOf(caseLines.cards)} `),
  new RegExp(`^${patternOf(() => feedbackCopy.operator)}$`),
];

type Me = Pick<UserFromGetMe, 'id' | 'username'>;

/** The text of a message of Rais, or of somebody else, that a message answers or quotes. */
interface Answered {
  text: string | undefined;
  byRais: boolean;
}

/** The message answered in this chat, and the part quoted from another chat or topic. */
function answeredBy({ reply_to_message: replied, external_reply: external, quote }: Message, me: Me): Answered[] {
  const origin = external?.origin;
  return [
    ...(replied === undefined ? [] : [{ text: replied.text ?? replied.caption, byRais: replied.from?.id === me.id }]),
    ...(external === undefined ? [] : [{ text: quote?.text, byRais: origin?.type === 'user' && origin.sender_user.id === me.id }]),
  ];
}

/** What to ask the store before `belongingOf`: nothing, unless words add up to a key or quote a message of Rais. */
export function askedOf(message: Message, me: Me): { hashes: string[]; card: { chatId: number; messageId: number } | null } {
  const answered = answeredBy(message, me);
  const { external_reply: external, quote } = message;
  // Words from the middle of a card show nothing of it.
  const quotesRais = quote !== undefined && external?.chat !== undefined && external.message_id !== undefined && answered.at(-1)!.byRais;
  return {
    hashes: candidateHashes([message.text ?? message.caption, ...answered.map(({ text }) => text)].filter((text) => text !== undefined)),
    card: quotesRais ? { chatId: external.chat!.id, messageId: external.message_id! } : null,
  };
}

/** What a message, new or edited, is to feedback. Without `expected` only what its own words or the message it answers show counts. */
export function belongingOf(message: Message, me: Me, stored: Stored, expected: Expected = { text: false, name: false, taken: [] }): Belonging {
  const inPrivate = message.chat.type === 'private';
  const words = (message.text ?? message.caption)?.trim();
  const command = commandIn(words, inPrivate, me);
  const passedOn = message.forward_origin !== undefined;
  const replied = message.reply_to_message;
  const question = replied?.from?.id === me.id && !passedOn ? askedIn(replied.text) : null;
  // A key is never kept, not even as a part of an answer.
  if (words !== undefined && holdsKey(words, stored.keys)) return question === null ? { as: 'reply' } : { as: 'answer_with_key', reference: question.reference };
  if (question !== null) return { as: 'answer', ...question, text: message.text?.trim() ?? null };
  const origin = message.forward_origin;
  // A card forwarded without the name of its author looks like a message of the person's own.
  if (isToReaders(words, origin?.type === 'user' && origin.sender_user.id === me.id) || isToOthers(words) || (passedOn && command !== null)) return { as: 'reply' };
  if (command !== null) return { as: 'command', text: message.text === undefined ? null : command };
  const otherCommand = words?.startsWith('/') === true;
  if (!otherCommand && (expected.text || expected.name)) return { as: expected.text ? 'text' : 'name', text: message.text?.trim() ?? null };
  const answered = answeredBy(message, me);
  if (stored.card || answered.some(({ text, byRais }) => isToReaders(text, byRais))) return { as: 'to_card' };
  if (answered.some(({ text }) => isToOthers(text) || (text !== undefined && holdsKey(text, stored.keys)) || commandIn(text, inPrivate, me) !== null)) return { as: 'reply' };
  if (replied !== undefined && expected.taken.includes(replied.message_id)) return { as: 'reply' };
  return { as: 'none', otherCommand };
}

const isToReaders = (text: string | undefined, byRais: boolean): boolean => text !== undefined && [...TO_READERS, ...(byRais ? LINES : [])].some((mark) => mark.test(text));
const isToOthers = (text: string | undefined): boolean => text !== undefined && TO_OTHERS.some((mark) => mark.test(text));

function askedIn(text: string | undefined): { action: AskedAction; reference: string } | null {
  for (const { action, mark } of ASKED) {
    const reference = text === undefined ? undefined : mark.exec(text)?.[1];
    if (reference !== undefined) return { action, reference };
  }
  return null;
}

/** The text after the command, null without it. In a group the command may be meant for another bot. */
function commandIn(text: string | undefined, inPrivate: boolean, me: Me): string | null {
  const trimmed = text?.trim() ?? '';
  const [mention] = /^@\w+\s+/.exec(trimmed) ?? [''];
  const words = mention.trim().toLowerCase() === `@${me.username.toLowerCase()}` ? trimmed.slice(mention.length) : trimmed;
  const found = COMMAND.exec(words);
  if (found === null || (!inPrivate && found[1] !== undefined && found[1].toLowerCase() !== me.username.toLowerCase())) return null;
  return words.slice(found[0].length).replace(SEPARATORS, '').trim();
}
