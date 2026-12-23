import { nameWords } from '../text';

/** Russian and Uzbek Cyrillic as the Latin spelling people use for the same name. */
const CYRILLIC: Readonly<Record<string, string>> = {
  а: 'a', б: 'b', в: 'v', г: 'g', ғ: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', қ: 'q', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p',
  р: 'r', с: 's', т: 't', у: 'u', ў: 'o', ф: 'f', х: 'x', ҳ: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Spellings of one sound, brought to one: Xurshid, Khurshid and Хуршид; Aliyeva and Алиева; Juraev and Zhuraev. */
const ONE_SPELLING: readonly (readonly [RegExp, string])[] = [
  [/kh|x/g, 'h'],
  [/zh|dj/g, 'j'],
  [/q/g, 'k'],
  [/w/g, 'v'],
  [/ye/g, 'e'],
  [/y/g, 'i'],
];
/** Double letters are one only from this many letters on: in a short word they tell names apart, as in "room" and "Roman". */
const DOUBLES_FROM = 5;

/** The words of a name as typed, in Latin letters. */
const latinWords = (name: string): string[] =>
  nameWords(
    name
      .normalize('NFC')
      .toLowerCase()
      .replace(/ß/g, 'ss')
      .replace(/ı/g, 'i')
      .replace(/[а-яёғқўҳ]/g, (letter) => CYRILLIC[letter] ?? letter),
  );

function oneSpelling(word: string): string {
  const spelling = ONE_SPELLING.reduce((text, [from, to]) => text.replace(from, to), word);
  return word.length < DOUBLES_FROM ? spelling : spelling.replace(/(\p{L})\1+/gu, '$1');
}

/** A name or a query ready to compare: its words as spelled and in the one spelling of every sound. */
type Spelled = readonly [plain: readonly string[], folded: readonly string[]];

const KEPT_MAX = 5000;
const kept = new Map<string, Spelled>();
function spelled(name: string): Spelled {
  let words = kept.get(name);
  if (words === undefined) {
    const plain = latinWords(name);
    words = [plain, plain.map(oneSpelling)];
    if (kept.size >= KEPT_MAX) kept.clear();
    kept.set(name, words);
  }
  return words;
}

/** One text for every spelling of a name. */
export const foldedName = (name: string): string => spelled(name)[1].join('-');

/** Whether `typed` becomes `word` with at most `max` letters changed, added, left out or swapped with the next. */
function within(typed: string, word: string, max: number): boolean {
  if (Math.abs(typed.length - word.length) > max) return false;
  let before: number[] = [];
  let last = Array.from({ length: word.length + 1 }, (_, index) => index);
  for (let i = 1; i <= typed.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= word.length; j += 1) {
      const same = typed[i - 1] === word[j - 1];
      let cost = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + (same ? 0 : 1));
      if (i > 1 && j > 1 && typed[i - 1] === word[j - 2] && typed[i - 2] === word[j - 1]) cost = Math.min(cost, before[j - 2]! + 1);
      row.push(cost);
    }
    before = last;
    last = row;
  }
  return last[word.length]! <= max;
}

/** Whether a word of a name starts with the typed one, up to a small mistake: one from four letters on, two from eight. A word with a digit is never mistaken: 2025 is not 2026. */
function nearly(typed: string, word: string): boolean {
  if (word.startsWith(typed)) return true;
  if (/\d/.test(typed) || /\d/.test(word)) return false;
  const max = typed.length >= 8 ? 2 : typed.length >= 4 ? 1 : 0;
  if (max === 0) return false;
  for (let length = typed.length - max; length <= typed.length + max; length += 1) {
    if (length <= word.length && within(typed, word.slice(0, length), max)) return true;
  }
  return false;
}

/** How a query fits a name: 0 its start, 1 the start of its words, 2 anywhere in it, 3 with a typing mistake; null not at all. */
function fit(typed: readonly string[], words: readonly string[]): number | null {
  const query = typed.join(' ');
  const name = words.join(' ');
  if (name.startsWith(query)) return 0;
  if (typed.every((part) => words.some((word) => word.startsWith(part)))) return 1;
  if (name.includes(query)) return 2;
  return typed.every((part) => words.some((word) => nearly(part, word))) ? 3 : null;
}

/**
 * The best fit of a query over the names one thing goes by, the lowest first: twice what `fit` counts, one more when only
 * the sound fits, so a match as typed comes before the same kind of match by sound. Null when it fits none, and for a
 * query without a letter or digit.
 */
export function bestFit(query: string, names: readonly string[]): number | null {
  const typed = spelled(query);
  if (typed[0].length === 0) return null;
  const fits = names.flatMap((name) => {
    const words = spelled(name);
    return ([0, 1] as const).flatMap((sound) => {
      const found = fit(typed[sound], words[sound]);
      return found === null ? [] : [found * 2 + sound];
    });
  });
  return fits.length === 0 ? null : Math.min(...fits);
}

/** Whether a query is the start of one of these names, as typed or by sound. */
export function startsOne(query: string, names: readonly string[]): boolean {
  const best = bestFit(query, names);
  return best !== null && best <= 1;
}
