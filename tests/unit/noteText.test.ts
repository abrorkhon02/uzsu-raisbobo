import { expect, it } from 'vitest';
import { noteText } from '../../src/notes/text';

it.each([
  ['160 characters', 'a'.repeat(160), { text: 'a'.repeat(160) }],
  ['161 characters', 'a'.repeat(161), { problem: 'long' }],
  ['a line break', 'No calls\n  before 10', { text: 'No calls before 10' }],
  ['only spaces', ' \n ', { problem: 'empty' }],
  ['a link', 'Plans trips on trips.example.com', { problem: 'link' }],
  ['an e-mail address', 'Write to amina@example.org', { problem: 'email' }],
  ['a phone number', 'Call +49 (151) 234 56 78', { problem: 'phone' }],
  ['a password', 'My password is sunflower', { problem: 'secret' }],
  ['a date', 'Exams from 12.01.2027 to 2027-02-05', { text: 'Exams from 12.01.2027 to 2027-02-05' }],
])('a note with %s is taken or refused by its rule', (_name, raw, expected) => {
  expect(noteText(raw)).toEqual(expected);
});
