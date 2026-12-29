import { randomUUID } from 'node:crypto';
import type { GroupLeaving as GroupLeavingRow, PrismaClient } from '@prisma/client';
import type { GroupLeaving, GroupLeavingState, GroupLeavingStore } from './groupLeavings';

const toLeaving = ({ telegramId, chatId, country, state, askedTo, ...row }: GroupLeavingRow): GroupLeaving => ({
  ...row,
  userId: Number(telegramId),
  chatId: Number(chatId),
  // The migration's checks hold these lists.
  country: country as GroupLeaving['country'],
  state: state as GroupLeavingState,
  askedTo: askedTo === null ? null : Number(askedTo),
});
const stored = (userId: number | null): bigint | null => (userId === null ? null : BigInt(userId));

export class PrismaGroupLeavingStore implements GroupLeavingStore {
  constructor(private readonly prisma: PrismaClient) {}

  async find(id: string): Promise<GroupLeaving | null> {
    const row = await this.prisma.groupLeaving.findUnique({ where: { id } });
    return row === null ? null : toLeaving(row);
  }

  async open(): Promise<GroupLeaving[]> {
    return (await this.prisma.groupLeaving.findMany({ where: { state: { in: ['waiting', 'asked', 'again'] } }, orderBy: [{ leftAt: 'asc' }, { id: 'asc' }] })).map(toLeaving);
  }

  async left({ userId, country, chatId, leftAt }: Pick<GroupLeaving, 'userId' | 'country' | 'chatId' | 'leftAt'>): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO "group_leavings" ("id", "telegram_id", "country", "chat_id", "left_at", "state")
      VALUES (${randomUUID()}::uuid, ${BigInt(userId)}, ${country}, ${BigInt(chatId)}, ${leftAt}, 'waiting')
      ON CONFLICT ("telegram_id", "country") WHERE "state" IN ('waiting', 'asked', 'again')
      DO UPDATE SET "chat_id" = EXCLUDED."chat_id", "left_at" = EXCLUDED."left_at" WHERE "group_leavings"."state" = 'waiting'`;
  }

  async move({ id, state, askedTo, leftAt }: GroupLeaving, to: Partial<Pick<GroupLeaving, 'state' | 'askedTo' | 'askedAt'>>): Promise<boolean> {
    const { askedTo: next, ...plain } = to;
    const { count } = await this.prisma.groupLeaving.updateMany({ where: { id, state, askedTo: stored(askedTo), leftAt }, data: { ...plain, ...(next === undefined ? {} : { askedTo: stored(next) }) } });
    return count === 1;
  }
}
