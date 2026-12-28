import { imageTypeOf } from '../model/files';
import type { CheckedPhoto, PictureType } from './types';

// Decides whether an uploaded picture may be stored and builds the file that is stored. The containers are written anew
// from the parts a decoder needs, so that no place, date, camera or comment stays in them, whatever the page sent. It
// proves structure and size, not that the pixels decode.

export const PHOTO_PIXELS = 512;
export const THUMB_PIXELS = 128;
export const MAX_PHOTO_BYTES = 200 * 1024;
export const MAX_THUMB_BYTES = 20 * 1024;
export const MAX_PICTURE_BYTES = MAX_PHOTO_BYTES + MAX_THUMB_BYTES;

export type PictureRefusal = 'large' | 'type' | 'pixels' | 'animation' | 'broken';

interface Rebuilt {
  bytes: Buffer;
  width: number;
  height: number;
}

type Rebuild = Rebuilt | 'broken' | 'animation';

/** Where the data of a JPEG scan ends: at the first marker that is no stuffed byte and no restart; null when none follows. */
function endOfScan(file: Buffer, from: number): number | null {
  for (let at = file.indexOf(0xff, from); at >= 0 && at + 1 < file.length; at = file.indexOf(0xff, at + 2)) {
    const next = file[at + 1]!;
    if (next !== 0x00 && (next < 0xd0 || next > 0xd7)) return at;
  }
  return null;
}

/** Whether a segment is filled exactly by tables, so that nothing else sits in it. */
function holdsTables(body: Buffer, sizeAt: (at: number) => number): boolean {
  let at = 0;
  while (at < body.length) at += sizeAt(at);
  return at === body.length;
}

/** Keeps the tables, the frame, the scans and the end; every application segment, comment and byte after the end goes. */
function rebuiltJpeg(file: Buffer): Rebuild {
  const kept: Buffer[] = [file.subarray(0, 2)];
  let frame: Omit<Rebuilt, 'bytes'> | null = null;
  let scans = 0;
  let at = 2;
  for (;;) {
    if (file[at] !== 0xff) return 'broken';
    while (file[at + 1] === 0xff) at += 1;
    const marker = file[at + 1];
    if (marker === 0xd9) {
      if (frame === null || scans === 0) return 'broken';
      return { ...frame, bytes: Buffer.concat([...kept, file.subarray(at, at + 2)]) };
    }
    if (marker === undefined || at + 4 > file.length) return 'broken';
    const end = at + 2 + file.readUInt16BE(at + 2);
    if (end < at + 4 || end > file.length) return 'broken';
    const body = file.subarray(at + 4, end);
    const segment = file.subarray(at, end);
    at = end;
    // Application segments and comments.
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) continue;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (frame !== null || body.length < 6 || body.length !== 6 + 3 * body[5]!) return 'broken';
      frame = { height: body.readUInt16BE(1), width: body.readUInt16BE(3) };
    } else if (marker === 0xdb) {
      if (!holdsTables(body, (from) => (body[from]! >> 4 === 0 ? 65 : 129))) return 'broken';
    } else if (marker === 0xc4) {
      if (!holdsTables(body, (from) => body.subarray(from + 1, from + 17).reduce((sum, count) => sum + count, 17))) return 'broken';
    } else if (marker === 0xdd) {
      if (body.length !== 2) return 'broken';
    } else if (marker !== 0xda || body.length !== 4 + 2 * (body[0] ?? 0)) {
      return 'broken';
    }
    kept.push(segment);
    if (marker !== 0xda) continue;
    const next = endOfScan(file, at);
    if (next === null) return 'broken';
    kept.push(file.subarray(at, next));
    at = next;
    scans += 1;
  }
}

function chunk(name: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(name, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
}

/** The size the first bytes of a lossy or a lossless WebP picture name. */
function webpPixels(name: string, body: Buffer): Omit<Rebuilt, 'bytes'> | null {
  if (name === 'VP8L') {
    if (body.length < 5 || body[0] !== 0x2f) return null;
    const bits = body.readUInt32LE(1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  // A key frame with its start code.
  if (body.length < 10 || (body[0]! & 1) !== 0 || body.readUIntBE(3, 3) !== 0x9d012a) return null;
  return { width: body.readUInt16LE(6) & 0x3fff, height: body.readUInt16LE(8) & 0x3fff };
}

/** Keeps the picture and its transparency under a new header; EXIF, XMP, the colour profile and every other chunk go. */
function rebuiltWebp(file: Buffer): Rebuild {
  const end = file.length < 12 ? Infinity : 8 + file.readUInt32LE(4);
  if (end > file.length) return 'broken';
  let canvas: Omit<Rebuilt, 'bytes'> | null = null;
  let alpha: Buffer | null = null;
  let image: { name: string; body: Buffer } | null = null;
  for (let at = 12; at < end; ) {
    if (at + 8 > end) return 'broken';
    const name = file.toString('latin1', at, at + 4);
    const length = file.readUInt32LE(at + 4);
    const next = at + 8 + length;
    if (next > end) return 'broken';
    const body = file.subarray(at + 8, next);
    at = next + (length % 2);
    if (name === 'ANIM' || name === 'ANMF') return 'animation';
    if (name === 'VP8X') {
      if (canvas !== null || body.length !== 10) return 'broken';
      if ((body[0]! & 0x02) !== 0) return 'animation';
      canvas = { width: body.readUIntLE(4, 3) + 1, height: body.readUIntLE(7, 3) + 1 };
    } else if (name === 'ALPH') {
      if (alpha !== null) return 'broken';
      alpha = body;
    } else if (name === 'VP8 ' || name === 'VP8L') {
      if (image !== null) return 'broken';
      image = { name, body };
    }
  }
  const pixels = image === null ? null : webpPixels(image.name, image.body);
  if (image === null || pixels === null) return 'broken';
  if (canvas !== null && (canvas.width !== pixels.width || canvas.height !== pixels.height)) return 'broken';
  // Separate transparency belongs to a lossy picture with the extended header alone.
  if (alpha !== null && (canvas === null || image.name !== 'VP8 ')) return 'broken';
  const parts = [chunk(image.name, image.body)];
  if (alpha !== null) {
    const header = Buffer.alloc(10);
    header[0] = 0x10;
    header.writeUIntLE(pixels.width - 1, 4, 3);
    header.writeUIntLE(pixels.height - 1, 7, 3);
    parts.unshift(chunk('VP8X', header), chunk('ALPH', alpha));
  }
  return { ...pixels, bytes: chunk('RIFF', Buffer.concat([Buffer.from('WEBP', 'latin1'), ...parts])) };
}

const REBUILD: Readonly<Record<PictureType, (file: Buffer) => Rebuild>> = { 'image/jpeg': rebuiltJpeg, 'image/webp': rebuiltWebp };

const isPictureType = (type: string | null): type is PictureType => type !== null && Object.hasOwn(REBUILD, type);

/** The files to store for an uploaded photo and thumbnail, or why they are refused. */
export function checkPicture(photo: Buffer, thumb: Buffer): CheckedPhoto | { refused: PictureRefusal } {
  if (photo.length > MAX_PHOTO_BYTES || thumb.length > MAX_THUMB_BYTES) return { refused: 'large' };
  const type = imageTypeOf(photo);
  if (!isPictureType(type) || imageTypeOf(thumb) !== type) return { refused: 'type' };
  const large = REBUILD[type](photo);
  if (typeof large === 'string') return { refused: large };
  const small = REBUILD[type](thumb);
  if (typeof small === 'string') return { refused: small };
  const is = ({ width, height }: Rebuilt, pixels: number): boolean => width === pixels && height === pixels;
  if (!is(large, PHOTO_PIXELS) || !is(small, THUMB_PIXELS)) return { refused: 'pixels' };
  return { photo: large.bytes, thumb: small.bytes, type };
}
