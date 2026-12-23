import { APOSTROPHES } from './said';

// Whether the person's own words ask to forget everything Rais noted about them, in the languages he answers in. Every
// word of the sentence has to belong to such a request: "delete all but one" or "forget it, all good" holds a word that
// does not. A sentence refused here by mistake only makes Rais ask.

const FORGET =
  /^(?:forget|delete|erase|remove|clear|wipe|vergiss|vergessen|l[öo]sch(?:e|en)?|entferne?n?|забудь(?:те)?|забыть|удали(?:те|ть)?|сотри(?:те)?|стереть|очисти(?:те|ть)?|unut(?:ing|gin|ib)?|o'?chir(?:ing|gin|ib)?|tozala(?:ng|gin|b)?|унут(?:инг|гин|иб)?|ўчир(?:инг|гин|иб)?|тозала(?:нг|гин|б)?)$/u;
const ALL = /^(?:all|everything|alle[sn]?|вс[её]|hamma(?:si|sini)?|barcha(?:si|sini)?|ҳамма(?:си|сини)?|барча(?:си|сини)?)$/u;
/** These say "everything" only of the memory itself: "the whole train thing" is one thing. */
const WHOLE = /^(?:every|whole|entire|ganze[sn]?|komplette[sn]?|весь|всю)$/u;
const MEMORY = /^(?:notes?|memory|memories|notiz(?:en)?|gedächtnis|erinnerung(?:en)?|память|заметк[аиу]|eslatma(?:lar)?(?:ni|ing|ingni|im|imni)?|xotira(?:ng|ngni|ngizni|ni)?|эслатма(?:лар)?(?:ни)?|хотира(?:нг|нгни|нгизни|ни)?)$/u;
/** Courtesy, and what ties the words above together. */
const BESIDE =
  /^(?:please|now|thanks?|danke|спасибо|rahmat|раҳмат|narsa(?:ni|larni)?|нарса(?:ни|ларни)?|yes|ok|okay|hi|hey|rais|the|of|my|your|about|me|from|bitte|jetzt|ja|hallo|über|mich|von|mir|meine?[nr]?|deine?[nr]?|das|die|пожалуйста|да|привет|раис|обо|мне|про|меня|мои|свою|твою|о|iltimos|ha|salom|men|haqimda|haqimdagi|mening|tashla(?:ng|gin)?|yubor(?:ing|gin)?|илтимос|ҳа|салом|мен|ҳақимда|ҳақимдаги|менинг|ташла(?:нг|гин)?|юбор(?:инг|гин)?)$/u;
/** Turns of phrase that belong to the request only as a whole: "you forget everything" is a complaint. */
const PHRASES =
  /(?<![\p{L}'])(?:(?:can|could|would|will) you|(?:that )?you (?:know|knew|noted|remember|remembered|saved|have)|(?:that )?i(?:'ve| have)? (?:told|said to) you|was du (?:(?:alles )?(?:über mich|von mir) )?(?:alles )?(?:weißt|weisst|notiert hast)|(?:kannst|könntest) du|что (?:(?:ты|вы) )?(?:(?:обо мне|про меня) )?(?:знаешь|знаете|запомнил|запомнили)|bilgan(?:lar)?ing(?:iz)?ni|билган(?:лар)?инг(?:из)?ни)(?![\p{L}'])/gu;

export const asksToForgetAll = (text: string): boolean => text.normalize('NFC').replace(APOSTROPHES, "'").toLowerCase().split(/[.!?;\n]+/).some(asksIn);

function asksIn(sentence: string): boolean {
  const words = sentence.replace(PHRASES, ' ').match(/[\p{L}\p{N}']+/gu) ?? [];
  const verb = words.findIndex((word) => FORGET.test(word));
  const all = words.findIndex((word, at) => ALL.test(word) || (WHOLE.test(word) && MEMORY.test(words[at + 1] ?? '')));
  if (verb === -1 || all === -1) return false;
  // "All clear" says that everything is fine.
  if (words[verb] === 'clear' && all < verb) return false;
  return words.every((word) => [FORGET, ALL, WHOLE, MEMORY, BESIDE].some((known) => known.test(word)));
}
