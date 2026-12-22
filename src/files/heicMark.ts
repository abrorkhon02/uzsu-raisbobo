/** Brands of files whose pictures are packed with HEVC, the one packing that is read here. AVIF has others. */
const HEIC_BRANDS = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx'];
/** Most bytes of the first box that are looked at; it lists a few brands of four bytes. */
const MAX_BRAND_BYTES = 256;

/** Whether the bytes start like a HEIC file, by the brands its first box names; the name of the file says nothing. */
export function isHeic(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, MAX_BRAND_BYTES));
  if (head.length < 16 || head.toString('latin1', 4, 8) !== 'ftyp') return false;
  const end = Math.min(head.length, head.readUInt32BE(0));
  // The main brand, four bytes of version, then the other brands.
  for (let at = 8; at + 4 <= end; at += at === 8 ? 8 : 4) if (HEIC_BRANDS.includes(head.toString('latin1', at, at + 4))) return true;
  return false;
}
