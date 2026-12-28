import type { PrismaClient } from '@prisma/client';
import type { Face, Picture, PictureBytes, PictureStore, PictureType } from './types';

export class PrismaPictureStore implements PictureStore {
  constructor(private readonly prisma: PrismaClient) {}

  async put(userId: number, picture: Picture, now: Date): Promise<number> {
    const { avatar, photo, thumb, type } = 'avatar' in picture ? { ...picture, photo: null, thumb: null, type: null } : { ...picture, avatar: null };
    // The proposed row has taken the next number of the sequence, which a replacement takes over.
    const [row] = await this.prisma.$queryRaw<{ version: number }[]>`
      INSERT INTO "person_pictures" ("telegram_id", "avatar", "photo", "thumb", "type", "updated_at")
      VALUES (${BigInt(userId)}, ${avatar}, ${photo}, ${thumb}, ${type}, ${now})
      ON CONFLICT ("telegram_id") DO UPDATE SET
        "avatar" = EXCLUDED."avatar", "photo" = EXCLUDED."photo", "thumb" = EXCLUDED."thumb", "type" = EXCLUDED."type",
        "version" = EXCLUDED."version", "updated_at" = EXCLUDED."updated_at"
      RETURNING "version"`;
    return row!.version;
  }

  async faces(): Promise<Map<number, Face>> {
    const rows = await this.prisma.personPicture.findMany({ select: { telegramId: true, avatar: true, version: true } });
    return new Map(rows.map(({ telegramId, avatar, version }) => [Number(telegramId), avatar === null ? { photo: version } : { avatar }]));
  }

  async photo(userId: number): Promise<PictureBytes | null> {
    const row = await this.prisma.personPicture.findUnique({ where: { telegramId: BigInt(userId) }, select: { photo: true, type: true } });
    // The migration's checks hold the type, and that a photo comes with one.
    return row?.photo ? { bytes: Buffer.from(row.photo), type: row.type as PictureType } : null;
  }

  async thumbs(userIds: readonly number[]): Promise<Map<number, PictureBytes>> {
    const where = { telegramId: { in: userIds.map((userId) => BigInt(userId)) } };
    const rows = await this.prisma.personPicture.findMany({ where, select: { telegramId: true, thumb: true, type: true } });
    return new Map(rows.flatMap(({ telegramId, thumb, type }) => (thumb ? [[Number(telegramId), { bytes: Buffer.from(thumb), type: type as PictureType }] as const] : [])));
  }

  async remove(userId: number): Promise<void> {
    await this.prisma.personPicture.deleteMany({ where: { telegramId: BigInt(userId) } });
  }
}
