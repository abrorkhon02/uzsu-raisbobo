import type { Face, Picture, PictureBytes, PictureStore } from '../../src/pictures/types';

/** The pictures in memory. */
export class MemoryPictureStore implements PictureStore {
  private readonly rows = new Map<number, { picture: Picture; version: number }>();
  private versions = 0;

  put(userId: number, picture: Picture): Promise<number> {
    this.versions += 1;
    this.rows.set(userId, { picture: structuredClone(picture), version: this.versions });
    return Promise.resolve(this.versions);
  }

  faces(): Promise<Map<number, Face>> {
    return Promise.resolve(new Map([...this.rows].map(([userId, { picture, version }]) => [userId, 'avatar' in picture ? { avatar: picture.avatar } : { photo: version }])));
  }

  photo(userId: number): Promise<PictureBytes | null> {
    const picture = this.rows.get(userId)?.picture;
    return Promise.resolve(picture === undefined || 'avatar' in picture ? null : { bytes: Buffer.from(picture.photo), type: picture.type });
  }

  thumbs(userIds: readonly number[]): Promise<Map<number, PictureBytes>> {
    const found = userIds.flatMap((userId) => {
      const picture = this.rows.get(userId)?.picture;
      return picture === undefined || 'avatar' in picture ? [] : [[userId, { bytes: Buffer.from(picture.thumb), type: picture.type }] as const];
    });
    return Promise.resolve(new Map(found));
  }

  remove(userId: number): Promise<void> {
    this.rows.delete(userId);
    return Promise.resolve();
  }
}
