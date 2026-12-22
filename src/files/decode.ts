// Bytes of a text file to characters.

/**
 * UTF-16 when a byte order mark says so, UTF-8 when the bytes are valid UTF-8, else one of the two Windows code pages.
 * The code page follows from how the bytes above 0xBF stand: a Cyrillic word in windows-1251 is a run of them, while
 * windows-1252 has them alone between ASCII letters ("Müller"). At least half of them next to another one means Cyrillic.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder(looksCyrillic(bytes) ? 'windows-1251' : 'windows-1252').decode(bytes);
  }
}

function looksCyrillic(bytes: Uint8Array): boolean {
  let letters = 0;
  let inRuns = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i]! < 0xc0) continue;
    letters += 1;
    if ((bytes[i - 1] ?? 0) >= 0xc0 || (bytes[i + 1] ?? 0) >= 0xc0) inRuns += 1;
  }
  return letters > 0 && inRuns * 2 >= letters;
}
