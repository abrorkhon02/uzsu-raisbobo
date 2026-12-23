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

/** The title from a stored question, without the markers of its files or its recording; UNTITLED when there is none. */
export function titleOfStored(question: string | undefined): string {
  if (question === undefined) return UNTITLED;
  return conversationTitle(wordsOfStored(question));
}

/** The words of a stored question, without what names its files or its recording. */
export function wordsOfStored(question: string): string {
  return question.replace(/^(?:\[(?:photo|(?:image|PDF|file): [^\n]*)\](?:\n|$))+/, '').replace(/^\[voice message\] ?/, '');
}

/** A title a person typed: 1 to MAX_TITLE_CHARS characters on one line without control characters; null for anything else. */
export function chosenTitle(value: unknown): string | null {
  if (typeof value !== 'string' || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)) return null;
  const title = value.replace(/\s+/g, ' ').replace(/\p{Cc}/gu, '').trim();
  return title.length >= 1 && title.length <= MAX_TITLE_CHARS ? title : null;
}
