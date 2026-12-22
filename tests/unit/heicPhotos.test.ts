import { describe, expect, it } from 'vitest';
import { readFileText, type FileText } from '../../src/files';
import {
  claimingSize,
  CROPPED_HEIC_48_MP,
  damagedAfterFiller,
  HEIC_48_MP,
  mirroredHeic,
  PLACED_HEIC,
  shownIn,
  SMALL_HEIC,
  TEN_BIT_HEIC,
  TILED_HEIC,
  turnedHeic,
} from '../helpers/heicFiles';
import { decodeJpeg } from '../helpers/jpeg';

// A HEIC photo comes back from the file worker as a JPEG that shows the same.

/** A photo of 48 megapixels takes seconds on a busy machine; no test here is about the time limit. */
const SLOW = 60_000;

const read = (bytes: Buffer, name = 'photo.heic'): Promise<FileText> => readFileText({ bytes, name }, { person: 1, timeoutMs: SLOW });

async function jpegOf(bytes: Buffer, name?: string): Promise<Uint8Array> {
  const result = await read(bytes, name);
  if (!('jpeg' in result)) throw new Error(`not converted: ${JSON.stringify(result)}`);
  return result.jpeg;
}

describe('a HEIC photo', () => {
  it('becomes a JPEG of the same size and colours, and says how many pixels it had', async () => {
    const result = await read(SMALL_HEIC);

    expect(result).toMatchObject({ ok: true, format: 'HEIC', pixels: 6144 });
    expect(shownIn('jpeg' in result ? result.jpeg : new Uint8Array())).toEqual({ width: 96, height: 64, quarters: ['red', 'green', 'blue', 'white'] });
  });

  it('keeps its colours when it has ten bits of each', async () => {
    expect(shownIn(await jpegOf(TEN_BIT_HEIC))).toEqual({ width: 96, height: 64, quarters: ['red', 'green', 'blue', 'white'] });
  });

  it.each([
    ['as it is', TILED_HEIC, 1100, 900, ['red', 'green', 'blue', 'white']],
    ['turned by a quarter', turnedHeic(TILED_HEIC, 1), 900, 1100, ['green', 'white', 'red', 'blue']],
    ['turned by a half', turnedHeic(TILED_HEIC, 2), 1100, 900, ['white', 'blue', 'green', 'red']],
    ['turned by three quarters', turnedHeic(TILED_HEIC, 3), 900, 1100, ['blue', 'red', 'white', 'green']],
    ['mirrored from above to below', mirroredHeic(TILED_HEIC, 0), 1100, 900, ['blue', 'white', 'red', 'green']],
    ['mirrored from left to right', mirroredHeic(TILED_HEIC, 1), 1100, 900, ['green', 'red', 'white', 'blue']],
  ])('is put together from its tiles and shown %s', async (_name, bytes, width, height, quarters) => {
    expect(shownIn(await jpegOf(bytes))).toEqual({ width, height, quarters });
  });

  it('of 48 megapixels is scaled down to a longest side of 2576', async () => {
    const result = await read(turnedHeic(HEIC_48_MP, 3));

    expect(result).toMatchObject({ ok: true, pixels: 48_771_072 });
    expect(shownIn('jpeg' in result ? result.jpeg : new Uint8Array())).toEqual({ width: 1932, height: 2576, quarters: ['blue', 'red', 'white', 'green'] });
  }, SLOW);

  it('loses its phone, its program and its place', async () => {
    expect(PLACED_HEIC.toString('latin1')).toMatch(/Exif[^]*Invented Phone[^]*xmpmeta/);

    const jpeg = await jpegOf(PLACED_HEIC);

    // JFIF, quantization, frame, codes and scan: no part that could say anything else.
    expect(decodeJpeg(jpeg).markers).toEqual(['e0', 'db', 'c0', 'c4', 'da']);
    expect(Buffer.from(jpeg).toString('latin1')).not.toMatch(/Exif|Invented|xmpmeta/);
  });

  it.each(['photo.jpg', 'notes.txt', 'photo'])('is known by its content under the name %s', async (name) => {
    expect(await read(SMALL_HEIC, name)).toMatchObject({ ok: true, format: 'HEIC' });
  });
});

describe('a HEIC photo that is not converted', () => {
  it.each([
    ['in its header', 200],
    ['in its picture', SMALL_HEIC.length - 40],
  ])('is damaged when it was cut off %s', async (_name, length) => {
    expect(await read(SMALL_HEIC.subarray(0, length))).toEqual({ ok: false, reason: 'broken' });
  });

  it('is damaged when only its name says HEIC', async () => {
    expect(await read(Buffer.from('no photo'))).toEqual({ ok: false, reason: 'broken' });
  });

  it('is refused for its pixels when the header claims one line over 50 megapixels, not for the small picture that is in it', async () => {
    expect(await read(claimingSize(SMALL_HEIC, 10_000, 5001))).toEqual({ ok: false, reason: 'too_big', pixels: 50_010_000 });
    expect(await read(claimingSize(SMALL_HEIC, 10_000, 5000))).not.toMatchObject({ reason: 'too_big' });
  });

  it('is too big when decoding it takes more memory than allowed, and the next one is read', async () => {
    const [first, next] = await Promise.all([read(CROPPED_HEIC_48_MP), read(SMALL_HEIC)]);

    expect(first).toEqual({ ok: false, reason: 'too_big' });
    expect(next).toMatchObject({ ok: true, format: 'HEIC' });
  }, SLOW);

  it('is damaged, not too big, when the decoder was refused memory, made do with less and then found the damage', async () => {
    expect(await read(damagedAfterFiller())).toEqual({ ok: false, reason: 'broken' });
  }, SLOW);
});
