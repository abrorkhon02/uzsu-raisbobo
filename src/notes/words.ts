import { APOSTROPHES } from './said';

// Whether the person's own words ask to forget everything Rais noted about them, in the languages he answers in.

/** An Uzbek verb goes on with "ma" when it is negated. */
const FORGET = /^(?:forget|delete|erase|remove|clear|wipe|vergiss|vergessen|l[öo]sch\p{L}*|entfern\p{L}*|забуд\p{L}*|удали\p{L}*|сотри\p{L}*|очисти\p{L}*|(?:unut|o'?chir|tozala|унут|ўчир|тозала)(?!ma|ма)\p{L}*)$/u;
const ALL = /^(?:all|everything|alle[sn]?|вс[её]|hamma\p{L}*|barcha\p{L}*|ҳамма\p{L}*|барча\p{L}*)$/u;
/** These say "everything" only of the memory itself: "the whole train thing" is one thing. */
const WHOLE = /^(?:every|whole|entire|ganze\p{L}*|komplett\p{L}*|весь|всю)$/u;
const MEMORY = /^(?:notes?|memory|memories|notiz\p{L}*|gedächtnis\p{L}*|erinnerung\p{L}*|память|замет\p{L}*)$/u;
const NOT = /^(?:not|never|dont|\p{L}+n't|nicht|nie|niemals|не|никогда|tashlama\p{L}*|yuborma\p{L}*|ташлама\p{L}*|юборма\p{L}*)$/u;

/** The most words between the two: "delete, please, all", and the other way round "alle Notizen über mich bitte löschen". */
const BETWEEN = { forgetFirst: 2, allFirst: 4 };

export const asksToForgetAll = (text: string): boolean => text.normalize('NFC').replace(APOSTROPHES, "'").toLowerCase().split(/[.!?;\n]+/).some(asksIn);

function asksIn(sentence: string): boolean {
  const words = sentence.match(/[\p{L}\p{N}']+/gu) ?? [];
  const meansAll = (word: string, at: number): boolean => ALL.test(word) || (WHOLE.test(word) && MEMORY.test(words[at + 1] ?? ''));
  return words.some(
    (verb, forget) =>
      FORGET.test(verb) &&
      words.some((word, all) => {
        const between = Math.abs(forget - all) - 1;
        if (!meansAll(word, all) || between > (forget < all ? BETWEEN.forgetFirst : BETWEEN.allFirst)) return false;
        // The negation stands before both, between them, or in German and Uzbek right behind.
        return !words.slice(Math.max(0, Math.min(forget, all) - 2), Math.max(forget, all) + 2).some((near) => NOT.test(near));
      }),
  );
}
