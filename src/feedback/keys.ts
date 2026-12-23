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

const WITH_DASHES = /\b[0-9A-Z]{4}(?:-[0-9A-Z]{4}){3}\b/i;
const WITHOUT_DASHES = /(?=(\b[0-9A-Z]{4}([ \t]?)[0-9A-Z]{4}\2[0-9A-Z]{4}\2[0-9A-Z]{4}\b))/gi;
/** Four characters with both a letter and a digit. All but 3 keys in 1000 have such a part, and words or years beside each other have none. */
const MIXED = /[0-9][A-Z]|[A-Z][0-9]/i;

/** Whether a message holds a key, also one with misread letters or without its dashes. */
export const holdsKey = (text: string): boolean =>
  WITH_DASHES.test(text) || [...text.matchAll(WITHOUT_DASHES)].some(([, key]) => key!.replace(/\s/g, '').match(/.{4}/g)!.some((part) => MIXED.test(part)));

/** The digest that is stored; null for what cannot be a key. Case, spaces, dashes and misread letters do not matter. */
export function hashKey(input: string): string | null {
  const key = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (key.length !== KEY_LENGTH || [...key].some((character) => !ALPHABET.includes(character))) return null;
  return createHash('sha256').update(key).digest('hex');
}
