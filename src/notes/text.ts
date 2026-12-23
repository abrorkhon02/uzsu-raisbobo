import { hasCredentialSignal } from '../github/code';

/** The most characters of one note, counted as Postgres counts them. */
export const NOTE_MAX_CHARS = 160;
/** The most characters of the person's own words a note rests on. */
export const SAID_MAX_CHARS = 300;

/** The rule a text breaks, as the page and the model hear it; the text itself is in no refusal. */
export type NoteTextProblem = 'empty' | 'long' | 'link' | 'email' | 'phone' | 'secret';

const INVISIBLE = /[\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const TLD = 'com|org|net|io|uz|de|uk|ru|eu|me|app|dev|info|biz|co|ai|gg|ly|kz|tr|us|fr|at|ch|pl';
const LINK = new RegExp(String.raw`[a-z][a-z0-9+.-]*:\/\/|\bwww\.|(?<![\p{L}\p{N}])[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:(?:${TLD})(?![\p{L}\p{N}])|[a-z]{2,}\/)`, 'iu');
/** Dates are no phone number, however many digits they hold. */
const DATE = /(?<!\d)(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[./]\d{1,2}[./]\d{2,4})(?!\d)/g;
/** Seven digits or more, with the separators a number is written with. */
const PHONE = /\d(?:[\s()./-]{0,3}\d){6,}/;
const PASSWORD = /(?<!\p{L})(?:password|passwort|kennwort|parol\p{L}{0,3}|пароль|passcode|pin)\s*(?:is|ist|это|:|=|-)\s*\S/iu;

/** A note as one line of plain text, or the rule it breaks. */
export function noteText(raw: unknown): { text: string } | { problem: NoteTextProblem } {
  if (typeof raw !== 'string') return { problem: 'empty' };
  const text = raw.normalize('NFC').replace(INVISIBLE, '').replace(/[\p{Cc}\s]+/gu, ' ').trim();
  if (text === '') return { problem: 'empty' };
  if (hasCredentialSignal(text) || PASSWORD.test(text)) return { problem: 'secret' };
  if (EMAIL.test(text)) return { problem: 'email' };
  if (LINK.test(text)) return { problem: 'link' };
  if (PHONE.test(text.replace(DATE, ' '))) return { problem: 'phone' };
  return [...text].length > NOTE_MAX_CHARS ? { problem: 'long' } : { text };
}

/** Whether two notes say the same: case and spaces do not count. */
export const sameNote = (a: string, b: string): boolean => noteKey(a) === noteKey(b);
const noteKey = (text: string): string => text.toLowerCase().replace(/\s+/g, '');
