import { createHash, randomInt } from 'node:crypto';

/** Crockford base32: 5 bits a character, without I, L, O and U, which are misread. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 80 bits. */
const KEY_LENGTH = 16;

const random = (length: number): string => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/** Names a case; not a secret, and says nothing about when it was sent. */
export const newReference = (): string => `UZ-${random(4)}`;

/** The key of an anonymous case, as its sender writes it down. */
export const newKey = (): string => random(KEY_LENGTH).match(/.{4}/g)!.join('-');

/** What may stand between the parts of a key, once somebody has typed or copied it: spaces, line breaks and dashes of every kind. */
const SEPARATORS = /[\s\u200B\u2060\u2212\p{Pd}]+/gu;
const PART = /[0-9A-Z]+/gi;
const PARTS_MAX = 4;
/** The most candidates of one message that are looked up. */
const CANDIDATES_MAX = 20;

/** As Rais writes it, also with misread letters. Nothing else looks like this, so it needs no look into the store. */
const AS_WRITTEN = /\b[0-9A-Z]{4}(?:-[0-9A-Z]{4}){3}\b/gi;

/** The 16 characters that may be a key, wherever they stand: ordinary words add up to 16 too, so only the store can tell. */
function candidatesIn(text: string): { key: string; hash: string }[] {
  const parts = [...text.matchAll(PART)].map(({ 0: part, index }) => ({ part, start: index, end: index + part.length }));
  return parts.flatMap((_, first) => {
    let key = '';
    for (const [at, { part, start }] of parts.slice(first, first + PARTS_MAX).entries()) {
      if (at > 0 && text.slice(parts[first + at - 1]!.end, start).replace(SEPARATORS, '') !== '') return [];
      key += part;
      if (key.length < KEY_LENGTH) continue;
      const hash = hashKey(key);
      return hash === null ? [] : [{ key, hash }];
    }
    return [];
  });
}

/** The digests to look up for these texts. Nearly every key has a digit, so past the limit words alone are left out first. */
export function candidateHashes(texts: readonly string[]): string[] {
  const candidates = texts.flatMap(candidatesIn);
  const withDigit = ({ key }: { key: string }): boolean => /[0-9]/.test(key);
  const inOrder = [...candidates.filter(withDigit), ...candidates.filter((candidate) => !withDigit(candidate))];
  return [...new Set(inOrder.map(({ hash }) => hash))].slice(0, CANDIDATES_MAX);
}

/** The keys in a text: whatever is written as Rais writes one, and the rest of its digests in `stored`, which belong to a case. */
export function keysIn(text: string, stored: ReadonlySet<string>): string[] {
  const written = [...text.matchAll(AS_WRITTEN)].map(([key]) => key);
  const known = candidatesIn(text).flatMap(({ key, hash }) => (stored.has(hash) ? [key] : []));
  return [...new Map([...written, ...known].map((key) => [hashKey(key) ?? key, key])).values()];
}

/** The digest that is stored; null for what cannot be a key. Case, separators and misread letters do not matter. */
export function hashKey(input: string): string | null {
  const key = input.toUpperCase().replace(SEPARATORS, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (key.length !== KEY_LENGTH || [...key].some((character) => !ALPHABET.includes(character))) return null;
  return createHash('sha256').update(key).digest('hex');
}
