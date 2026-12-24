/** The old faces Rais never signs with (D-117), each with its skin tone, variation selector and joined parts. */
const FACE = '[\u{1F474}\u{1F475}\u{1F9D3}\u{1F473}][\u{1F3FB}-\u{1F3FF}]?\\uFE0F?(?:\\u200D\\p{Extended_Pictographic}[\u{1F3FB}-\u{1F3FF}]?\\uFE0F?)*';
const FACES = `${FACE}(?:[ \\t]*${FACE})*`;
const WITH_SPACE = new RegExp(`([ \\t]*)(?:(\\*\\*|__|[*_])${FACES}\\2|${FACES})([ \\t]*)`, 'gu');

/** An answer of the model without old faces, and without the space each leaves over. */
export function withoutOldFaces(text: string): string {
  return text.replace(WITH_SPACE, (match: string, before: string, _marker: string | undefined, after: string, at: number) => {
    const previous = text[at - 1];
    if (previous === undefined || previous === '\n') return before;
    const next = text.slice(at + match.length);
    if (before === '') return /[*_~([{"'“„«]/.test(previous) ? '' : after;
    return after !== '' || /^[\p{L}\p{N}]/u.test(next) ? ' ' : '';
  });
}
