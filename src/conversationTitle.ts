import { FILE_MARKER_PATTERN, FORWARD_MARKER, RECORDING_FILE_MARKER, VOICE_MARKER } from './memory/constants';
import { singleLine, splitMessage } from './text';

export const MAX_TITLE_CHARS = 60;
/** The title of a conversation that starts with a file and no words. */
const FILE_TITLE = 'Question about a file';
/** The title of a conversation whose questions are all gone. */
export const UNTITLED = 'New chat';

/** The title of a new conversation: the first words of its question, at most MAX_TITLE_CHARS, cut inside a word only when the first one is longer. */
export function conversationTitle(question: string): string {
  const line = singleLine(question);
  if (line === '') return FILE_TITLE;
  if (line.length <= MAX_TITLE_CHARS) return line;
  const end = line.lastIndexOf(' ', MAX_TITLE_CHARS);
  return end > 0 ? line.slice(0, end) : splitMessage(line, MAX_TITLE_CHARS)[0]!;
}

const QUOTE_MARKS = /["\u201C\u201D\u201E\u201F\u00AB\u00BB\u2039\u203A]/gu;
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\u{FE0F}|\u{200D}|\u{20E3}/gu;
/** What a model puts around a title: Markdown, single quotes, a closing dot. An apostrophe inside a word stays. */
const AROUND = /^[\s*_#`'\u2018\u2019\u201A]+|[\s*_`'\u2018\u2019\u201A.:]+$/gu;

/** A title a model wrote, without quotes and emoji; null when it is no title: empty, without a word, on several lines or longer than MAX_TITLE_CHARS. */
export function writtenTitle(answer: string): string | null {
  if (answer.trim().includes('\n')) return null;
  const title = chosenTitle(singleLine(answer.replace(QUOTE_MARKS, '').replace(EMOJI, '')).replace(AROUND, ''));
  return title !== null && /[\p{L}\p{N}]/u.test(title) ? title : null;
}

/** The title from a stored question, without the markers of its files or its recording; UNTITLED when there is none. */
export function titleOfStored(question: string | undefined): string {
  if (question === undefined) return UNTITLED;
  return conversationTitle(wordsOfStored(question));
}

const FIRST_FILES = /^(?:\[(?:photo|(?:image|PDF|file): [^\n]*)\](?:\n|$))+/;
const LAST_FILE = new RegExp(FILE_MARKER_PATTERN);

/**
 * The words of a stored question, without what names its files or its recording. Files stand before the words of a
 * question from the Mini App and behind those from Telegram, where a recording stands behind its caption too. A forwarded
 * message has none, and the transcript of a sent file is none either: both are somebody else's words.
 */
export function wordsOfStored(question: string): string {
  if (question.startsWith(FORWARD_MARKER)) return '';
  const file = question.indexOf(`${VOICE_MARKER} ${RECORDING_FILE_MARKER}`);
  const own = file === -1 ? question : question.slice(0, file);
  return own.replace(FIRST_FILES, '').replace(LAST_FILE, '').replace(/(^|\n)\[voice message\] ?/, '$1').trim();
}

/** A stored question as the Mini App shows it: without the marker that only the code reads. */
export function shownStored(question: string): string {
  return question.replace(`${VOICE_MARKER} ${RECORDING_FILE_MARKER}`, VOICE_MARKER);
}

/** A title a person typed: 1 to MAX_TITLE_CHARS characters on one line without control characters; null for anything else. */
export function chosenTitle(value: unknown): string | null {
  if (typeof value !== 'string' || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)) return null;
  const title = value.replace(/\s+/g, ' ').replace(/\p{Cc}/gu, '').trim();
  return title.length >= 1 && title.length <= MAX_TITLE_CHARS ? title : null;
}
