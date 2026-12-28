import { encodeJpeg } from '../../src/files/jpeg';

// Small real pictures made in the test, and the hidden data a camera or an editor puts in them. The WebP frames are
// the shortest ones a decoder reads: one colour, lossy or lossless.

/** A JPEG of one colour. */
export function jpeg(width: number, height = width): Buffer {
  return Buffer.from(encodeJpeg({ width, height, rgb: new Uint8Array(width * height * 3).fill(90) }, 80));
}

/** A JPEG segment: the marker, the length and the body. */
export function segment(marker: number, body: Buffer | string): Buffer {
  const data = Buffer.from(body);
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}

/** The segments right after the start of the file, where a camera puts EXIF. */
export const withSegments = (file: Buffer, ...segments: Buffer[]): Buffer => Buffer.concat([file.subarray(0, 2), ...segments, file.subarray(2)]);

export const exif = segment(0xe1, 'Exif\0\0GPSLatitude 52.5200 N, GPSLongitude 13.4050 E');
export const xmp = segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><photoshop:City>Berlin</photoshop:City></x:xmpmeta>');
export const comment = segment(0xfe, 'Taken at home');

/** Fields written bit by bit, the lowest bit first, as a lossless WebP holds them. */
function bits(...fields: [value: number, size: number][]): Buffer {
  const bytes: number[] = [];
  let at = 0;
  for (const [value, size] of fields) {
    for (let bit = 0; bit < size; bit += 1, at += 1) {
      if (at % 8 === 0) bytes.push(0);
      bytes[bytes.length - 1]! |= ((value >> bit) & 1) << (at % 8);
    }
  }
  return Buffer.from(bytes);
}

/** No transform, no cache, and for each of the five alphabets one symbol, so that no pixel takes a bit. */
function losslessData(green: number): Buffer {
  const one = (symbol: number): [number, number][] => [[1, 1], [0, 1], [1, 1], [symbol, 8]];
  return bits([0, 1], [0, 1], [0, 1], ...one(green), ...one(90), ...one(90), ...one(255), ...one(0));
}

/** The body of a lossless frame. */
export const lossless = (width: number, height = width): Buffer => Buffer.concat([Buffer.from([0x2f]), bits([width - 1, 14], [height - 1, 14], [0, 1], [0, 3]), losslessData(90)]);

/** The body of a lossy key frame: zeros decode as one flat colour. */
export function lossy(width: number, height = width): Buffer {
  const macroblocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  const header = Buffer.alloc(10);
  header.writeUIntLE((1 << 4) | ((macroblocks * 4 + 100) << 5), 0, 3);
  header.writeUIntBE(0x9d012a, 3, 3);
  header.writeUInt16LE(width, 6);
  header.writeUInt16LE(height, 8);
  return Buffer.concat([header, Buffer.alloc(macroblocks * 8 + 200)]);
}

/** The body of the transparency beside a lossy frame, itself packed losslessly. */
export const transparency = Buffer.concat([Buffer.from([1]), losslessData(200)]);

export function chunk(name: string, body: Buffer | string): Buffer {
  const data = Buffer.from(body);
  const head = Buffer.alloc(8);
  head.write(name, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
}

/** The extended header: flags and the size of the canvas. */
export function extended(flags: number, width: number, height = width): Buffer {
  const body = Buffer.alloc(10);
  body[0] = flags;
  body.writeUIntLE(width - 1, 4, 3);
  body.writeUIntLE(height - 1, 7, 3);
  return chunk('VP8X', body);
}

export const webp = (...chunks: Buffer[]): Buffer => chunk('RIFF', Buffer.concat([Buffer.from('WEBP'), ...chunks]));

export const losslessWebp = (width: number, height = width): Buffer => webp(chunk('VP8L', lossless(width, height)));
export const lossyWebp = (width: number, height = width): Buffer => webp(chunk('VP8 ', lossy(width, height)));
