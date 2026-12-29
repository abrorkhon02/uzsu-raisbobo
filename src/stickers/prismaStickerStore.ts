import { Prisma, type PrismaClient } from '@prisma/client';
import type { StickerStore } from './types';

export class PrismaStickerStore implements StickerStore {
  constructor(private readonly prisma: PrismaClient) {}

  async isOff(userId: number): Promise<boolean> {
    return (await this.prisma.stickerOff.findUnique({ where: { userId: BigInt(userId) } })) !== null;
  }

  async setOff(userId: number, off: boolean): Promise<void> {
    if (off) await this.prisma.stickerOff.createMany({ data: [{ userId: BigInt(userId) }], skipDuplicates: true });
    else await this.prisma.stickerOff.deleteMany({ where: { userId: BigInt(userId) } });
  }

  async finished(userId: number, day: string, issueId: string): Promise<number> {
    const person = { userId: BigInt(userId), day };
    await this.prisma.stickerFinish.createMany({ data: [{ ...person, issueId }], skipDuplicates: true });
    return this.prisma.stickerFinish.count({ where: person });
  }

  async claim(day: string, chatId: number, userId: number): Promise<boolean> {
    try {
      // Unique for the chat and for the person, so of two claims at once one fails.
      await this.prisma.stickerSend.create({ data: { day, chatId: BigInt(chatId), userId: BigInt(userId) } });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }
  }

  async prune(beforeDay: string): Promise<void> {
    const where = { day: { lt: beforeDay } };
    await this.prisma.stickerFinish.deleteMany({ where });
    await this.prisma.stickerSend.deleteMany({ where });
  }
}
