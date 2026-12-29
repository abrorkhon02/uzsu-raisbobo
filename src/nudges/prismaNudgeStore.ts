import { Prisma, type PrismaClient } from '@prisma/client';
import type { IsoDate } from '../clock';
import type { NewNudge, Nudge, NudgeAdded, NudgeDropReason, NudgeStore } from './types';

const ACTIVE = ['waiting', 'claimed', 'sent'] as const;

const dateOf = (day: IsoDate): Date => new Date(`${day}T00:00:00.000Z`);

function toNudge(row: Prisma.TaskNudgeGetPayload<object>): Nudge {
  return {
    ...row,
    askerId: Number(row.askerId),
    userId: Number(row.userId),
    day: row.day.toISOString().slice(0, 10),
    reason: row.reason as NudgeDropReason | null,
  };
}

export class PrismaNudgeStore implements NudgeStore {
  constructor(private readonly prisma: PrismaClient) {}

  async add(nudge: NewNudge, most: number): Promise<NudgeAdded> {
    const { askerId, userId, day, ...rest } = nudge;
    return this.prisma.$transaction(async (tx) => {
      // One writer at a time per receiver, so the limits of a day are counted on what is stored.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('task_nudge'), hashtext(${String(userId)}))`;
      const who = { userId: BigInt(userId) };
      if ((await tx.taskNudge.count({ where: { ...who, batch: nudge.batch, issueId: nudge.issueId } })) > 0) return 'exists';
      const onDay = { ...who, day: dateOf(day), state: { in: [...ACTIVE] } };
      if ((await tx.taskNudge.count({ where: { ...onDay, issueId: nudge.issueId } })) > 0) return 'same_day';
      if ((await tx.taskNudge.count({ where: onDay })) >= most) return 'full';
      await tx.taskNudge.create({ data: { ...rest, ...who, askerId: BigInt(askerId), day: dateOf(day) } });
      return 'added';
    });
  }

  countDay(userId: number, day: IsoDate): Promise<number> {
    return this.prisma.taskNudge.count({ where: { userId: BigInt(userId), day: dateOf(day), state: { in: [...ACTIVE] } } });
  }

  async heldIssues(userId: number, day: IsoDate): Promise<Set<string>> {
    const rows = await this.prisma.taskNudge.findMany({ where: { userId: BigInt(userId), day: dateOf(day), state: { in: [...ACTIVE] } }, select: { issueId: true } });
    return new Set(rows.map((row) => row.issueId));
  }

  async sentIssues(userId: number, day: IsoDate): Promise<Set<string>> {
    const rows = await this.prisma.taskNudge.findMany({ where: { userId: BigInt(userId), day: dateOf(day), state: { in: ['claimed', 'sent'] } }, select: { issueId: true } });
    return new Set(rows.map((row) => row.issueId));
  }

  async due(now: Date): Promise<Nudge[]> {
    const rows = await this.prisma.taskNudge.findMany({ where: { state: 'waiting', dueAt: { lte: now } }, orderBy: [{ dueAt: 'asc' }, { createdAt: 'asc' }] });
    return rows.map(toNudge);
  }

  async claim(id: string): Promise<boolean> {
    return (await this.prisma.taskNudge.updateMany({ where: { id, state: 'waiting' }, data: { state: 'claimed' } })).count === 1;
  }

  async settle(id: string, state: 'waiting' | 'sent' | 'dropped', reason?: NudgeDropReason): Promise<boolean> {
    return (await this.prisma.taskNudge.updateMany({ where: { id, state: { in: ['waiting', 'claimed'] } }, data: { state, reason: reason ?? null } })).count === 1;
  }

  async move(id: string, day: IsoDate, dueAt: Date): Promise<boolean> {
    try {
      await this.prisma.taskNudge.updateMany({ where: { id, state: 'waiting' }, data: { day: dateOf(day), dueAt } });
      return true;
    } catch (error) {
      // The one-a-day index of the migration.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }
  }

  async listWaiting(askerId: number): Promise<Nudge[]> {
    const rows = await this.prisma.taskNudge.findMany({ where: { askerId: BigInt(askerId), state: 'waiting' }, orderBy: [{ dueAt: 'asc' }, { createdAt: 'asc' }] });
    return rows.map(toNudge);
  }

  async waitingOf(userId: number): Promise<Nudge[]> {
    const id = BigInt(userId);
    const rows = await this.prisma.taskNudge.findMany({ where: { state: 'waiting', OR: [{ userId: id }, { askerId: id }] } });
    return rows.map(toNudge);
  }

  async end(id: string, reason: NudgeDropReason): Promise<boolean> {
    return (await this.prisma.taskNudge.updateMany({ where: { id, state: 'waiting' }, data: { state: 'dropped', reason } })).count === 1;
  }

  async batch(askerId: number, batch: string): Promise<Nudge[]> {
    const rows = await this.prisma.taskNudge.findMany({ where: { askerId: BigInt(askerId), batch }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
    return rows.map(toNudge);
  }

  async cancel(askerId: number, which: { batch: string } | { id: string }): Promise<Nudge[]> {
    const rows = await this.prisma.taskNudge.updateManyAndReturn({ where: { ...which, askerId: BigInt(askerId), state: 'waiting' }, data: { state: 'canceled' } });
    return rows.map(toNudge);
  }

  async closeInterrupted(): Promise<number> {
    return (await this.prisma.taskNudge.updateMany({ where: { state: 'claimed' }, data: { state: 'sent' } })).count;
  }

  async purge(before: IsoDate): Promise<number> {
    return (await this.prisma.taskNudge.deleteMany({ where: { day: { lt: dateOf(before) }, state: { not: 'waiting' } } })).count;
  }
}
