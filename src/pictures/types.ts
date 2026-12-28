export type PictureType = 'image/webp' | 'image/jpeg';

/** What a person shows instead of their initials; a photo is named by its version alone. */
export type Face = { avatar: string } | { photo: number };

/** A photo of a person with its thumbnail, as `checkPicture` passed them: of one type and without hidden data. */
export interface CheckedPhoto {
  photo: Buffer;
  thumb: Buffer;
  type: PictureType;
}

/** One of the avatars, by its key, or an own photo. */
export type Picture = { avatar: string } | CheckedPhoto;

export interface PictureBytes {
  bytes: Buffer;
  type: PictureType;
}

/** One picture a person at most. */
export interface PictureStore {
  /** Stores the picture in place of any the person had, under a version no picture had before; returns it. */
  put(userId: number, picture: Picture, now: Date): Promise<number>;
  /** Everybody who has a picture, without the bytes. */
  faces(): Promise<Map<number, Face>>;
  /** The large photo; null for somebody with an avatar or with nothing. */
  photo(userId: number): Promise<PictureBytes | null>;
  /** The thumbnails of those of these people who have an own photo. */
  thumbs(userIds: readonly number[]): Promise<Map<number, PictureBytes>>;
  /** Deletes the picture with its bytes. */
  remove(userId: number): Promise<void>;
}
