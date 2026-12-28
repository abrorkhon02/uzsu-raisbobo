import { describe, expect, it } from 'vitest';
import { checkPicture } from '../../src/pictures/check';
import type { CheckedPhoto } from '../../src/pictures/types';
import { decodeJpeg } from '../helpers/jpeg';
import { chunk, comment, exif, extended, jpeg, lossless, losslessWebp, lossy, lossyWebp, segment, transparency, webp, withSegments, xmp } from '../helpers/pictures';

const PHOTO = jpeg(512);
const THUMB = jpeg(128);
/** What is stored of the two clean JPEGs. */
const clean = () => checkPicture(PHOTO, THUMB);
const BROKEN = { refused: 'broken' };

/** The files that would be stored; fails on a refusal. */
function stored(photo: Buffer, thumb: Buffer): CheckedPhoto {
  const checked = checkPicture(photo, thumb);
  if ('refused' in checked) throw new Error(`refused: ${checked.refused}`);
  return checked;
}

/** How often a marker stands in the file. */
const markers = (file: Buffer, marker: number): number => file.toString('latin1').split(`\xff${String.fromCharCode(marker)}`).length - 1;

/** The JPEG with the frame segment twice. */
function twoFrames(file: Buffer): Buffer {
  const at = file.indexOf(Buffer.from([0xff, 0xc0]));
  const end = at + 2 + file.readUInt16BE(at + 2);
  return Buffer.concat([file.subarray(0, end), file.subarray(at)]);
}

/** The same JPEG made longer by comments to exactly this many bytes. */
function paddedTo(file: Buffer, bytes: number): Buffer {
  const comments: Buffer[] = [];
  for (let left = bytes - file.length; left > 0; ) {
    const body = Math.min(left - 4, left > 60_004 ? 60_000 : left);
    comments.push(segment(0xfe, Buffer.alloc(body)));
    left -= body + 4;
  }
  return withSegments(file, ...comments);
}

/** The JPEG with other bytes in place of the segment that starts with this marker. */
function replaced(file: Buffer, marker: number, change: (body: Buffer) => Buffer, as = marker): Buffer {
  const at = file.indexOf(Buffer.from([0xff, marker]));
  const end = at + 2 + file.readUInt16BE(at + 2);
  return Buffer.concat([file.subarray(0, at), segment(as, change(file.subarray(at + 4, end))), file.subarray(end)]);
}

describe('a JPEG picture', () => {
  it('is stored as a picture of the same pixels, with tables, frame and scan alone', () => {
    const { photo, thumb, type } = stored(PHOTO, THUMB);

    expect(type).toBe('image/jpeg');
    expect(decodeJpeg(PHOTO).markers).toEqual(['e0', 'db', 'c0', 'c4', 'da']);
    expect(decodeJpeg(photo).markers).toEqual(['db', 'c0', 'c4', 'da']);
    expect(decodeJpeg(photo).at(300, 200)).toEqual(decodeJpeg(PHOTO).at(300, 200));
    expect(decodeJpeg(thumb)).toMatchObject({ width: 128, height: 128 });
  });

  it('loses the EXIF place data, of the thumbnail too', () => {
    const files = stored(withSegments(PHOTO, exif), withSegments(THUMB, exif));

    expect(files).toEqual(clean());
    expect([files.photo.includes('GPSLatitude'), files.thumb.includes('GPSLatitude')]).toEqual([false, false]);
  });

  it('loses the XMP data', () => {
    expect(stored(withSegments(PHOTO, xmp), THUMB).photo.includes('Berlin')).toBe(false);
  });

  it('loses comments', () => {
    expect(stored(withSegments(PHOTO, comment), THUMB).photo.includes('Taken at home')).toBe(false);
  });

  it('loses whatever follows its end', () => {
    const { photo } = stored(Buffer.concat([PHOTO, Buffer.from('a second picture with its place')]), THUMB);

    expect(photo.includes('its place')).toBe(false);
    expect(photo.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
  });

  it('keeps every scan of a progressive picture', () => {
    const scan = PHOTO.subarray(PHOTO.indexOf(Buffer.from([0xff, 0xda])), PHOTO.length - 2);
    const twice = Buffer.concat([PHOTO.subarray(0, -2), scan, Buffer.from([0xff, 0xd9])]);
    const progressive = replaced(twice, 0xc0, (body) => body, 0xc2);

    const { photo } = stored(progressive, THUMB);

    expect([markers(photo, 0xc2), markers(photo, 0xda)]).toEqual([1, 2]);
  });

  it.each([
    ['inside its first table', PHOTO.subarray(0, 40)],
    ['inside its scan', PHOTO.subarray(0, PHOTO.length - 100)],
    ['just before its end', PHOTO.subarray(0, PHOTO.length - 2)],
    ['right after its start', PHOTO.subarray(0, 3)],
  ])('is refused when cut off %s', (_where, cut) => {
    expect(checkPicture(cut, THUMB)).toEqual(BROKEN);
  });

  it.each([
    ['its end alone', Buffer.from([0xff, 0xd8, 0xff, 0xd9])],
    ['no scan', Buffer.concat([PHOTO.subarray(0, PHOTO.indexOf(Buffer.from([0xff, 0xda]))), Buffer.from([0xff, 0xd9])])],
    ['two frames', twoFrames(PHOTO)],
  ])('is refused with %s', (_what, file) => {
    expect(checkPicture(file, THUMB)).toEqual(BROKEN);
  });

  it.each([
    ['a quantization table', 0xdb],
    ['a Huffman table', 0xc4],
    ['the frame', 0xc0],
    ['the scan header', 0xda],
  ])('is refused with bytes tucked into %s', (_where, marker) => {
    const file = replaced(PHOTO, marker, (body) => Buffer.concat([body, Buffer.from('GPS 52.52 13.40')]));

    expect(checkPicture(file, THUMB)).toEqual(BROKEN);
  });

  it('is refused with a segment of a kind no camera or canvas writes', () => {
    expect(checkPicture(withSegments(PHOTO, segment(0xf7, 'hidden')), THUMB)).toEqual(BROKEN);
  });

  it('is refused when it is a lossless JPEG', () => {
    expect(checkPicture(replaced(PHOTO, 0xc0, (body) => body, 0xc3), THUMB)).toEqual(BROKEN);
  });
});

describe('a WebP picture', () => {
  it.each([
    ['lossy', lossyWebp],
    ['lossless', losslessWebp],
  ])('is stored as it is when %s and clean', (_kind, make) => {
    expect(checkPicture(make(512), make(128))).toEqual({ photo: make(512), thumb: make(128), type: 'image/webp' });
  });

  it('keeps the transparency of a lossy picture', () => {
    const made = (size: number) => webp(extended(0x10, size), chunk('ALPH', transparency), chunk('VP8 ', lossy(size)));

    expect(checkPicture(made(512), made(128))).toEqual({ photo: made(512), thumb: made(128), type: 'image/webp' });
  });

  it('loses EXIF, XMP, the colour profile and unknown chunks', () => {
    const tagged = (size: number) =>
      webp(extended(0x2c, size), chunk('ICCP', 'profile of my camera'), chunk('VP8 ', lossy(size)), chunk('EXIF', 'GPSLatitude 52.52'), chunk('XMP ', '<City>Berlin</City>'), chunk('MINE', 'at home'));

    expect(checkPicture(tagged(512), tagged(128))).toEqual({ photo: lossyWebp(512), thumb: lossyWebp(128), type: 'image/webp' });
  });

  it('loses whatever follows its end', () => {
    expect(checkPicture(Buffer.concat([lossyWebp(512), Buffer.from('GPSLatitude 52.52')]), lossyWebp(128))).toMatchObject({ photo: lossyWebp(512) });
  });

  it.each([
    ['by its flag', webp(extended(0x02, 512), chunk('VP8 ', lossy(512)))],
    ['by an animation chunk', webp(chunk('ANIM', Buffer.alloc(6)), chunk('VP8 ', lossy(512)))],
    ['by a frame chunk', webp(chunk('ANMF', Buffer.alloc(24)), chunk('VP8 ', lossy(512)))],
  ])('is refused as animated %s', (_how, file) => {
    expect(checkPicture(file, lossyWebp(128))).toEqual({ refused: 'animation' });
  });

  it.each([
    ['its last byte missing', lossyWebp(512).subarray(0, -1)],
    ['a chunk longer than the file', webp(chunk('VP8 ', lossy(512)).subarray(0, -10))],
    ['half a chunk header', webp(chunk('VP8 ', lossy(512)), Buffer.from('EXIF'))],
    ['a frame shorter than its header', webp(chunk('VP8 ', lossy(512).subarray(0, 9)))],
    ['a lossless frame shorter than its header', webp(chunk('VP8L', lossless(512).subarray(0, 4)))],
  ])('is refused when cut off, with %s', (_how, file) => {
    expect(checkPicture(file, lossyWebp(128))).toEqual(BROKEN);
  });

  it.each([
    ['no frame', webp(extended(0, 512))],
    ['two frames', webp(chunk('VP8 ', lossy(512)), chunk('VP8 ', lossy(512)))],
    ['two extended headers', webp(extended(0, 512), extended(0, 512), chunk('VP8 ', lossy(512)))],
    ['two transparencies', webp(extended(0x10, 512), chunk('ALPH', transparency), chunk('ALPH', transparency), chunk('VP8 ', lossy(512)))],
    ['transparency beside a lossless frame', webp(extended(0x10, 512), chunk('ALPH', transparency), chunk('VP8L', lossless(512)))],
    ['transparency without an extended header', webp(chunk('ALPH', transparency), chunk('VP8 ', lossy(512)))],
    ['a canvas of another size than the frame', webp(extended(0, 1024), chunk('VP8 ', lossy(512)))],
    ['a frame that is no key frame', webp(chunk('VP8 ', Buffer.concat([Buffer.from([1]), lossy(512).subarray(1)])))],
  ])('is refused with %s', (_what, file) => {
    expect(checkPicture(file, lossyWebp(128))).toEqual(BROKEN);
  });
});

describe('what is accepted as a picture', () => {
  it.each([
    ['a photo one pixel small', jpeg(511), THUMB],
    ['a photo one pixel large', jpeg(513), THUMB],
    ['a photo that is not square', jpeg(512, 511), THUMB],
    ['a thumbnail one pixel small', PHOTO, jpeg(127)],
    ['a thumbnail one pixel large', PHOTO, jpeg(129)],
    ['a WebP photo of another size', losslessWebp(511), losslessWebp(128)],
    ['a WebP thumbnail that is not square', lossyWebp(512), lossyWebp(128, 127)],
  ])('refuses %s', (_what, photo, thumb) => {
    expect(checkPicture(photo, thumb)).toEqual({ refused: 'pixels' });
  });

  it.each([
    ['PNG', Buffer.from('\x89PNG\r\n\x1a\n rest', 'latin1')],
    ['GIF', Buffer.from('GIF89a rest')],
    ['HEIC', Buffer.from('\0\0\0\x18ftypheic rest', 'latin1')],
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['nothing', Buffer.alloc(0)],
  ])('refuses %s', (_type, file) => {
    expect(checkPicture(file, file)).toEqual({ refused: 'type' });
  });

  it('refuses a photo and a thumbnail of two types', () => {
    expect(checkPicture(PHOTO, losslessWebp(128))).toEqual({ refused: 'type' });
  });

  it('takes a photo of 200 KB and no byte more', () => {
    expect(checkPicture(paddedTo(PHOTO, 204_800), THUMB)).toEqual(clean());
    expect(checkPicture(paddedTo(PHOTO, 204_801), THUMB)).toEqual({ refused: 'large' });
  });

  it('takes a thumbnail of 20 KB and no byte more', () => {
    expect(checkPicture(PHOTO, paddedTo(THUMB, 20_480))).toEqual(clean());
    expect(checkPicture(PHOTO, paddedTo(THUMB, 20_481))).toEqual({ refused: 'large' });
  });
});
