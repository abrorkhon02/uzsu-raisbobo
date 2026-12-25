import type { Message, UserFromGetMe } from 'grammy/types';
import { boardLines, caseLines, COUNTRY_LABELS, feedbackCopy, KIND_LABELS, QUESTIONS, readerLines, senderLines } from './copy';
import { candidateHashes, keysIn, REFERENCE } from './keys';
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
  /** The answer of a sender to the question what they want to add; `keys` are the access keys in it, `text` is null when it is not a text. */
  | { as: 'details'; reference: string; text: string | null; keys: readonly string[] }
  /** Holds these access keys, of a case or written like one. They must not be kept beside their sender. */
  | { as: 'key'; keys: readonly string[] }
  /** Answers or passes on a message of feedback that asks nothing. */
  | { as: 'reply' }
  /** Not feedback. Another command also ends the wait for a text or a name; `underQuestion`: it came under a question about a case, which stays out of it. */
  | { as: 'none'; otherCommand: boolean; underQuestion?: true };

/** `/feedback`, or `/start feedback`, which Telegram sends for a link to the chat with `?start=feedback`. */
export const COMMAND = /^\/(?:feedback(?:@(\w+))?(?!\w)|start(?:@(\w+))?\s+feedback\s*$)/i;
/** What may stand between the command and the text. */
const SEPARATORS = /^[\s:;,.!?\-\u2013\u2014]+/;

const oneOf = (labels: Record<string, string>): string => `(?:${Object.values(labels).join('|')})`;
/** The labels without their emoji, which may come back in another form. */
const KINDS = oneOf(Object.fromEntries(Object.entries(KIND_LABELS).map(([kind, label]) => [kind, label.slice(label.indexOf(' ') + 1)])));
/** The first line of a draft card and of a reader's card, up to the country. */
const HEAD = `^\\S+ ${KINDS} · ${oneOf(COUNTRY_LABELS)}`;
const SLOT = '\u0000';
/** The pattern of a line of Rais for every value it can hold. Made of the line itself, so that a new wording cannot miss it. */
const patternOf = (line: (value: string) => string, value = REFERENCE): string =>
  line(SLOT)
    .replace(/<[^>]*>/g, '')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll(SLOT, value);

/**
 * How Rais worded these lines until 25 December 2026. Messages with them stand in chats and may still be answered, and an
 * answer nothing recognised would go to the model and the chat memory.
 */
const QUESTIONS_BEFORE: typeof QUESTIONS = {
  IMPLEMENTED: (reference) => `What was the result of case ${reference}?`,
  DECLINED: (reference) => `Why is case ${reference} declined?`,
  REPLY: (reference) => `What should the sender of case ${reference} read?`,
  NOTE: (reference) => `Internal note on case ${reference}`,
};
const DETAILS_BEFORE = (reference: string): string => `What do you want to add to case ${reference}?`;
const ABOUT_BEFORE = [
  `^The sender added to case ${REFERENCE}(?:\\n|$)`,
  `^News on your case ${REFERENCE}(?:\\n|$)`,
  `^The sender withdrew case ${REFERENCE}\\.$`,
  `^Case ${REFERENCE} is already closed\\.$`,
  `^Feedback case ${REFERENCE} for `,
  `^\\S+ Case ${REFERENCE} has been waiting for \\d+ days\\.$`,
  `^Sent\\. Your case is ${REFERENCE}\\.$`,
  '^A feedback case has no reader\\. Check the feedback settings\\.$',
].map((mark) => new RegExp(mark));
const LINES_BEFORE = [
  /^Use the buttons under the case\.$/,
  /^Open the case again to add details\.$/,
  /^This case takes \d+ additions a day\. Try again tomorrow\.$/,
  /^No case has this key\.$/,
  /^The case did not open\. Send the key again\.$/,
  /^Your cases$/,
];

/** The questions to a reader, under one line with the reader's name. Nothing else may stand there: a notice ends with words of the sender. */
const ASKED = [QUESTIONS, QUESTIONS_BEFORE].flatMap((questions) =>
  (Object.keys(questions) as AskedAction[]).map((action) => ({ action, mark: new RegExp(`^(?:[^\\n]*\\n)?${patternOf(questions[action], `(${REFERENCE})`)}$`) })),
);
/** The question to a sender what to add. */
const ASKED_DETAILS = new RegExp(`^(?:${patternOf(caseLines.askDetails, `(${REFERENCE})`)}|${patternOf(DETAILS_BEFORE, `(${REFERENCE})`)})$`);
/** What Rais sends about a case, to its sender, its readers or the operator, as far as it names the case or stands out by itself. */
const ABOUT_A_CASE = [
  // The card for the readers and the one for the sender.
  new RegExp(`${HEAD} · ${REFERENCE}(?:\\n|$)`),
  ...ASKED.map(({ mark }) => mark),
  ASKED_DETAILS,
  ...ABOUT_BEFORE,
  new RegExp(`^${patternOf(caseLines.added)}(?:\\n|$)`),
  new RegExp(`^${patternOf(caseLines.news)}(?:\\n|$)`),
  new RegExp(`^${patternOf(caseLines.withdrew)}$`),
  new RegExp(`^${patternOf(caseLines.closed)}$`),
  new RegExp(`^${patternOf(caseLines.cards)} `),
  new RegExp(`^\\S+ ${patternOf((reference) => caseLines.waiting(reference, 3)).replace(/^\S+ /, '').replace(' 3 ', ' \\d+ ')}$`),
  // The board of a group, and a line of it quoted elsewhere.
  new RegExp(`^${boardLines.closedTitle} `, 'm'),
  new RegExp(`^${patternOf(() => boardLines.unread)}$`),
  new RegExp(`^${REFERENCE} · \\S+ ${KINDS} · `, 'm'),
  // The card of a draft.
  new RegExp(`${HEAD}\\nConcerns: `),
  new RegExp(`^${patternOf(feedbackCopy.sent)}$`),
  new RegExp(`^${patternOf(feedbackCopy.sentAnonymously, '\\S+')}$`),
  new RegExp(`^${patternOf(() => feedbackCopy.operator)}$`),
];
/** The lines that name no case. Anybody may write the same words, so they count only in a message of Rais. */
const LINES = [
  ...LINES_BEFORE,
  ...[...Object.values(readerLines), ...Object.values(senderLines)].map((line) => new RegExp(`^${typeof line === 'string' ? patternOf(() => line) : patternOf(line, '\\d+')}$`)),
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
  const isCommand = words !== undefined && withoutMention(words, me).startsWith('/');
  const passedOn = message.forward_origin !== undefined;
  const replied = message.reply_to_message;
  const asked = replied?.from?.id === me.id && !passedOn ? replied.text : undefined;
  const question = askedIn(asked);
  const detailsOf = asked === undefined ? undefined : ASKED_DETAILS.exec(asked)?.slice(1).find((reference) => reference !== undefined);
  // A key is never kept, not even as a part of an answer.
  const keys = words === undefined ? [] : keysIn(words, stored.keys);
  // Telegram attaches the question by itself, so whoever writes a command under it may mean something else.
  if (detailsOf !== undefined && !isCommand) return { as: 'details', reference: detailsOf, text: message.text?.trim() ?? null, keys };
  if (keys.length > 0) return question === null || isCommand ? { as: 'key', keys } : { as: 'answer_with_key', reference: question.reference };
  if (question !== null && !isCommand) return { as: 'answer', ...question, text: message.text?.trim() ?? null };
  const origin = message.forward_origin;
  // A card forwarded without the name of its author looks like a message of the person's own.
  if (isOfFeedback(words, origin?.type === 'user' && origin.sender_user.id === me.id) || (passedOn && command !== null)) return { as: 'reply' };
  if (command !== null) return { as: 'command', text: message.text === undefined ? null : command };
  if (isCommand && (question !== null || detailsOf !== undefined)) return { as: 'none', otherCommand: true, underQuestion: true };
  if (!isCommand && (expected.text || expected.name)) return { as: expected.text ? 'text' : 'name', text: message.text?.trim() ?? null };
  const answered = answeredBy(message, me);
  if (stored.card || answered.some(({ text, byRais }) => isOfFeedback(text, byRais) || (text !== undefined && keysIn(text, stored.keys).length > 0) || commandIn(text, inPrivate, me) !== null)) return { as: 'reply' };
  if (replied !== undefined && expected.taken.includes(replied.message_id)) return { as: 'reply' };
  return { as: 'none', otherCommand: isCommand };
}

const isOfFeedback = (text: string | undefined, byRais: boolean): boolean => text !== undefined && [...ABOUT_A_CASE, ...(byRais ? LINES : [])].some((mark) => mark.test(text));

function askedIn(text: string | undefined): { action: AskedAction; reference: string } | null {
  for (const { action, mark } of ASKED) {
    const reference = text === undefined ? undefined : mark.exec(text)?.[1];
    if (reference !== undefined) return { action, reference };
  }
  return null;
}

/** The words after a mention of Rais at their start. */
function withoutMention(text: string, me: Me): string {
  const [mention] = /^@\w+\s+/.exec(text) ?? [''];
  return mention.trim().toLowerCase() === `@${me.username.toLowerCase()}` ? text.slice(mention.length) : text;
}

/** The text after the command, null without it. In a group the command may be meant for another bot. */
function commandIn(text: string | undefined, inPrivate: boolean, me: Me): string | null {
  const words = withoutMention(text?.trim() ?? '', me);
  const found = COMMAND.exec(words);
  const bot = found?.[1] ?? found?.[2];
  if (found === null || (!inPrivate && bot !== undefined && bot.toLowerCase() !== me.username.toLowerCase())) return null;
  return words.slice(found[0].length).replace(SEPARATORS, '').trim();
}
