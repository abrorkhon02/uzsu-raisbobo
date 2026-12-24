import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { titleOfStored } from '../conversationTitle';
import { UNDO_MS } from '../memory/constants';
import type { AnswerOrigins } from '../pages/pageAccess';
import type { AnswerRank } from '../store/types';

export const QUIET_MS = 15 * 60 * 1000;
/** An answer older than this is not recapped, so a long stop is not followed by a flood. */
export const RECAP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A recap this old is no longer edited: a new one is sent. */
export const EDIT_WINDOW_MS = 48 * 60 * 60 * 1000;

/** How long a recap is kept, and with it how long a deletion in the app takes its message away. */
export const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** The job run that keeps when the recaps first ran: nothing from before is recapped. */
const FIRST_RUN_KEY = 'app-recaps-first-run';

/** What one person was answered in the Mini App in one go. The ids are those of chat_messages. */
export interface Sitting {
  userId: number;
  /** The question asked first, and when the first answer came: a question sent again is older than the sitting that answers it. */
  first: { messageId: number; /** Null for the main chat. */ conversationId: string | null; answeredAt: Date };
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
  cards: (Omit<AnswerOrigins, 'rank'> & { messageId: number; rank: AnswerRank })[];
  askedAt: Date;
  /** When the last of its answers came. */
  answeredAt: Date;
  /** Null for the main chat. `titleFrom` is the question its title holds the words of, which may be older than the sitting; null for any other title. */
  conversation: { id: string; title: string; titleFrom: number | null } | null;
}

/** The most questions of a sitting a recap is made from; those answered last count. */
const MAX_EXCHANGES = 200;

/** A recap that tells something deleted since. */
export interface OutdatedRecap {
  id: string;
  userId: number;
  /** The Telegram message. */
  messageId: number;
}

const before = (now: Date, ms: number): Date => new Date(now.getTime() - ms);

/** The recaps in Postgres. They hold ids and times, never a word of what was asked. */
export class PrismaRecapStore {
  constructor(private readonly prisma: PrismaClient) {}

  /** Keeps when the recaps first ran. Without it nothing is due. */
  async begin(now: Date): Promise<void> {
    await this.prisma.jobRun.createMany({ data: [{ key: FIRST_RUN_KEY, status: 'finished', claimedAt: now, finishedAt: now }], skipDuplicates: true });
  }

  /**
   * The sittings no recap covers yet whose last answer is QUIET_MS old. A web answer is an answer row of a private chat
   * under an id that did not come from Telegram, which are the ones below zero. A question answered by an action card has
   * the card's row alone: a Telegram message in the main chat, whatever conversation asked, that replies to a web question.
   */
  async due(now: Date): Promise<Sitting[]> {
    const rows = await this.prisma.$queryRaw<{ user_id: bigint; first_id: number; first_conversation: string | null; first_answer_at: Date; last_id: number; last_at: Date }[]>`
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
        min("sent_at") AS "first_answer_at",
        (array_agg("message_id" ORDER BY "sent_at" DESC, "message_id" DESC))[1] AS "last_id",
        max("sent_at") AS "last_at"
      FROM "answers" GROUP BY "chat_id"
      HAVING max("sent_at") <= ${before(now, QUIET_MS)}
      ORDER BY max("sent_at")`;
    return rows.map((row) => ({
      userId: Number(row.user_id),
      first: { messageId: row.first_id, conversationId: row.first_conversation, answeredAt: row.first_answer_at },
      last: { messageId: row.last_id, at: row.last_at },
    }));
  }

  /** What was answered in the app from the first to the last covered answer, in the order it was asked. What was deleted since is left out. */
  async exchanges({ userId, first, last }: Sitting): Promise<Exchange[]> {
    const rows = await this.prisma.$queryRaw<{ question_id: number; asked_at: Date; answered_at: Date; answer_ids: number[]; cards: Exchange['cards']; conversation_id: string | null; title: string | null; title_chosen: boolean | null; named_id: number | null; named_text: string | null }[]>`
      SELECT q."message_id" AS "question_id", q."sent_at" AS "asked_at", max(a."sent_at") AS "answered_at",
        COALESCE(array_agg(a."message_id" ORDER BY a."message_id") FILTER (WHERE NOT a."card"), '{}') AS "answer_ids",
        COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'messageId', a."message_id",
          'rank', CASE WHEN a."tier" = 'exec' THEN 'exec' ELSE COALESCE(a."answer_rank", 'member') END,
          'sourceChatIds', a."source_chat_ids", 'originChatId', a."origin_chat_id"))) FILTER (WHERE a."card"), '[]') AS "cards",
        c."id"::text AS "conversation_id", c."title", c."title_chosen", f."message_id" AS "named_id", f."text" AS "named_text"
      FROM "chat_messages" a
      JOIN "chat_messages" q ON q."chat_id" = a."chat_id" AND q."message_id" = a."reply_to"
      LEFT JOIN "conversations" c ON c."id" = q."conversation_id"
      LEFT JOIN LATERAL (
        SELECT n."message_id", n."text" FROM "chat_messages" n WHERE n."conversation_id" = c."id" AND n."reply_to" IS NULL ORDER BY n."sent_at", n."message_id" LIMIT 1) f ON TRUE
      WHERE a."chat_id" = ${BigInt(userId)} AND (a."message_id" < 0 OR a."card") AND a."asker_id" IS NOT NULL AND q."message_id" < 0 AND c."deleted_at" IS NULL
        AND a."sent_at" BETWEEN ${first.answeredAt} AND ${last.at}
      GROUP BY q."message_id", q."sent_at", c."id", c."title", c."title_chosen", f."message_id", f."text"
      ORDER BY max(a."sent_at") DESC, q."sent_at" DESC, q."message_id" DESC
      LIMIT ${MAX_EXCHANGES}`;
    rows.sort((a, b) => a.asked_at.getTime() - b.asked_at.getTime() || a.question_id - b.question_id);
    return rows.map((row) => ({
      questionId: row.question_id,
      answerIds: row.answer_ids,
      cards: row.cards,
      askedAt: row.asked_at,
      answeredAt: row.answered_at,
      conversation:
        row.conversation_id === null
          ? null
          : {
              id: row.conversation_id,
              title: row.title ?? '',
              titleFrom: row.title_chosen !== true && row.named_text !== null && titleOfStored(row.named_text) === row.title ? row.named_id : null,
            },
    }));
  }

  /** Takes the sitting for this process, as the id of its recap; null when it is taken already. */
  async claim({ userId, first, last }: Sitting, now: Date): Promise<string | null> {
    const id = randomUUID();
    const { count } = await this.prisma.appRecap.createMany({
      data: [{ id, userId: BigInt(userId), firstMessageId: first.messageId, lastMessageId: last.messageId, firstAnswerAt: first.answeredAt, lastAt: last.at, state: 'claimed', claimedAt: now }],
      skipDuplicates: true,
    });
    return count === 0 ? null : id;
  }

  /** The newest recap but the `claimed` one, when it may be edited at `now`. One whose send ended unknown may stand below the last known message, so nothing joins then. */
  async openRecap(userId: number, claimed: string, now: Date): Promise<OpenRecap | null> {
    const newest = await this.prisma.appRecap.findFirst({ where: { userId: BigInt(userId), id: { not: claimed }, state: { not: 'closed' } }, orderBy: { lastAt: 'desc' } });
    if (newest?.state !== 'sent' || newest.messageId === null || newest.sentAt === null) return null;
    if (newest.sealedAt !== null || newest.sentAt <= before(now, EDIT_WINDOW_MS)) return null;
    const row = await this.prisma.chatMessage.findFirst({
      where: { chatId: BigInt(userId), messageId: newest.firstMessageId, OR: [{ conversationId: null }, { conversation: { deletedAt: null } }] },
      select: { conversationId: true },
    });
    // The place its button leads to is gone, so the new sitting gets a message of its own.
    return row === null ? null : { id: newest.id, messageId: newest.messageId, first: { messageId: newest.firstMessageId, conversationId: row.conversationId, answeredAt: newest.firstAnswerAt } };
  }

  async sent(id: string, messageId: number, told: readonly number[], now: Date): Promise<void> {
    await this.prisma.appRecap.update({ where: { id }, data: { state: 'sent', messageId, toldMessageIds: [...told], sentAt: now } });
  }

  /** The message of `open` is about to tell these rows. Kept beside the earlier ones before the edit, whose end may stay unknown. */
  async tells(open: OpenRecap, told: readonly number[]): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "app_recaps" SET "told_message_ids" = ARRAY(SELECT DISTINCT unnest("told_message_ids" || ${[...told]}::integer[])) WHERE "id" = ${open.id}::uuid`;
  }

  /** The message of `open` now covers the claimed sitting too, and tells these rows alone. A seal set on either meanwhile holds. */
  async joined(id: string, open: OpenRecap, told: readonly number[]): Promise<void> {
    await this.prisma.$executeRaw`
      WITH "earlier" AS (
        UPDATE "app_recaps" SET "state" = 'merged' WHERE "id" = ${open.id}::uuid RETURNING "message_id", "first_message_id", "first_answer_at", "sent_at", "sealed_at"
      )
      UPDATE "app_recaps" r SET "state" = 'sent', "message_id" = e."message_id", "first_message_id" = e."first_message_id",
        "first_answer_at" = e."first_answer_at", "told_message_ids" = ${[...told]}::integer[], "sent_at" = e."sent_at", "sealed_at" = COALESCE(r."sealed_at", e."sealed_at")
      FROM "earlier" e WHERE r."id" = ${id}::uuid`;
  }

  async close(id: string): Promise<void> {
    await this.prisma.appRecap.update({ where: { id }, data: { state: 'closed' } });
  }

  /**
   * The recaps whose message tells a row that is gone or stands in a conversation no undo brings back: one deleted UNDO_MS
   * ago or longer, or one that went with the message it was started from.
   */
  async outdated(now: Date): Promise<OutdatedRecap[]> {
    const rows = await this.prisma.$queryRaw<{ id: string; user_id: bigint; message_id: number }[]>`
      SELECT r."id"::text AS "id", r."user_id", r."message_id" FROM "app_recaps" r
      WHERE r."state" = 'sent' AND EXISTS (
        SELECT 1 FROM unnest(r."told_message_ids") t ("message_id")
        LEFT JOIN "chat_messages" m ON m."chat_id" = r."user_id" AND m."message_id" = t."message_id"
        LEFT JOIN "conversations" c ON c."id" = m."conversation_id"
        WHERE m."message_id" IS NULL OR c."deleted_at" <= ${before(now, UNDO_MS)} OR (c."deleted_at" IS NOT NULL AND c."deleted_with" IS NULL))
      ORDER BY r."last_at"`;
    return rows.map((row) => ({ id: row.id, userId: Number(row.user_id), messageId: row.message_id }));
  }

  /** Drops the recaps older than KEPT_MS. `due` looks back RECAP_MAX_AGE_MS only, so no sitting comes back by it. */
  async purge(now: Date): Promise<void> {
    await this.prisma.appRecap.deleteMany({ where: { claimedAt: { lt: before(now, KEPT_MS) } } });
  }

  /** Something else was written in the private chat of this person. */
  async seal(userId: number, now: Date): Promise<void> {
    await this.prisma.appRecap.updateMany({ where: { userId: BigInt(userId), sealedAt: null, state: { in: ['claimed', 'sent'] } }, data: { sealedAt: now } });
  }
}
