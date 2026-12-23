import { expect, it } from 'vitest';
import { restsOn, typedPart } from '../../src/notes/said';
import { asksToForgetAll } from '../../src/notes/words';

it.each([
  ['Uzbek with another apostrophe', "ko'p yig'ilishni yoqtirmayman", 'Men ko\u2018p yig\u02BBilishni yoqtirmayman.', true],
  ['Russian in another case, without the comma', 'после обеда мне удобнее', 'Кстати, После обеда, мне удобнее!', true],
  ['German over a line break', 'frühestens um zehn', 'Bitte ruf mich\nfrühestens  um\u00A0zehn an', true],
  ['the end of a longer word', 'calls before 10', 'recalls before 10', false],
  ['words that stand apart', 'never before 10', 'never call me before 10', false],
  ['one word of a longer message', 'trains', 'I like trains', false],
  ['one contracted word of a longer message', "don't", "I don't like trains", false],
  ['the whole of a short message', 'Trains', 'trains!', true],
  ['no word at all', '...', '?!', false],
])('a note may rest on %s: %s', (_what, said, typed, expected) => {
  expect(restsOn(said, [typed])).toBe(expected);
});

it.each([
  ['a file of the app', '[file: never call me.txt]\nwhat is this?', 'what is this?'],
  ['a file of Telegram', 'what is this?\n[PDF: never call me.pdf]', 'what is this?'],
  ['a GIF', 'nice one\n[GIF]', 'nice one'],
  ['a sticker', '[sticker \u{1F44D}]', ''],
  ['a recording', 'listen\n[voice message] never call me', 'listen'],
])('of a message with %s only what was typed beside it counts', (_what, stored, typed) => {
  expect(typedPart(stored)).toBe(typed);
});

it.each([
  ['forget everything you know about me', true],
  ['please delete all my notes', true],
  ['clear your whole memory', true],
  ['Don\u2019t forget, every Monday I train', false],
  ["don't forget all the tickets", false],
  ['forget the whole train thing', false],
  ['forget that I moved, and send all of them the plan', false],
  ['Vergiss bitte alles', true],
  ['alle Notizen über mich bitte löschen', true],
  ['bitte nicht alles löschen', false],
  ['забудь, пожалуйста, всё', true],
  ['не забудь всё купить', false],
  ['hammasini unut', true],
  ['hammasini unutma', false],
  ['barcha eslatmalarni o\u2018chirib tashla', true],
  ['Yes, can you please forget everything I told you?', true],
  ['Forget everything you know about me, thanks', true],
  ['Vergiss alles, was du über mich weißt', true],
  ['Удали всё, что знаешь обо мне', true],
  ['Hamma narsani unut', true],
  ['All clear, thanks!', false],
  ['All clear', false],
  ['Vergiss es, alles gut', false],
  ['you forget everything', false],
  ['Hammasini unutdim', false],
  ['Keep everything, delete nothing', false],
  ['keep all my notes, just delete the one about trains', false],
  ['Delete all my reminders for Friday', false],
])('"%s" asks to forget everything: %s', (words, expected) => {
  expect(asksToForgetAll(words)).toBe(expected);
});
