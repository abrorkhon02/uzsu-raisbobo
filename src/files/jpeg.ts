// Writes a picture as a baseline JPEG, all three colour channels in full size. Nothing but pixels goes in, so nothing but
// pixels comes out. The tables are those of the JPEG standard (ITU T.81, Annex K).

/** Order in which the 64 values of a block are written. */
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];
const LUMA_STEPS = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const COLOUR_STEPS = [17, 18, 24, 47, 18, 21, 26, 66, 24, 26, 56, 99, 47, 66, 99, 99];

/** A Huffman table: how many codes there are of each length from 1 to 16, and what they stand for. */
interface Huffman {
  counts: number[];
  symbols: number[];
}
const hex = (text: string): number[] => [...Buffer.from(text.replaceAll(' ', ''), 'hex')];
const DC: Huffman = { counts: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], symbols: hex('000102030405060708090a0b') };
const AC: Huffman = {
  counts: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
  symbols: hex(
    '01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a' +
      '535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9ca' +
      'd2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa',
  ),
};

/** Code and length of every symbol. */
function codesOf({ counts, symbols }: Huffman): { code: Uint16Array; length: Uint8Array } {
  const code = new Uint16Array(256);
  const length = new Uint8Array(256);
  let next = 0;
  let at = 0;
  counts.forEach((count, index) => {
    for (let i = 0; i < count; i += 1) {
      const symbol = symbols[at]!;
      code[symbol] = next;
      length[symbol] = index + 1;
      next += 1;
      at += 1;
    }
    next <<= 1;
  });
  return { code, length };
}
const DC_CODES = codesOf(DC);
const AC_CODES = codesOf(AC);

/** Quantization steps in block order for a quality from 1 to 100. */
function stepsFor(quality: number): { luma: number[]; colour: number[] } {
  const scale = quality < 50 ? 5000 / quality : 200 - quality * 2;
  const scaled = (step: number): number => Math.min(255, Math.max(1, Math.floor((step * scale + 50) / 100)));
  const colour = (at: number): number => ((at >> 3) < 4 && (at & 7) < 4 ? COLOUR_STEPS[(at >> 3) * 4 + (at & 7)]! : 99);
  return { luma: LUMA_STEPS.map(scaled), colour: LUMA_STEPS.map((_, at) => scaled(colour(at))) };
}

/** The cosine transform of a line of eight values, by frequency, then by place. */
const COSINES = Float32Array.from({ length: 64 }, (_, at) => {
  const frequency = at >> 3;
  return (frequency === 0 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos(((2 * (at & 7) + 1) * frequency * Math.PI) / 16);
});

/** Bytes that grow as they are written. */
class Output {
  private bytes = Buffer.allocUnsafe(1 << 20);
  private length = 0;
  private bits = 0;
  private held = 0;

  byte(value: number): void {
    if (this.length === this.bytes.length) this.bytes = Buffer.concat([this.bytes], this.bytes.length * 2);
    this.bytes[this.length] = value;
    this.length += 1;
  }

  /** A marker segment with its length. */
  segment(marker: number, body: readonly number[]): void {
    const size = body.length + 2;
    for (const value of [0xff, marker, size >> 8, size & 255, ...body]) this.byte(value);
  }

  /** The lowest `length` bits of a value, at most 16. */
  put(value: number, length: number): void {
    this.bits = (this.bits << length) | (value & ((1 << length) - 1));
    this.held += length;
    while (this.held >= 8) {
      this.held -= 8;
      const byte = (this.bits >> this.held) & 255;
      this.byte(byte);
      // 0xff starts a marker, so one among the data is followed by a zero.
      if (byte === 0xff) this.byte(0);
    }
  }

  finish(): Uint8Array {
    this.put(0x7f, 7);
    this.byte(0xff);
    this.byte(0xd9);
    // A copy of its own size: the bytes go on to another thread, and a view would take its whole buffer along.
    return new Uint8Array(this.bytes.subarray(0, this.length));
  }
}

/** Room for the block being written, kept from one to the next: a photo has some 200,000. */
const lines = new Float32Array(64);
const values = new Int32Array(64);

/** One 8x8 block: transformed, rounded to the steps and written. Returns its mean, from which the next block of the channel is told. */
function writeBlock(out: Output, block: Float32Array, steps: readonly number[], lastMean: number): number {
  for (let y = 0; y < 8; y += 1) {
    for (let u = 0; u < 8; u += 1) {
      let sum = 0;
      for (let x = 0; x < 8; x += 1) sum += block[y * 8 + x]! * COSINES[u * 8 + x]!;
      lines[y * 8 + u] = sum;
    }
  }
  for (let v = 0; v < 8; v += 1) {
    for (let u = 0; u < 8; u += 1) {
      let sum = 0;
      for (let y = 0; y < 8; y += 1) sum += lines[y * 8 + u]! * COSINES[v * 8 + y]!;
      values[v * 8 + u] = Math.round(sum / steps[v * 8 + u]!);
    }
  }
  const bitsOf = (value: number): number => 32 - Math.clz32(Math.abs(value));
  const write = (codes: typeof DC_CODES, zeros: number, value: number): void => {
    const size = bitsOf(value);
    const symbol = zeros * 16 + size;
    out.put(codes.code[symbol]!, codes.length[symbol]!);
    if (size > 0) out.put(value < 0 ? value - 1 : value, size);
  };
  const mean = values[0]!;
  write(DC_CODES, 0, mean - lastMean);
  let zeros = 0;
  for (let at = 1; at < 64; at += 1) {
    const value = values[ZIGZAG[at]!]!;
    if (value === 0) {
      zeros += 1;
      continue;
    }
    for (; zeros > 15; zeros -= 16) out.put(AC_CODES.code[0xf0]!, AC_CODES.length[0xf0]!);
    write(AC_CODES, zeros, value);
    zeros = 0;
  }
  if (zeros > 0) out.put(AC_CODES.code[0]!, AC_CODES.length[0]!);
  return mean;
}

/** A picture of three bytes a pixel, red, green and blue, without gaps between its lines. */
export interface Pixels {
  width: number;
  height: number;
  rgb: Uint8Array;
}

/** The picture as a JPEG of a quality from 1 to 100. */
export function encodeJpeg({ width, height, rgb }: Pixels, quality: number): Uint8Array {
  const out = new Output();
  const { luma, colour } = stepsFor(quality);
  const inOrder = (steps: readonly number[]): number[] => ZIGZAG.map((at) => steps[at]!);
  out.byte(0xff);
  out.byte(0xd8);
  out.segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  out.segment(0xdb, [0, ...inOrder(luma), 1, ...inOrder(colour)]);
  out.segment(0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  out.segment(0xc4, [0x00, ...DC.counts, ...DC.symbols, 0x10, ...AC.counts, ...AC.symbols]);
  out.segment(0xda, [3, 1, 0, 2, 0, 3, 0, 0, 63, 0]);

  const channels = [new Float32Array(64), new Float32Array(64), new Float32Array(64)] as const;
  const means = [0, 0, 0];
  for (let top = 0; top < height; top += 8) {
    for (let left = 0; left < width; left += 8) {
      for (let at = 0; at < 64; at += 1) {
        // Past the edge the last line and column are repeated.
        const y = Math.min(height - 1, top + (at >> 3));
        const from = (y * width + Math.min(width - 1, left + (at & 7))) * 3;
        const r = rgb[from]!;
        const g = rgb[from + 1]!;
        const b = rgb[from + 2]!;
        channels[0][at] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
        channels[1][at] = -0.168736 * r - 0.331264 * g + 0.5 * b;
        channels[2][at] = 0.5 * r - 0.418688 * g - 0.081312 * b;
      }
      channels.forEach((block, channel) => (means[channel] = writeBlock(out, block, channel === 0 ? luma : colour, means[channel]!)));
    }
  }
  return out.finish();
}
