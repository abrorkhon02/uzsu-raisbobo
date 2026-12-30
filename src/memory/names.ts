// What is taken out of a name or a text before a model reads it.

import { redactEmails } from '../notion/write';
import { FORGED_NAME } from './lines';

const PHONE_CANDIDATE = /(?<![\p{L}\p{N}+])(?:\+|00|0)[\d \t().-]{5,}\d(?![\p{L}\p{N}])/gu;
const DATE_LIKE = /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/;

/** Removes email addresses (canonical rule) and phone numbers from text. */
export function redact(text: string): string {
  return redactEmails(text).replace(PHONE_CANDIDATE, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length < 9 || digits.length > 15) return match;
    if (DATE_LIKE.test(match)) return match;
    return '[redacted phone]';
  });
}

/**
 * A register name as one line a model may read it, or undefined for none and for one that could pass for something else.
 * Judged as it will be written: removing addresses also undoes look-alike and encoded characters.
 */
export function registerName(held: string | undefined): string | undefined {
  const name = held === undefined ? '' : redact(held).replace(/[\s\u0085]+/g, ' ').trim();
  return name === '' || FORGED_NAME.test(name) ? undefined : name;
}
