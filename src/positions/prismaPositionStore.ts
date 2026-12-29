import type { Position as PositionRow, Prisma, PrismaClient } from '@prisma/client';
import type { IsoDate } from '../clock';
import { departureWritesOf } from './prismaDepartureStore';
import { inviteWritesOf } from './prismaInviteStore';
import type { Position, PositionChange, PositionCountry, PositionReads, PositionStore, PositionTeam, PositionWrites } from './types';

type Db = PrismaClient | Prisma.TransactionClient;

const id = (value: bigint | null): number | null => (value === null ? null : Number(value));
const stored = (value: number | null): bigint | null => (value === null ? null : BigInt(value));
const dayOf = (day: IsoDate | null): Date | null => (day === null ? null : new Date(`${day}T00:00:00.000Z`));

function toPosition({ telegramId, country, team, claimedBy, decidedBy, since, endedBy, ...row }: PositionRow): Position {
  return {
    ...row,
    userId: Number(telegramId),
    // The migration's checks hold both lists.
    country: country as PositionCountry,
    team: team as PositionTeam | null,
    claimedBy: id(claimedBy),
    decidedBy: id(decidedBy),
    since: since === null ? null : since.toISOString().slice(0, 10),
    endedBy: id(endedBy),
  };
}

const readsOf = (db: Db): PositionReads => ({
  async find(positionId) {
    const row = await db.position.findUnique({ where: { id: positionId } });
    return row === null ? null : toPosition(row);
  },
  async of(userId) {
    return (await db.position.findMany({ where: { telegramId: BigInt(userId) } })).map(toPosition);
  },
  async all() {
    return (await db.position.findMany()).map(toPosition);
  },
});

const writesOf = (tx: Prisma.TransactionClient): PositionWrites => ({
  ...readsOf(tx),
  invites: inviteWritesOf(tx),
  departures: departureWritesOf(tx),
  async add({ userId, claimedBy, decidedBy, since, endedBy, ...position }) {
    const people = { telegramId: BigInt(userId), claimedBy: stored(claimedBy), decidedBy: stored(decidedBy), endedBy: stored(endedBy) };
    await tx.position.create({ data: { ...position, ...people, since: dayOf(since) } });
  },
  async change(positionId, { decidedBy, since, endedBy, ...change }: PositionChange) {
    await tx.position.update({
      where: { id: positionId },
      data: {
        ...change,
        ...(decidedBy === undefined ? {} : { decidedBy: stored(decidedBy) }),
        ...(since === undefined ? {} : { since: dayOf(since) }),
        ...(endedBy === undefined ? {} : { endedBy: stored(endedBy) }),
      },
    });
  },
});

export class PrismaPositionStore implements PositionStore {
  private readonly reads: PositionReads;

  constructor(private readonly prisma: PrismaClient) {
    this.reads = readsOf(prisma);
  }

  find(positionId: string): Promise<Position | null> {
    return this.reads.find(positionId);
  }

  of(userId: number): Promise<Position[]> {
    return this.reads.of(userId);
  }

  all(): Promise<Position[]> {
    return this.reads.all();
  }

  locked<T>(userIds: readonly number[] | 'all', work: (positions: PositionWrites) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      if (userIds === 'all') {
        await tx.$executeRaw`LOCK TABLE "positions" IN SHARE ROW EXCLUSIVE MODE`;
        return work(writesOf(tx));
      }
      // In one order, so that two decisions about the same people never wait on each other.
      for (const userId of [...new Set(userIds)].sort((a, b) => a - b)) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('position_person', ${BigInt(userId)}))`;
      }
      // Taken before the first read, so that nothing is read here that a writer of everybody's positions is about to change.
      await tx.$executeRaw`LOCK TABLE "positions" IN ROW EXCLUSIVE MODE`;
      return work(writesOf(tx));
    });
  }
}
