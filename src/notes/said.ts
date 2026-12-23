import { FILE_MARKER_PATTERN, FORWARD_MARKER, VOICE_MARKER } from '../memory/constants';
import { SUMMARY_FORWARD_MARKER } from '../summaries/summaryPage';

// Whose words a stored message holds, and whether a note rests on words the person typed.

/** Whether this person wrote the message: not Rais, not somebody else, and no forward they only passed on. */
export const typedBy = (row: { bot?: boolean; senderId: number | null; text: string }, personId: number): boolean =>
  row.bot !== true && row.senderId === personId && !row.text.startsWith(FORWARD_MARKER) && !row.text.startsWith(SUMMARY_FORWARD_MARKER);

const FILE_MARKERS = new RegExp(FILE_MARKER_PATTERN, 'gm');
const STILL_MARKERS = /^\[(?:GIF|sticker(?: [^\n\]]*)?)\]$/gm;

/**
 * What the person typed of a stored message `typedBy` them, without the markers of its files, GIFs and stickers. A transcript is left out: the
 * row of an uploaded recording, which may hold another person's voice, reads like that of a voice message.
 */
export const typedPart = (stored: string): string => stored.split(VOICE_MARKER, 1)[0]!.replace(FILE_MARKERS, '').replace(STILL_MARKERS, '').trim();

export const APOSTROPHES = /['`\u00B4\u02B9\u02BB\u02BC\u02BD\u2018\u2019\u201B\u2032\uFF07]/g;

/** The words of a text, apart from how they are written: case, punctuation, spaces, invisible characters and apostrophes do not count. */
const words = (text: string): string[] =>
  text
    .replace(APOSTROPHES, '')
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** Whether `said` stands word for word in one of the texts: a run of two words or more, or all of a shorter text. */
export function restsOn(said: string, texts: readonly string[]): boolean {
  const quoted = words(said);
  if (quoted.length === 0) return false;
  const run = ` ${quoted.join(' ')} `;
  return texts.some((text) => {
    const typed = ` ${words(text).join(' ')} `;
    return quoted.length === 1 ? typed === run : typed.includes(run);
  });
}
