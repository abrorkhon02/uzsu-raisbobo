import type { Prisma, PrismaClient } from '@prisma/client';
import type { MailWatchState } from '../mail/types';
import { PrismaReminderStore } from '../reminders/prismaReminderStore';
import type { ActionLogEntry, ApplicationCursor, KnowledgePage, NewPendingAction, PendingAction, PendingKind, Store, UsageEntry } from './types';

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

export class PrismaStore extends PrismaReminderStore implements Store {
  constructor(prisma: PrismaClient) {
    super(prisma);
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

  async getPending(id: string): Promise<PendingAction | null> {
    const row = await this.prisma.pendingAction.findUnique({ where: { id } });
    return row ? toPending(row) : null;
  }

  async claimPending(id: string, now: Date): Promise<boolean> {
    const result = await this.prisma.pendingAction.updateMany({
      where: { id, state: 'pending', expiresAt: { gt: now } },
      data: { state: 'running', claimedAt: now },
    });
    return result.count === 1;
  }

  async interruptPending(id: string, now: Date): Promise<boolean> {
    const result = await this.prisma.pendingAction.updateMany({
      where: { id, state: 'running' },
      data: { state: 'interrupted', resolvedAt: now, payload: CLEARED },
    });
    return result.count === 1;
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

  async clearPayload(id: string): Promise<void> {
    await this.prisma.pendingAction.updateMany({ where: { id }, data: { payload: CLEARED } });
  }

  async cancelPending(id: string, now: Date): Promise<boolean> {
    const result = await this.prisma.pendingAction.updateMany({
      where: { id, state: 'pending', expiresAt: { gt: now } },
      data: { state: 'cancelled', resolvedAt: now, payload: CLEARED },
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
      where: { OR: [{ resolvedAt: { lte: resolvedBefore } }, { createdAt: { lte: createdBefore } }] },
    });
    return result.count;
  }

  async logAction(entry: ActionLogEntry): Promise<void> {
    await this.prisma.actionLog.create({
      data: {
        at: entry.at,
        telegramUserId: BigInt(entry.telegramUserId),
        kind: entry.kind,
        linearIdentifier: entry.linearIdentifier,
        outcome: entry.outcome,
      },
    });
  }

  async recordUsage(entry: UsageEntry): Promise<void> {
    await this.prisma.usageRecord.create({
      data: {
        at: entry.at,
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

  async costSince(since: Date): Promise<number> {
    const result = await this.prisma.usageRecord.aggregate({ where: { at: { gte: since } }, _sum: { costMicroUsd: true } });
    return Number(result._sum.costMicroUsd ?? 0n);
  }

  async claimJobRun(key: string, at: Date): Promise<boolean> {
    try {
      await this.prisma.jobRun.create({ data: { key, status: 'running', claimedAt: at } });
      return true;
    } catch (error) {
      // The primary key makes the insert the claim: a second writer loses.
      if (isUniqueConflict(error)) return false;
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

  async failJobRun(key: string): Promise<void> {
    await this.prisma.jobRun.updateMany({
      where: { key, status: 'running' },
      data: { status: 'failed' },
    });
  }

  async releaseInterruptedJobRuns(): Promise<number> {
    const result = await this.prisma.jobRun.deleteMany({ where: { status: 'running' } });
    return result.count;
  }

  async listKnowledgePages(): Promise<KnowledgePage[]> {
    const rows = await this.prisma.knowledgePage.findMany();
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      url: row.url,
      text: row.text,
      editedAt: row.editedAt,
      syncedAt: row.syncedAt,
    }));
  }

  async upsertKnowledgePage(page: KnowledgePage): Promise<void> {
    const data = {
      title: page.title,
      url: page.url,
      text: page.text,
      editedAt: page.editedAt,
      syncedAt: page.syncedAt,
    };
    await this.prisma.knowledgePage.upsert({ where: { id: page.id }, create: { id: page.id, ...data }, update: data });
  }

  async deleteKnowledgePages(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.knowledgePage.deleteMany({ where: { id: { in: [...ids] } } });
  }

  async getMailCursor(label: string): Promise<MailWatchState | null> {
    const row = await this.prisma.mailCursor.findUnique({ where: { label } });
    return row === null ? null : { uidValidity: row.uidValidity, lastUid: row.lastUid, stalledRuns: row.stalledRuns };
  }

  async setMailCursor(label: string, state: MailWatchState): Promise<void> {
    const data = { uidValidity: state.uidValidity, lastUid: state.lastUid, stalledRuns: state.stalledRuns };
    await this.prisma.mailCursor.upsert({
      where: { label },
      create: { label, ...data },
      update: data,
    });
  }

  async getApplicationCursor(): Promise<ApplicationCursor | null> {
    const row = await this.prisma.applicationCursor.findUnique({ where: { key: APPLICATION_CURSOR_KEY } });
    return row === null ? null : { lastCreatedAt: row.lastCreatedAt, lastId: row.lastId };
  }

  async setApplicationCursor(cursor: ApplicationCursor): Promise<void> {
    await this.prisma.applicationCursor.upsert({
      where: { key: APPLICATION_CURSOR_KEY },
      create: { key: APPLICATION_CURSOR_KEY, ...cursor },
      update: { ...cursor },
    });
  }
}

const APPLICATION_CURSOR_KEY = 'verify_applications';

/** Prisma's code for a violated unique constraint. */
function isUniqueConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';
}
