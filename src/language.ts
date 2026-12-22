/** The languages Rais writes in. */
export type Language = 'en' | 'de' | 'ru' | 'uz';

/** Short words that stand in nearly every sentence of one of these languages and in none of the others. */
const COMMON_WORDS: Record<'en' | 'de' | 'uz', ReadonlySet<string>> = {
  en: new Set('the and is of to for on with that was are not be by at from it this has will'.split(' ')),
  de: new Set('der die das und ist nicht wird für mit auf von den im ein eine zu bis noch wurde dem des sich keine es'.split(' ')),
  uz: new Set("va bilan uchun bu ham yoki kerak emas haqida har bir deb esa edi yo'q hali keyin bo'yicha bo'ldi bo'ladi".split(' ')),
};

/** The language a text is written in, judged by its alphabet and its most common words; English when nothing speaks for another. */
export function languageOf(text: string): Language {
  const cyrillic = (text.match(/\p{Script=Cyrillic}/gu) ?? []).length;
  if (cyrillic > (text.match(/\p{Script=Latin}/gu) ?? []).length) return /[ўқғҳ]/iu.test(text) ? 'uz' : 'ru';
  const words = text.toLowerCase().replace(/[’‘ʻʼ`]/g, "'").match(/[\p{L}']+/gu) ?? [];
  const count = (language: 'en' | 'de' | 'uz'): number => words.filter((word) => COMMON_WORDS[language].has(word)).length;
  const [en, de, uz] = [count('en'), count('de'), count('uz')];
  if (de > en && de >= uz) return 'de';
  return uz > en ? 'uz' : 'en';
}
