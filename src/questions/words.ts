import { questionCopy } from '../copy';
import { APOSTROPHES } from '../notes/said';

// Whether the person's own words ask to change a question of theirs, in the languages Rais answers in. It decides only
// in a turn that holds words of other people, such as their answers. A sentence missed here only makes Rais ask.

export type QuestionChange = 'close' | 'send_again' | 'withdraw';

const starts = (pattern: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})`, 'iu');

/** "the", "my", "the last", "Timur's": what may stand between the verb and the word for a question. */
const WHICH = "(?:(?:the|this|that|my|our|your|die|diese|meine|unsere|deine|этот|тот|мой|наш)\\s+)?(?:(?:last|first|other|second|new|old|whole|letzte|erste|andere|neue|alte|последний|первый|другой|новый|[\\p{L}]+'s)\\s+)?";

/**
 * Closing takes a sentence that asks for it, verb and object: a word such as "closing" or "end" stands in too many other
 * sentences, such as one about a closing time.
 */
const CLOSE = [
  // close the question, close it, close that one, stop asking, stop the question
  `(?:close|end|finish|stop)\\s+(?:${WHICH}questions?|it|(?:this|that) one|(?:this|that)(?=\\s*(?:$|[.!?,;]|now|please)))(?!\\p{L})`,
  'stop asking',
  // schließ die Frage, die Frage bitte schließen
  `(?:schlie(?:ß|ss)e?|beende|stopp?e?)\\s+(?:${WHICH}frage|sie|es)(?!\\p{L})`,
  '(?:frage|sie)\\s+(?:(?:bitte|jetzt|doch|nun)\\s+)?(?:schlie(?:ß|ss)en|beenden|zumachen)',
  // закрой вопрос, вопрос можно закрыть, хватит спрашивать
  `(?:закрой(?:те)?|закрывай(?:те)?|закрыть|заверши(?:те|ть)?|останови(?:те|ть)?)\\s+(?:${WHICH}вопрос|его)(?!\\p{L})`,
  'вопрос\\s+(?:можно\\s+|пора\\s+)?(?:закрыть|закрывай(?:те)?|закрой(?:те)?)',
  '(?:хватит|перестань(?:те)?)\\s+спрашивать',
  // savolni yop, саволни тугат; "yopma" and "yopib qo'yma" say not to
  "(?:savolni|uni|buni|саволни|уни|буни)\\s+(?:yop|tugat|ёп|тугат)(?!(?:ib\\s+qo'y)?ma|ма)",
].join('|');

const ASKS: Readonly<Record<QuestionChange, RegExp>> = {
  close: starts(CLOSE),
  send_again: starts("again|resend|re-send|retry|erneut|nochmal|noch ?mal|wieder|снова|ещ[её] раз|повтор|qayta|yana|қайта|яна"),
  withdraw: starts("withdraw|delet|remov|take (?:it |that |the question )?back|zur(?:ü|ue)ck|l(?:ö|oe)sch|entfern|отозв|отзов|отзыв|удал|убер|убрат|o'chir|bekor|qaytarib ol|ўчир|бекор|қайтариб ол"),
};

/** A clause with one of these says not to close: "don't close it", "schließ die Frage nicht", "не закрывай вопрос". */
const NOT = /(?<![\p{L}\p{N}])(?:not|never|cannot|dont|\p{L}+n't|nicht|nie|niemals|не|нельзя|emas|эмас)(?![\p{L}\p{N}])/iu;

export function asksToChange(text: string, change: QuestionChange): boolean {
  const words = text.normalize('NFC').replace(APOSTROPHES, "'");
  if (change !== 'close') return ASKS[change].test(words);
  return words.split(/[.!?;,:\n]+/u).some((clause) => ASKS.close.test(clause) && !NOT.test(clause));
}

const HEAD = `${questionCopy.sign} ${questionCopy.label} `;
/** The whole first line of the message that ends a question. Nothing stored names that message, so its line does. */
const END = `${HEAD}${questionCopy.fromYou}`;
/** The first line of a question in a person's chat, and the mention of one. */
const FROM = new RegExp(`^${HEAD}${questionCopy.from} (?!you(?!\\p{L}))`, 'mu');
/** The mention of several. */
const WAITING = new RegExp(`^${questionCopy.sign} ${questionCopy.waiting(0).replace('0', '\\d+')}$`, 'mu');

/**
 * What a message of Rais that a person replies to holds of other people: `answers` for the end of a question, `question`
 * for a line that quotes one, such as the daily mention or the question itself.
 */
export function quotesOthers(text: string): 'answers' | 'question' | null {
  if (text.split('\n', 1)[0] === END) return 'answers';
  return FROM.test(text) || WAITING.test(text) ? 'question' : null;
}
