import { createHash, randomInt } from 'node:crypto';

/** Crockford base32: 5 bits a character, without I, L, O and U, which are misread. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 80 bits. */
const KEY_LENGTH = 16;

const random = (length: number): string => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/** The form of a reference, as part of a pattern. */
export const REFERENCE = 'UZ-[0-9A-Z]{4}';
const IS_REFERENCE = new RegExp(`^${REFERENCE}$`);
export const isReference = (text: string): boolean => IS_REFERENCE.test(text);

/** Names a case; not a secret, and says nothing about when it was sent. */
export const newReference = (): string => `UZ-${random(4)}`;

/** The key of an anonymous case, as its sender writes it down. It always has a digit, which tells it from words. */
export function newKey(): string {
  const key = random(KEY_LENGTH);
  return /[0-9]/.test(key) ? key.match(/.{4}/g)!.join('-') : newKey();
}

/** What may stand between the parts of a key, once somebody has typed or copied it: spaces, line breaks and dashes of every kind. */
const SEPARATORS = /[\s\u200B\u2060\u2212\p{Pd}]+/gu;
const PART = /[0-9A-Z]+/gi;
const PARTS_MAX = 4;
/** What a transcript also puts between the parts of a spoken key, which may be spelled letter by letter. */
const SPOKEN_SEPARATORS = /[,.;:]+/g;
/** The most candidates of one message that are looked up. */
const CANDIDATES_MAX = 100;
/** The most keys of one message that are opened. */
const KEYS_MAX = 20;

/** As Rais writes it, also with misread letters. Nothing else looks like this, so it needs no look into the store. */
const AS_WRITTEN = /\b[0-9A-Z]{4}(?:-[0-9A-Z]{4}){3}\b/gi;

/** The start and the end of a key in a text. */
export type Place = [start: number, end: number];

interface Candidate {
  key: string;
  hash: string;
  /** Where it stands in the text. */
  start: number;
  end: number;
}

/**
 * The 16 characters that may be a key, wherever they stand: ordinary words add up to 16 too, so only the store can tell.
 * In more than four parts, or with punctuation between them, they need a digit, or nearly every sentence would be looked up.
 */
function candidatesIn(text: string): Candidate[] {
  const parts = [...text.matchAll(PART)].map(({ 0: part, index }) => ({ part, start: index, end: index + part.length }));
  return parts.flatMap((_, first) => {
    let key = '';
    let spoken = false;
    for (const [at, { part, start, end }] of parts.slice(first, first + KEY_LENGTH).entries()) {
      const between = at === 0 ? '' : text.slice(parts[first + at - 1]!.end, start).replace(SEPARATORS, '');
      if (between.replace(SPOKEN_SEPARATORS, '') !== '') return [];
      spoken ||= at >= PARTS_MAX || between !== '';
      key += part;
      if (key.length < KEY_LENGTH) continue;
      if (spoken && !/[0-9]/.test(key)) return [];
      const hash = hashKey(key);
      return hash === null ? [] : [{ key, hash, start: parts[first]!.start, end }];
    }
    return [];
  });
}

/** How much a candidate looks like a key: letters with digits, then digits alone, then words alone. */
const likeness = ({ key }: Candidate): number => (!/[0-9]/.test(key) ? 2 : /[A-Z]/i.test(key) ? 0 : 1);

/** The digests to look up for these texts. Past the limit, what looks least like a key is left out first. */
export function candidateHashes(texts: readonly string[]): string[] {
  const inOrder = texts.flatMap(candidatesIn).toSorted((a, b) => likeness(a) - likeness(b));
  return [...new Set(inOrder.map(({ hash }) => hash))].slice(0, CANDIDATES_MAX);
}

/** The keys in a text: whatever is written as Rais writes one, and the rest of its digests in `stored`, which belong to a case. */
export function keysIn(text: string, stored: ReadonlySet<string>): string[] {
  const written = [...text.matchAll(AS_WRITTEN)].map(([key]) => key);
  const known = candidatesIn(text).flatMap(({ key, hash }) => (stored.has(hash) ? [key] : []));
  return [...new Map([...written, ...known].map((key) => [hashKey(key) ?? key, key])).values()].slice(0, KEYS_MAX);
}

/** Where the keys of a text stand, in order and none over another, each as its start and end. One known to belong to a case wins over a look-alike across it. */
export function placesIn(text: string, stored: ReadonlySet<string>): Place[] {
  const written = [...text.matchAll(AS_WRITTEN)].map(({ 0: key, index }): Place => [index, index + key.length]);
  const known = candidatesIn(text).flatMap(({ hash, start, end }): Place[] => (stored.has(hash) ? [[start, end]] : []));
  const places: Place[] = [];
  for (const [start, end] of [...known, ...written]) if (places.every(([from, to]) => end <= from || start >= to)) places.push([start, end]);
  return places.toSorted(([a], [b]) => a - b);
}

/** Whether a text is nothing but these keys, with spaces, separators and punctuation around them. */
export function holdsOnly(keys: readonly string[], text: string): boolean {
  const hashes = new Set(keys.map(hashKey));
  let rest = '';
  let from = 0;
  for (const { hash, start, end } of candidatesIn(text)) {
    if (start < from || !hashes.has(hash)) continue;
    rest += text.slice(from, start);
    from = end;
  }
  return /^\p{P}*$/u.test((rest + text.slice(from)).replace(SEPARATORS, ''));
}

/** The digest that is stored; null for what cannot be a key. Case, separators and misread letters do not matter. */
export function hashKey(input: string): string | null {
  const key = input.toUpperCase().replace(SEPARATORS, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (key.length !== KEY_LENGTH || [...key].some((character) => !ALPHABET.includes(character))) return null;
  return createHash('sha256').update(key).digest('hex');
}
