import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

export const QUIET_MS = 15 * 60 * 1000;
/** An answer older than this is not recapped, so a long stop is not followed by a flood. */
export const RECAP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A recap this old is no longer edited: a new one is sent. */
export const EDIT_WINDOW_MS = 48 * 60 * 60 * 1000;

/** The job run that keeps when the recaps first ran: nothing from before is recapped. */
const FIRST_RUN_KEY = 'app-recaps-first-run';

/** What one person asked in the Mini App in one go. The ids are those of chat_messages. */
export interface Sitting {
  userId: number;
  first: { messageId: number; /** Null for the main chat. */ conversationId: string | null };
  last: { messageId: number; at: Date };
}

/** The recap before a sitting, still the last thing in the private chat: the sitting joins it. */
export interface OpenRecap {
  id: string;
  /** The Telegram message. */
  messageId: number;
  first: Sitting['first'];
}

export interface ClaimedRecap {
  id: string;
  open: OpenRecap | null;
}

const before = (now: Date, ms: number): Date => new Date(now.getTime() - ms);

/** The recaps in Postgres. They hold ids and times, never a word of what was asked. */
export class PrismaRecapStore {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * The sittings no recap covers yet whose last answer is QUIET_MS old. A web answer is an answer row of a private chat
   * under an id that did not come from Telegram, which are the ones below zero.
   */
  async due(now: Date): Promise<Sitting[]> {
    await this.prisma.jobRun.createMany({ data: [{ key: FIRST_RUN_KEY, status: 'finished', claimedAt: now, finishedAt: now }], skipDuplicates: true });
    const rows = await this.prisma.$queryRaw<{ user_id: bigint; first_id: number; first_conversation: string | null; last_id: number; last_at: Date }[]>`
      WITH "answers" AS (
        SELECT a."chat_id", a."message_id", a."sent_at", a."conversation_id",
          COALESCE(q."message_id", a."message_id") AS "first_id", COALESCE(q."sent_at", a."sent_at") AS "first_at"
        FROM "chat_messages" a
        LEFT JOIN "chat_messages" q ON q."chat_id" = a."chat_id" AND q."message_id" = a."reply_to"
        LEFT JOIN "conversations" c ON c."id" = a."conversation_id"
        WHERE a."chat_id" > 0 AND a."message_id" < 0 AND a."asker_id" IS NOT NULL AND c."deleted_at" IS NULL
          AND a."sent_at" >= ${before(now, RECAP_MAX_AGE_MS)}
          AND a."sent_at" >= (SELECT "claimed_at" FROM "job_runs" WHERE "key" = ${FIRST_RUN_KEY})
          AND NOT EXISTS (SELECT 1 FROM "app_recaps" r WHERE r."user_id" = a."chat_id" AND r."last_at" >= a."sent_at")
      )
      SELECT "chat_id" AS "user_id",
        (array_agg("first_id" ORDER BY "first_at", "first_id"))[1] AS "first_id",
        (array_agg("conversation_id"::text ORDER BY "first_at", "first_id"))[1] AS "first_conversation",
        (array_agg("message_id" ORDER BY "sent_at" DESC, "message_id" DESC))[1] AS "last_id",
        max("sent_at") AS "last_at"
      FROM "answers" GROUP BY "chat_id"
      HAVING max("sent_at") <= ${before(now, QUIET_MS)}
      ORDER BY max("sent_at")`;
    return rows.map((row) => ({
      userId: Number(row.user_id),
      first: { messageId: row.first_id, conversationId: row.first_conversation },
      last: { messageId: row.last_id, at: row.last_at },
    }));
  }

  /** Takes the sitting for this process, with the recap it may join; null when it is taken already. */
  async claim({ userId, first, last }: Sitting, now: Date): Promise<ClaimedRecap | null> {
    const id = randomUUID();
    const { count } = await this.prisma.appRecap.createMany({
      data: [{ id, userId: BigInt(userId), firstMessageId: first.messageId, lastMessageId: last.messageId, lastAt: last.at, state: 'claimed', claimedAt: now }],
      skipDuplicates: true,
    });
    return count === 0 ? null : { id, open: await this.openRecap(userId, id, now) };
  }

  /** The newest other recap, when it may be edited. One whose send ended unknown may stand below the last known message, so nothing joins then. */
  private async openRecap(userId: number, claimed: string, now: Date): Promise<OpenRecap | null> {
    const newest = await this.prisma.appRecap.findFirst({ where: { userId: BigInt(userId), id: { not: claimed }, state: { not: 'closed' } }, orderBy: { lastAt: 'desc' } });
    if (newest?.state !== 'sent' || newest.messageId === null || newest.sentAt === null) return null;
    if (newest.sealedAt !== null || newest.sentAt <= before(now, EDIT_WINDOW_MS)) return null;
    const row = await this.prisma.chatMessage.findFirst({
      where: { chatId: BigInt(userId), messageId: newest.firstMessageId, OR: [{ conversationId: null }, { conversation: { deletedAt: null } }] },
      select: { conversationId: true },
    });
    // The place its button leads to is gone, so the new sitting gets a message of its own.
    return row === null ? null : { id: newest.id, messageId: newest.messageId, first: { messageId: newest.firstMessageId, conversationId: row.conversationId } };
  }

  async sent(id: string, messageId: number, now: Date): Promise<void> {
    await this.prisma.appRecap.update({ where: { id }, data: { state: 'sent', messageId, sentAt: now } });
  }

  /** The message of `open` now covers the claimed sitting too. A seal set on either meanwhile holds. */
  async joined(id: string, open: OpenRecap): Promise<void> {
    await this.prisma.$executeRaw`
      WITH "earlier" AS (
        UPDATE "app_recaps" SET "state" = 'merged' WHERE "id" = ${open.id}::uuid RETURNING "message_id", "first_message_id", "sent_at", "sealed_at"
      )
      UPDATE "app_recaps" r SET "state" = 'sent', "message_id" = e."message_id", "first_message_id" = e."first_message_id", "sent_at" = e."sent_at",
        "sealed_at" = COALESCE(r."sealed_at", e."sealed_at")
      FROM "earlier" e WHERE r."id" = ${id}::uuid`;
  }

  async close(id: string): Promise<void> {
    await this.prisma.appRecap.update({ where: { id }, data: { state: 'closed' } });
  }

  /** Something else was written in the private chat of this person. */
  async seal(userId: number, now: Date): Promise<void> {
    await this.prisma.appRecap.updateMany({ where: { userId: BigInt(userId), sealedAt: null, state: { in: ['claimed', 'sent'] } }, data: { sealedAt: now } });
  }
}
