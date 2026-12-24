import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { AnswerOrigins } from '../pages/pageAccess';
import type { AnswerRank } from '../store/types';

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
  first: { messageId: number; at: Date; /** Null for the main chat. */ conversationId: string | null };
  last: { messageId: number; at: Date };
}

/** The recap before a sitting, still the last thing in the private chat: the sitting joins it. */
export interface OpenRecap {
  id: string;
  /** The Telegram message. */
  messageId: number;
  first: Sitting['first'];
}

/** One question of a sitting and what answered it: rows by their ids, action cards only by what decides who may read them. */
export interface Exchange {
  questionId: number;
  answerIds: number[];
  cards: (Omit<AnswerOrigins, 'rank'> & { rank: AnswerRank })[];
  askedAt: Date;
  /** Null for the main chat. */
  conversation: { id: string; title: string } | null;
}

/** The most questions of a sitting a recap is made from; the newest count. */
const MAX_EXCHANGES = 200;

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
   * under an id that did not come from Telegram, which are the ones below zero. A question answered by an action card has
   * the card's row alone: a Telegram message in the main chat, whatever conversation asked, that replies to a web question.
   */
  async due(now: Date): Promise<Sitting[]> {
    await this.prisma.jobRun.createMany({ data: [{ key: FIRST_RUN_KEY, status: 'finished', claimedAt: now, finishedAt: now }], skipDuplicates: true });
    const rows = await this.prisma.$queryRaw<{ user_id: bigint; first_id: number; first_at: Date; first_conversation: string | null; last_id: number; last_at: Date }[]>`
      WITH "answers" AS (
        SELECT a."chat_id", a."message_id", a."sent_at", c."id" AS "conversation_id",
          COALESCE(q."message_id", a."message_id") AS "first_id", COALESCE(q."sent_at", a."sent_at") AS "first_at"
        FROM "chat_messages" a
        LEFT JOIN "chat_messages" q ON q."chat_id" = a."chat_id" AND q."message_id" = a."reply_to"
        LEFT JOIN "conversations" c ON c."id" = COALESCE(q."conversation_id", a."conversation_id")
        WHERE a."chat_id" > 0 AND (a."message_id" < 0 OR (a."card" AND q."message_id" < 0)) AND a."asker_id" IS NOT NULL AND c."deleted_at" IS NULL
          AND a."sent_at" >= ${before(now, RECAP_MAX_AGE_MS)}
          AND a."sent_at" >= (SELECT "claimed_at" FROM "job_runs" WHERE "key" = ${FIRST_RUN_KEY})
          AND NOT EXISTS (SELECT 1 FROM "app_recaps" r WHERE r."user_id" = a."chat_id" AND r."last_at" >= a."sent_at")
      )
      SELECT "chat_id" AS "user_id",
        (array_agg("first_id" ORDER BY "first_at", "first_id"))[1] AS "first_id",
        (array_agg("conversation_id"::text ORDER BY "first_at", "first_id"))[1] AS "first_conversation",
        min("first_at") AS "first_at",
        (array_agg("message_id" ORDER BY "sent_at" DESC, "message_id" DESC))[1] AS "last_id",
        max("sent_at") AS "last_at"
      FROM "answers" GROUP BY "chat_id"
      HAVING max("sent_at") <= ${before(now, QUIET_MS)}
      ORDER BY max("sent_at")`;
    return rows.map((row) => ({
      userId: Number(row.user_id),
      first: { messageId: row.first_id, at: row.first_at, conversationId: row.first_conversation },
      last: { messageId: row.last_id, at: row.last_at },
    }));
  }

  /** What was asked and answered in the app from the first to the last covered row, oldest first. What was deleted since is left out. */
  async exchanges({ userId, first, last }: Sitting): Promise<Exchange[]> {
    const rows = await this.prisma.$queryRaw<{ question_id: number; asked_at: Date; answer_ids: number[]; cards: Exchange['cards']; conversation_id: string | null; title: string | null }[]>`
      SELECT q."message_id" AS "question_id", q."sent_at" AS "asked_at",
        COALESCE(array_agg(a."message_id" ORDER BY a."message_id") FILTER (WHERE NOT a."card"), '{}') AS "answer_ids",
        COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'rank', CASE WHEN a."tier" = 'exec' THEN 'exec' ELSE COALESCE(a."answer_rank", 'member') END,
          'sourceChatIds', a."source_chat_ids", 'originChatId', a."origin_chat_id"))) FILTER (WHERE a."card"), '[]') AS "cards",
        c."id"::text AS "conversation_id", c."title"
      FROM "chat_messages" a
      JOIN "chat_messages" q ON q."chat_id" = a."chat_id" AND q."message_id" = a."reply_to"
      LEFT JOIN "conversations" c ON c."id" = q."conversation_id"
      WHERE a."chat_id" = ${BigInt(userId)} AND (a."message_id" < 0 OR a."card") AND a."asker_id" IS NOT NULL AND q."message_id" < 0 AND c."deleted_at" IS NULL
        AND q."sent_at" >= ${first.at} AND a."sent_at" <= ${last.at}
      GROUP BY q."message_id", q."sent_at", c."id", c."title"
      ORDER BY q."sent_at" DESC, q."message_id" DESC
      LIMIT ${MAX_EXCHANGES}`;
    return rows.reverse().map((row) => ({
      questionId: row.question_id,
      answerIds: row.answer_ids,
      cards: row.cards,
      askedAt: row.asked_at,
      conversation: row.conversation_id === null ? null : { id: row.conversation_id, title: row.title ?? '' },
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

  /** The newest recap but the `claimed` one, when it may be edited at `now`. One whose send ended unknown may stand below the last known message, so nothing joins then. */
  async openRecap(userId: number, claimed: string, now: Date): Promise<OpenRecap | null> {
    const newest = await this.prisma.appRecap.findFirst({ where: { userId: BigInt(userId), id: { not: claimed }, state: { not: 'closed' } }, orderBy: { lastAt: 'desc' } });
    if (newest?.state !== 'sent' || newest.messageId === null || newest.sentAt === null) return null;
    if (newest.sealedAt !== null || newest.sentAt <= before(now, EDIT_WINDOW_MS)) return null;
    const row = await this.prisma.chatMessage.findFirst({
      where: { chatId: BigInt(userId), messageId: newest.firstMessageId, OR: [{ conversationId: null }, { conversation: { deletedAt: null } }] },
      select: { conversationId: true, sentAt: true },
    });
    // The place its button leads to is gone, so the new sitting gets a message of its own.
    return row === null ? null : { id: newest.id, messageId: newest.messageId, first: { messageId: newest.firstMessageId, at: row.sentAt, conversationId: row.conversationId } };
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
