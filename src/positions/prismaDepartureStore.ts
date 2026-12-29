import type { Prisma, PrismaClient, Departure as DepartureRow } from '@prisma/client';
import type { PictureType } from '../pictures/types';
import { PrismaPictureStore } from '../pictures/prismaPictureStore';
import { closeForLeaving } from '../questions/prismaQuestionStore';
import type { Departure, DepartureChange, DepartureReads, DepartureState, DepartureStop, DepartureStore, DepartureWrites, StepRow } from './departures';
import type { PositionCountry } from './types';

type Db = PrismaClient | Prisma.TransactionClient;

/** The kept picture is read where it is put back, and nowhere else. */
const NO_PICTURE = { avatar: true, photo: true, thumb: true, pictureType: true } as const;
const EMPTIED = { avatar: null, photo: null, thumb: null, pictureType: null };

type Row = Omit<DepartureRow, keyof typeof NO_PICTURE>;

const toDeparture = ({ telegramId, country, startedBy, actor, state, stopped, steps, backSteps, backBy, ...row }: Row): Departure => ({
  ...row,
  userId: Number(telegramId),
  // The migration's checks hold these lists.
  country: country as PositionCountry,
  startedBy: Number(startedBy),
  actor: Number(actor),
  state: state as DepartureState,
  stopped: stopped as DepartureStop | null,
  steps: steps as unknown as Departure['steps'],
  backSteps: backSteps as unknown as Departure['backSteps'],
  backBy: backBy === null ? null : Number(backBy),
});

const json = (steps: object): Prisma.InputJsonValue => steps;

const readsOf = (db: Db): DepartureReads => ({
  async find(id) {
    const row = await db.departure.findUnique({ where: { id }, omit: NO_PICTURE });
    return row === null ? null : toDeparture(row);
  },
  async latest(userId, country) {
    const row = await db.departure.findFirst({ where: { telegramId: BigInt(userId), country }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], omit: NO_PICTURE });
    return row === null ? null : toDeparture(row);
  },
});

async function change(db: Db, id: string, { actor, backBy, steps, backSteps, ...plain }: DepartureChange, at: Date): Promise<void> {
  await db.departure.update({
    where: { id },
    data: {
      ...plain,
      changedAt: at,
      ...(actor === undefined ? {} : { actor: BigInt(actor) }),
      ...(backBy === undefined ? {} : { backBy: backBy === null ? null : BigInt(backBy) }),
      ...(steps === undefined ? {} : { steps: json(steps) }),
      ...(backSteps === undefined ? {} : { backSteps: json(backSteps) }),
    },
    select: { id: true },
  });
}

async function keepPicture(db: Db, id: string): Promise<void> {
  await db.$executeRaw`
    UPDATE "departures" d SET "avatar" = p."avatar", "photo" = p."photo", "thumb" = p."thumb", "picture_type" = p."type"
    FROM "person_pictures" p
    WHERE d."id" = ${id}::uuid AND p."telegram_id" = d."telegram_id" AND d."avatar" IS NULL AND d."photo" IS NULL`;
}

async function carryPicture(db: Db, from: string, to: string): Promise<void> {
  await db.$executeRaw`
    UPDATE "departures" d SET "avatar" = f."avatar", "photo" = f."photo", "thumb" = f."thumb", "picture_type" = f."picture_type"
    FROM "departures" f
    WHERE d."id" = ${to}::uuid AND f."id" = ${from}::uuid AND d."avatar" IS NULL AND d."photo" IS NULL`;
  await db.departure.update({ where: { id: from }, data: EMPTIED, select: { id: true } });
}

export const departureWritesOf = (tx: Prisma.TransactionClient): DepartureWrites => ({
  ...readsOf(tx),
  async add({ userId, startedBy, actor, backBy, steps, backSteps, ...departure }) {
    const people = { telegramId: BigInt(userId), startedBy: BigInt(startedBy), actor: BigInt(actor), backBy: backBy === null ? null : BigInt(backBy) };
    await tx.departure.create({ data: { ...departure, ...people, steps: json(steps), backSteps: json(backSteps) }, select: { id: true } });
  },
  change: (id, changed, at) => change(tx, id, changed, at),
  keepPicture: (id) => keepPicture(tx, id),
  carryPicture: (from, to) => carryPicture(tx, from, to),
});

export class PrismaDepartureStore implements DepartureStore {
  private readonly reads: DepartureReads;

  constructor(private readonly prisma: PrismaClient) {
    this.reads = readsOf(prisma);
  }

  find(id: string): Promise<Departure | null> {
    return this.reads.find(id);
  }

  latest(userId: number, country: PositionCountry): Promise<Departure | null> {
    return this.reads.latest(userId, country);
  }

  change(id: string, changed: DepartureChange, at: Date): Promise<void> {
    return change(this.prisma, id, changed, at);
  }

  async underWay(): Promise<Departure[]> {
    const rows = await this.prisma.departure.findMany({ where: { state: { in: ['leaving', 'returning'] }, stopped: null }, orderBy: { createdAt: 'asc' }, omit: NO_PICTURE });
    return rows.map(toDeparture);
  }

  async stopped(): Promise<Departure[]> {
    const rows = await this.prisma.departure.findMany({ where: { state: { in: ['leaving', 'returning'] }, stopped: { not: null } }, orderBy: { createdAt: 'asc' }, omit: NO_PICTURE });
    return rows.map(toDeparture);
  }

  async since(country: PositionCountry, from: Date): Promise<Departure[]> {
    const rows = await this.prisma.departure.findMany({ where: { country, createdAt: { gte: from } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], omit: NO_PICTURE });
    return rows.map(toDeparture);
  }

  closeQuestions(id: string, at: Date): Promise<StepRow> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "departures" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const { telegramId, steps } = await tx.departure.findUniqueOrThrow({ where: { id }, select: { telegramId: true, steps: true } });
      const stored = steps as unknown as Departure['steps'];
      // Closed before: what is owed is the list of that time.
      if (stored.questions !== undefined) return stored.questions;
      const step: StepRow = { state: 'open', tells: (await closeForLeaving(tx, Number(telegramId), at)).map((tell) => ({ ...tell, told: false })) };
      await change(tx, id, { steps: { ...stored, questions: step } }, at);
      return step;
    });
  }

  async takePicture(id: string, at: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { telegramId } = await tx.departure.update({ where: { id }, data: { changedAt: at }, select: { telegramId: true } });
      await keepPicture(tx, id);
      await tx.personPicture.deleteMany({ where: { telegramId } });
    });
  }

  async returnPicture(id: string, at: Date): Promise<void> {
    const row = await this.prisma.departure.findUniqueOrThrow({ where: { id }, select: { ...NO_PICTURE, telegramId: true } });
    const { telegramId, avatar, photo, thumb, pictureType } = row;
    if ((await this.prisma.personPicture.count({ where: { telegramId } })) === 0) {
      const pictures = new PrismaPictureStore(this.prisma);
      if (avatar !== null) await pictures.put(Number(telegramId), { avatar }, at);
      else if (photo !== null && thumb !== null) await pictures.put(Number(telegramId), { photo: Buffer.from(photo), thumb: Buffer.from(thumb), type: pictureType as PictureType }, at);
    }
    await this.prisma.departure.update({ where: { id }, data: EMPTIED, select: { id: true } });
  }

  async dropPictures(before: Date): Promise<number> {
    const kept = [{ avatar: { not: null } }, { photo: { not: null } }];
    // One that stopped waits a day for "Try again".
    const needed = { state: 'returning', OR: [{ stopped: null }, { changedAt: { gt: before } }] };
    return (await this.prisma.departure.updateMany({ where: { createdAt: { lte: before }, OR: kept, NOT: needed }, data: EMPTIED })).count;
  }
}
