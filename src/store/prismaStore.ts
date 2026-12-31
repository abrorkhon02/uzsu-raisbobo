import { randomUUID } from 'node:crypto';
import { holdsParts } from './partsCard';
import { Prisma, type Conversation as PrismaConversation, type PrismaClient } from '@prisma/client';
import { parseStoredSources } from '../format/sources';
import { parseStoredPicks } from '../mentions/picks';
import type { MailWatchState } from '../mail/types';
import { FILE_MARKER_PATTERN } from '../memory/constants';
import type { BatchResult } from '../services/batchPages';
import type { EndedRow } from '../services/cardEnd';
import { profileName, profileUsername } from '../membership/profile';
import { PrismaNoteStore, purgeNotesOf } from '../notes/prismaNoteStore';
import { planRegisterLink } from '../positions/link';
import { PrismaDepartureStore } from '../positions/prismaDepartureStore';
import { PrismaGroupLeavingStore } from '../positions/prismaGroupLeavingStore';
import { detailsWrite, PrismaPositionInviteStore } from '../positions/prismaInviteStore';
import { PrismaPositionStore } from '../positions/prismaPositionStore';
import { PrismaPositionRequestStore } from '../positions/prismaRequestStore';
import { noteLink, undoLink } from '../positions/prismaUnlink';
import type { Place } from '../positions/types';
import { PrismaPictureStore } from '../pictures/prismaPictureStore';
import { PrismaNudgeStore } from '../nudges/prismaNudgeStore';
import { PrismaQuestionStore } from '../questions/prismaQuestionStore';
import { PrismaRoutineStore } from '../skills/prismaRoutineStore';
import { PrismaSkillStore } from '../skills/prismaSkillStore';
import { PrismaStickerStore } from '../stickers/prismaStickerStore';
import { normalizeName } from '../people';
import { PrismaReminderStore } from '../reminders/prismaReminderStore';
import { fieldsAllowed, normalizeEmail, normalizeUsername } from '../register/fields';
import { confirmsAddress } from '../register/ownWord';
import { planRegisterSync, type RegisterSyncPerson } from '../register/sync';
import { isUniqueViolation } from './uniqueViolation';
import { titleOfStored, UNTITLED } from '../conversationTitle';
import { AT_MOST_ONCE_PREFIXES, FIRST_ALLOCATED_CHAT_MESSAGE_ID, PAGE_ROW_MS, pageBelongsTo, REMINDER_CLAIM_LEASE_MS, rowConversation } from './types';
import type {
  ActionLogEntry,
  ActionOutcome,
  LoggedKind,
  AnswerPage,
  AnswerPagePurge,
  AnswerRank,
  AnswerPageTombstone,
  PageTier,
  CalendarAccount,
  CalendarLinkRequest,
  CalendarMeeting,
  CalendarMeetingChange,
  CalendarMeetingState,
  NewCalendarMeeting,
  NewCalendarLinkRequest,
  ApplicationCursor,
  ApplicationCursorPosition,
  ApplicationDelivery,
  ApplicationDeliveryStatus,
  ApplicationScanResult,
  ActionFactOutcome,
  ActionFactSave,
  ChatReminder,
  Idea,
  IdeaFilter,
  IdeaStatus,
  IdeaKind,
  IdeaTier,
  NewDevMessage,
  NewMemberDetails,
  MemberDetails,
  MentionPick,
  MemberDetailsQuery,
  DetailsStanding,
  NewIdea,
  ChatMessageQuery,
  ChatContextQuery,
  ChatContextRow,
  ChatRowCursor,
  ChatMessageRecord,
  StoredSource,
  ConversationSummary,
  SummaryClaim,
  ChatReplyRef,
  Conversation,
  ConversationPurge,
  PurgedConversations,
  ConversationId,
  DueDeletion,
  GroupMembership,
  GroupMembershipEvent,
  GroupMembershipResult,
  GroupMembershipSource,
  GroupMembershipStatus,
  JobRunStatus,
  KnowledgePage,
  KnowledgeWorkspace,
  MemberRecord,
  MemberRequestOutcome,
  MembershipProfile,
  NewApplicationDelivery,
  NewConversation,
  NewMemberJoin,
  ListedCard,
  NewPendingAction,
  NewRegisterPerson,
  NewPoll,
  NewChatReminder,
  ReminderFilter,
  ReminderRepeat,
  ReminderStatus,
  ReminderTier,
  NewSavedFact,
  NewStatusAsk,
  ForumTopic,
  SaveForumTopic,
  StatusAsk,
  PendingAction,
  PendingState,
  PendingKind,
  RegisterChange,
  RegisterFill,
  RegisterChangeOutcome,
  RegisterLink,
  RegisterLinkOutcome,
  RegisterUnlinkOutcome,
  RegisterCountry,
  RegisterFields,
  RegisterPerson,
  RegisterQuery,
  RegisterSource,
  Poll,
  PollAnswer,
  PollTotals,
  SavedFact,
  SavedFactQuery,
  Store,
  SpendPool,
  LoggedStep,
  StructureRole,
  StructureRoleInput,
  UsageEntry,
} from './types';

type PendingRow = Prisma.PendingActionGetPayload<object>;

/** The payload of a resolved action: the text it held is gone. */
const CLEARED: Prisma.InputJsonValue = {};

function toPending(row: PendingRow): PendingAction {
  return {
    id: row.id,
    telegramUserId: Number(row.telegramUserId),
    chatId: Number(row.chatId),
    cardMessageId: row.cardMessageId,
    kind: row.kind as PendingKind,
    payload: row.payload,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    state: row.state,
    claimedAt: row.claimedAt,
    resolvedAt: row.resolvedAt,
  };
}

/** The form as typed; the other columns of the row stay out. */
function toMemberDetails({ telegramId, fullName, email, position, createdAt, updatedAt }: Prisma.MemberDetailsGetPayload<object>): MemberDetails {
  return { telegramId: Number(telegramId), fullName, email, position, createdAt, updatedAt };
}

type RegisterRow = Prisma.RegisterPersonGetPayload<object>;

function toRegisterPerson(row: RegisterRow): RegisterPerson {
  return {
    id: row.id,
    name: row.name,
    telegramId: row.telegramId === null ? null : Number(row.telegramId),
    telegramIdByUsername: row.telegramIdByUsername,
    telegramUsername: row.telegramUsername,
    email: row.email,
    linearId: row.linearId,
    country: row.country as RegisterCountry | null,
    team: row.team,
    role: row.role,
    source: row.source as RegisterSource,
    updatedBy: row.updatedBy === null ? null : Number(row.updatedBy),
    emailBy: row.emailBy === null ? null : Number(row.emailBy),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The columns a set of register fields writes; email and username are lowercased. */
function registerData(fields: Partial<RegisterFields>): Partial<RegisterFields> {
  return {
    ...(fields.name === undefined ? {} : { name: fields.name }),
    ...(fields.telegramUsername === undefined ? {} : { telegramUsername: fields.telegramUsername === null ? null : normalizeUsername(fields.telegramUsername) }),
    ...(fields.email === undefined ? {} : { email: fields.email === null ? null : normalizeEmail(fields.email) }),
    ...(fields.country === undefined ? {} : { country: fields.country }),
    ...(fields.team === undefined ? {} : { team: fields.team }),
    ...(fields.role === undefined ? {} : { role: fields.role }),
  };
}

/** What the entry of a Telegram profile leaves to the one it is merged into. */
function mergedFields(into: RegisterRow, from: RegisterRow): Prisma.RegisterPersonUncheckedUpdateInput {
  const later = [into.detailsNoteAt, from.detailsNoteAt].filter((at) => at !== null).sort((a, b) => b.getTime() - a.getTime());
  return {
    telegramUsername: into.telegramUsername ?? from.telegramUsername,
    country: into.country ?? from.country,
    team: into.team ?? from.team,
    updatedBy: into.updatedBy ?? from.updatedBy,
    beforeDetails: into.beforeDetails || from.beforeDetails,
    detailsNoteAt: later[0] ?? null,
    createdAt: into.createdAt < from.createdAt ? into.createdAt : from.createdAt,
  };
}

/**
 * The transaction-level advisory lock every register write takes first (before any row lock): an insert, an identity
 * attach (Telegram id, Linear id, email) and a card apply. A write re-checks its match condition after taking it.
 */
const REGISTER_LOCK_KEY = 7_204_116_001;

/** The first half of the two-key advisory lock that serialises one creator's meeting reservations for one day. */
const MEETING_QUOTA_LOCK_KEY = 720_411_602;

/** Thrown inside the apply transaction to roll it back with a named outcome. */
class RegisterRollback extends Error {
  constructor(readonly outcome: Exclude<RegisterChangeOutcome, 'done' | 'not_running'>) {
    super(outcome);
  }
}

type MemberRow = Prisma.MemberGetPayload<object>;

function toMember(row: MemberRow): MemberRecord {
  return {
    userId: Number(row.userId),
    firstName: row.firstName,
    username: row.username,
    joinedAt: row.joinedAt,
    welcomeMessageId: row.welcomeMessageId,
    reminderDueAt: row.reminderDueAt,
    reminderClaimedAt: row.reminderClaimedAt,
    reminderMessageId: row.reminderMessageId,
    doneAt: row.doneAt,
    leftAt: row.leftAt,
  };
}

/** Rows of a member who is in the member chat and has not pressed Done. */
type DeletionRow = Prisma.ScheduledDeletionGetPayload<object>;

function toDeletion(row: DeletionRow): DueDeletion {
  return { messageId: row.messageId, deleteAt: row.deleteAt, userId: row.userId === null ? null : Number(row.userId), thanksUntil: row.thanksUntil };
}

/** Inserts or replaces a ledger row; works on the client and inside a transaction. */
function upsertDeletion(db: Pick<Prisma.TransactionClient, 'scheduledDeletion'>, deletion: DueDeletion) {
  const data = {
    deleteAt: deletion.deleteAt,
    userId: deletion.userId === null ? null : BigInt(deletion.userId),
    thanksUntil: deletion.thanksUntil,
  };
  return db.scheduledDeletion.upsert({
    where: { messageId: deletion.messageId },
    create: { messageId: deletion.messageId, ...data },
    update: data,
  });
}

function actionLogData(entry: ActionLogEntry): Prisma.ActionLogCreateManyInput {
  return {
    at: entry.at,
    telegramUserId: BigInt(entry.telegramUserId),
    kind: entry.kind,
    linearIdentifier: entry.linearIdentifier,
    outcome: entry.outcome,
    actionId: entry.actionId ?? null,
    step: entry.step ?? null,
    writeId: entry.writeId ?? null,
    writeKey: entry.writeKey ?? null,
  };
}

const PENDING_MEMBER: Prisma.MemberWhereInput = { doneAt: null, leftAt: null };

export class PrismaStore extends PrismaReminderStore implements Store {
  readonly notes: PrismaNoteStore;
  readonly skills: PrismaSkillStore;
  readonly stickers: PrismaStickerStore;
  readonly routines: PrismaRoutineStore;
  readonly questions: PrismaQuestionStore;
  readonly nudges: PrismaNudgeStore;
  readonly positions: PrismaPositionStore;
  readonly positionRequests: PrismaPositionRequestStore;
  readonly positionInvites: PrismaPositionInviteStore;
  readonly departures: PrismaDepartureStore;
  readonly groupLeavings: PrismaGroupLeavingStore;
  readonly pictures: PrismaPictureStore;

  constructor(prisma: PrismaClient) {
    super(prisma);
    this.notes = new PrismaNoteStore(prisma);
    this.skills = new PrismaSkillStore(prisma);
    this.stickers = new PrismaStickerStore(prisma);
    this.routines = new PrismaRoutineStore(prisma);
    this.questions = new PrismaQuestionStore(prisma);
    this.nudges = new PrismaNudgeStore(prisma);
    this.positions = new PrismaPositionStore(prisma);
    this.positionRequests = new PrismaPositionRequestStore(prisma);
    this.positionInvites = new PrismaPositionInviteStore(prisma);
    this.departures = new PrismaDepartureStore(prisma);
    this.groupLeavings = new PrismaGroupLeavingStore(prisma);
    this.pictures = new PrismaPictureStore(prisma);
  }

  async createPending(action: NewPendingAction): Promise<void> {
    await this.prisma.pendingAction.create({
      data: {
        id: action.id,
        telegramUserId: BigInt(action.telegramUserId),
        chatId: BigInt(action.chatId),
        kind: action.kind,
        payload: action.payload as Prisma.InputJsonValue,
        createdAt: action.createdAt,
        expiresAt: action.expiresAt,
        state: 'pending',
      },
    });
  }

  async setCardMessage(id: string, messageId: number): Promise<void> {
    await this.prisma.pendingAction.update({ where: { id }, data: { cardMessageId: messageId } });
  }

  async deletePending(id: string): Promise<void> {
    await this.prisma.pendingAction.deleteMany({ where: { id } });
  }

  async getPendingByCardMessage(chatId: number, messageId: number): Promise<PendingAction | null> {
    const row = await this.prisma.pendingAction.findFirst({ where: { chatId: BigInt(chatId), cardMessageId: messageId } });
    return row ? toPending(row) : null;
  }

  async getPending(id: string): Promise<PendingAction | null> {
    const row = await this.prisma.pendingAction.findUnique({ where: { id } });
    return row ? toPending(row) : null;
  }

  async openCards(userId: number, conversationId: ConversationId, endedSince: Date, reader: Pick<ChatContextQuery, 'includeExecRows' | 'includeOfficerRows'>, leftSince: Date = endedSince): Promise<ListedCard[]> {
    const open = await this.prisma.$queryRaw<{ id: string; answer_rank: AnswerRank | null; origin_chat_id: bigint | null; source_chat_ids: bigint[] }[]>`
      SELECT a."id"::text AS "id", card."answer_rank", card."origin_chat_id", card."source_chat_ids"
      FROM "pending_actions" a
      JOIN "chat_messages" card ON card."chat_id" = a."chat_id" AND card."message_id" = a."card_message_id"
      LEFT JOIN "chat_messages" question ON question."chat_id" = card."chat_id" AND question."message_id" = card."reply_to"
      WHERE a."telegram_user_id" = ${BigInt(userId)} AND a."chat_id" = ${BigInt(userId)}
        AND (a."state" = 'running' OR (a."state" = 'pending' AND a."expires_at" > ${endedSince}) OR a."resolved_at" > ${endedSince} OR (a."kind" = 'person_left' AND a."resolved_at" > ${leftSince}))
        AND (question."message_id" IS NOT NULL OR card."reply_to" > 0)
        AND question."conversation_id" IS NOT DISTINCT FROM ${conversationId}::uuid ${rankCondition(reader, Prisma.sql`card.`)}`;
    if (open.length === 0) return [];
    const bound = new Map(open.map((card) => [card.id, card]));
    const rows = await this.prisma.pendingAction.findMany({ where: { id: { in: [...bound.keys()] } }, orderBy: [{ createdAt: 'asc' }, { cardMessageId: 'asc' }] });
    return rows.map((row) => {
      const { answer_rank: rank, origin_chat_id: origin, source_chat_ids: sources } = bound.get(row.id)!;
      return { ...toPending(row), origins: { rank, ...(origin === null ? {} : { originChatId: Number(origin) }), ...(sources.length === 0 ? {} : { sourceChatIds: sources.map(Number) }) } };
    });
  }

  async claimPending(id: string, now: Date, payload?: unknown): Promise<boolean> {
    const result = await this.prisma.pendingAction.updateMany({
      where: { id, state: 'pending', expiresAt: { gt: now } },
      data: { state: 'running', claimedAt: now, ...(payload === undefined ? {} : { payload: payload as Prisma.InputJsonValue }) },
    });
    return result.count === 1;
  }

  async partsCardOpen(telegramUserId: number, mainIssueId: string, now: Date): Promise<boolean> {
    const rows = await this.prisma.pendingAction.findMany({
      where: { telegramUserId: BigInt(telegramUserId), kind: 'linear_batch', state: { in: ['pending', 'running'] } },
      select: { state: true, payload: true, expiresAt: true },
    });
    return rows.some((row) => holdsParts(row, mainIssueId, now));
  }

  async keepPayload(id: string, payload: unknown): Promise<boolean> {
    const result = await this.prisma.pendingAction.updateMany({ where: { id, state: 'running' }, data: { payload: payload as Prisma.InputJsonValue } });
    return result.count === 1;
  }

  async releasePending(id: string, payload?: unknown): Promise<boolean> {
    const data = { state: 'pending' as const, claimedAt: null, ...(payload === undefined ? {} : { payload: payload as Prisma.InputJsonValue }) };
    const result = await this.prisma.pendingAction.updateMany({ where: { id, state: 'running' }, data });
    return result.count === 1;
  }

  async interruptPending(id: string, now: Date, audit: readonly ActionLogEntry[] = []): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.pendingAction.updateMany({
        where: { id, state: 'running' },
        data: { state: 'interrupted', resolvedAt: now, payload: CLEARED },
      });
      if (result.count !== 1) return false;
      if (audit.length > 0) await tx.actionLog.createMany({ data: audit.map(actionLogData) });
      return true;
    });
  }

  async runningClaimedBefore(cutoff: Date): Promise<PendingAction[]> {
    const rows = await this.prisma.pendingAction.findMany({
      // A null claim time is a row claimed before the claim time was stored.
      where: { state: 'running', OR: [{ claimedAt: null }, { claimedAt: { lte: cutoff } }] },
      orderBy: { claimedAt: { sort: 'asc', nulls: 'first' } },
      take: 100,
    });
    return rows.map(toPending);
  }

  async finishPending(id: string, outcome: 'done' | 'failed' | 'cancelled', now: Date): Promise<void> {
    await this.prisma.pendingAction.updateMany({
      where: { id, state: 'running' },
      data: { state: outcome, resolvedAt: now },
    });
  }

  async clearPayload(id: string, end?: string): Promise<void> {
    await this.prisma.pendingAction.updateMany({ where: { id }, data: { payload: end === undefined ? CLEARED : { end } } });
  }

  async replaceResult(id: string, result: EndedRow): Promise<void> {
    await this.prisma.pendingAction.updateMany({ where: { id, state: { in: ['done', 'failed'] } }, data: { payload: result } });
  }

  async finishWithResult(id: string, outcome: 'done' | 'failed' | 'interrupted', now: Date, result: BatchResult | EndedRow): Promise<boolean> {
    const updated = await this.prisma.pendingAction.updateMany({
      where: { id, state: 'running' },
      data: { state: outcome, resolvedAt: now, payload: result },
    });
    return updated.count === 1;
  }

  async cancelPending(id: string, now: Date, kept?: Pick<EndedRow, 'end' | 'by'>): Promise<boolean> {
    const result = await this.prisma.pendingAction.updateMany({
      where: { id, state: 'pending', expiresAt: { gt: now } },
      data: { state: 'cancelled', resolvedAt: now, payload: kept ?? CLEARED },
    });
    return result.count === 1;
  }

  async expirePending(id: string, now: Date): Promise<boolean> {
    const result = await this.prisma.pendingAction.updateMany({
      where: { id, state: 'pending', expiresAt: { lte: now } },
      data: { state: 'expired', resolvedAt: now, payload: CLEARED },
    });
    return result.count === 1;
  }

  async duePendingExpiries(now: Date): Promise<PendingAction[]> {
    const rows = await this.prisma.pendingAction.findMany({
      where: { state: 'pending', expiresAt: { lte: now } },
      orderBy: { expiresAt: 'asc' },
      take: 100,
    });
    return rows.map(toPending);
  }

  async purgePending(resolvedBefore: Date, createdBefore: Date): Promise<number> {
    const result = await this.prisma.pendingAction.deleteMany({
      // The card of somebody who left has its buttons for a day and is drawn once more after it.
      where: { OR: [{ resolvedAt: { lte: resolvedBefore }, kind: { not: 'person_left' } }, { createdAt: { lte: createdBefore } }] },
    });
    return result.count;
  }

  async leavingCards(): ReturnType<Store['leavingCards']> {
    const rows = await this.prisma.pendingAction.findMany({ where: { kind: 'person_left', state: 'done' }, orderBy: { createdAt: 'asc' } });
    return rows.map(toPending).flatMap(({ id, telegramUserId, chatId, cardMessageId, payload }) => {
      const departure = payload !== null && typeof payload === 'object' && 'departure' in payload ? payload.departure : undefined;
      return typeof departure === 'string' ? [{ id, telegramUserId, chatId, cardMessageId, departure }] : [];
    });
  }

  async purgeHistory(before: Date): Promise<{ actionLog: number; usage: number }> {
    const actionLog = await this.prisma.actionLog.deleteMany({ where: { at: { lt: before } } });
    const usage = await this.prisma.usageRecord.deleteMany({ where: { at: { lt: before } } });
    return { actionLog: actionLog.count, usage: usage.count };
  }

  async logAction(entry: ActionLogEntry): Promise<void> {
    await this.prisma.actionLog.create({ data: actionLogData(entry) });
  }

  async countChanges(query: { telegramUserId: number; since: Date; kinds: readonly LoggedKind[]; excludeId?: string; countRunning?: boolean }): Promise<number> {
    const telegramUserId = BigInt(query.telegramUserId);
    const kinds = [...query.kinds];
    const [done, running] = await Promise.all([
      this.prisma.actionLog.count({ where: { telegramUserId, kind: { in: kinds }, outcome: { in: ['done', 'unconfirmed'] }, at: { gte: query.since } } }),
      query.countRunning === false
        ? Promise.resolve(0)
        : this.prisma.pendingAction.count({
            where: { telegramUserId, kind: { in: kinds }, state: 'running', ...(query.excludeId === undefined ? {} : { id: { not: query.excludeId } }) },
          }),
    ]);
    return done + running;
  }

  async settleAction({ telegramUserId, writeId, outcome }: { telegramUserId: number; writeId: string; outcome: ActionOutcome }): Promise<void> {
    await this.prisma.actionLog.updateMany({ where: { telegramUserId: BigInt(telegramUserId), writeId }, data: { outcome } });
  }

  async openWriteId(query: { telegramUserId: number; writeKey: string; since: Date }): Promise<string | null> {
    const rows = await this.prisma.actionLog.findMany({
      where: { telegramUserId: BigInt(query.telegramUserId), writeKey: query.writeKey, writeId: { not: null }, at: { gte: query.since }, outcome: { in: ['done', 'failed', 'unconfirmed', 'interrupted'] } },
      orderBy: { id: 'desc' },
      select: { writeId: true, outcome: true },
    });
    const closed = new Set(rows.filter((row) => row.outcome === 'done').map((row) => row.writeId));
    for (const row of rows) {
      if (row.outcome === 'failed') closed.add(row.writeId);
      else if (!closed.has(row.writeId)) return row.writeId;
    }
    return null;
  }

  async loggedSteps(actionId: string): Promise<LoggedStep[]> {
    return this.prisma.actionLog.findMany({
      where: { actionId, outcome: { in: ['done', 'failed', 'unconfirmed', 'interrupted', 'cancelled'] } },
      orderBy: { id: 'asc' },
      select: { step: true, outcome: true },
    });
  }

  async recordUsage(entry: UsageEntry): Promise<void> {
    await this.prisma.usageRecord.create({
      data: {
        at: entry.at,
        pool: entry.pool,
        telegramUserId: BigInt(entry.telegramUserId),
        model: entry.model,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        cacheWriteTokens: entry.cacheWriteTokens,
        cacheReadTokens: entry.cacheReadTokens,
        costMicroUsd: BigInt(entry.costMicroUsd),
      },
    });
  }

  async costSince(since: Date, pool: SpendPool): Promise<number> {
    const result = await this.prisma.usageRecord.aggregate({ where: { at: { gte: since }, pool }, _sum: { costMicroUsd: true } });
    return Number(result._sum.costMicroUsd ?? 0n);
  }

  /** Counts one request below the limit; at the limit it changes nothing and returns no row. */
  private async countMemberRequest(telegramUserId: number, day: string, limit: number): Promise<boolean> {
    const counted = await this.prisma.$queryRaw<{ requests: number }[]>`
      INSERT INTO "member_daily_usage" ("telegram_user_id", "day", "requests", "capped_notice")
      VALUES (${BigInt(telegramUserId)}, ${day}, 1, false)
      ON CONFLICT ("telegram_user_id", "day") DO UPDATE SET "requests" = "member_daily_usage"."requests" + 1
      WHERE "member_daily_usage"."requests" < ${limit}
      RETURNING "requests"`;
    return counted.length > 0;
  }

  async takeMemberRequestQuiet(telegramUserId: number, day: string, limit: number): Promise<'counted' | 'capped'> {
    return (await this.countMemberRequest(telegramUserId, day, limit)) ? 'counted' : 'capped';
  }

  async takeMemberRequest(telegramUserId: number, day: string, limit: number): Promise<MemberRequestOutcome> {
    const id = BigInt(telegramUserId);
    if (await this.countMemberRequest(telegramUserId, day, limit)) return 'counted';
    // Over the limit: only the one update that flips the flag sends the over-cap line.
    const flagged = await this.prisma.$executeRaw`
      UPDATE "member_daily_usage" SET "capped_notice" = true
      WHERE "telegram_user_id" = ${id} AND "day" = ${day} AND "capped_notice" = false`;
    return flagged > 0 ? 'capped' : 'silent';
  }

  async memberRequestsUsed(telegramUserId: number, day: string): Promise<number> {
    const row = await this.prisma.memberDailyUsage.findUnique({ where: { telegramUserId_day: { telegramUserId: BigInt(telegramUserId), day } } });
    return row?.requests ?? 0;
  }

  async takeMemberVoice(telegramUserId: number, day: string, limit: number): Promise<boolean> {
    // A voice-only day starts a row with no requests; the request counter upserts over it.
    const counted = await this.prisma.$queryRaw<{ voice_notes: number }[]>`
      INSERT INTO "member_daily_usage" ("telegram_user_id", "day", "requests", "capped_notice", "voice_notes")
      VALUES (${BigInt(telegramUserId)}, ${day}, 0, false, 1)
      ON CONFLICT ("telegram_user_id", "day") DO UPDATE SET "voice_notes" = "member_daily_usage"."voice_notes" + 1
      WHERE "member_daily_usage"."voice_notes" < ${limit}
      RETURNING "voice_notes"`;
    return counted.length > 0;
  }

  async memberVoiceUsed(telegramUserId: number, day: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ voice_notes: number }[]>`
      SELECT "voice_notes" FROM "member_daily_usage" WHERE "telegram_user_id" = ${BigInt(telegramUserId)} AND "day" = ${day}`;
    return rows[0]?.voice_notes ?? 0;
  }

  async webSearchesUsed(telegramUserId: number, day: string): Promise<number> {
    const row = await this.prisma.webSearchDailyUsage.findUnique({ where: { telegramUserId_day: { telegramUserId: BigInt(telegramUserId), day } } });
    return row?.searches ?? 0;
  }

  async addWebSearches(telegramUserId: number, day: string, count: number): Promise<void> {
    if (count <= 0) return;
    const id = BigInt(telegramUserId);
    await this.prisma.webSearchDailyUsage.upsert({
      where: { telegramUserId_day: { telegramUserId: id, day } },
      create: { telegramUserId: id, day, searches: count },
      update: { searches: { increment: count } },
    });
  }

  async pruneWebSearchUsage(beforeDay: string): Promise<number> {
    return (await this.prisma.webSearchDailyUsage.deleteMany({ where: { day: { lt: beforeDay } } })).count;
  }

  countMemberUsersOn(day: string): Promise<number> {
    return this.prisma.memberDailyUsage.count({ where: { day } });
  }

  async pruneMemberUsage(beforeDay: string): Promise<number> {
    return (await this.prisma.memberDailyUsage.deleteMany({ where: { day: { lt: beforeDay } } })).count;
  }

  async createDevMessage(message: NewDevMessage): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO "dev_messages" ("id", "created_at", "telegram_message_id", "text", "reply_text", "file_id", "file_kind")
      VALUES (${randomUUID()}::uuid, ${message.createdAt}, ${BigInt(message.telegramMessageId)}, ${message.text}, ${message.replyText}, ${message.file?.id ?? null}, ${message.file?.kind ?? null})
      ON CONFLICT ("telegram_message_id") DO NOTHING
      RETURNING "id"::text AS "id"`;
    return rows[0]?.id ?? null;
  }

  pruneDevMessages(before: Date): Promise<number> {
    return this.prisma.$executeRaw`DELETE FROM "dev_messages" WHERE "read_at" < ${before}`;
  }

  async createIdea(idea: NewIdea): Promise<Idea> {
    const id = randomUUID();
    const rows = await this.prisma.$queryRaw<IdeaRow[]>`
      INSERT INTO "ideas" ("id", "created_at", "asker_id", "chat_id", "tier", "kind", "title", "summary", "status")
      VALUES (${id}::uuid, ${idea.createdAt}, ${BigInt(idea.askerId)}, ${BigInt(idea.chatId)}, ${idea.tier}, ${idea.kind}, ${idea.title}, ${idea.summary}, 'new')
      RETURNING ${IDEA_COLUMNS}`;
    return toIdea(rows[0]!);
  }

  async listIdeas(filter: IdeaFilter): Promise<Idea[]> {
    const status = filter.status === undefined ? Prisma.empty : Prisma.sql`AND "status" = ${filter.status}`;
    const notified = filter.notified === undefined ? Prisma.empty : filter.notified ? Prisma.sql`AND "notified_at" IS NOT NULL` : Prisma.sql`AND "notified_at" IS NULL`;
    const ids = filter.ids === undefined ? Prisma.empty : Prisma.sql`AND "id" = ANY(${[...filter.ids]}::uuid[])`;
    const order = filter.order === 'oldest' ? Prisma.sql`ORDER BY "created_at" ASC, "id" ASC` : Prisma.sql`ORDER BY "created_at" DESC, "id" DESC`;
    const rows = await this.prisma.$queryRaw<IdeaRow[]>`
      SELECT ${IDEA_COLUMNS} FROM "ideas" WHERE TRUE ${status} ${notified} ${ids} ${order} LIMIT ${filter.limit}`;
    return rows.map(toIdea);
  }

  async markIdeasNotified(ids: readonly string[], at: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.$executeRaw`UPDATE "ideas" SET "notified_at" = ${at} WHERE "id" = ANY(${[...ids]}::uuid[])`;
  }

  async decideIdea(id: string, status: 'taken' | 'skipped', at: Date): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "ideas" SET "status" = ${status}, "decided_at" = ${at} WHERE "id" = ${id}::uuid AND "status" = 'new'`;
    return count > 0;
  }

  purgeIdeas(before: Date): Promise<number> {
    return this.prisma.$executeRaw`DELETE FROM "ideas" WHERE "status" <> 'new' AND "decided_at" < ${before}`;
  }

  async claimJobRun(key: string, at: Date): Promise<boolean> {
    try {
      await this.prisma.jobRun.create({ data: { key, status: 'running', claimedAt: at } });
      return true;
    } catch (error) {
      // The primary key makes the insert the claim: a second writer loses.
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async retryJobRun(key: string, at: Date): Promise<boolean> {
    const result = await this.prisma.jobRun.updateMany({
      where: { key, status: 'failed' },
      data: { status: 'running', claimedAt: at },
    });
    return result.count === 1;
  }

  async finishJobRun(key: string, at: Date): Promise<void> {
    await this.prisma.jobRun.updateMany({
      where: { key, status: 'running' },
      data: { status: 'finished', finishedAt: at },
    });
  }

  async finishJobRuns(keys: readonly string[], at: Date): Promise<void> {
    if (keys.length === 0) return;
    await this.prisma.jobRun.createMany({
      data: keys.map((key) => ({ key, status: 'finished', claimedAt: at, finishedAt: at })),
      skipDuplicates: true,
    });
  }

  async failJobRun(key: string): Promise<void> {
    await this.prisma.jobRun.updateMany({
      where: { key, status: 'running' },
      data: { status: 'failed' },
    });
  }

  async jobRunStatus(key: string): Promise<JobRunStatus | null> {
    const row = await this.prisma.jobRun.findUnique({ where: { key }, select: { status: true } });
    if (row === null) return null;
    if (row.status === 'running' || row.status === 'failed' || row.status === 'finished') return row.status;
    throw new Error(`job run ${key} has an unknown status`);
  }

  async releaseInterruptedJobRuns(): Promise<number> {
    const result = await this.prisma.jobRun.deleteMany({ where: { status: 'running', NOT: AT_MOST_ONCE_PREFIXES.map((prefix) => ({ key: { startsWith: prefix } })) } });
    return result.count;
  }

  async pruneJobRuns(prefix: string, before: Date): Promise<number> {
    const result = await this.prisma.jobRun.deleteMany({
      where: { key: { startsWith: prefix }, claimedAt: { lt: before } },
    });
    return result.count;
  }

  async listKnowledgePages(): Promise<KnowledgePage[]> {
    const rows = await this.prisma.knowledgePage.findMany();
    return rows.map((row) => ({
      id: row.id,
      workspace: row.workspace === 'UK' ? 'UK' : 'DE',
      title: row.title,
      url: row.url,
      text: row.text,
      editedAt: row.editedAt,
      syncedAt: row.syncedAt,
      publicUrl: row.publicUrl,
    }));
  }

  async upsertKnowledgePage(page: KnowledgePage): Promise<boolean> {
    // One statement: the update applies only to a row of the same workspace,
    // so a row of the other workspace is left as it is and no row is written.
    const written = await this.prisma.$executeRaw`
      INSERT INTO "knowledge_pages" ("id", "workspace", "title", "url", "text", "edited_at", "synced_at", "public_url")
      VALUES (${page.id}, ${page.workspace}, ${page.title}, ${page.url}, ${page.text}, ${page.editedAt}, ${page.syncedAt}, ${page.publicUrl})
      ON CONFLICT ("id") DO UPDATE SET
        "title" = EXCLUDED."title", "url" = EXCLUDED."url", "text" = EXCLUDED."text",
        "edited_at" = EXCLUDED."edited_at", "synced_at" = EXCLUDED."synced_at", "public_url" = EXCLUDED."public_url"
      WHERE "knowledge_pages"."workspace" = EXCLUDED."workspace"`;
    return written > 0;
  }

  async deleteKnowledgePages(workspace: KnowledgeWorkspace, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.knowledgePage.deleteMany({ where: { workspace, id: { in: [...ids] } } });
  }

  async getMailCursor(label: string): Promise<MailWatchState | null> {
    const row = await this.prisma.mailCursor.findUnique({ where: { label } });
    return row === null
      ? null
      : {
          uidValidity: row.uidValidity,
          lastUid: row.lastUid,
          failedUids: row.failedUids as Record<string, number>,
          owedAfter: row.owedAfter,
        };
  }

  async setMailCursor(label: string, state: MailWatchState): Promise<void> {
    const data = { uidValidity: state.uidValidity, lastUid: state.lastUid, failedUids: state.failedUids,
      owedAfter: state.owedAfter,
    };
    await this.prisma.mailCursor.upsert({
      where: { label },
      create: { label, ...data },
      update: data,
    });
  }

  async getApplicationCursor(): Promise<ApplicationCursor | null> {
    const row = await this.prisma.applicationCursor.findUnique({ where: { key: APPLICATION_CURSOR_KEY } });
    return row === null ? null : { lastCreatedAt: row.lastCreatedAt, lastId: row.lastId, baselineDone: row.baselineDone };
  }

  async beginApplicationAlerts(epoch: ApplicationCursorPosition, suppressed: readonly NewApplicationDelivery[], now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.$executeRaw`
        INSERT INTO "application_cursors" ("key", "last_created_at", "last_id", "baseline_done")
        VALUES (${APPLICATION_CURSOR_KEY}, ${epoch.lastCreatedAt}, ${epoch.lastId}, true)
        ON CONFLICT ("key") DO UPDATE SET "baseline_done" = true
        WHERE "application_cursors"."baseline_done" = false
          AND "application_cursors"."last_created_at" = EXCLUDED."last_created_at"
          AND "application_cursors"."last_id" = EXCLUDED."last_id"`;
      if (claimed !== 1) return false;
      for (let i = 0; i < suppressed.length; i += BASELINE_CHUNK) {
        await tx.applicationAlertDelivery.createMany({
          data: suppressed.slice(i, i + BASELINE_CHUNK).map((item) => deliveryRow(item, now, 'sent', 'baseline')),
          skipDuplicates: true,
        });
      }
      return true;
    }, { maxWait: START_MAX_WAIT_MS, timeout: START_TIMEOUT_MS });
  }

  async recordApplicationScan(
    items: readonly NewApplicationDelivery[],
    advanceTo: ApplicationCursorPosition | null,
    now: Date,
  ): Promise<ApplicationScanResult> {
    return this.prisma.$transaction(async (tx) => {
      // The row lock serializes overlapping scans: the read of earlier rows below then sees every row a
      // concurrent scan wrote, so exactly one scan reports an application as first delivered.
      const [state] = await tx.$queryRaw<{ baseline_done: boolean }[]>`
        SELECT "baseline_done" FROM "application_cursors" WHERE "key" = ${APPLICATION_CURSOR_KEY} FOR UPDATE`;
      if (state?.baseline_done !== true) throw new Error('application alerts not started');
      if (advanceTo !== null) {
        await tx.applicationCursor.update({ where: { key: APPLICATION_CURSOR_KEY }, data: { lastCreatedAt: advanceTo.lastCreatedAt, lastId: advanceTo.lastId } });
      }
      if (items.length === 0) return { added: 0, firstDelivered: [] };
      const ids = [...new Set(items.map((item) => item.applicationId))];
      const earlier = await tx.applicationAlertDelivery.findMany({
        where: { applicationId: { in: ids } },
        select: { applicationId: true },
        distinct: ['applicationId'],
      });
      const created = await tx.applicationAlertDelivery.createManyAndReturn({
        data: items.map((item) => deliveryRow(item, now, 'pending', null)),
        skipDuplicates: true,
        select: { applicationId: true },
      });
      const known = new Set(earlier.map((row) => row.applicationId));
      const written = new Set(created.map((row) => row.applicationId));
      return { added: created.length, firstDelivered: ids.filter((id) => written.has(id) && !known.has(id)) };
    });
  }

  async claimApplicationDeliveries(now: Date, limit: number, leaseMs: number): Promise<ApplicationDelivery[]> {
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const leaseToken = randomUUID();
    const rows = await this.prisma.$queryRaw<{ id: number; application_id: string; recipient: bigint; attempts: number }[]>`
      WITH picked AS MATERIALIZED (
        SELECT s."id" FROM "application_alert_deliveries" s
        WHERE s."status" = 'pending' AND s."next_attempt_at" <= ${now}
        ORDER BY s."next_attempt_at", s."id"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED)
      UPDATE "application_alert_deliveries" d
      SET "attempts" = d."attempts" + 1, "next_attempt_at" = ${leaseUntil}, "lease_token" = ${leaseToken}, "updated_at" = ${now}
      FROM picked
      WHERE d."id" = picked."id" AND d."status" = 'pending'
      RETURNING d."id", d."application_id", d."recipient", d."attempts"`;
    return rows
      .map((r) => ({ id: r.id, applicationId: r.application_id, recipient: Number(r.recipient), attempts: r.attempts, leaseToken }))
      .sort((a, b) => a.id - b.id);
  }

  async settleApplicationDelivery(
    id: number,
    leaseToken: string,
    status: Exclude<ApplicationDeliveryStatus, 'pending'>,
    errorCode: string | null,
    now: Date,
  ): Promise<void> {
    await this.prisma.applicationAlertDelivery.updateMany({
      where: { id, leaseToken, status: 'pending' },
      data: { status, lastErrorCode: storedErrorCode(errorCode), updatedAt: now },
    });
  }

  async retryApplicationDelivery(id: number, leaseToken: string, nextAttemptAt: Date, errorCode: string, now: Date): Promise<void> {
    await this.prisma.applicationAlertDelivery.updateMany({
      where: { id, leaseToken, status: 'pending' },
      data: { nextAttemptAt, lastErrorCode: storedErrorCode(errorCode), updatedAt: now },
    });
  }

  async findMember(userId: number): Promise<MemberRecord | null> {
    const row = await this.prisma.member.findUnique({ where: { userId: BigInt(userId) } });
    return row ? toMember(row) : null;
  }

  async saveMemberJoin(join: NewMemberJoin): Promise<void> {
    const data = {
      firstName: join.firstName,
      username: join.username,
      joinedAt: join.joinedAt,
      welcomeMessageId: join.welcomeMessageId,
      reminderDueAt: join.reminderDueAt,
      reminderClaimedAt: null,
      reminderMessageId: null,
      doneAt: null,
      leftAt: null,
    };
    await this.prisma.member.upsert({
      where: { userId: BigInt(join.userId) },
      create: { userId: BigInt(join.userId), ...data },
      update: data,
    });
  }

  async saveMemberRejoin(userId: number, firstName: string, username: string | null, removal: DueDeletion): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.member.update({ where: { userId: BigInt(userId) }, data: { firstName, username, leftAt: null } });
      await upsertDeletion(tx, removal);
    });
  }

  async markMemberLeft(userId: number, at: Date, removals: readonly DueDeletion[]): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.member.updateMany({ where: { userId: BigInt(userId), leftAt: null }, data: { leftAt: at } });
      if (result.count !== 1) return false;
      for (const removal of removals) await upsertDeletion(tx, removal);
      return true;
    });
  }

  async markMemberDone(userId: number, at: Date, removals: readonly DueDeletion[]): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.member.updateMany({ where: { userId: BigInt(userId), ...PENDING_MEMBER }, data: { doneAt: at } });
      if (result.count !== 1) return false;
      for (const removal of removals) await upsertDeletion(tx, removal);
      return true;
    });
  }

  async dueMemberReminders(now: Date): Promise<MemberRecord[]> {
    const rows = await this.prisma.member.findMany({
      where: { ...PENDING_MEMBER, reminderClaimedAt: null, reminderDueAt: { lte: now } },
      orderBy: { reminderDueAt: 'asc' },
    });
    return rows.map(toMember);
  }

  async claimMemberReminder(userId: number, joinedAt: Date, at: Date): Promise<boolean> {
    const result = await this.prisma.member.updateMany({
      where: { userId: BigInt(userId), ...PENDING_MEMBER, joinedAt, reminderClaimedAt: null, reminderDueAt: { lte: at } },
      data: { reminderClaimedAt: at },
    });
    return result.count === 1;
  }

  async releaseMemberReminder(userId: number): Promise<void> {
    await this.prisma.member.updateMany({ where: { userId: BigInt(userId), reminderMessageId: null }, data: { reminderClaimedAt: null } });
  }

  async setMemberReminderMessage(userId: number, messageId: number): Promise<void> {
    await this.prisma.member.update({ where: { userId: BigInt(userId) }, data: { reminderMessageId: messageId } });
  }

  async listPendingMembers(): Promise<MemberRecord[]> {
    const rows = await this.prisma.member.findMany({ where: PENDING_MEMBER, orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }] });
    return rows.map(toMember);
  }

  async purgeLeftMembers(before: Date): Promise<number> {
    return this.prisma.$executeRaw`DELETE FROM "members" m WHERE m."left_at" < ${before} AND NOT EXISTS (SELECT 1 FROM "scheduled_deletions" d WHERE d."user_id" = m."user_id")`;
  }

  async scheduleDeletion(deletion: DueDeletion): Promise<void> {
    await upsertDeletion(this.prisma, deletion);
  }

  async findDeletion(messageId: number): Promise<DueDeletion | null> {
    const row = await this.prisma.scheduledDeletion.findUnique({ where: { messageId } });
    return row ? toDeletion(row) : null;
  }

  async dueDeletions(now: Date): Promise<DueDeletion[]> {
    const rows = await this.prisma.scheduledDeletion.findMany({ where: { deleteAt: { lte: now } }, orderBy: { deleteAt: 'asc' } });
    return rows.map(toDeletion);
  }

  async removeDeletion(messageId: number): Promise<void> {
    await this.prisma.scheduledDeletion.deleteMany({ where: { messageId } });
  }

  createConversation(conversation: NewConversation, first?: ChatMessageRecord): Promise<boolean> {
    const { id, userId, kind, title, originPageId, originMessageId, parentConversationId, createdAt } = conversation;
    return this.prisma.$transaction(async (tx) => {
      if (!(await holdOrigin(tx, conversation))) return false;
      const live = await tx.$executeRaw`
        INSERT INTO "conversations" ("id", "user_id", "kind", "title", "origin_page_id", "origin_message_id", "parent_conversation_id", "created_at", "last_message_at")
        VALUES (${id}::uuid, ${BigInt(userId)}, ${kind}, ${title}, ${originPageId}, ${originMessageId}, ${parentConversationId}::uuid, ${createdAt}, ${createdAt})
        ON CONFLICT ("id") DO UPDATE SET "last_message_at" = GREATEST("conversations"."last_message_at", EXCLUDED."last_message_at")
          WHERE "conversations"."user_id" = EXCLUDED."user_id" AND "conversations"."deleted_at" IS NULL`;
      if (live === 0) return false;
      // The first question replies to a message of the conversation it was asked from.
      if (first !== undefined) await insertInConversation(tx, id, first, parentConversationId);
      return true;
    });
  }

  async discardEmptyConversation(userId: number, id: string): Promise<void> {
    await this.prisma.$executeRaw`
      DELETE FROM "conversations" WHERE "id" = ${id}::uuid AND "user_id" = ${BigInt(userId)} AND "deleted_at" IS NULL
        AND NOT EXISTS (SELECT 1 FROM "chat_messages" WHERE "conversation_id" = ${id}::uuid)`;
  }

  async getConversation(userId: number, id: string): Promise<Conversation | null> {
    const row = await this.prisma.conversation.findFirst({ where: { id, userId: BigInt(userId), deletedAt: null } });
    return row ? toConversation(row) : null;
  }

  async touchConversation(userId: number, id: string, at: Date): Promise<boolean> {
    const touched = await this.prisma.$executeRaw`
      UPDATE "conversations" SET "last_message_at" = GREATEST("last_message_at", ${at})
      WHERE "id" = ${id}::uuid AND "user_id" = ${BigInt(userId)} AND "deleted_at" IS NULL`;
    return touched > 0;
  }

  async seeConversation(userId: number, id: string, upTo: Date): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "conversations" SET "seen_at" = GREATEST("seen_at", ${upTo}) WHERE "id" = ${id}::uuid AND "user_id" = ${BigInt(userId)}`;
  }

  async listConversations(userId: number, limit: number): Promise<Conversation[]> {
    const rows = await this.prisma.conversation.findMany({ where: { userId: BigInt(userId), deletedAt: null }, orderBy: [{ lastMessageAt: 'desc' }, { id: 'asc' }], take: limit });
    return rows.map(toConversation);
  }

  async countConversationMessages(userId: number, ids: readonly string[]): Promise<Map<string, number>> {
    const rows = await this.prisma.chatMessage.groupBy({ by: ['conversationId'], where: { chatId: BigInt(userId), conversationId: { in: [...ids] } }, _count: true });
    return new Map(rows.map((row) => [row.conversationId!, row._count]));
  }

  async renameConversation(userId: number, id: string, title: string): Promise<boolean> {
    const { count } = await this.prisma.conversation.updateMany({ where: { id, userId: BigInt(userId), deletedAt: null }, data: { title, titleChosen: true } });
    return count > 0;
  }

  deleteConversation(userId: number, id: string, now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => (await deleteWithThreads(tx, userId, [id], id, now)) > 0);
  }

  async conversationDeleted(userId: number, id: string): Promise<boolean> {
    return (await this.prisma.conversation.count({ where: { id, userId: BigInt(userId), deletedAt: { not: null } } })) > 0;
  }

  restoreConversation(userId: number, id: string, deletedAfter: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // Held until the commit, so a delete of the chat above comes wholly before this and is seen, or after it and takes the thread.
      const above = await holdInOrder(tx, Prisma.sql`
        SELECT a."id" FROM "conversations" a WHERE a."user_id" = ${BigInt(userId)} AND a."id" IN (
          SELECT c."parent_conversation_id" FROM "conversations" c WHERE c."id" = ${id}::uuid
          UNION ALL SELECT p."conversation_id" FROM "conversations" c JOIN "answer_pages" p ON p."id" = c."origin_page_id" WHERE c."id" = ${id}::uuid)`);
      if (above.some((row) => row.deleted)) return false;
      // Locked before their messages are read: a question withdrawn meanwhile leaves its conversation empty, which stays deleted.
      const taken = Prisma.sql`"user_id" = ${BigInt(userId)} AND "deleted_with" = ${id}::uuid AND "deleted_at" > ${deletedAfter}`;
      await downThreads(tx, userId, [id], taken, (level) => tx.$queryRaw`SELECT "id" FROM "conversations" WHERE ${taken} AND "id" = ANY(${level}::uuid[]) ORDER BY "id" FOR UPDATE`);
      const restored = await tx.$executeRaw`
        UPDATE "conversations" SET "deleted_at" = NULL, "deleted_with" = NULL
        WHERE ${taken} AND EXISTS (SELECT 1 FROM "chat_messages" m WHERE m."conversation_id" = "conversations"."id")`;
      return restored > 0;
    });
  }

  purgeConversations({ deletedUpTo, idleUpTo, now }: ConversationPurge): Promise<PurgedConversations> {
    return this.prisma.$transaction(async (tx) => {
      const idle = idleUpTo === undefined ? Prisma.empty : Prisma.sql`OR ("deleted_at" IS NULL AND "last_message_at" <= ${idleUpTo})`;
      const found = await tx.$queryRaw<{ id: string; deleted: boolean }[]>`
        SELECT "id", "deleted_at" IS NOT NULL AS "deleted" FROM "conversations" WHERE "deleted_at" <= ${deletedUpTo} ${idle} ORDER BY "id" FOR UPDATE SKIP LOCKED`;
      // A message is stored just before it moves the date of its conversation: one that came in between keeps it.
      const written =
        idleUpTo === undefined || found.length === 0
          ? []
          : await tx.$queryRaw<{ id: string }[]>`
              SELECT DISTINCT "conversation_id" AS "id" FROM "chat_messages" WHERE "conversation_id" = ANY(${found.map((row) => row.id)}::uuid[]) AND "sent_at" > ${idleUpTo}`;
      const kept = new Set(written.map((row) => row.id));
      const deleted = found.filter((row) => row.deleted).map((row) => row.id);
      const unused = found.filter((row) => !row.deleted && !kept.has(row.id)).map((row) => row.id);
      const ids = await withoutThreadsLeft(tx, deleted, unused);
      if (ids.length === 0) return { conversations: 0, messages: 0, pages: 0 };
      // Rows of the main chat and of groups carry no conversation, so none of them can match these ids.
      await keepCards(tx, Prisma.sql`q."conversation_id" = ANY(${ids}::uuid[])`);
      await purgeNotesOf(tx, ids, ids.filter((id) => deleted.includes(id)));
      const messages = await tx.$executeRaw`DELETE FROM "chat_messages" WHERE "conversation_id" = ANY(${ids}::uuid[])`;
      const conversations = await tx.$executeRaw`DELETE FROM "conversations" WHERE "id" = ANY(${ids}::uuid[])`;
      // Whatever still names such a page: with its conversation gone nothing would hide it any more.
      const pages = await deletePages(tx, Prisma.sql`p."conversation_id" = ANY(${ids}::uuid[])`, now);
      return { conversations, messages, pages };
    });
  }

  removeChatMessage(userId: number, conversationId: ConversationId, messageId: number, now: Date): Promise<number[] | null> {
    const chat = Prisma.sql`"chat_id" = ${BigInt(userId)} AND ${inConversation(userId, conversationId)}`;
    return this.prisma.$transaction(async (tx) => {
      if (conversationId !== null && !(await lockConversation(tx, userId, conversationId))) return null;
      // An answer on its way to this question is stored before this lock, and read below, or finds the question gone.
      await tx.$queryRaw`SELECT 1 FROM "chat_messages" WHERE ${chat} AND "message_id" = ${messageId} FOR UPDATE`;
      const rows = await tx.$queryRaw<{ message_id: number; page_id: string | null }[]>`
        SELECT "message_id", "page_id" FROM "chat_messages" WHERE ${chat} AND NOT "card" AND ("message_id" = ${messageId} OR "reply_to" = ${messageId}) ORDER BY "message_id" FOR UPDATE`;
      if (!rows.some((row) => row.message_id === messageId)) return null;
      const ids = rows.map((row) => row.message_id);
      const pageIds = rows.flatMap((row) => (row.page_id === null ? [] : [row.page_id]));
      await tx.$queryRaw`SELECT 1 FROM "answer_pages" WHERE "id" = ANY(${pageIds}::varchar[]) ORDER BY "id" FOR UPDATE`;
      // Read after the locks above: a thread being started from one of these is stored by now, or finds its answer gone.
      const threads = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "conversations" WHERE "user_id" = ${BigInt(userId)} AND ("origin_message_id" = ANY(${ids}::integer[]) OR "origin_page_id" = ANY(${pageIds}::varchar[]))`;
      await deleteWithThreads(tx, userId, threads.map((row) => row.id), null, now);
      const removal = async (): Promise<number[]> => {
        await keepCards(tx, Prisma.sql`q."chat_id" = ${BigInt(userId)} AND q."message_id" = ${messageId}`);
        // Every row of another message is changed before the DELETE: its trigger locks the summary of the chat, and a removal
        // that waited for a message after that would wait for one that itself waits for the summary.
        await tx.$executeRaw`
          UPDATE "chat_messages" SET "quote_text" = NULL, "quote_rank" = NULL WHERE "chat_id" = ${BigInt(userId)} AND "quoted_message_id" = ANY(${ids}::integer[])`;
        const gone = await tx.$queryRaw<{ message_id: number }[]>`DELETE FROM "chat_messages" WHERE ${chat} AND "message_id" = ANY(${ids}::integer[]) RETURNING "message_id"`;
        return gone.map((row) => row.message_id);
      };
      const gone = conversationId === null ? await removal() : await retitled(tx, conversationId, removal);
      await deletePages(tx, Prisma.sql`p."id" = ANY(${pageIds}::varchar[]) AND p."asker_id" = ${BigInt(userId)}`, now);
      return gone.includes(messageId) ? gone : null;
    });
  }

  async recordChatMessage(message: ChatMessageRecord, shownText: string | null = null): Promise<boolean> {
    const { conversationId } = message;
    const shown = shownText !== null && message.chatId > 0 && message.answer?.card === true && message.text.trim() !== '' ? shownText : null;
    if (conversationId === null) return (await insertChatMessage(this.prisma, message, null, shown)) > 0;
    return this.prisma.$transaction(async (tx) => {
      // The lock puts a deletion wholly before the message, which is then not stored, or wholly after it.
      const [row] = await tx.$queryRaw<{ deleted: boolean }[]>`SELECT "deleted_at" IS NOT NULL AS "deleted" FROM "conversations" WHERE "id" = ${conversationId}::uuid FOR UPDATE`;
      return row?.deleted !== true && (await insertInConversation(tx, conversationId, message, conversationId, shown));
    });
  }

  async editChatMessage(chatId: number, conversationId: ConversationId, messageId: number, text: string, shownText: string | null = null): Promise<boolean> {
    const shown = shownText !== null && chatId > 0 && text.trim() !== '' ? shownText : null;
    const changed = await this.prisma.$executeRaw`
      UPDATE "chat_messages" SET "text" = ${text},
        "shown_text" = CASE WHEN "card" AND "chat_id" > 0 AND ${shown}::text IS NOT NULL THEN ${shown}::text ELSE NULL END,
        "revision" = "revision" + 1
      WHERE "chat_id" = ${BigInt(chatId)} AND "message_id" = ${messageId} AND ${inConversation(chatId, conversationId)}`;
    return changed > 0;
  }

  async cardShownTexts(userId: number, messageIds: readonly number[]): Promise<Map<number, string>> {
    if (userId <= 0 || messageIds.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ message_id: number; shown_text: string }[]>`
      SELECT "message_id", "shown_text" FROM "chat_messages"
      WHERE "chat_id" = ${BigInt(userId)} AND "conversation_id" IS NULL AND "card" AND "shown_text" IS NOT NULL
        AND "message_id" = ANY(${messageIds}::integer[])`;
    return new Map(rows.map((row) => [row.message_id, row.shown_text]));
  }

  async getChatMessage(chatId: number, conversationId: ConversationId, messageId: number): Promise<ChatMessageRecord | null> {
    const rows = await this.prisma.$queryRaw<(ChatMessageRow & { tier: 'exec' | 'member' | null; answer_rank: AnswerRank | null; page_id: string | null; origin_chat_id: bigint | null; source_chat_ids: bigint[]; reply_to: number | null; card: boolean })[]>`
      SELECT ${CHAT_MESSAGE_COLUMNS}, "tier", "answer_rank", "page_id", "origin_chat_id", "source_chat_ids", "reply_to", "card" FROM "chat_messages" m
      WHERE "chat_id" = ${BigInt(chatId)} AND "message_id" = ${messageId} AND ${inConversation(chatId, conversationId)}
        AND NOT EXISTS (SELECT 1 FROM "conversations" d WHERE d."id" = m."conversation_id" AND d."deleted_at" IS NOT NULL)`;
    const row = rows[0];
    if (!row) return null;
    return {
      ...toChatMessage(row),
      ...(row.card ? { card: true } : {}),
      ...(row.tier === null ? {} : { answerTier: row.tier, answerRank: row.answer_rank, ...(row.reply_to === null ? {} : { answerReplyTo: row.reply_to }), ...(row.page_id === null ? {} : { answerPageId: row.page_id }), ...toAnswerOrigins(row) }),
    };
  }

  async answerPageSources(chatId: number, pageId: string): Promise<StoredSource[]> {
    const rows = await this.prisma.$queryRaw<{ sources: unknown }[]>`
      SELECT "sources" FROM "chat_messages" WHERE "chat_id" = ${BigInt(chatId)} AND "page_id" = ${pageId} AND "sources" IS NOT NULL LIMIT 1`;
    return parseStoredSources(rows[0]?.sources);
  }

  answerPageChat(userId: number, pageId: string): Promise<string | null> {
    return chatOfPage(this.prisma, userId, pageId);
  }

  answerPageIn(userId: number, pageId: string, conversationId: ConversationId): Promise<boolean> {
    return pageIn(this.prisma, userId, pageId, conversationId);
  }

  async chatMessageAnswered(chatId: number, messageId: number): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<unknown[]>`
      SELECT 1 FROM "chat_messages" WHERE "chat_id" = ${BigInt(chatId)} AND "reply_to" = ${messageId} AND "message_id" <> ${messageId} LIMIT 1`;
    return rows.length > 0;
  }

  async deleteChatMessage(chatId: number, conversationId: ConversationId, messageId: number): Promise<boolean> {
    const removal = async (db: Prisma.TransactionClient): Promise<number> => {
      await clearBoundQuotes(db, Prisma.sql`o."chat_id" = ${BigInt(chatId)} AND o."message_id" = ${messageId} AND ${inConversation(chatId, conversationId, Prisma.sql`o.`)}`);
      return db.$executeRaw`
        DELETE FROM "chat_messages" WHERE "chat_id" = ${BigInt(chatId)} AND "message_id" = ${messageId} AND ${inConversation(chatId, conversationId)}`;
    };
    const id = rowConversation(chatId, conversationId);
    if (id === null) return (await removal(this.prisma)) > 0;
    return this.prisma.$transaction(async (tx) => {
      // Deleted or not, so that a restore sees this message or its absence, never both.
      await tx.$queryRaw`SELECT 1 FROM "conversations" WHERE "id" = ${id}::uuid AND "user_id" = ${BigInt(chatId)} FOR UPDATE`;
      return (await retitled(tx, id, () => removal(tx))) > 0;
    });
  }

  async setChatReaction(chatId: number, conversationId: ConversationId, messageId: number, reaction: string | null): Promise<boolean> {
    const changed = await this.prisma.$executeRaw`
      UPDATE "chat_messages" SET "reaction" = ${reaction} WHERE "chat_id" = ${BigInt(chatId)} AND "message_id" = ${messageId} AND ${inConversation(chatId, conversationId)}`;
    return changed > 0;
  }

  async searchChatMessages(query: ChatMessageQuery): Promise<ChatMessageRecord[]> {
    if (query.chatIds.length === 0 || query.limit <= 0 || query.senderIds?.length === 0) return [];
    const chatIds = query.chatIds.map((id) => BigInt(id));
    const until = query.until === undefined ? Prisma.empty : Prisma.sql`AND "sent_at" <= ${query.until}`;
    const tier = query.includeExecRows ? Prisma.empty : Prisma.sql`AND ("tier" IS DISTINCT FROM 'exec') AND ("answer_rank" IS DISTINCT FROM 'exec')`;
    const rank = query.includeOfficerRows === false ? Prisma.sql`AND ("answer_rank" IS DISTINCT FROM 'officer')` : Prisma.empty;
    const senders =
      query.senderIds === undefined ? Prisma.empty : Prisma.sql`AND "text" <> '' AND "sender_id" = ANY(${query.senderIds.map((id) => BigInt(id))}::bigint[])`;
    const text = query.senderIds === undefined && !(query.filesOnly === true && query.terms.length === 0) ? textCondition(query.terms, query.match) : Prisma.empty;
    const files = query.filesOnly === true ? Prisma.sql`AND "reply_to" IS NULL AND "text" ~ ${FILE_MARKER_PATTERN}` : Prisma.empty;
    const own = query.ownChatOnly === true ? Prisma.sql`AND ("origin_chat_id" IS NULL OR "origin_chat_id" = "chat_id") AND "source_chat_ids" <@ ARRAY["chat_id"]` : Prisma.empty;
    const privateRows = query.privateRows === 'all' ? IN_LIVE_CONVERSATION : Prisma.sql`(${conversationIs(query.privateRows.only)} AND ${IN_LIVE_CONVERSATION})`;
    const rows = await this.prisma.$queryRaw<(ChatMessageRow & { bot: boolean; card: boolean; card_state: PendingState | null; answer_rank: AnswerRank | null; origin_chat_id: bigint | null; source_chat_ids: bigint[]; conversation: Pick<Conversation, 'kind' | 'title'> | null })[]>`
      SELECT ${CHAT_MESSAGE_COLUMNS}, ("reply_to" IS NOT NULL) AS "bot", "card", "answer_rank", "origin_chat_id", "source_chat_ids",
        (SELECT json_build_object('kind', c."kind", 'title', c."title") FROM "conversations" c WHERE c."id" = "chat_messages"."conversation_id") AS "conversation",
        CASE WHEN "card" THEN (SELECT p."state"::text FROM "pending_actions" p WHERE p."chat_id" = "chat_messages"."chat_id" AND p."card_message_id" = "chat_messages"."message_id" LIMIT 1) END AS "card_state"
      FROM "chat_messages"
      WHERE "chat_id" = ANY(${chatIds}::bigint[]) AND "sent_at" >= ${query.since}
        AND ("chat_id" < 0 OR ${privateRows}) ${until} ${tier} ${rank} ${senders} ${text} ${files} ${own}
        AND ("reply_to" IS NULL OR EXISTS (
          SELECT 1 FROM "chat_messages" q WHERE q."chat_id" = "chat_messages"."chat_id" AND q."message_id" = "chat_messages"."reply_to"))
      ORDER BY "sent_at" DESC, "message_id" DESC
      LIMIT ${query.limit}`;
    return rows.map((row) => ({ ...toChatMessage(row), bot: row.bot, ...(row.conversation === null ? {} : { conversation: row.conversation }), ...(row.origin_chat_id === null && row.source_chat_ids.length === 0 ? {} : { answerRank: row.answer_rank, ...toAnswerOrigins(row) }), ...(row.card ? { card: true, ...(row.card_state === null ? {} : { cardState: row.card_state }) } : {}) }));
  }

  async chatContext(query: ChatContextQuery): Promise<ChatContextRow[]> {
    if (query.limit <= 0) return [];
    // A stored quote follows the same rank rule as the answers: a quote without a rank is shown to no one.
    const quoteRanks = visibleQuoteRanks(query);
    const before =
      query.before === undefined
        ? Prisma.empty
        : Prisma.sql`AND (m."sent_at", m."message_id") < (${query.before.date}::timestamptz, ${query.before.messageId}::bigint)`;
    const rows = await this.prisma.$queryRaw<ChatContextSqlRow[]>`
      SELECT m."message_id", m."sent_at", m."sender_id", m."sender_name", m."text", (m."reply_to" IS NOT NULL) AS "bot", m."card", m."page_id",
        CASE WHEN m."card" THEN (SELECT p."state"::text FROM "pending_actions" p WHERE p."chat_id" = m."chat_id" AND p."card_message_id" = m."message_id" LIMIT 1) END AS "card_state",
        CASE WHEN m."card" THEN (SELECT p."resolved_at" FROM "pending_actions" p WHERE p."chat_id" = m."chat_id" AND p."card_message_id" = m."message_id" LIMIT 1) END AS "card_ended_at",
        CASE WHEN m."card" THEN (SELECT p."telegram_user_id" FROM "pending_actions" p WHERE p."chat_id" = m."chat_id" AND p."card_message_id" = m."message_id" LIMIT 1) END AS "card_asker_id", m."answer_rank", m."reaction", m."sources", m."origin_chat_id", m."source_chat_ids", m."mentions", ${query.forSummary === true ? GROUP_BOUND : Prisma.sql`false`} AS "group_bound",
        m."quoted_message_id", CASE WHEN m."quote_rank" = ANY(${quoteRanks}::text[]) THEN m."quote_text" END AS "quote_text",
        o."text" AS "quoted_row_text", o."answer_rank" AS "quoted_row_rank", o."origin_chat_id" AS "quoted_row_origin_chat_id", o."source_chat_ids" AS "quoted_row_source_chat_ids"
      FROM "chat_messages" m
      LEFT JOIN "chat_messages" o ON m."quote_text" IS NOT NULL AND o."chat_id" = m."chat_id" AND o."message_id" = m."quoted_message_id" AND ${boundRow(Prisma.sql`o.`)}
      WHERE m."chat_id" = ${BigInt(query.chatId)} AND ${inConversation(query.chatId, query.conversationId, Prisma.sql`m.`)} AND m."thread_id" IS NOT DISTINCT FROM ${query.threadId}
        AND m."sent_at" >= ${query.since} AND m."text" <> ''
        AND (${query.excludeMessageId}::integer IS NULL OR m."message_id" <> ${query.excludeMessageId}::integer)
        AND (m."reply_to" IS NULL OR EXISTS (
          SELECT 1 FROM "chat_messages" q WHERE q."chat_id" = m."chat_id" AND q."message_id" = m."reply_to")) ${rankCondition(query, Prisma.sql`m.`)} ${before}
      ORDER BY ${query.forSummary === true ? Prisma.sql`m."sent_at", m."message_id"` : Prisma.sql`m."sent_at" DESC, m."message_id" DESC`}
      LIMIT ${query.limit}`;
    return rows.map((row) => ({
      messageId: row.message_id,
      date: row.sent_at,
      senderId: row.sender_id === null ? null : Number(row.sender_id),
      senderName: row.sender_name,
      text: row.text,
      bot: row.bot,
      card: row.card,
      ...(row.card_state === null ? {} : { cardState: row.card_state }),
      ...(row.card_asker_id === null ? {} : { cardAskerId: Number(row.card_asker_id) }),
      ...(row.card_ended_at === null ? {} : { cardEndedAt: row.card_ended_at }),
      ...(row.origin_chat_id === null ? {} : { originChatId: Number(row.origin_chat_id) }),
      ...(row.source_chat_ids.length === 0 ? {} : { sourceChatIds: row.source_chat_ids.map(Number) }),
      ...(row.group_bound ? { groupBound: true as const } : {}),
      ...(row.page_id === null ? {} : { pageId: row.page_id }),
      ...(row.bot ? { rank: row.answer_rank } : {}),
      ...(row.sources === null ? {} : { sources: parseStoredSources(row.sources) }),
      ...replyOf(row),
      ...(row.quote_text === null || row.quoted_row_text === null
        ? {}
        : {
            quoted: {
              text: row.quoted_row_text,
              rank: row.quoted_row_rank,
              ...(row.quoted_row_origin_chat_id === null ? {} : { originChatId: Number(row.quoted_row_origin_chat_id) }),
              ...(row.quoted_row_source_chat_ids === null || row.quoted_row_source_chat_ids.length === 0 ? {} : { sourceChatIds: row.quoted_row_source_chat_ids.map(Number) }),
            },
          }),
      ...(row.mentions === null ? {} : { mentions: parseStoredPicks(row.mentions) }),
      ...(row.reaction === null ? {} : { reaction: row.reaction }),
    }));
  }

  async historyStart(chatId: number, conversationId: ConversationId): Promise<ChatRowCursor | null> {
    const rows = await this.prisma.$queryRaw<{ from_sent_at: Date; from_message_id: number }[]>`
      SELECT "from_sent_at", "from_message_id" FROM "conversation_memory" WHERE "chat_id" = ${BigInt(chatId)} AND "conversation_id" IS NOT DISTINCT FROM ${conversationId}::uuid`;
    const row = rows[0];
    return row === undefined ? null : { date: row.from_sent_at, messageId: row.from_message_id };
  }

  async setHistoryStart(chatId: number, conversationId: ConversationId, start: ChatRowCursor, at: Date): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO "conversation_memory" ("chat_id", "conversation_id", "from_sent_at", "from_message_id", "updated_at")
      VALUES (${BigInt(chatId)}, ${conversationId}::uuid, ${start.date}, ${start.messageId}, ${at})
      ON CONFLICT ("chat_id", (COALESCE("conversation_id", '00000000-0000-0000-0000-000000000000'::uuid)))
      DO UPDATE SET "from_sent_at" = EXCLUDED."from_sent_at", "from_message_id" = EXCLUDED."from_message_id", "updated_at" = EXCLUDED."updated_at"
        WHERE ("conversation_memory"."from_sent_at", "conversation_memory"."from_message_id") < (EXCLUDED."from_sent_at", EXCLUDED."from_message_id")`;
  }

  async conversationSummary(chatId: number, conversationId: ConversationId): Promise<ConversationSummary | null> {
    const [row] = await this.prisma.$queryRaw<SummarySqlRow[]>`SELECT ${SUMMARY_COLUMNS} FROM "conversation_memory" WHERE ${memoryOf(chatId, conversationId)}`;
    return row === undefined ? null : toSummary(row);
  }

  claimSummary(chatId: number, conversationId: ConversationId, { at, staleBefore, discard }: { at: Date; staleBefore: Date; discard: boolean }): Promise<SummaryClaim | null> {
    const thrownAway = discard ? Prisma.sql`"summary" = NULL, "summary_rank" = NULL, "summary_view" = NULL, "summary_to_sent_at" = NULL, "summary_to_message_id" = NULL,` : Prisma.empty;
    return this.prisma.$transaction(async (tx) => {
      // Waits for every deletion still open in the chat; the trigger on chat_messages takes this lock shared.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('conversation_summary', ${BigInt(chatId)}))`;
      const [row] = await tx.$queryRaw<(SummarySqlRow & { summary_epoch: number; from_sent_at: Date; from_message_id: number })[]>`
        UPDATE "conversation_memory" SET ${thrownAway} "summary_claimed_at" = ${at}, "summary_epoch" = "summary_epoch" + 1
        WHERE ${memoryOf(chatId, conversationId)} AND ("summary_claimed_at" IS NULL OR "summary_claimed_at" <= ${staleBefore})
          AND NOT EXISTS (SELECT 1 FROM "conversations" c WHERE c."id" = ${conversationId}::uuid AND c."kind" = 'thread')
        RETURNING ${SUMMARY_COLUMNS}, "summary_epoch", "from_sent_at", "from_message_id"`;
      return row === undefined ? null : { epoch: row.summary_epoch, start: { date: row.from_sent_at, messageId: row.from_message_id }, summary: toSummary(row) };
    });
  }

  async settleSummary(chatId: number, conversationId: ConversationId, epoch: number, summary: ConversationSummary | null): Promise<boolean> {
    const written =
      summary === null
        ? Prisma.empty
        : Prisma.sql`"summary" = ${summary.text}, "summary_rank" = ${summary.text === null ? null : summary.rank}, "summary_view" = ${summary.view},
            "summary_to_sent_at" = ${summary.to.date}, "summary_to_message_id" = ${summary.to.messageId},`;
    const settled = await this.prisma.$executeRaw`
      UPDATE "conversation_memory" SET ${written} "summary_claimed_at" = NULL WHERE ${memoryOf(chatId, conversationId)} AND "summary_epoch" = ${epoch}`;
    return settled > 0;
  }

  async chatMark(chatId: number, conversationId: ConversationId, since: Date): Promise<string> {
    const rows = await this.prisma.$queryRaw<{ mark: string }[]>`
      SELECT md5(count(*)::text || ':' || coalesce(sum(hashtextextended("message_id"::text || ':' || "revision"::text || ':' || coalesce("reaction", ''), 0)::numeric), 0)::text) AS "mark"
      FROM "chat_messages"
      WHERE "chat_id" = ${BigInt(chatId)} AND ${inConversation(chatId, conversationId)} AND "thread_id" IS NULL AND "sent_at" >= ${since}`;
    const row = rows[0];
    if (!row) throw new Error('chat_mark_not_returned');
    return row.mark;
  }

  async purgeChatMessages(before: Date): Promise<number> {
    await clearBoundQuotes(this.prisma, Prisma.sql`o."conversation_id" IS NULL AND o."sent_at" < ${before}`);
    const purged = await this.prisma.$executeRaw`DELETE FROM "chat_messages" WHERE "conversation_id" IS NULL AND "sent_at" < ${before}`;
    await this.prisma.$executeRaw`
      DELETE FROM "conversation_memory" s WHERE s."conversation_id" IS NULL
        AND (s."from_sent_at" < ${before} OR NOT EXISTS (SELECT 1 FROM "chat_messages" m WHERE m."chat_id" = s."chat_id" AND m."conversation_id" IS NULL))`;
    return purged;
  }

  async allocateChatMessageId(chatId: number): Promise<number> {
    // One statement: the row lock of the upsert orders concurrent calls, and the CHECK on last_id rejects the call
    // that would reach zero.
    const rows = await this.prisma.$queryRaw<{ last_id: number }[]>`
      INSERT INTO "chat_id_counters" ("chat_id", "last_id") VALUES (${BigInt(chatId)}, ${FIRST_ALLOCATED_CHAT_MESSAGE_ID})
      ON CONFLICT ("chat_id") DO UPDATE SET "last_id" = "chat_id_counters"."last_id" + 1
      RETURNING "last_id"`;
    const row = rows[0];
    if (!row) throw new Error('chat_id_counter_not_returned');
    return row.last_id;
  }

  async saveFact(fact: NewSavedFact): Promise<SavedFact> {
    const id = randomUUID();
    await this.prisma.$executeRaw`
      INSERT INTO "saved_facts" ("id", "text", "saved_by", "source_chat_id", "source_message_id", "source_chat_title", "source_date", "saved_at", "visibility")
      VALUES (${id}::uuid, ${fact.text}, ${BigInt(fact.savedBy)}, ${BigInt(fact.sourceChatId)}, ${fact.sourceMessageId}, ${fact.sourceChatTitle},
        ${fact.sourceDate}, ${fact.savedAt}, ${fact.visibility})`;
    return { id, ...fact };
  }

  async saveFactForAction(save: ActionFactSave): Promise<ActionFactOutcome> {
    const { actionId, fact, sourceConversationId, sourceRevision, sourceSince, now } = save;
    return this.prisma.$transaction(async (tx) => {
      const finished = await tx.pendingAction.updateMany({ where: { id: actionId, state: 'running' }, data: { state: 'done', resolvedAt: now } });
      if (finished.count !== 1) return 'not_running';
      // Held until the commit, so a delete of the source's conversation comes wholly before the save and is seen, or after it.
      const holder = rowConversation(fact.sourceChatId, sourceConversationId);
      const stands = holder === null || (await lockConversation(tx, fact.sourceChatId, holder));
      // FOR SHARE holds the source row until the commit, so an edit or a forget racing the save either lands first
      // (and the revision check fails) or waits for the save.
      const inserted = await tx.$executeRaw`
        INSERT INTO "saved_facts" ("id", "action_id", "text", "saved_by", "source_chat_id", "source_message_id", "source_chat_title", "source_date", "saved_at", "visibility")
        SELECT ${randomUUID()}::uuid, ${actionId}::uuid, ${fact.text}, ${BigInt(fact.savedBy)}, ${BigInt(fact.sourceChatId)}, ${fact.sourceMessageId},
          ${fact.sourceChatTitle}, ${fact.sourceDate}, ${fact.savedAt}, ${fact.visibility}
        WHERE ${stands} AND EXISTS (
          SELECT 1 FROM "chat_messages"
          WHERE "chat_id" = ${BigInt(fact.sourceChatId)} AND "message_id" = ${fact.sourceMessageId}
            AND ${inConversation(fact.sourceChatId, sourceConversationId)}
            AND "revision" = ${sourceRevision} AND "sent_at" >= ${sourceSince}
          FOR SHARE)`;
      if (inserted === 1) return 'saved';
      await tx.pendingAction.updateMany({ where: { id: actionId }, data: { state: 'cancelled', resolvedAt: now } });
      return 'source_gone';
    });
  }

  async findRegisterPeople(query: RegisterQuery): Promise<RegisterPerson[]> {
    const contains = (value: string): Prisma.StringFilter => ({ contains: value, mode: 'insensitive' });
    const rows = await this.prisma.registerPerson.findMany({
      where: {
        ...(query.text === undefined ? {} : { OR: [{ name: contains(query.text) }, { telegramUsername: contains(normalizeUsername(query.text)) }] }),
        ...(query.team === undefined ? {} : { team: contains(query.team) }),
        ...(query.role === undefined ? {} : { role: contains(query.role) }),
        ...(query.country === undefined ? {} : { country: query.country }),
        ...(query.telegramIds === undefined ? {} : { telegramId: { in: query.telegramIds.map((id) => BigInt(id)) } }),
      },
      orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
      take: Math.max(0, query.limit),
    });
    return rows.map(toRegisterPerson);
  }

  async getRegisterPerson(id: string): Promise<RegisterPerson | null> {
    const row = await this.prisma.registerPerson.findUnique({ where: { id } });
    return row ? toRegisterPerson(row) : null;
  }

  async findRegisterPersonByContact(contact: { telegramId?: number; linearId?: string; email?: string; telegramUsername?: string }): Promise<RegisterPerson | null> {
    if (contact.telegramId !== undefined) {
      const row = await this.prisma.registerPerson.findUnique({ where: { telegramId: BigInt(contact.telegramId) } });
      if (row) return toRegisterPerson(row);
    }
    if (contact.linearId !== undefined) {
      const row = await this.prisma.registerPerson.findUnique({ where: { linearId: contact.linearId } });
      if (row) return toRegisterPerson(row);
    }
    if (contact.email !== undefined) {
      const row = await this.prisma.registerPerson.findUnique({ where: { email: normalizeEmail(contact.email) } });
      if (row) return toRegisterPerson(row);
    }
    if (contact.telegramUsername !== undefined) {
      const row = await this.prisma.registerPerson.findUnique({ where: { telegramUsername: normalizeUsername(contact.telegramUsername) } });
      if (row) return toRegisterPerson(row);
    }
    return null;
  }

  async matchRegisterPeople(key: string, options: { email?: boolean } = {}): Promise<RegisterPerson[]> {
    const text = key.trim();
    const rows = await this.prisma.registerPerson.findMany({
      where: {
        OR: [
          { name: { equals: text, mode: 'insensitive' } },
          { telegramUsername: normalizeUsername(text) },
          ...(options.email === false ? [] : [{ email: normalizeEmail(text) }]),
        ],
      },
      orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
      take: 10,
    });
    return rows.map(toRegisterPerson);
  }

  async findRegisterPeopleByName(name: string): Promise<RegisterPerson[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id"::text AS "id" FROM "register_people"
      WHERE lower(btrim("name")) = lower(btrim(${name}))`;
    if (rows.length === 0) return [];
    const full = await this.prisma.registerPerson.findMany({ where: { id: { in: rows.map((row) => row.id) } } });
    return full.map(toRegisterPerson);
  }

  async getMemberDetails(telegramId: number): Promise<MemberDetails | null> {
    const row = await this.prisma.memberDetails.findUnique({ where: { telegramId: BigInt(telegramId) } });
    return row && toMemberDetails(row);
  }

  async listMemberDetails({ telegramIds, email }: MemberDetailsQuery = {}): Promise<MemberDetails[]> {
    const rows = await this.prisma.memberDetails.findMany({
      where: {
        ...(telegramIds === undefined ? {} : { telegramId: { in: telegramIds.map((id) => BigInt(id)) } }),
        ...(email === undefined ? {} : { email: normalizeEmail(email) }),
      },
      orderBy: [{ createdAt: 'asc' }, { telegramId: 'asc' }],
    });
    return rows.map(toMemberDetails);
  }

  async saveMemberDetails(details: NewMemberDetails): Promise<void> {
    await this.prisma.memberDetails.upsert(detailsWrite(details));
  }

  async claimDetailsNote(telegramId: number, now: Date, notAfter: Date): Promise<boolean> {
    const id = BigInt(telegramId);
    const claimed = await this.prisma.$executeRaw`
      UPDATE "register_people" SET "details_note_at" = ${now}
      WHERE "telegram_id" = ${id} AND "before_details"
        AND (COALESCE("email", '') = '' OR COALESCE("role", '') = '')
        AND ("details_note_at" IS NULL OR "details_note_at" <= ${notAfter})
        AND NOT EXISTS (SELECT 1 FROM "member_details" WHERE "member_details"."telegram_id" = ${id})`;
    return claimed === 1;
  }

  async detailsStanding(telegramId: number): Promise<DetailsStanding> {
    const [submitted, register] = await Promise.all([
      this.prisma.memberDetails.count({ where: { telegramId: BigInt(telegramId) } }),
      this.prisma.registerPerson.findUnique({ where: { telegramId: BigInt(telegramId) }, select: { beforeDetails: true, email: true, role: true } }),
    ]);
    return { submitted: submitted > 0, register };
  }

  async insertRegisterPerson(person: NewRegisterPerson): Promise<RegisterPerson | null> {
    if (!fieldsAllowed({ name: person.name, telegramUsername: person.telegramUsername ?? null, team: person.team ?? null, role: person.role ?? null })) return null;
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`;
        return tx.registerPerson.create({
          data: {
            id: randomUUID(),
            name: person.name,
            telegramId: person.telegramId == null ? null : BigInt(person.telegramId),
            telegramUsername: person.telegramUsername == null ? null : normalizeUsername(person.telegramUsername),
            email: person.email == null ? null : normalizeEmail(person.email),
            linearId: person.linearId ?? null,
            country: person.country ?? null,
            team: person.team ?? null,
            role: person.role ?? null,
            source: person.source,
            createdAt: person.now,
            updatedAt: person.now,
          },
        });
      });
      return toRegisterPerson(row);
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async fillRegisterPerson(id: string, fill: RegisterFill, now: Date): Promise<boolean> {
    if (!fieldsAllowed({ name: fill.name, telegramUsername: fill.telegramUsername, team: fill.team, role: fill.role })) return false;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`;
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id"::text AS "id" FROM "register_people" WHERE "id" = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) return false;
      const row = await tx.registerPerson.findUnique({ where: { id } });
      if (!row) return false;
      if (fill.expectEmail !== undefined && row.email !== normalizeEmail(fill.expectEmail)) return false;
      const data: Prisma.RegisterPersonUncheckedUpdateInput = {};
      const free = async (where: Prisma.RegisterPersonWhereInput): Promise<boolean> => (await tx.registerPerson.count({ where: { ...where, NOT: { id } } })) === 0;
      if (fill.name !== undefined && row.name.length === 0) data.name = fill.name;
      if (fill.telegramId !== undefined && row.telegramId === null && (await free({ telegramId: BigInt(fill.telegramId) }))) data.telegramId = BigInt(fill.telegramId);
      // A Linear link decides an officer's Linear scope, so it never joins a Telegram id attached by username alone.
      if (fill.linearId !== undefined && row.linearId === null && !row.telegramIdByUsername && (await free({ linearId: fill.linearId }))) data.linearId = fill.linearId;
      if (fill.telegramUsername != null && row.telegramUsername === null) {
        const username = normalizeUsername(fill.telegramUsername);
        if (await free({ telegramUsername: username })) data.telegramUsername = username;
      }
      if (fill.email != null && row.email === null) {
        const email = normalizeEmail(fill.email);
        if (await free({ email })) Object.assign(data, { email, emailBy: null });
      }
      if (fill.country != null && row.country === null) data.country = fill.country;
      if (fill.team != null && row.team === null) data.team = fill.team;
      if (fill.role != null && row.role === null) data.role = fill.role;
      if (Object.keys(data).length === 0) return false;
      await tx.registerPerson.update({ where: { id }, data: { ...data, updatedAt: now } });
      return true;
    });
  }

  async linkRegisterLinear(link: RegisterLink): Promise<RegisterLinkOutcome> {
    const telegramId = BigInt(link.telegramId);
    const email = normalizeEmail(link.email);
    const linearIds = [...link.linearIds];
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`;
        const position = await tx.position.findFirst({ where: { id: link.positionId, telegramId, state: 'confirmed' } });
        if (position === null) return 'skipped';
        // A form with the address may have been saved since the checks before this write.
        if ((await tx.memberDetails.count({ where: { email, NOT: { telegramId } } })) > 0) return 'two';
        await tx.$queryRaw`SELECT 1 FROM "register_people" WHERE "telegram_id" = ${telegramId} OR "email" = ${email} OR "linear_id" = ANY(${linearIds}::text[]) FOR UPDATE`;
        const rows = await tx.registerPerson.findMany({ where: { OR: [{ telegramId }, { email }, { linearId: { in: linearIds } }] } });
        const roles = (await tx.structureRole.findMany()).map(toStructureRole);
        const plan = planRegisterLink({ link: { ...link, email }, place: position as Place, entries: rows.map(toRegisterPerson), roles });
        const proven = { telegramId, telegramIdByUsername: false, email, emailBy: telegramId, updatedAt: link.now };
        const claimId = position.adjusts ?? position.id;
        if (plan.outcome === 'insert') {
          if (!fieldsAllowed({ name: link.name })) return 'two';
          // Its name is the person's own word, so its source keeps it from ever matching a Structure role.
          const made = await tx.registerPerson.create({ data: { ...proven, id: randomUUID(), name: link.name, linearId: linearIds[0]!, source: 'telegram', createdAt: link.now } });
          await noteLink(tx, claimId, made.id, {}, link.now);
          return 'linked';
        }
        if (plan.outcome !== 'write') return plan.outcome;
        const { target, merge, linearId } = plan;
        const into = rows.find(({ id }) => id === target.id)!;
        const from = rows.find(({ id }) => id === merge?.id);
        if (from !== undefined) await tx.registerPerson.delete({ where: { id: from.id } });
        await tx.registerPerson.update({ where: { id: into.id }, data: { ...proven, linearId, ...(from === undefined ? {} : mergedFields(into, from)) } });
        await noteLink(tx, claimId, into.id, { target: into, own: from }, link.now);
        return 'linked';
      });
    } catch (error) {
      if (isUniqueViolation(error)) return 'two';
      // A database error can quote the row, the address too.
      throw new Error('register link not written');
    }
  }

  async unlinkRegisterLinear(inviteId: string, now: Date): Promise<RegisterUnlinkOutcome> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`;
        return undoLink(tx, inviteId, now);
      });
    } catch (error) {
      // An entry from before the link would clash with one made since.
      if (isUniqueViolation(error)) return 'kept';
      throw new Error('register link not taken back');
    }
  }

  async applyRegisterChange(change: RegisterChange): Promise<RegisterChangeOutcome> {
    if (!fieldsAllowed(change.after)) return 'conflict';
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`;
        if (change.personId !== null) {
          const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id"::text AS "id" FROM "register_people" WHERE "id" = ${change.personId}::uuid FOR UPDATE`;
          if (locked.length === 0) {
            const gone = await tx.pendingAction.findFirst({ where: { id: change.actionId, state: 'running' }, select: { id: true } });
            return gone ? 'missing' : 'not_running';
          }
        }
        const finished = await tx.pendingAction.updateMany({ where: { id: change.actionId, state: 'running' }, data: { state: 'done', resolvedAt: change.now, ...(change.kept === undefined ? {} : { payload: change.kept }) } });
        if (finished.count !== 1) return 'not_running';
        if (change.personId === null) {
          const name = change.after.name;
          if (name === undefined) throw new RegisterRollback('missing');
          await tx.registerPerson.create({
            data: {
              id: randomUUID(),
              ...registerData({ ...change.after, name }),
              name,
              source: 'card',
              updatedBy: BigInt(change.updatedBy),
              ...(change.after.email == null ? {} : { emailBy: BigInt(change.updatedBy) }),
              createdAt: change.now,
              updatedAt: change.now,
            },
          });
          return 'done';
        }
        const row = await tx.registerPerson.findUnique({ where: { id: change.personId } });
        if (!row) throw new RegisterRollback('missing');
        const current = toRegisterPerson(row);
        for (const key of Object.keys(change.before) as (keyof RegisterFields)[]) {
          if (current[key] !== change.before[key]) throw new RegisterRollback('stale');
        }
        const email = change.after.email == null ? null : normalizeEmail(change.after.email);
        const emailWritten = change.after.email !== undefined && (email !== current.email || confirmsAddress(current, change.updatedBy));
        await tx.registerPerson.update({
          where: { id: change.personId },
          data: { ...registerData(change.after), updatedBy: BigInt(change.updatedBy), ...(emailWritten ? { emailBy: BigInt(change.updatedBy) } : {}), updatedAt: change.now },
        });
        const keyStays = current.telegramId !== null && (change.stateKeptFor ?? []).includes(current.telegramId);
        if (current.email !== null && email !== null && email !== current.email && !keyStays) await this.moveReminderState(tx, current.email, email);
        return 'done';
      });
    } catch (error) {
      if (error instanceof RegisterRollback) return error.outcome;
      if (isUniqueViolation(error)) return 'conflict';
      throw error;
    }
  }

  async searchSavedFacts(query: SavedFactQuery): Promise<SavedFact[]> {
    if (query.limit <= 0) return [];
    const visibility = query.membersOnly ? Prisma.sql`AND "visibility" = 'members'` : Prisma.empty;
    const source = query.sourceChatId === undefined ? Prisma.empty : Prisma.sql`AND "source_chat_id" = ${BigInt(query.sourceChatId)}`;
    const rows = await this.prisma.$queryRaw<SavedFactRow[]>`
      SELECT "id"::text AS "id", "text", "saved_by", "source_chat_id", "source_message_id", "source_chat_title", "source_date", "saved_at", "visibility"
      FROM "saved_facts"
      WHERE true ${visibility} ${source} ${textCondition(query.terms, query.match)}
      ORDER BY "source_date" DESC, "saved_at" DESC
      LIMIT ${query.limit}`;
    return rows.map(toSavedFact);
  }

  async savePoll(poll: NewPoll): Promise<Poll> {
    const id = randomUUID();
    await this.prisma.$executeRaw`
      INSERT INTO "polls" ("id", "telegram_poll_id", "chat_id", "thread_id", "message_id", "question", "options", "anonymous", "multiple", "created_by", "created_at", "totals")
      VALUES (${id}::uuid, ${poll.telegramPollId}, ${BigInt(poll.chatId)}, ${poll.threadId}, ${poll.messageId}, ${poll.question}, ${JSON.stringify(poll.options)}::jsonb,
        ${poll.anonymous}, ${poll.multiple}, ${BigInt(poll.createdBy)}, ${poll.createdAt}, ${poll.totals ? JSON.stringify(poll.totals) : null}::jsonb)
      ON CONFLICT ("telegram_poll_id") DO NOTHING`;
    const stored = await this.findPollByTelegramId(poll.telegramPollId);
    if (!stored) throw new Error('poll not stored');
    return stored;
  }

  async findPollByTelegramId(telegramPollId: string): Promise<Poll | null> {
    const rows = await this.prisma.$queryRaw<PollRow[]>`SELECT ${POLL_COLUMNS} FROM "polls" WHERE "telegram_poll_id" = ${telegramPollId}`;
    return rows[0] ? toPoll(rows[0]) : null;
  }

  async findPollById(id: string): Promise<Poll | null> {
    const rows = await this.prisma.$queryRaw<PollRow[]>`SELECT ${POLL_COLUMNS} FROM "polls" WHERE "id" = ${id}::uuid`;
    return rows[0] ? toPoll(rows[0]) : null;
  }

  async listPollsInChat(chatId: number, limit: number): Promise<Poll[]> {
    if (limit <= 0) return [];
    const rows = await this.prisma.$queryRaw<PollRow[]>`
      SELECT ${POLL_COLUMNS} FROM "polls" WHERE "chat_id" = ${BigInt(chatId)} ORDER BY "created_at" DESC, "id" LIMIT ${limit}`;
    return rows.map(toPoll);
  }

  async recordPollAnswer(answer: PollAnswer): Promise<void> {
    if (answer.optionIds.length === 0) {
      await this.prisma.$executeRaw`DELETE FROM "poll_answers" WHERE "poll_id" = ${answer.pollId}::uuid AND "telegram_user_id" = ${BigInt(answer.telegramUserId)}`;
      return;
    }
    await this.prisma.$executeRaw`
      INSERT INTO "poll_answers" ("poll_id", "telegram_user_id", "option_ids", "option_persistent_ids", "voter_name", "answered_at")
      VALUES (${answer.pollId}::uuid, ${BigInt(answer.telegramUserId)}, ${answer.optionIds}::int[], ${answer.optionPersistentIds}::text[], ${answer.voterName}, ${answer.answeredAt})
      ON CONFLICT ("poll_id", "telegram_user_id") DO UPDATE SET
        "option_ids" = EXCLUDED."option_ids", "option_persistent_ids" = EXCLUDED."option_persistent_ids", "voter_name" = EXCLUDED."voter_name", "answered_at" = EXCLUDED."answered_at"`;
  }

  async updatePollTotals(pollId: string, totals: PollTotals, closedAt: Date | null): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "polls" SET "totals" = ${JSON.stringify(totals)}::jsonb, "closed_at" = COALESCE("closed_at", ${closedAt})
      WHERE "id" = ${pollId}::uuid AND ("closed_at" IS NULL OR ${closedAt}::timestamptz IS NOT NULL)`;
  }

  async pollAnswers(pollId: string): Promise<PollAnswer[]> {
    const rows = await this.prisma.$queryRaw<PollAnswerRow[]>`
      SELECT "poll_id"::text AS "poll_id", "telegram_user_id", "option_ids", "option_persistent_ids", "voter_name", "answered_at" FROM "poll_answers"
      WHERE "poll_id" = ${pollId}::uuid ORDER BY "answered_at", "telegram_user_id"`;
    return rows.map((row) => ({ pollId: row.poll_id, telegramUserId: Number(row.telegram_user_id), optionIds: row.option_ids, optionPersistentIds: row.option_persistent_ids, voterName: row.voter_name, answeredAt: row.answered_at }));
  }

  async registerNamesByTelegramId(telegramIds: readonly number[], options?: { confirmed: true }): Promise<Map<number, string>> {
    if (telegramIds.length === 0) return new Map();
    const rows = await this.prisma.registerPerson.findMany({
      where: {
        telegramId: { in: telegramIds.map((id) => BigInt(id)) },
        ...(options?.confirmed === true ? { telegramIdByUsername: false, NOT: { source: 'telegram', email: null } } : {}),
      },
      select: { telegramId: true, name: true },
    });
    return new Map(rows.flatMap((row) => (row.telegramId === null ? [] : [[Number(row.telegramId), row.name] as const])));
  }

  purgePolls(before: Date): Promise<number> {
    return this.prisma.$executeRaw`DELETE FROM "polls" WHERE "created_at" < ${before}`;
  }

  async createChatReminder(reminder: NewChatReminder): Promise<ChatReminder> {
    const id = randomUUID();
    const rows = await this.prisma.$queryRaw<ReminderRow[]>`
      INSERT INTO "chat_reminders" ("id", "chat_id", "thread_id", "created_by", "created_by_tier", "text", "due_at", "repeat", "status", "created_at")
      VALUES (${id}::uuid, ${BigInt(reminder.chatId)}, ${reminder.threadId}, ${BigInt(reminder.createdBy)}, ${reminder.createdByTier}, ${reminder.text},
        ${reminder.dueAt}, ${reminder.repeat}, 'active', ${reminder.createdAt})
      RETURNING ${REMINDER_COLUMNS}`;
    return toReminder(rows[0]!);
  }

  async listActiveChatReminders(filter: ReminderFilter): Promise<ChatReminder[]> {
    const chat = filter.chatId === undefined ? Prisma.empty : Prisma.sql`AND "chat_id" = ${BigInt(filter.chatId)}`;
    const by = filter.createdBy === undefined ? Prisma.empty : Prisma.sql`AND "created_by" = ${BigInt(filter.createdBy)}`;
    const rows = await this.prisma.$queryRaw<ReminderRow[]>`
      SELECT ${REMINDER_COLUMNS} FROM "chat_reminders" WHERE "status" = 'active' ${chat} ${by} ORDER BY "due_at", "id"`;
    return rows.map(toReminder);
  }

  async cancelChatReminder(id: string, by: number | null): Promise<boolean> {
    const only = by === null ? Prisma.empty : Prisma.sql`AND "created_by" = ${BigInt(by)}`;
    const count = await this.prisma.$executeRaw`
      UPDATE "chat_reminders" SET "status" = 'canceled', "claimed_at" = NULL WHERE "id" = ${id}::uuid AND "status" = 'active' ${only}`;
    return count > 0;
  }

  async claimDueChatReminders(now: Date, limit: number): Promise<ChatReminder[]> {
    if (limit <= 0) return [];
    const stale = new Date(now.getTime() - REMINDER_CLAIM_LEASE_MS);
    const rows = await this.prisma.$queryRaw<ReminderRow[]>`
      UPDATE "chat_reminders" SET "claimed_at" = ${now}, "attempts" = "attempts" + 1
      WHERE "id" IN (
        SELECT "id" FROM "chat_reminders"
        WHERE "status" = 'active' AND "due_at" <= ${now} AND ("claimed_at" IS NULL OR "claimed_at" < ${stale})
        ORDER BY "due_at", "id" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING ${REMINDER_COLUMNS}`;
    return rows.map(toReminder).sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.id.localeCompare(b.id));
  }

  async releaseChatReminder(id: string, claimedAt: Date): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "chat_reminders" SET "claimed_at" = NULL WHERE "id" = ${id}::uuid AND "status" = 'active' AND "claimed_at" = ${claimedAt}`;
  }

  async markChatReminderSent(id: string, claimedAt: Date, now: Date, nextDueAt: Date | null): Promise<void> {
    if (nextDueAt === null) {
      await this.prisma.$executeRaw`
        UPDATE "chat_reminders" SET "status" = 'sent', "sent_at" = ${now}, "claimed_at" = NULL
        WHERE "id" = ${id}::uuid AND "status" = 'active' AND "claimed_at" = ${claimedAt}`;
      return;
    }
    await this.prisma.$executeRaw`
      UPDATE "chat_reminders" SET "sent_at" = ${now}, "due_at" = ${nextDueAt}, "attempts" = 0, "claimed_at" = NULL
      WHERE "id" = ${id}::uuid AND "status" = 'active' AND "claimed_at" = ${claimedAt}`;
  }

  async rescheduleChatReminder(id: string, claimedAt: Date, nextDueAt: Date): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "chat_reminders" SET "due_at" = ${nextDueAt}, "attempts" = 0, "claimed_at" = NULL
      WHERE "id" = ${id}::uuid AND "status" = 'active' AND "claimed_at" = ${claimedAt}`;
  }

  async markChatReminderMissed(id: string, claimedAt: Date): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "chat_reminders" SET "status" = 'missed', "claimed_at" = NULL
      WHERE "id" = ${id}::uuid AND "status" = 'active' AND "claimed_at" = ${claimedAt}`;
  }

  async countActiveChatReminders(scope: { chatId: number } | { createdBy: number }): Promise<number> {
    const where = 'chatId' in scope ? Prisma.sql`"chat_id" = ${BigInt(scope.chatId)}` : Prisma.sql`"created_by" = ${BigInt(scope.createdBy)}`;
    const rows = await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS "n" FROM "chat_reminders" WHERE "status" = 'active' AND ${where}`;
    return Number(rows[0]?.n ?? 0);
  }

  async privateReminders(userId: number): Promise<ChatReminder[]> {
    const rows = await this.prisma.$queryRaw<ReminderRow[]>`
      SELECT ${REMINDER_COLUMNS} FROM "chat_reminders"
      WHERE "status" IN ('active', 'off') AND "chat_id" = ${BigInt(userId)} AND "created_by" = ${BigInt(userId)} ORDER BY "due_at", "id"`;
    return rows.map(toReminder);
  }

  switchPrivateReminder(userId: number, id: string, dueAt: Date | null, limit: number): Promise<'ok' | 'gone' | 'full'> {
    const user = BigInt(userId);
    const change = dueAt === null ? Prisma.sql`"status" = 'off'` : Prisma.sql`"status" = 'active', "due_at" = ${dueAt}, "attempts" = 0`;
    const mine = Prisma.sql`"id" = ${id}::uuid AND "chat_id" = ${user} AND "created_by" = ${user} AND "status" = ${dueAt === null ? 'active' : 'off'}`;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('private_reminders', ${user}))`;
      if (dueAt !== null) {
        const [found] = await tx.$queryRaw<{ active: bigint }[]>`
          SELECT (SELECT count(*) FROM "chat_reminders" WHERE "chat_id" = ${user} AND "status" = 'active') AS "active" FROM "chat_reminders" WHERE ${mine}`;
        if (found === undefined) return 'gone';
        if (Number(found.active) >= limit) return 'full';
      }
      return (await tx.$executeRaw`UPDATE "chat_reminders" SET ${change}, "claimed_at" = NULL WHERE ${mine}`) > 0 ? 'ok' : 'gone';
    });
  }

  async cancelPrivateReminder(userId: number, id: string): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "chat_reminders" SET "status" = 'canceled', "claimed_at" = NULL
      WHERE "id" = ${id}::uuid AND "chat_id" = ${BigInt(userId)} AND "created_by" = ${BigInt(userId)} AND "status" IN ('active', 'off')`;
    return count > 0;
  }

  purgeChatReminders(before: Date): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM "chat_reminders"
      WHERE "status" <> 'active' AND "created_at" < ${before} AND ("status" <> 'off' OR ("repeat" = 'none' AND "due_at" < ${before}))`;
  }

  async createCalendarLinkRequest(request: NewCalendarLinkRequest): Promise<CalendarLinkRequest> {
    const id = randomUUID();
    const user = BigInt(request.telegramUserId);
    const rows = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE "calendar_link_requests" SET "revoked_at" = ${request.createdAt}
        WHERE "telegram_user_id" = ${user} AND "consumed_at" IS NULL AND "revoked_at" IS NULL`;
      return tx.$queryRaw<LinkRequestRow[]>`
        INSERT INTO "calendar_link_requests" ("id", "telegram_user_id", "secret_hash", "created_at", "expires_at")
        VALUES (${id}::uuid, ${user}, ${request.secretHash}, ${request.createdAt}, ${request.expiresAt})
        RETURNING ${LINK_REQUEST_COLUMNS}`;
    });
    return toLinkRequest(rows[0]!);
  }

  revokeCalendarLinkRequests(now: Date): Promise<number> {
    return this.prisma.$executeRaw`UPDATE "calendar_link_requests" SET "revoked_at" = ${now} WHERE "revoked_at" IS NULL`;
  }

  async findOpenCalendarLinkRequest(secretHash: string, now: Date): Promise<CalendarLinkRequest | null> {
    const rows = await this.prisma.$queryRaw<LinkRequestRow[]>`
      SELECT ${LINK_REQUEST_COLUMNS} FROM "calendar_link_requests"
      WHERE "secret_hash" = ${secretHash} AND "state_hash" IS NULL AND "consumed_at" IS NULL AND "revoked_at" IS NULL AND "expires_at" > ${now}`;
    return rows[0] === undefined ? null : toLinkRequest(rows[0]);
  }

  async openCalendarLinkRequest(id: string, stateHash: string, pkceVerifierEnc: string, now: Date): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "calendar_link_requests" SET "state_hash" = ${stateHash}, "pkce_verifier_enc" = ${pkceVerifierEnc}
      WHERE "id" = ${id}::uuid AND "state_hash" IS NULL AND "consumed_at" IS NULL AND "revoked_at" IS NULL AND "expires_at" > ${now}`;
    return count > 0;
  }

  async consumeCalendarLinkRequest(stateHash: string, now: Date): Promise<CalendarLinkRequest | null> {
    const rows = await this.prisma.$queryRaw<LinkRequestRow[]>`
      UPDATE "calendar_link_requests" SET "consumed_at" = ${now}
      WHERE "state_hash" = ${stateHash} AND "consumed_at" IS NULL AND "revoked_at" IS NULL AND "expires_at" > ${now}
      RETURNING ${LINK_REQUEST_COLUMNS}`;
    return rows[0] === undefined ? null : toLinkRequest(rows[0]);
  }

  pruneCalendarLinkRequests(before: Date): Promise<number> {
    return this.prisma.$executeRaw`DELETE FROM "calendar_link_requests" WHERE "created_at" < ${before}`;
  }

  async getCalendarAccount(): Promise<CalendarAccount | null> {
    const rows = await this.prisma.$queryRaw<CalendarAccountRow[]>`
      SELECT "telegram_user_id", "google_email", "refresh_token_enc", "scopes", "connected_at", "updated_at"
      FROM "calendar_links"`;
    const row = rows[0];
    return row === undefined
      ? null
      : {
          telegramUserId: Number(row.telegram_user_id),
          googleEmail: row.google_email,
          refreshTokenEnc: row.refresh_token_enc,
          scopes: row.scopes,
          connectedAt: row.connected_at,
          updatedAt: row.updated_at,
        };
  }

  async saveCalendarAccount(account: CalendarAccount): Promise<void> {
    await this.prisma.$executeRaw(upsertCalendarAccount(account));
  }

  async saveCalendarAccountFromLink(requestId: string, account: CalendarAccount): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // The row lock orders this save against a disconnect's revoke of the same request.
      const rows = await tx.$queryRaw<{ revoked: boolean }[]>`
        SELECT "revoked_at" IS NOT NULL AS "revoked" FROM "calendar_link_requests" WHERE "id" = ${requestId}::uuid FOR UPDATE`;
      if (rows[0] === undefined || rows[0].revoked) return false;
      await tx.$executeRaw(upsertCalendarAccount(account));
      return true;
    });
  }

  async deleteCalendarAccount(onlyIfToken?: string): Promise<boolean> {
    const count =
      onlyIfToken === undefined
        ? await this.prisma.$executeRaw`DELETE FROM "calendar_links"`
        : await this.prisma.$executeRaw`DELETE FROM "calendar_links" WHERE "refresh_token_enc" = ${onlyIfToken}`;
    return count > 0;
  }

  async reserveCalendarMeeting(meeting: NewCalendarMeeting, quota: { limit: number; since: Date } | null): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      if (quota !== null) {
        // One creator's reservations for one Berlin day run one after another, so two presses cannot both see room.
        const key = `${meeting.creatorTelegramId}:${quota.since.toISOString()}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${MEETING_QUOTA_LOCK_KEY}::int, hashtext(${key}))`;
        const rows = await tx.$queryRaw<{ n: bigint }[]>`
          SELECT count(*) AS "n" FROM "calendar_meetings" WHERE "creator_telegram_id" = ${BigInt(meeting.creatorTelegramId)} AND "created_at" >= ${quota.since}`;
        if (Number(rows[0]?.n ?? 0) >= quota.limit) return false;
      }
      await tx.$executeRaw`
        INSERT INTO "calendar_meetings" ("id", "event_id", "title", "start_at", "end_at", "invitee_count", "creator_telegram_id", "chat_id", "thread_id", "created_at", "state")
        VALUES (${meeting.id}::uuid, ${meeting.eventId}, ${meeting.title}, ${meeting.startAt}, ${meeting.endAt}, ${meeting.inviteeCount},
          ${BigInt(meeting.creatorTelegramId)}, ${BigInt(meeting.chatId)}, ${meeting.threadId}, ${meeting.createdAt}, 'pending')`;
      return true;
    });
  }

  async activateCalendarMeeting(id: string, meetLink: string): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "calendar_meetings" SET "state" = 'active', "meet_link" = ${meetLink} WHERE "id" = ${id}::uuid AND "state" = 'pending'`;
    return count === 1;
  }

  async claimCalendarMeetingDiscard(id: string): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "calendar_meetings" SET "state" = 'discarding' WHERE "id" = ${id}::uuid AND "state" = 'pending'`;
    return count === 1;
  }

  async finishCalendarMeetingDiscard(id: string, now: Date): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "calendar_meetings" SET "state" = 'cancelled', "cancelled_at" = ${now} WHERE "id" = ${id}::uuid AND "state" = 'discarding'`;
    return count === 1;
  }

  async getCalendarMeeting(id: string): Promise<CalendarMeeting | null> {
    const rows = await this.prisma.$queryRaw<MeetingRow[]>`SELECT ${MEETING_COLUMNS} FROM "calendar_meetings" WHERE "id" = ${id}::uuid`;
    return rows[0] === undefined ? null : toMeeting(rows[0]);
  }

  async listCalendarMeetings(query: { endsAfter: Date; creatorTelegramId?: number }): Promise<CalendarMeeting[]> {
    const by = query.creatorTelegramId === undefined ? Prisma.empty : Prisma.sql`AND "creator_telegram_id" = ${BigInt(query.creatorTelegramId)}`;
    const rows = await this.prisma.$queryRaw<MeetingRow[]>`
      SELECT ${MEETING_COLUMNS} FROM "calendar_meetings"
      WHERE "state" = 'active' AND "end_at" > ${query.endsAfter} ${by} ORDER BY "start_at", "id"`;
    return rows.map(toMeeting);
  }

  async listStrandedCalendarMeetings(createdBefore: Date): Promise<CalendarMeeting[]> {
    const rows = await this.prisma.$queryRaw<MeetingRow[]>`
      SELECT ${MEETING_COLUMNS} FROM "calendar_meetings" WHERE "state" IN ('pending', 'discarding') AND "created_at" < ${createdBefore} ORDER BY "created_at", "id"`;
    return rows.map(toMeeting);
  }

  async claimCalendarMeeting(id: string, revision: number): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "calendar_meetings" SET "revision" = "revision" + 1 WHERE "id" = ${id}::uuid AND "state" = 'active' AND "revision" = ${revision}`;
    return count === 1;
  }

  async updateCalendarMeeting(id: string, revision: number, change: CalendarMeetingChange): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "calendar_meetings" SET "title" = ${change.title}, "start_at" = ${change.startAt}, "end_at" = ${change.endAt}, "invitee_count" = ${change.inviteeCount},
        "revision" = "revision" + 1
      WHERE "id" = ${id}::uuid AND "state" = 'active' AND "revision" = ${revision}`;
    return count === 1;
  }

  async cancelCalendarMeeting(id: string, now: Date): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "calendar_meetings" SET "state" = 'cancelled', "cancelled_at" = ${now} WHERE "id" = ${id}::uuid AND "state" = 'active'`;
    return count === 1;
  }

  async countCalendarMeetingsCreatedSince(creatorTelegramId: number, since: Date): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS "n" FROM "calendar_meetings" WHERE "creator_telegram_id" = ${BigInt(creatorTelegramId)} AND "created_at" >= ${since}`;
    return Number(rows[0]?.n ?? 0);
  }

  pruneCalendarMeetings(before: Date): Promise<number> {
    return this.prisma.$executeRaw`DELETE FROM "calendar_meetings" WHERE "end_at" < ${before} AND "state" IN ('active', 'cancelled')`;
  }

  async createAnswerPage(page: AnswerPage): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO "answer_pages" ("id", "chat_id", "asker_id", "thread_id", "required_tier", "posted", "question", "markdown", "created_at", "source_chat_ids", "conversation_id", "kind", "origin_chat_id", "sources")
      VALUES (${page.id}, ${BigInt(page.chatId)}, ${BigInt(page.askerId)}, ${page.threadId}, ${page.requiredTier}, ${page.posted}, ${page.question}, ${page.markdown}, ${page.createdAt},
        ${page.sourceChatIds === undefined ? null : page.sourceChatIds.map((id) => BigInt(id))}::bigint[], ${page.conversationId ?? null}::uuid, ${page.kind ?? 'answer'}, ${page.originChatId === undefined ? null : BigInt(page.originChatId)}::bigint,
        ${page.sources === undefined ? null : JSON.stringify(page.sources)}::jsonb)`;
  }

  async getAnswerPage(id: string, readerId?: number): Promise<AnswerPage | null> {
    return (await this.listAnswerPages([id], readerId))[0] ?? null;
  }

  async listAnswerPages(ids: readonly string[], readerId?: number): Promise<AnswerPage[]> {
    if (ids.length === 0) return [];
    const reader = readerId === undefined ? null : BigInt(readerId);
    // A thread from a short answer opens only while the thread above it does, so its messages keep the page too.
    const rows = await this.prisma.$queryRaw<(AnswerPageRow & { thread_at: Date | null })[]>`
      WITH RECURSIVE "threads" AS (
        SELECT c."id", c."last_message_at", c."origin_page_id" AS "page_id" FROM "conversations" c WHERE c."user_id" = ${reader}::bigint AND c."origin_page_id" = ANY(${[...ids]}::varchar[]) AND c."deleted_at" IS NULL
        UNION SELECT c."id", c."last_message_at", t."page_id" FROM "threads" t JOIN "conversations" c ON c."parent_conversation_id" = t."id"
          WHERE c."user_id" = ${reader}::bigint AND c."origin_page_id" IS NULL AND c."deleted_at" IS NULL)
      SELECT ${ANSWER_PAGE_COLUMNS}, (SELECT max(t."last_message_at") FROM "threads" t WHERE t."page_id" = p."id") AS "thread_at"
      FROM "answer_pages" p WHERE "id" = ANY(${[...ids]}::varchar[]) AND NOT ${WENT_WITH_CONVERSATION}`;
    return rows.map((row) => ({ ...toAnswerPage(row), ...(row.thread_at === null ? {} : { threadAt: row.thread_at }) }));
  }

  async listSummaryPages(ids: readonly string[]): Promise<AnswerPage[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.$queryRaw<AnswerPageRow[]>`
      SELECT ${ANSWER_PAGE_COLUMNS} FROM "answer_pages" p WHERE "id" = ANY(${[...ids]}::varchar[]) AND "kind" = 'summary' AND NOT ${WENT_WITH_CONVERSATION}`;
    return rows.map(toAnswerPage);
  }

  async deleteAnswerPage(id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM "answer_pages" WHERE "id" = ${id}`;
      await clearPageQuotes(tx, [id]);
    });
  }

  async getAnswerPageTombstone(id: string): Promise<AnswerPageTombstone | null> {
    const rows = await this.prisma.$queryRaw<{ id: string; chat_id: bigint; asker_id: bigint; required_tier: PageTier; posted: boolean; deleted_at: Date }[]>`
      SELECT "id", "chat_id", "asker_id", "required_tier", "posted", "deleted_at" FROM "answer_page_tombstones" WHERE "id" = ${id}`;
    const row = rows[0];
    return row === undefined
      ? null
      : { id: row.id, chatId: Number(row.chat_id), askerId: Number(row.asker_id), requiredTier: row.required_tier, posted: row.posted, deletedAt: row.deleted_at };
  }

  purgeAnswerPages(pagesBefore: Date, tombstonesBefore: Date, now: Date): Promise<AnswerPagePurge> {
    return this.prisma.$transaction(async (tx) => {
      // The tombstones of this run are written after the old ones are pruned, so a fresh one can never be pruned by the same run.
      const tombstones = await tx.$executeRaw`DELETE FROM "answer_page_tombstones" WHERE "deleted_at" < ${tombstonesBefore}`;
      const due = Prisma.sql`((p."created_at" < ${pagesBefore} AND (cardinality(p."source_chat_ids") > 0 OR NOT ${STARTED_A_THREAD}))
          OR (p."conversation_id" IS NOT NULL AND p."created_at" < ${new Date(now.getTime() - PAGE_ROW_MS)} AND NOT ${STARTED_A_THREAD}
            AND NOT EXISTS (SELECT 1 FROM "chat_messages" m WHERE m."conversation_id" = p."conversation_id" AND m."page_id" = p."id")))`;
      // Never waits for a row, so it can stop nobody: a page or a quote of it that is held leaves the page to the next run. A
      // thread being started holds its page. The delete looks for threads again under the lock, so it sees one stored meanwhile.
      const held = await tx.$queryRaw<{ id: string }[]>`SELECT p."id" FROM "answer_pages" p WHERE ${due} FOR UPDATE SKIP LOCKED`;
      const free = await withQuotesHeld(tx, held.map((row) => row.id));
      const pages = free.length === 0 ? 0 : await deletePages(tx, Prisma.sql`p."id" = ANY(${free}::varchar[]) AND ${due}`, now);
      return { pages, tombstones };
    });
  }

  async recordGroupMembership(event: GroupMembershipEvent): Promise<GroupMembershipResult> {
    const duplicateUsernames = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`;
      const leftAt = event.status === 'left' ? event.at : null;
      if (event.source === 'import') {
        // The import only inserts missing rows and refreshes rows already 'member';
        // a 'left' row and an earlier last_seen_at stay as they are.
        await tx.$executeRaw`
          INSERT INTO "group_memberships" ("chat_id", "telegram_id", "status", "first_seen_at", "last_seen_at", "left_at", "source")
          VALUES (${BigInt(event.chatId)}, ${BigInt(event.telegramId)}, ${event.status}, ${event.at}, ${event.at}, ${leftAt}, ${event.source})
          ON CONFLICT ("chat_id", "telegram_id") DO UPDATE SET
            "last_seen_at" = GREATEST("group_memberships"."last_seen_at", EXCLUDED."last_seen_at")
          WHERE "group_memberships"."status" = 'member'`;
      } else {
        await tx.$executeRaw`
          INSERT INTO "group_memberships" ("chat_id", "telegram_id", "status", "first_seen_at", "last_seen_at", "left_at", "source")
          VALUES (${BigInt(event.chatId)}, ${BigInt(event.telegramId)}, ${event.status}, ${event.at}, ${event.at}, ${leftAt}, ${event.source})
          ON CONFLICT ("chat_id", "telegram_id") DO UPDATE SET
            "status" = EXCLUDED."status",
            "last_seen_at" = GREATEST("group_memberships"."last_seen_at", EXCLUDED."last_seen_at"),
            "left_at" = CASE
              WHEN EXCLUDED."status" = 'member' THEN NULL
              WHEN "group_memberships"."status" = 'left' THEN COALESCE("group_memberships"."left_at", EXCLUDED."left_at")
              ELSE EXCLUDED."left_at"
            END,
            "source" = EXCLUDED."source"`;
      }
      if (event.profile !== undefined) {
        return this.upsertRegisterFromProfile(tx, event.telegramId, event.profile, event.at, event.allowNewPerson && event.status === 'member');
      }
      return 0;
    });
    return { duplicateUsernames };
  }

  /**
   * Fills the register entry of this Telegram id from a profile, in the caller's transaction.
   * Creates an entry only when allowed; otherwise refreshes an existing one and ignores an unknown id.
   * Returns how many Telegram entries dropped a duplicate username.
   */
  private async upsertRegisterFromProfile(
    tx: Prisma.TransactionClient,
    telegramId: number,
    profile: MembershipProfile,
    now: Date,
    allowNewPerson: boolean,
  ): Promise<number> {
    const name = profileName(profile);
    const username = profileUsername(profile);
    const syncPerson = (row: RegisterRow): RegisterSyncPerson => ({
      id: row.id,
      name: row.name,
      telegramId: row.telegramId === null ? null : Number(row.telegramId),
      telegramUsername: row.telegramUsername,
      linearId: row.linearId,
      email: row.email,
      role: row.role,
      source: row.source,
    });
    const existingRow = await tx.registerPerson.findUnique({ where: { telegramId: BigInt(telegramId) } });
    const holderRow = username === null ? null : await tx.registerPerson.findUnique({ where: { telegramUsername: username } });
    const existing = existingRow === null ? null : syncPerson(existingRow);
    const usernameHolder = holderRow === null ? null : syncPerson(holderRow);
    let nameHolderIds: string[] = [];
    if (name !== null) {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id"::text AS "id" FROM "register_people"
        WHERE lower(btrim("name")) = lower(btrim(${name}))`;
      nameHolderIds = rows.map((row) => row.id);
    }
    const action = planRegisterSync({ telegramId, profile, allowNewPerson, existing, usernameHolder, nameHolderIds });
    if (action.action === 'none') return 0;
    if (action.action === 'create') {
      if (action.clearUsernameId !== null) {
        await tx.registerPerson.updateMany({
          where: { id: action.clearUsernameId, telegramId: { not: null } },
          data: { telegramUsername: null, updatedAt: now },
        });
      }
      await tx.registerPerson.create({
        data: {
          id: randomUUID(),
          name: action.name,
          telegramId: BigInt(telegramId),
          telegramUsername: action.username,
          source: 'telegram',
          createdAt: now,
          updatedAt: now,
        },
      });
      return 0;
    }
    if (action.action === 'attach') {
      // A Structure role holder is matched by name, so a username alone must not hand its role to whoever took it.
      if ((await tx.structureRole.count({ where: { registerPersonId: action.targetId } })) > 0) return 0;
      await tx.registerPerson.update({
        where: { id: action.targetId },
        data: {
          telegramId: BigInt(telegramId),
          telegramIdByUsername: true,
          updatedAt: now,
        },
      });
      return 0;
    }
    if (action.clearUsernameId !== null) {
      await tx.registerPerson.updateMany({
        where: { id: action.clearUsernameId, telegramId: { not: null } },
        data: { telegramUsername: null, updatedAt: now },
      });
    }
    await tx.registerPerson.update({
      where: { id: action.targetId },
      data: {
        ...(action.name === null ? {} : { name: action.name }),
        ...(action.username === null ? {} : { telegramUsername: action.username }),
        ...(action.clearOwnUsername ? { telegramUsername: null } : {}),
        updatedAt: now,
      },
    });
    return action.clearOwnUsername ? 1 : 0;
  }

  async listGroupMemberships(chatId?: number): Promise<GroupMembership[]> {
    return this.membershipRows(chatId === undefined ? {} : { chatId: BigInt(chatId) });
  }

  async listMembershipsOf(telegramId: number): Promise<GroupMembership[]> {
    return this.membershipRows({ telegramId: BigInt(telegramId) });
  }

  private async membershipRows(where: { chatId?: bigint; telegramId?: bigint }): Promise<GroupMembership[]> {
    const rows = await this.prisma.groupMembership.findMany({ where, orderBy: [{ chatId: 'asc' }, { telegramId: 'asc' }] });
    return rows.map((row) => ({
      chatId: Number(row.chatId),
      telegramId: Number(row.telegramId),
      status: row.status as GroupMembershipStatus,
      firstSeenAt: row.firstSeenAt,
      lastSeenAt: row.lastSeenAt,
      leftAt: row.leftAt,
      source: row.source as GroupMembershipSource,
    }));
  }

  async recentMentions(userId: number, questions: number): Promise<MentionPick[]> {
    const rows = await this.prisma.$queryRaw<{ mentions: unknown }[]>`
      SELECT m."mentions" FROM "chat_messages" m
      WHERE m."chat_id" = ${BigInt(userId)} AND m."sender_id" = ${BigInt(userId)} AND m."mentions" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "conversations" d WHERE d."id" = m."conversation_id" AND d."deleted_at" IS NOT NULL)
      ORDER BY m."sent_at" DESC, m."message_id" DESC LIMIT ${questions}`;
    return rows.flatMap((row) => parseStoredPicks(row.mentions));
  }

  async chatTitles(chatIds: readonly number[]): Promise<Map<number, string>> {
    if (chatIds.length === 0) return new Map();
    // One step back from the end of the (chat_id, sent_at) index per chat, never a read of all its messages.
    const rows = await this.prisma.$queryRaw<{ chat_id: bigint; chat_title: string }[]>`
      SELECT c."chat_id", t."chat_title"
      FROM unnest(${chatIds.map((id) => BigInt(id))}::bigint[]) AS c("chat_id")
      CROSS JOIN LATERAL (
        SELECT m."chat_title" FROM "chat_messages" m
        WHERE m."chat_id" = c."chat_id" AND m."chat_title" IS NOT NULL AND m."chat_title" <> ''
        ORDER BY m."sent_at" DESC, m."message_id" DESC LIMIT 1
      ) t`;
    return new Map(rows.map((row) => [Number(row.chat_id), row.chat_title]));
  }

  async listStructureRoles(workspace?: KnowledgeWorkspace): Promise<StructureRole[]> {
    const rows = await this.prisma.structureRole.findMany({
      where: workspace === undefined ? {} : { workspace },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toStructureRole);
  }

  async replaceStructureRoles(
    workspace: KnowledgeWorkspace,
    roles: readonly StructureRoleInput[],
    pageEditedAt: Date,
    extractedAt: Date,
  ): Promise<StructureRole[]> {
    return this.prisma.$transaction(async (tx) => {
      // Same lock as register writes, so a username attach cannot land between this read and the role rows.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`;
      // A telegram-source name is the person's own profile name and follows renames, and a Telegram id attached by
      // username alone proves nothing about who holds the entry, so neither matches a role.
      const people = await tx.registerPerson.findMany({
        where: { source: { not: 'telegram' }, telegramIdByUsername: false },
        select: { id: true, name: true },
      });
      const byName = new Map<string, string[]>();
      for (const person of people) {
        const key = normalizeName(person.name);
        const ids = byName.get(key);
        if (ids) ids.push(person.id);
        else byName.set(key, [person.id]);
      }
      await tx.structureRole.deleteMany({ where: { workspace } });
      const written: StructureRole[] = [];
      for (const input of roles) {
        const matches = byName.get(normalizeName(input.name)) ?? [];
        const registerPersonId = matches.length === 1 ? matches[0]! : null;
        const id = randomUUID();
        await tx.structureRole.create({
          data: {
            id,
            workspace,
            name: input.name,
            registerPersonId,
            branch: input.branch,
            team: input.team,
            role: input.role,
            level: input.level,
            toConfirm: input.toConfirm,
            extractedAt,
            pageEditedAt,
          },
        });
        written.push({ ...input, id, workspace, registerPersonId, extractedAt, pageEditedAt });
      }
      return written;
    });
  }

  async saveForumTopic(topic: SaveForumTopic): Promise<void> {
    await this.prisma.forumTopic.upsert({
      where: { chatId_threadId: { chatId: BigInt(topic.chatId), threadId: topic.threadId } },
      create: { chatId: BigInt(topic.chatId), threadId: topic.threadId, name: topic.name, updatedAt: topic.now },
      update: topic.keepExisting === true ? {} : { name: topic.name, updatedAt: topic.now },
    });
  }

  async listForumTopics(chatId: number): Promise<ForumTopic[]> {
    const rows = await this.prisma.forumTopic.findMany({ where: { chatId: BigInt(chatId) }, orderBy: { threadId: 'asc' } });
    return rows.map((row) => ({ chatId: Number(row.chatId), threadId: row.threadId, name: row.name, updatedAt: row.updatedAt }));
  }

  async createStatusAsk(ask: NewStatusAsk): Promise<StatusAsk> {
    const row = await this.prisma.statusAsk.create({
      data: {
        chatId: BigInt(ask.chatId),
        messageId: ask.messageId,
        threadId: ask.threadId,
        personTelegramId: BigInt(ask.personTelegramId),
        issueIdentifiers: [...ask.issueIdentifiers],
        askedByTelegramId: BigInt(ask.askedByTelegramId),
        askedAt: ask.askedAt,
      },
    });
    return toStatusAsk(row);
  }

  async findStatusAskByMessage(chatId: number, messageId: number): Promise<StatusAsk | null> {
    const row = await this.prisma.statusAsk.findUnique({
      where: { chatId_messageId: { chatId: BigInt(chatId), messageId } },
    });
    return row ? toStatusAsk(row) : null;
  }

  async listStatusAsksInThread(chatId: number, threadId: number): Promise<StatusAsk[]> {
    const rows = await this.prisma.statusAsk.findMany({
      where: { chatId: BigInt(chatId), threadId },
      orderBy: { messageId: 'desc' },
    });
    return rows.map(toStatusAsk);
  }

  async markStatusAskAnswered(chatId: number, messageId: number, personTelegramId: number, at: Date): Promise<boolean> {
    const result = await this.prisma.statusAsk.updateMany({
      where: { chatId: BigInt(chatId), messageId, personTelegramId: BigInt(personTelegramId), answeredAt: null },
      data: { answeredAt: at },
    });
    return result.count === 1;
  }

  async listStatusAsksSince(chatId: number, since: Date): Promise<StatusAsk[]> {
    const rows = await this.prisma.statusAsk.findMany({
      where: { chatId: BigInt(chatId), askedAt: { gte: since } },
      orderBy: [{ askedAt: 'asc' }, { messageId: 'asc' }],
    });
    return rows.map(toStatusAsk);
  }

  purgeStatusAsks(before: Date): Promise<number> {
    return this.prisma.$executeRaw`DELETE FROM "status_asks" WHERE "asked_at" < ${before}`;
  }
}

type StatusAskRow = Prisma.StatusAskGetPayload<object>;

function toStatusAsk(row: StatusAskRow): StatusAsk {
  return {
    chatId: Number(row.chatId),
    messageId: row.messageId,
    threadId: row.threadId,
    personTelegramId: Number(row.personTelegramId),
    issueIdentifiers: [...row.issueIdentifiers],
    askedByTelegramId: Number(row.askedByTelegramId),
    askedAt: row.askedAt,
    answeredAt: row.answeredAt,
  };
}

type StructureRoleRow = Prisma.StructureRoleGetPayload<object>;

function toStructureRole(row: StructureRoleRow): StructureRole {
  return {
    id: row.id,
    workspace: row.workspace === 'UK' ? 'UK' : 'DE',
    name: row.name,
    registerPersonId: row.registerPersonId,
    branch: row.branch as StructureRole['branch'],
    team: row.team as StructureRole['team'],
    role: row.role,
    level: row.level as StructureRole['level'],
    toConfirm: row.toConfirm,
    extractedAt: row.extractedAt,
    pageEditedAt: row.pageEditedAt,
  };
}

interface IdeaRow {
  id: string;
  created_at: Date;
  asker_id: bigint;
  chat_id: bigint;
  tier: string;
  kind: string;
  title: string;
  summary: string;
  status: string;
  decided_at: Date | null;
  notified_at: Date | null;
}

const IDEA_COLUMNS = Prisma.sql`"id"::text AS "id", "created_at", "asker_id", "chat_id", "tier", "kind", "title", "summary", "status", "decided_at", "notified_at"`;

function toIdea(row: IdeaRow): Idea {
  return {
    id: row.id,
    createdAt: row.created_at,
    askerId: Number(row.asker_id),
    chatId: Number(row.chat_id),
    tier: row.tier as IdeaTier,
    kind: row.kind as IdeaKind,
    title: row.title,
    summary: row.summary,
    status: row.status as IdeaStatus,
    decidedAt: row.decided_at,
    notifiedAt: row.notified_at,
  };
}

interface ReminderRow {
  id: string;
  chat_id: bigint;
  thread_id: number | null;
  created_by: bigint;
  created_by_tier: string;
  text: string;
  due_at: Date;
  repeat: string;
  status: string;
  attempts: number;
  claimed_at: Date | null;
  sent_at: Date | null;
  created_at: Date;
}

const REMINDER_COLUMNS = Prisma.sql`"id"::text AS "id", "chat_id", "thread_id", "created_by", "created_by_tier", "text", "due_at", "repeat", "status", "attempts", "claimed_at", "sent_at", "created_at"`;

function toReminder(row: ReminderRow): ChatReminder {
  return {
    id: row.id,
    chatId: Number(row.chat_id),
    threadId: row.thread_id,
    createdBy: Number(row.created_by),
    createdByTier: row.created_by_tier as ReminderTier,
    text: row.text,
    dueAt: row.due_at,
    repeat: row.repeat as ReminderRepeat,
    status: row.status as ReminderStatus,
    attempts: row.attempts,
    claimedAt: row.claimed_at,
    sentAt: row.sent_at,
    createdAt: row.created_at,
  };
}

interface PollRow {
  id: string;
  telegram_poll_id: string;
  chat_id: bigint;
  thread_id: number | null;
  message_id: number;
  question: string;
  options: unknown;
  anonymous: boolean;
  multiple: boolean;
  created_by: bigint;
  created_at: Date;
  closed_at: Date | null;
  totals: unknown;
}

interface PollAnswerRow {
  poll_id: string;
  telegram_user_id: bigint;
  option_ids: number[];
  option_persistent_ids: string[];
  voter_name: string | null;
  answered_at: Date;
}

const POLL_COLUMNS = Prisma.sql`"id"::text AS "id", "telegram_poll_id", "chat_id", "thread_id", "message_id", "question", "options", "anonymous", "multiple", "created_by", "created_at", "closed_at", "totals"`;

function toPoll(row: PollRow): Poll {
  return {
    id: row.id,
    telegramPollId: row.telegram_poll_id,
    chatId: Number(row.chat_id),
    threadId: row.thread_id,
    messageId: row.message_id,
    question: row.question,
    options: row.options as string[],
    anonymous: row.anonymous,
    multiple: row.multiple,
    createdBy: Number(row.created_by),
    createdAt: row.created_at,
    closedAt: row.closed_at,
    totals: row.totals as PollTotals | null,
  };
}

interface ChatContextSqlRow {
  message_id: number;
  sent_at: Date;
  sender_id: bigint | null;
  sender_name: string;
  text: string;
  bot: boolean;
  card: boolean;
  card_state: PendingState | null;
  card_ended_at: Date | null;
  card_asker_id: bigint | null;
  page_id: string | null;
  answer_rank: AnswerRank | null;
  quoted_message_id: number | null;
  quote_text: string | null;
  /** The quoted answer when it was drawn from other chats, all null for any other. */
  quoted_row_text: string | null;
  quoted_row_rank: AnswerRank | null;
  quoted_row_origin_chat_id: bigint | null;
  quoted_row_source_chat_ids: bigint[] | null;
  reaction: string | null;
  sources: unknown;
  origin_chat_id: bigint | null;
  source_chat_ids: bigint[];
  group_bound: boolean;
  mentions: unknown;
}

/** What a stored answer was drawn from, as a message record names it. */
function toAnswerOrigins(row: { origin_chat_id: bigint | null; source_chat_ids: bigint[] }): Pick<ChatMessageRecord, 'answerOriginChatId' | 'answerSourceChatIds'> {
  return {
    ...(row.origin_chat_id === null ? {} : { answerOriginChatId: Number(row.origin_chat_id) }),
    ...(row.source_chat_ids.length === 0 ? {} : { answerSourceChatIds: row.source_chat_ids.map(Number) }),
  };
}

interface ChatMessageRow {
  chat_id: bigint;
  message_id: number;
  thread_id: number | null;
  sender_id: bigint | null;
  sender_name: string;
  chat_title: string | null;
  sent_at: Date;
  text: string;
  revision: number;
  conversation_id: string | null;
}

/** The rows of exactly this conversation. Never IS NOT DISTINCT FROM, which no index serves. */
function conversationIs(conversationId: ConversationId, alias = Prisma.empty): Prisma.Sql {
  return conversationId === null ? Prisma.sql`${alias}"conversation_id" IS NULL` : Prisma.sql`${alias}"conversation_id" = ${conversationId}::uuid`;
}

/** The condition every read or change of the rows of one chat carries. */
function inConversation(chatId: number, conversationId: ConversationId, alias = Prisma.empty): Prisma.Sql {
  return conversationIs(rowConversation(chatId, conversationId), alias);
}

/** The row of `chat_messages` is in the main chat or in a conversation of its chat's person that is not deleted. */
const IN_LIVE_CONVERSATION = Prisma.sql`("chat_messages"."conversation_id" IS NULL OR EXISTS (
  SELECT 1 FROM "conversations" c WHERE c."id" = "chat_messages"."conversation_id" AND c."user_id" = "chat_messages"."chat_id" AND c."deleted_at" IS NULL))`;

/** Whether a conversation of anybody, a deleted one still open to an undo included, started from the page `p`. */
const STARTED_A_THREAD = Prisma.sql`EXISTS (SELECT 1 FROM "conversations" c WHERE c."origin_page_id" = p."id")`;

/** The page `p` was made in a conversation that is deleted: it is out of every read, and back when the delete is undone. */
const WENT_WITH_CONVERSATION = Prisma.sql`EXISTS (SELECT 1 FROM "conversations" d WHERE d."id" = p."conversation_id" AND d."deleted_at" IS NOT NULL)`;

/** The row of a private conversation in conversation_memory. */
const memoryOf = (chatId: number, conversationId: ConversationId): Prisma.Sql => Prisma.sql`"chat_id" = ${BigInt(chatId)} AND "conversation_id" IS NOT DISTINCT FROM ${conversationId}::uuid`;

const SUMMARY_COLUMNS = Prisma.sql`"summary", "summary_rank", "summary_view", "summary_to_sent_at", "summary_to_message_id"`;

interface SummarySqlRow {
  summary: string | null;
  summary_rank: AnswerRank | null;
  summary_view: AnswerRank | null;
  summary_to_sent_at: Date | null;
  summary_to_message_id: number | null;
}

function toSummary({ summary, summary_rank: rank, summary_view: view, summary_to_sent_at: date, summary_to_message_id: messageId }: SummarySqlRow): ConversationSummary | null {
  return view === null || date === null || messageId === null ? null : { text: summary, rank: rank ?? 'member', view, to: { date, messageId } };
}

/** Whether the row itself says that its answer was drawn from other chats. `row` is the alias of the row, with its dot. */
const boundRow = (row: Prisma.Sql): Prisma.Sql => Prisma.sql`(${row}"origin_chat_id" IS NOT NULL OR cardinality(${row}"source_chat_ids") > 0)`;

/**
 * Clears the quotes of the answers `o` the condition names that were drawn from other chats, before those are deleted:
 * without its answer nothing tells any more to whom such a quote may be shown.
 */
async function clearBoundQuotes(db: Prisma.TransactionClient, which: Prisma.Sql): Promise<void> {
  await db.$executeRaw`
    UPDATE "chat_messages" m SET "quote_text" = NULL, "quote_rank" = NULL FROM "chat_messages" o
    WHERE m."quote_text" IS NOT NULL AND m."chat_id" = o."chat_id" AND m."quoted_message_id" = o."message_id" AND ${boundRow(Prisma.sql`o.`)} AND ${which}`;
}

/** Whether the answer `m` is bound to a group; one whose page is gone can no longer tell and counts as bound. */
const GROUP_BOUND = Prisma.sql`(${boundRow(Prisma.sql`m.`)} OR (m."page_id" IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM "answer_pages" p WHERE p."id" = m."page_id" AND p."kind" = 'answer' AND p."origin_chat_id" IS NULL AND p."chat_id" > 0 AND COALESCE(cardinality(p."source_chat_ids"), 0) = 0)))`;

/** Deletes the pages `p` the condition names and leaves a tombstone of each; the count. */
async function deletePages(tx: Prisma.TransactionClient, which: Prisma.Sql, now: Date): Promise<number> {
  const gone = await tx.$queryRaw<{ id: string; chat_id: bigint; asker_id: bigint; required_tier: PageTier; posted: boolean }[]>`
    DELETE FROM "answer_pages" p WHERE ${which} RETURNING "id", "chat_id", "asker_id", "required_tier", "posted"`;
  if (gone.length > 0) {
    await tx.$executeRaw`
      INSERT INTO "answer_page_tombstones" ("id", "chat_id", "asker_id", "required_tier", "posted", "deleted_at")
      SELECT g."id", g."chat_id", g."asker_id", g."required_tier", g."posted", ${now}::timestamptz
      FROM unnest(${gone.map((row) => row.id)}::varchar[], ${gone.map((row) => row.chat_id)}::bigint[],
        ${gone.map((row) => row.asker_id)}::bigint[], ${gone.map((row) => row.required_tier)}::varchar[],
        ${gone.map((row) => row.posted)}::boolean[]) AS g("id", "chat_id", "asker_id", "required_tier", "posted")
      ON CONFLICT ("id") DO UPDATE SET "deleted_at" = EXCLUDED."deleted_at"`;
    await clearPageQuotes(tx, gone.map((row) => row.id));
  }
  return gone.length;
}

/**
 * The page the quote of the row `m` in the conversation `c` is of. One that names no message is of the page its thread
 * started from, and one that names an answer inside a thread is of the page of that answer, which a thread shows whole.
 * Outside a thread only words of the answer's own row can be quoted, so such a quote is of no page.
 */
const QUOTED_PAGE = Prisma.sql`CASE WHEN m."quoted_message_id" IS NULL THEN c."origin_page_id" WHEN c."kind" = 'thread' THEN
  (SELECT q."page_id" FROM "chat_messages" q WHERE q."chat_id" = m."chat_id" AND q."message_id" = m."quoted_message_id") END`;

/** The quotes `m` of these pages in the conversations `c`, whoever asked with them. */
const quotesOf = (pageIds: readonly string[]): Prisma.Sql => Prisma.sql`m."conversation_id" = c."id" AND m."quote_text" IS NOT NULL AND ${QUOTED_PAGE} = ANY(${[...pageIds]}::varchar[])`;

/** Clears the quotes of these pages, whose rows the caller holds or has deleted. */
async function clearPageQuotes(tx: Prisma.TransactionClient, pageIds: readonly string[]): Promise<void> {
  if (pageIds.length === 0) return;
  await tx.$executeRaw`UPDATE "chat_messages" m SET "quote_text" = NULL, "quote_rank" = NULL FROM "conversations" c WHERE ${quotesOf(pageIds)}`;
}

/** Holds the quotes of these pages, which the caller holds, without waiting; the pages none of whose quotes someone else holds. */
async function withQuotesHeld(tx: Prisma.TransactionClient, pageIds: readonly string[]): Promise<string[]> {
  if (pageIds.length === 0) return [];
  const quotes = (lock: Prisma.Sql) => tx.$queryRaw<{ page_id: string; key: string }[]>`
    SELECT ${QUOTED_PAGE} AS "page_id", m."chat_id" || ':' || m."message_id" AS "key" FROM "chat_messages" m, "conversations" c WHERE ${quotesOf(pageIds)} ${lock}`;
  const held = new Set((await quotes(Prisma.sql`FOR UPDATE OF m SKIP LOCKED`)).map((row) => row.key));
  const busy = new Set((await quotes(Prisma.empty)).filter((row) => !held.has(row.key)).map((row) => row.page_id));
  return pageIds.filter((id) => !busy.has(id));
}

// Locks of conversations. A turn holds its turn lock (KeyedLock, in this process) before any row lock; a delete, a
// restore, a removal and a purge take row locks only, so they never wait for a running turn, whose late rows are refused
// instead. A transaction that locks more than one conversation locks each one after every other above it that it locks
// too, and by id where neither is above the other; then messages, then pages. A thread can have two conversations right
// above it, the one it names and the one its page was made in, which may be a thread under the first. `downThreads` keeps
// this order for a delete, a removal and a restore, `holdInOrder` for what a new or restored thread starts from. The
// purge locks by id, but skips a conversation that is locked and takes it on its next run, so it never waits for one. In
// the main chat a removal holds its question, the answers and their pages instead, before it looks for the threads under them.
// The quotes of a page are locked after it: a removal waits for them, the purge of old pages takes neither when one is
// held, and a message, which holds its thread, stores no quote of a page that is held.

/** Holds the person's standing conversation until the commit; false when there is none. */
async function lockConversation(tx: Prisma.TransactionClient, userId: number, id: string): Promise<boolean> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM "conversations" WHERE "id" = ${id}::uuid AND "user_id" = ${BigInt(userId)} AND "deleted_at" IS NULL FOR UPDATE`;
  return rows.length > 0;
}

/** `answerPageChat`, also inside a transaction. */
async function chatOfPage(db: Prisma.TransactionClient, userId: number, pageId: string): Promise<string | null> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    WITH RECURSIVE up AS (
      SELECT c."id", c."kind", c."parent_conversation_id" FROM "chat_messages" m JOIN "conversations" c ON c."id" = m."conversation_id"
      WHERE m."chat_id" = ${BigInt(userId)} AND m."page_id" = ${pageId} AND c."user_id" = ${BigInt(userId)} AND c."deleted_at" IS NULL
      UNION
      SELECT c."id", c."kind", c."parent_conversation_id" FROM up JOIN "conversations" c ON c."id" = up."parent_conversation_id"
      WHERE up."kind" = 'thread' AND c."user_id" = ${BigInt(userId)} AND c."deleted_at" IS NULL)
    SELECT "id" FROM up WHERE "kind" = 'chat' LIMIT 1`;
  return rows[0]?.id ?? null;
}

/** `answerPageIn`, also inside a transaction. */
async function pageIn(db: Prisma.TransactionClient, userId: number, pageId: string, conversationId: ConversationId): Promise<boolean> {
  const [page] = await db.$queryRaw<{ conversation_id: string | null }[]>`SELECT "conversation_id" FROM "answer_pages" WHERE "id" = ${pageId}`;
  return page !== undefined && pageBelongsTo(conversationId, page.conversation_id, () => chatOfPage(db, userId, pageId));
}

/** Holds the conversations `ids` selects until the commit, each after those above it, against a delete; whether each is deleted. */
function holdInOrder(tx: Prisma.TransactionClient, ids: Prisma.Sql): Promise<{ id: string; deleted: boolean }[]> {
  // Whatever is above a conversation has fewer above itself, so the count puts it first.
  return tx.$queryRaw`
    WITH RECURSIVE "up" ("held", "over") AS (
      SELECT "id", "id" FROM "conversations" WHERE "id" IN (${ids})
      UNION
      SELECT up."held", o."over" FROM "up" JOIN "conversations" c ON c."id" = up."over"
        CROSS JOIN LATERAL (SELECT c."parent_conversation_id" UNION ALL SELECT p."conversation_id" FROM "answer_pages" p WHERE p."id" = c."origin_page_id") o ("over")
      WHERE o."over" IS NOT NULL)
    SELECT a."id", a."deleted_at" IS NOT NULL AS "deleted" FROM "conversations" a
      JOIN (SELECT "held", count(*) AS "above" FROM "up" GROUP BY "held") n ON n."held" = a."id"
    ORDER BY n."above", a."id" FOR SHARE OF a`;
}

/**
 * Whether what a conversation starts from still stands, held until the commit: the conversation above it, those its page
 * and its answer were made in, then the answer and the page. A delete or a removal comes wholly before this and is seen,
 * or after it and takes the new thread. The page is read under the lock of its conversation, so one whose
 * conversation was purged meanwhile is gone. A page must belong to the conversation the thread names
 * (`pageBelongsTo`); the threads between the two need no lock of their own, a delete of one reaches the locked one below.
 */
async function holdOrigin(tx: Prisma.TransactionClient, { userId, originPageId, originMessageId, parentConversationId }: NewConversation): Promise<boolean> {
  if (parentConversationId === null && originPageId === null && originMessageId === null) return true;
  const above = await holdInOrder(tx, Prisma.sql`
    SELECT ${parentConversationId}::uuid
    UNION ALL SELECT p."conversation_id" FROM "answer_pages" p WHERE p."id" = ${originPageId}
    UNION ALL SELECT m."conversation_id" FROM "chat_messages" m WHERE m."chat_id" = ${BigInt(userId)} AND m."message_id" = ${originMessageId}::integer`);
  if (above.some((row) => row.deleted) || (parentConversationId !== null && !above.some((row) => row.id === parentConversationId))) return false;
  if (originMessageId !== null) {
    const answer = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM "chat_messages" WHERE "chat_id" = ${BigInt(userId)} AND "message_id" = ${originMessageId} FOR KEY SHARE`;
    if (answer.length === 0) return false;
  }
  if (originPageId === null) return true;
  const page = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "answer_pages" WHERE "id" = ${originPageId} FOR KEY SHARE`;
  return page.length > 0 && pageIn(tx, userId, originPageId, parentConversationId);
}

/**
 * Walks from these conversations of the person down to the threads under them, started in one of them or from a page of
 * its answers, as far as `which` holds. `take` locks one level by id and returns the ids it took. A thread waits for the
 * level after the last conversation above it that is still to come. All ids taken.
 */
async function downThreads(tx: Prisma.TransactionClient, userId: number, roots: readonly string[], which: Prisma.Sql, take: (level: string[]) => Promise<{ id: string }[]>): Promise<string[]> {
  const taken: string[] = [];
  let level = [...roots];
  while (level.length > 0) {
    taken.push(...(await take(level)).map((row) => row.id));
    // Read after the lock above: a thread stored just before it is found, and none is stored under a deleted one.
    const below = await tx.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE "under" ("over", "depth") AS (
        SELECT unnest(${taken}::uuid[]), 0
        UNION
        SELECT "id", "depth" + 1 FROM "under" JOIN "conversations"
          ON "parent_conversation_id" = "over" OR "origin_page_id" IN (SELECT p."id" FROM "answer_pages" p WHERE p."conversation_id" = "over")
        WHERE "user_id" = ${BigInt(userId)} AND "id" <> ALL(${taken}::uuid[]) AND ${which})
      SELECT "over" AS "id" FROM "under" GROUP BY "over" HAVING max("depth") = 1`;
    level = below.map((row) => row.id);
  }
  return taken;
}

/**
 * Deletes these conversations of the person and, level by level, every thread under them: started in one of them or from
 * a page of its answers. `deletedWith` is the delete an undo names; with null nothing brings them back, one deleted
 * before included. The count of conversations taken.
 */
async function deleteWithThreads(tx: Prisma.TransactionClient, userId: number, roots: readonly string[], deletedWith: string | null, now: Date): Promise<number> {
  const open = deletedWith === null ? Prisma.sql`TRUE` : Prisma.sql`"deleted_at" IS NULL`;
  const taken = await downThreads(tx, userId, roots, open, (level) => tx.$queryRaw`
    UPDATE "conversations" SET "deleted_at" = COALESCE("deleted_at", ${now}), "deleted_with" = ${deletedWith}::uuid
    WHERE "id" IN (SELECT "id" FROM "conversations" WHERE "user_id" = ${BigInt(userId)} AND "id" = ANY(${level}::uuid[]) AND ${open} ORDER BY "id" FOR UPDATE)
    RETURNING "id"`);
  return taken.length;
}

/**
 * The conversations a purge may take: all the `deleted` ones, and the `unused` ones, which are locked, with no thread
 * under them, at any depth, that stays. A thread needs the answer it started from, so it keeps every conversation above it.
 */
async function withoutThreadsLeft(tx: Prisma.TransactionClient, deleted: readonly string[], unused: readonly string[]): Promise<string[]> {
  if (unused.length === 0) return [...deleted];
  const below = await tx.$queryRaw<{ above: string; id: string }[]>`
    SELECT "parent_conversation_id" AS "above", "id" FROM "conversations" WHERE "parent_conversation_id" = ANY(${unused}::uuid[])
    UNION SELECT p."conversation_id", c."id" FROM "conversations" c JOIN "answer_pages" p ON p."id" = c."origin_page_id" WHERE p."conversation_id" = ANY(${unused}::uuid[])`;
  const going = new Set([...deleted, ...unused]);
  for (let size = -1; size !== going.size; ) {
    size = going.size;
    for (const { above, id } of below) if (!going.has(id) && !deleted.includes(above)) going.delete(above);
  }
  return [...going];
}

/**
 * Makes the confirmation cards that answer these questions `q` answer themselves: a card stays a readable message of the
 * main chat after its question is gone.
 */
function keepCards(tx: Prisma.TransactionClient, questions: Prisma.Sql): Promise<number> {
  return tx.$executeRaw`
    UPDATE "chat_messages" c SET "reply_to" = c."message_id" FROM "chat_messages" q
    WHERE ${questions} AND c."chat_id" = q."chat_id" AND c."reply_to" = q."message_id" AND c."card"`;
}

/** The first question of a conversation, which its title comes from. */
async function firstQuestion(tx: Prisma.TransactionClient, id: string): Promise<{ message_id: number; text: string } | undefined> {
  const [row] = await tx.$queryRaw<{ message_id: number; text: string }[]>`
    SELECT "message_id", "text" FROM "chat_messages" WHERE "conversation_id" = ${id}::uuid AND "reply_to" IS NULL ORDER BY "sent_at", "message_id" LIMIT 1`;
  return row;
}

/**
 * Runs a removal of messages in a conversation held by the caller. It gets a new title when its title came from its first
 * question, that question went and the person chose none: a thread named by the question behind its answer keeps it.
 */
async function retitled<T>(tx: Prisma.TransactionClient, id: string, removal: () => Promise<T>): Promise<T> {
  const before = await firstQuestion(tx, id);
  const result = await removal();
  const after = await firstQuestion(tx, id);
  if (before !== undefined && after?.message_id !== before.message_id) {
    await tx.$executeRaw`UPDATE "conversations" SET "title" = ${titleOfStored(after?.text)} WHERE "id" = ${id}::uuid AND "title" = ${titleOfStored(before.text)} AND NOT "title_chosen"`;
  }
  return result;
}

/** Stores a message in a conversation held by the caller. The first question of an emptied one gives it its title, unless the person chose one. */
async function insertInConversation(tx: Prisma.TransactionClient, id: string, message: ChatMessageRecord, repliesIn: ConversationId, shownText: string | null = null): Promise<boolean> {
  if ((await insertChatMessage(tx, message, repliesIn, shownText)) === 0) return false;
  if (message.answer === undefined && (await firstQuestion(tx, id))?.message_id === message.messageId) {
    await tx.$executeRaw`
      UPDATE "conversations" SET "title" = ${titleOfStored(message.text)} WHERE "id" = ${id}::uuid AND "title" = ${UNTITLED} AND NOT "title_chosen"`;
  }
  return true;
}

/** Inserts a chat message unless its id is taken, or it answers a web chat question that is gone; the count of rows written. */
function insertChatMessage(db: Prisma.TransactionClient, message: ChatMessageRecord, repliesIn: ConversationId, shownText: string | null = null): Promise<number> {
  // Web chat ids are negative and their question is stored before the model is asked, so a missing one was removed.
  const { answer } = message;
  const answered =
    answer === undefined || answer.card || message.chatId < 0 || answer.replyTo >= 0
      ? Prisma.empty
      : Prisma.sql`WHERE EXISTS (SELECT 1 FROM "chat_messages" WHERE "chat_id" = ${BigInt(message.chatId)} AND "message_id" = ${answer.replyTo} FOR KEY SHARE)`;
  // The lock puts the removal of a quoted answer wholly before this, and no quote is stored, or after it, and it clears the quote.
  const { reply } = message;
  // The page a quote is of (`QUOTED_PAGE`) has its delete held off or found the same way, but never waited for: a removal
  // that holds the page goes on to this thread. A quote of a short answer goes with the thread or with that answer.
  const quoted =
    reply?.quote === undefined
      ? Prisma.sql`TRUE`
      : reply.messageId === undefined
        ? Prisma.sql`EXISTS (SELECT 1 FROM "conversations" c WHERE c."id" = ${message.conversationId}::uuid
            AND (c."origin_page_id" IS NULL OR EXISTS (SELECT 1 FROM "answer_pages" p WHERE p."id" = c."origin_page_id" FOR KEY SHARE SKIP LOCKED)))`
        : Prisma.sql`EXISTS (
            WITH "named" AS MATERIALIZED (
              SELECT "page_id" FROM "chat_messages" WHERE "chat_id" = ${BigInt(message.chatId)} AND "message_id" = ${reply.messageId} AND ${conversationIs(repliesIn)} FOR KEY SHARE)
            SELECT 1 FROM "named" n WHERE CASE
              WHEN n."page_id" IS NULL OR NOT EXISTS (SELECT 1 FROM "conversations" c WHERE c."id" = ${message.conversationId}::uuid AND c."kind" = 'thread') THEN TRUE
              ELSE EXISTS (SELECT 1 FROM "answer_pages" p WHERE p."id" = n."page_id" FOR KEY SHARE SKIP LOCKED) END)`;
  return db.$executeRaw`
    WITH "quoted" AS MATERIALIZED (SELECT ${quoted} AS "stands")
    INSERT INTO "chat_messages" ("chat_id", "message_id", "thread_id", "sender_id", "sender_name", "chat_title", "sent_at", "text", "shown_text",
      "reply_to", "asker_id", "tier", "card", "answer_rank", "page_id", "quoted_message_id", "quote_text", "quote_rank", "conversation_id", "origin_chat_id", "source_chat_ids", "sources", "mentions")
    SELECT ${BigInt(message.chatId)}::bigint, ${message.messageId}::integer, ${message.threadId}::integer, ${message.senderId === null ? null : BigInt(message.senderId)}::bigint,
      ${message.senderName}, ${message.chatTitle}, ${message.date}::timestamptz, ${message.text}, ${shownText},
      ${message.answer?.replyTo ?? null}::integer, ${message.answer ? BigInt(message.answer.askerId) : null}::bigint, ${message.answer?.tier ?? null},
      ${message.answer?.card ?? false}::boolean, ${message.answer?.rank ?? null}, ${message.answer?.pageId ?? null},
      ${reply?.messageId ?? null}::integer, CASE WHEN "stands" THEN ${reply?.quote ?? null}::text END, CASE WHEN "stands" THEN ${message.quoteRank ?? null}::varchar END,
      ${message.conversationId}::uuid, ${answer?.originChatId === undefined ? null : BigInt(answer.originChatId)}::bigint, ${(answer?.sourceChatIds ?? []).map((id) => BigInt(id))}::bigint[],
      ${answer?.sources === undefined || answer.sources.length === 0 ? null : JSON.stringify(answer.sources)}::jsonb,
      ${message.mentions === undefined || message.mentions.length === 0 ? null : JSON.stringify(message.mentions)}::jsonb
    FROM "quoted" ${answered}
    ON CONFLICT ("chat_id", "message_id") DO NOTHING`;
}

function toConversation(row: PrismaConversation): Conversation {
  return {
    id: row.id,
    userId: Number(row.userId),
    kind: row.kind as Conversation['kind'],
    title: row.title,
    originPageId: row.originPageId,
    originMessageId: row.originMessageId,
    parentConversationId: row.parentConversationId,
    createdAt: row.createdAt,
    lastMessageAt: row.lastMessageAt,
    seenAt: row.seenAt,
  };
}

// Quotes are left out: only chatContext, which applies the reader's rank, returns them.
const CHAT_MESSAGE_COLUMNS = Prisma.sql`"chat_id", "message_id", "thread_id", "sender_id", "sender_name", "chat_title", "sent_at", "text", "revision", "conversation_id"`;

/** The reply of a question row from its two columns, mapped in one place for every read. */
function replyOf(row: { quoted_message_id: number | null; quote_text: string | null }): { reply?: ChatReplyRef } {
  if (row.quoted_message_id === null) return row.quote_text === null ? {} : { reply: { quote: row.quote_text } };
  return { reply: { messageId: row.quoted_message_id, ...(row.quote_text === null ? {} : { quote: row.quote_text }) } };
}

/** The rows of `table` (its alias with the dot) a reader of these ranks may see. */
function rankCondition({ includeExecRows, includeOfficerRows }: Pick<ChatContextQuery, 'includeExecRows' | 'includeOfficerRows'>, table: Prisma.Sql): Prisma.Sql {
  const exec = includeExecRows ? Prisma.empty : Prisma.sql`AND (${table}"tier" IS DISTINCT FROM 'exec') AND (${table}"answer_rank" IS DISTINCT FROM 'exec')`;
  const officer = includeOfficerRows === false ? Prisma.sql`AND (${table}"answer_rank" IS DISTINCT FROM 'officer')` : Prisma.empty;
  return Prisma.sql`${exec} ${officer}`;
}

/** The quote ranks a context read may return: those of the answers the same read may return. */
function visibleQuoteRanks(query: Pick<ChatContextQuery, 'includeExecRows' | 'includeOfficerRows'>): AnswerRank[] {
  return ['member', ...(query.includeOfficerRows === false ? [] : (['officer'] as const)), ...(query.includeExecRows ? (['exec'] as const) : [])];
}

function toChatMessage(row: ChatMessageRow): ChatMessageRecord {
  return {
    chatId: Number(row.chat_id),
    conversationId: row.conversation_id,
    threadId: row.thread_id,
    messageId: row.message_id,
    senderId: row.sender_id === null ? null : Number(row.sender_id),
    senderName: row.sender_name,
    chatTitle: row.chat_title,
    date: row.sent_at,
    text: row.text,
    revision: row.revision,
  };
}

interface SavedFactRow {
  id: string;
  text: string;
  saved_by: bigint;
  source_chat_id: bigint;
  source_message_id: number | null;
  source_chat_title: string | null;
  source_date: Date;
  saved_at: Date;
  visibility: string;
}

function toSavedFact(row: SavedFactRow): SavedFact {
  return {
    id: row.id,
    text: row.text,
    savedBy: Number(row.saved_by),
    sourceChatId: Number(row.source_chat_id),
    sourceMessageId: row.source_message_id,
    sourceChatTitle: row.source_chat_title,
    sourceDate: row.source_date,
    savedAt: row.saved_at,
    visibility: row.visibility === 'members' ? 'members' : 'exec',
  };
}

/**
 * The full-text condition of a search: every term as a word prefix
 * (`term:*`), joined with & or |. Terms come from `tokenize` and hold only
 * letters and digits; anything else is dropped here as well, so no term can
 * carry tsquery syntax. No terms means no condition.
 */
function textCondition(terms: readonly string[], match: 'all' | 'any'): Prisma.Sql {
  const safe = terms.map((term) => term.replace(/[^\p{L}\p{N}]+/gu, '')).filter((term) => term.length > 0);
  if (safe.length === 0) return Prisma.empty;
  const tsquery = safe.map((term) => `${term}:*`).join(match === 'all' ? ' & ' : ' | ');
  return Prisma.sql`AND "search" @@ to_tsquery('simple', ${tsquery})`;
}

const APPLICATION_CURSOR_KEY = 'verify_applications';
/** Rows per insert statement, below the bind-parameter limit. */
const BASELINE_CHUNK = 1000;
/** The start writes up to 100000 applications times their recipients in one transaction (60000 rows took about 1.4 s locally); the default 5 s would roll a large one back on every retry. */
const START_TIMEOUT_MS = 120_000;
const START_MAX_WAIT_MS = 10_000;

/** 'baseline' marks the suppression rows of the start; a send failure never stores it. */
function storedErrorCode(code: string | null): string | null {
  return code === 'baseline' ? 'send_error' : code;
}

function deliveryRow(item: NewApplicationDelivery, now: Date, status: 'pending' | 'sent', lastErrorCode: string | null) {
  return {
    applicationId: item.applicationId,
    recipient: BigInt(item.recipient),
    status,
    lastErrorCode,
    nextAttemptAt: now,
    createdAt: now,
    updatedAt: now,
  };
}

interface MeetingRow {
  id: string;
  event_id: string;
  title: string;
  start_at: Date;
  end_at: Date;
  meet_link: string | null;
  invitee_count: number;
  creator_telegram_id: bigint;
  chat_id: bigint;
  thread_id: number | null;
  created_at: Date;
  state: CalendarMeetingState;
  revision: number;
  cancelled_at: Date | null;
}

const MEETING_COLUMNS = Prisma.sql`"id"::text AS "id", "event_id", "title", "start_at", "end_at", "meet_link", "invitee_count", "creator_telegram_id", "chat_id", "thread_id", "created_at", "state", "revision", "cancelled_at"`;

function toMeeting(row: MeetingRow): CalendarMeeting {
  return {
    id: row.id,
    eventId: row.event_id,
    title: row.title,
    startAt: row.start_at,
    endAt: row.end_at,
    meetLink: row.meet_link,
    inviteeCount: row.invitee_count,
    creatorTelegramId: Number(row.creator_telegram_id),
    chatId: Number(row.chat_id),
    threadId: row.thread_id,
    createdAt: row.created_at,
    state: row.state,
    revision: row.revision,
    cancelledAt: row.cancelled_at,
  };
}

interface AnswerPageRow {
  id: string;
  chat_id: bigint;
  asker_id: bigint;
  thread_id: number | null;
  required_tier: PageTier;
  posted: boolean;
  question: string;
  markdown: string;
  created_at: Date;
  source_chat_ids: bigint[] | null;
  origin_chat_id: bigint | null;
  kind: 'answer' | 'summary';
  sources: unknown;
}

const ANSWER_PAGE_COLUMNS = Prisma.sql`"id", "chat_id", "asker_id", "thread_id", "required_tier", "posted", "question", "markdown", "created_at", "source_chat_ids", "kind", "origin_chat_id", "sources"`;

function toAnswerPage(row: AnswerPageRow): AnswerPage {
  const sourceChatIds = (row.source_chat_ids ?? []).map(Number);
  const sources = parseStoredSources(row.sources);
  return {
    id: row.id,
    chatId: Number(row.chat_id),
    askerId: Number(row.asker_id),
    threadId: row.thread_id,
    requiredTier: row.required_tier,
    posted: row.posted,
    question: row.question,
    markdown: row.markdown,
    createdAt: row.created_at,
    ...(sources.length === 0 ? {} : { sources }),
    ...(row.kind === 'summary' ? { kind: 'summary', sourceChatIds } : sourceChatIds.length === 0 ? {} : { sourceChatIds }),
    ...(row.origin_chat_id === null ? {} : { originChatId: Number(row.origin_chat_id) }),
  };
}

interface LinkRequestRow {
  id: string;
  telegram_user_id: bigint;
  secret_hash: string;
  state_hash: string | null;
  pkce_verifier_enc: string | null;
  created_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
  revoked_at: Date | null;
}

const LINK_REQUEST_COLUMNS = Prisma.sql`"id"::text AS "id", "telegram_user_id", "secret_hash", "state_hash", "pkce_verifier_enc", "created_at", "expires_at", "consumed_at", "revoked_at"`;

function toLinkRequest(row: LinkRequestRow): CalendarLinkRequest {
  return {
    id: row.id,
    telegramUserId: Number(row.telegram_user_id),
    secretHash: row.secret_hash,
    stateHash: row.state_hash,
    pkceVerifierEnc: row.pkce_verifier_enc,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
    revokedAt: row.revoked_at,
  };
}

/** Inserts the account as the one row of calendar_links, or replaces that row. */
function upsertCalendarAccount(account: CalendarAccount): Prisma.Sql {
  return Prisma.sql`
    INSERT INTO "calendar_links" ("id", "telegram_user_id", "google_email", "refresh_token_enc", "scopes", "connected_at", "updated_at")
    VALUES (true, ${BigInt(account.telegramUserId)}, ${account.googleEmail}, ${account.refreshTokenEnc}, ${account.scopes}, ${account.connectedAt}, ${account.updatedAt})
    ON CONFLICT ("id") DO UPDATE SET
      "telegram_user_id" = EXCLUDED."telegram_user_id", "google_email" = EXCLUDED."google_email", "refresh_token_enc" = EXCLUDED."refresh_token_enc",
      "scopes" = EXCLUDED."scopes", "connected_at" = EXCLUDED."connected_at", "updated_at" = EXCLUDED."updated_at"`;
}

interface CalendarAccountRow {
  telegram_user_id: bigint;
  google_email: string;
  refresh_token_enc: string;
  scopes: string;
  connected_at: Date;
  updated_at: Date;
}
