import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { SKILLS_MAX, type OwnSkill, type SchedulePlan, type SkillStore, type SkillWords } from './types';

/** The skills in Postgres. A save holds the person's lock, so the limit and the names hold under parallel saves. */
export class PrismaSkillStore implements SkillStore {
  constructor(private readonly prisma: PrismaClient) {}

  list(userId: number): Promise<OwnSkill[]> {
    return ownSkills(this.prisma, userId);
  }

  async byName(userId: number, name: string): Promise<OwnSkill | null> {
    const rows = await this.prisma.$queryRaw<OwnSkill[]>`SELECT "id", "name", "text" FROM "skills" WHERE "user_id" = ${BigInt(userId)} AND "name" = ${name}`;
    return rows[0] ?? null;
  }

  create(userId: number, { name, text }: SkillWords, now: Date): Promise<OwnSkill | 'taken' | 'full'> {
    return this.locked(userId, (tx) => addSkill(tx, userId, { name, text }, now));
  }

  update(userId: number, id: string, { name, text }: SkillWords, now: Date): Promise<OwnSkill | 'taken' | 'gone'> {
    return this.locked(userId, async (tx) => {
      const own = await ownSkills(tx, userId);
      if (!own.some((skill) => skill.id === id)) return 'gone';
      if (own.some((skill) => skill.id !== id && skill.name === name)) return 'taken';
      await tx.$executeRaw`UPDATE "skills" SET "name" = ${name}, "text" = ${text}, "updated_at" = ${now} WHERE "id" = ${id}::uuid AND "user_id" = ${BigInt(userId)}`;
      return { id, name, text };
    });
  }

  delete(userId: number, id: string): Promise<{ schedule: SchedulePlan | null } | null> {
    return this.locked(userId, async (tx) => {
      const [schedule = null] = await tx.$queryRaw<SchedulePlan[]>`
        SELECT "days", "minute_of_day" AS "minuteOfDay", "enabled" AS "on", "quiet" FROM "routines" WHERE "skill_id" = ${id}::uuid AND "user_id" = ${BigInt(userId)}`;
      const count = await tx.$executeRaw`DELETE FROM "skills" WHERE "id" = ${id}::uuid AND "user_id" = ${BigInt(userId)}`;
      return count > 0 ? { schedule } : null;
    });
  }

  private locked<T>(userId: number, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return withSkillsLock(this.prisma, userId, work);
  }
}

/** One transaction under the person's lock, which every write of their skills and routines holds. */
export function withSkillsLock<T>(prisma: PrismaClient, userId: number, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('skills', ${BigInt(userId)}))`;
    return work(tx);
  });
}

/** Saves a new skill where its name and the limit allow it; the caller holds the person's lock. */
export async function addSkill(tx: Prisma.TransactionClient, userId: number, words: SkillWords, now: Date): Promise<OwnSkill | 'taken' | 'full'> {
  const own = await ownSkills(tx, userId);
  if (own.some((skill) => skill.name === words.name)) return 'taken';
  if (own.length >= SKILLS_MAX) return 'full';
  return insertSkill(tx, userId, words, now);
}

export async function insertSkill(tx: Prisma.TransactionClient, userId: number, { name, text }: SkillWords, now: Date): Promise<OwnSkill> {
  const id = randomUUID();
  await tx.$executeRaw`
    INSERT INTO "skills" ("id", "user_id", "name", "text", "created_at", "updated_at")
    VALUES (${id}::uuid, ${BigInt(userId)}, ${name}, ${text}, ${now}, ${now})`;
  return { id, name, text };
}

export const ownSkills = (db: Prisma.TransactionClient, userId: number): Promise<OwnSkill[]> =>
  db.$queryRaw<OwnSkill[]>`SELECT "id", "name", "text" FROM "skills" WHERE "user_id" = ${BigInt(userId)} ORDER BY "name"`;
