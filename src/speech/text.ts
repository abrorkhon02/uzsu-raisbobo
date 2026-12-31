const LETTERS: Readonly<Record<string, string>> = { ö: 'oʻ', Ö: 'Oʻ', ğ: 'gʻ', Ğ: 'Gʻ', ş: 'sh', Ş: 'Sh', ç: 'ch', Ç: 'Ch' };

/**
 * The Uzbek model writes the new alphabet; this is the text as people write it: `ö ğ ş ç` as `oʻ gʻ sh ch`, a
 * capital digraph in capitals inside a word written in capitals. For Uzbek text only: German keeps its `ö`.
 */
export function uzbekLetters(text: string): string {
  return text.normalize('NFC').replace(/[öÖğĞşŞçÇ]/gu, (letter: string, at: number, all: string) => {
    const plain = LETTERS[letter]!;
    if (letter !== 'Ş' && letter !== 'Ç') return plain;
    const next = all[at + 1] ?? '';
    const before = all[at - 1] ?? '';
    const capitals = /\p{Lu}/u.test(next) || (!/\p{L}/u.test(next) && /\p{Lu}/u.test(before));
    return capitals ? plain.toUpperCase() : plain;
  });
}
