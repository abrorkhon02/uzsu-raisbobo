import type { PositionNotice as NoticeRow, PrismaClient } from '@prisma/client';
import { normalizeEmail } from '../register/fields';
import type { Claimant, PositionLink, PositionNotice, PositionRequest, PositionRequestStore } from './requests';

const toNotice = ({ recipient, ...row }: NoticeRow): PositionNotice => ({ ...row, recipient: Number(recipient) });
export const typed = ({ email, username }: Claimant) => ({ email: normalizeEmail(email), username: username || null });

/** A database error can quote the whole row, the address too, so only the name of the broken rule goes further. */
export async function withoutAddress<T>(write: () => PromiseLike<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    const rule = error instanceof Error ? /position_(?:requests|invites)_\w+/.exec(error.message)?.[0] : undefined;
    throw new Error(`position request not written: ${rule ?? 'database error'}`);
  }
}

export class PrismaPositionRequestStore implements PositionRequestStore {
  constructor(private readonly prisma: PrismaClient) {}

  find(claimId: string): Promise<PositionRequest | null> {
    return this.prisma.positionRequest.findUnique({ where: { claimId } });
  }

  async add(claimId: string, claimant: Claimant): Promise<boolean> {
    const { count } = await withoutAddress(() => this.prisma.positionRequest.createMany({ data: [{ claimId, ...typed(claimant) }], skipDuplicates: true }));
    return count === 1;
  }

  async revise(claimId: string, claimant: Claimant): Promise<number | null> {
    const [row] = await withoutAddress(() =>
      this.prisma.positionRequest.updateManyAndReturn({
        where: { claimId, claim: { state: 'claimed' } },
        data: { ...typed(claimant), version: { increment: 1 } },
        select: { version: true },
      }),
    );
    return row?.version ?? null;
  }

  async noteDecider(claimId: string, username: string | null): Promise<void> {
    await withoutAddress(() => this.prisma.positionRequest.updateMany({ where: { claimId }, data: { deciderUsername: username || null } }));
  }

  async setLink(claimId: string, link: PositionLink, next: Date | null): Promise<boolean> {
    const { count } = await withoutAddress(() =>
      this.prisma.positionRequest.updateMany({
        where: { claimId, email: { not: null }, claim: { state: { not: 'claimed' } } },
        data: { link, linkNext: next, ...(next === null ? { email: null } : {}) },
      }),
    );
    return count === 1;
  }

  async claimReminder(claimId: string, now: Date): Promise<boolean> {
    const { count } = await withoutAddress(() => this.prisma.positionRequest.updateMany({ where: { claimId, remindedAt: null }, data: { remindedAt: now } }));
    return count === 1;
  }

  async claimOwnerTold(claimId: string, now: Date): Promise<boolean> {
    const { count } = await withoutAddress(() => this.prisma.positionRequest.updateMany({ where: { claimId, ownerToldAt: null }, data: { ownerToldAt: now } }));
    return count === 1;
  }

  unsettled(): Promise<PositionRequest[]> {
    return this.prisma.positionRequest.findMany({ where: { email: { not: null } } });
  }

  async claimNotice(claimId: string, recipient: number): Promise<boolean> {
    const { count } = await this.prisma.positionNotice.createMany({ data: [{ claimId, recipient: BigInt(recipient), state: 'sending' }], skipDuplicates: true });
    return count === 1;
  }

  async noticeSent(claimId: string, recipient: number, messageId: number, version: number | null): Promise<void> {
    await this.prisma.positionNotice.updateMany({ where: { claimId, recipient: BigInt(recipient), state: 'sending' }, data: { state: 'sent', messageId, drawn: version } });
  }

  async noticeFailed(claimId: string, recipient: number): Promise<void> {
    await this.prisma.positionNotice.updateMany({ where: { claimId, recipient: BigInt(recipient), state: 'sending' }, data: { state: 'failed' } });
  }

  async drew(claimId: string, recipient: number, drawn: number | null): Promise<void> {
    await this.prisma.positionNotice.updateMany({ where: { claimId, recipient: BigInt(recipient), state: 'sent' }, data: { drawn } });
  }

  async notices(claimId: string): Promise<PositionNotice[]> {
    return (await this.prisma.positionNotice.findMany({ where: { claimId }, orderBy: { recipient: 'asc' } })).map(toNotice);
  }

  async staleNotices(): Promise<PositionNotice[]> {
    const rows = await this.prisma.$queryRaw<NoticeRow[]>`
      SELECT n."claim_id"::text AS "claimId", n."recipient", n."message_id" AS "messageId", n."state"::text AS "state", n."drawn"
      FROM "position_notices" n
      JOIN "position_requests" r ON r."claim_id" = n."claim_id"
      JOIN "positions" p ON p."id" = n."claim_id"
      WHERE n."state" = 'sent' AND n."drawn" IS DISTINCT FROM (CASE WHEN p."state" = 'claimed' THEN r."version" ELSE 0 END)
      ORDER BY n."claim_id", n."recipient"`;
    return rows.map(toNotice);
  }

  async claimPositionAsk(telegramId: number, now: Date): Promise<boolean> {
    const id = BigInt(telegramId);
    const claimed = await this.prisma.$executeRaw`
      UPDATE "member_details" SET "position_asked_at" = ${now}
      WHERE "telegram_id" = ${id} AND "position_asked_at" IS NULL
        AND NOT EXISTS (SELECT 1 FROM "positions" WHERE "positions"."telegram_id" = ${id})`;
    return claimed === 1;
  }
}
