import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { checkPicture } from '../../src/pictures/check';
import type { CheckedPhoto } from '../../src/pictures/types';
import { PrismaStore } from '../../src/store/prismaStore';
import { testPrisma, truncateAll } from '../helpers/harness';
import { exif, jpeg, losslessWebp, withSegments } from '../helpers/pictures';

const prisma = testPrisma();
const { pictures: store } = new PrismaStore(prisma);
const NOW = new Date('2026-12-28T10:00:00.000Z');
const MALIKA = 6_000_000_001;
const AZIZ = 6_000_000_002;

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

function photo(photoFile: Buffer, thumbFile: Buffer): CheckedPhoto {
  const checked = checkPicture(photoFile, thumbFile);
  if ('refused' in checked) throw new Error(`refused: ${checked.refused}`);
  return checked;
}

const JPEG = photo(withSegments(jpeg(512), exif), jpeg(128));
const WEBP = photo(losslessWebp(512), losslessWebp(128));

/** Every row as it is in the table. */
const rows = () => prisma.personPicture.findMany({ orderBy: { telegramId: 'asc' } });

describe('the picture store', () => {
  it('keeps the photo and the thumbnail as they were checked', async () => {
    await store.put(MALIKA, JPEG, NOW);

    expect(await store.photo(MALIKA)).toEqual({ bytes: JPEG.photo, type: 'image/jpeg' });
    expect(await store.thumbs([MALIKA, AZIZ])).toEqual(new Map([[MALIKA, { bytes: JPEG.thumb, type: 'image/jpeg' }]]));
    expect(await rows()).toMatchObject([{ telegramId: BigInt(MALIKA), avatar: null, type: 'image/jpeg', updatedAt: NOW }]);
  });

  it('gives the thumbnails of the people asked for alone', async () => {
    await store.put(MALIKA, JPEG, NOW);
    await store.put(AZIZ, WEBP, NOW);

    expect(await store.thumbs([AZIZ])).toEqual(new Map([[AZIZ, { bytes: WEBP.thumb, type: 'image/webp' }]]));
  });

  it('holds one row a person, and a replacement raises the version', async () => {
    const first = await store.put(MALIKA, JPEG, NOW);
    const second = await store.put(MALIKA, WEBP, NOW);

    expect(second).toBeGreaterThan(first);
    expect(await rows()).toHaveLength(1);
    expect(await store.photo(MALIKA)).toEqual({ bytes: WEBP.photo, type: 'image/webp' });
    expect(await store.faces()).toEqual(new Map([[MALIKA, { photo: second }]]));
  });

  it('keeps no bytes of a photo that an avatar replaces', async () => {
    await store.put(MALIKA, JPEG, NOW);
    await store.put(MALIKA, { avatar: 'tea-bowl' }, NOW);

    expect(await rows()).toMatchObject([{ avatar: 'tea-bowl', photo: null, thumb: null, type: null }]);
    expect(await store.photo(MALIKA)).toBeNull();
    expect(await store.thumbs([MALIKA])).toEqual(new Map());
    expect(await store.faces()).toEqual(new Map([[MALIKA, { avatar: 'tea-bowl' }]]));
  });

  it('leaves no row and no bytes of a removed picture, and the others stay', async () => {
    await store.put(MALIKA, JPEG, NOW);
    await store.put(AZIZ, WEBP, NOW);

    await store.remove(MALIKA);

    expect((await rows()).map(({ telegramId }) => telegramId)).toEqual([BigInt(AZIZ)]);
    expect(await store.photo(MALIKA)).toBeNull();
    expect(await store.photo(AZIZ)).not.toBeNull();
  });

  it('never gives a version again after a removal', async () => {
    const first = await store.put(MALIKA, JPEG, NOW);
    await store.remove(MALIKA);

    expect(await store.put(MALIKA, WEBP, NOW)).toBeGreaterThan(first);
  });

  it('keeps one row of two first pictures sent at once', async () => {
    await Promise.all([store.put(MALIKA, JPEG, NOW), store.put(MALIKA, WEBP, NOW)]);

    expect(await rows()).toHaveLength(1);
  });
});

describe('what the database refuses as a picture', () => {
  const own = { photo: Buffer.from([1]), thumb: Buffer.from([2]), type: 'image/jpeg' };
  const insert = (data: object) => prisma.personPicture.create({ data: { telegramId: BigInt(MALIKA), updatedAt: NOW, ...data } });

  it.each([
    ['neither an avatar nor a photo', {}, 'person_pictures_kind_check'],
    ['an avatar beside a photo', { ...own, avatar: 'doppi' }, 'person_pictures_kind_check'],
    ['a photo without its thumbnail', { ...own, thumb: null }, 'person_pictures_kind_check'],
    ['a thumbnail beside an avatar', { avatar: 'doppi', thumb: own.thumb }, 'person_pictures_kind_check'],
    ['a photo without its type', { ...own, type: null }, 'person_pictures_kind_check'],
    ['another type', { ...own, type: 'image/png' }, 'person_pictures_type_check'],
    ['an avatar key with a path', { avatar: '../doppi' }, 'person_pictures_avatar_check'],
    ['an empty avatar key', { avatar: '' }, 'person_pictures_avatar_check'],
    ['an empty photo', { ...own, photo: Buffer.alloc(0) }, 'person_pictures_photo_check'],
    ['a photo above 200 KB', { ...own, photo: Buffer.alloc(204_801) }, 'person_pictures_photo_check'],
    ['a thumbnail above 20 KB', { ...own, thumb: Buffer.alloc(20_481) }, 'person_pictures_thumb_check'],
  ])('refuses %s', async (_what, data, check) => {
    await expect(insert(data)).rejects.toThrow(check);
    expect(await rows()).toEqual([]);
  });

  it('takes a photo of 200 KB and a thumbnail of 20 KB', async () => {
    await insert({ ...own, photo: Buffer.alloc(204_800), thumb: Buffer.alloc(20_480) });

    expect(await rows()).toHaveLength(1);
  });
});
