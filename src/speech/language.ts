/** The languages heard, as tinylid names them. */
export const SPOKEN = ['uz', 'ru', 'de', 'en'] as const;
export type Spoken = (typeof SPOKEN)[number];

/** From this share of the four languages tinylid's first answer is taken alone. */
export const SURE_SHARE = 0.85;
/** A recording tinylid takes for a language outside the four is still read here when the four together reach this share. */
export const OTHER_SHARE = 0.5;

/**
 * Whether a recording is in none of the languages heard here: the likeliest of all the languages tinylid knows is none
 * of them, and together they stay under `OTHER_SHARE`. Takes the probabilities before they are limited to the four.
 */
export function isOtherLanguage(all: Readonly<Record<string, number>>): boolean {
  const [likeliest] = Object.entries(all).sort((a, b) => b[1] - a[1]);
  if (likeliest === undefined || (SPOKEN as readonly string[]).includes(likeliest[0])) return false;
  return SPOKEN.reduce((sum, language) => sum + (all[language] ?? 0), 0) < OTHER_SHARE;
}

/** A reading with fewer letters than this share of the other's is taken for the wrong language's. */
const THIN_SHARE = 0.6;

export interface Guess {
  language: Spoken;
  /** Its share of the probability of the four languages, 0 to 1. */
  share: number;
}

/** The languages to read a recording in: the likeliest one, or the two likeliest when tinylid is not sure. */
export function languagesToRead(probabilities: Readonly<Record<Spoken, number>>): Guess[] {
  const total = SPOKEN.reduce((sum, language) => sum + probabilities[language], 0);
  const ranked = SPOKEN.map((language) => ({ language, share: total > 0 ? probabilities[language] / total : 0 })).sort((a, b) => b.share - a.share);
  return ranked.slice(0, ranked[0]!.share >= SURE_SHARE ? 1 : 2);
}

const letters = (text: string): number => (text.match(/[\p{L}\p{N}]/gu) ?? []).length;

/**
 * The better of two readings, the likelier language first. A model mostly writes nothing, or little, for speech that
 * is not its own: the second wins only when the first has under `THIN_SHARE` of the second's letters.
 */
export function betterReading<T extends { text: string }>(likelier: T, other: T): T {
  return letters(likelier.text) < THIN_SHARE * letters(other.text) ? other : likelier;
}
