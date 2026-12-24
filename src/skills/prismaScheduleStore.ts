import { Prisma, type PrismaClient } from '@prisma/client';
import { addSkill, insertSkill, ownSkills, withSkillsLock } from './prismaSkillStore';
import { SCHEDULE_CLAIM_LEASE_MS, SCHEDULES_MAX, SKILLS_MAX, type OwnSkill, type SchedulePlan, type ScheduleOutcome, type ScheduleSet, type ScheduleStore, type ScheduleWords, type SkillSchedule, type SkillWords } from './types';

interface Row {
  skill_id: string;
  user_id: bigint;
  name: string;
  days: number[];
  minute_of_day: number;
  due_at: Date;
  enabled: boolean;
  paused: string | null;
  failures: number;
  claimed_at: Date | null;
  attempts: number;
}

const COLUMNS = Prisma.sql`t."skill_id", t."user_id", s."name", t."days", t."minute_of_day", t."due_at", t."enabled", t."paused", t."failures", t."claimed_at", t."attempts"`;

/** The schedules in Postgres. Whatever switches one on holds the person's lock, so the limit holds under parallel calls. */
export class PrismaScheduleStore implements ScheduleStore {
  constructor(private readonly prisma: PrismaClient) {}

  list(userId: number): Promise<SkillSchedule[]> {
    return schedulesOf(this.prisma, userId);
  }

  set(userId: number, { name, days, minuteOfDay, dueAt, text }: ScheduleWords, now: Date): Promise<ScheduleSet> {
    return withSkillsLock(this.prisma, userId, async (tx) => {
      const skills = await ownSkills(tx, userId);
      const found = skills.find((skill) => skill.name === name);
      if (found === undefined && text === undefined) return { state: 'unknown' };
      if (found !== undefined && text !== undefined) return { state: 'exists' };
      if (found === undefined && skills.length >= SKILLS_MAX) return { state: 'skills_full' };
      if (await isFull(tx, userId, found?.id)) return { state: 'full' };
      const skill = found ?? (await insertSkill(tx, userId, { name, text: text! }, now));
      await writeSchedule(tx, userId, skill.id, { days, minuteOfDay, dueAt, on: true }, now);
      const schedule = (await schedulesOf(tx, userId)).find(({ skillId }) => skillId === skill.id)!;
      return { state: 'set', schedule, saved: found === undefined };
    });
  }

  create(userId: number, words: SkillWords, { days, minuteOfDay, on, dueAt }: SchedulePlan & { dueAt: Date }, now: Date): Promise<{ skill: OwnSkill; schedule: SchedulePlan } | 'taken' | 'full'> {
    return withSkillsLock(this.prisma, userId, async (tx) => {
      const skill = await addSkill(tx, userId, words, now);
      if (typeof skill === 'string') return skill;
      const schedule = { days, minuteOfDay, on: on && !(await isFull(tx, userId, skill.id)) };
      await writeSchedule(tx, userId, skill.id, { ...schedule, dueAt }, now);
      return { skill, schedule };
    });
  }

  switch(userId: number, skillId: string, dueAt: Date | null, now: Date): Promise<'ok' | 'gone' | 'full'> {
    return withSkillsLock(this.prisma, userId, async (tx) => {
      if (!(await schedulesOf(tx, userId)).some((schedule) => schedule.skillId === skillId)) return 'gone';
      if (dueAt !== null && (await isFull(tx, userId, skillId))) return 'full';
      const date = dueAt === null ? Prisma.empty : Prisma.sql`"due_at" = ${dueAt},`;
      await tx.$executeRaw`
        UPDATE "skill_schedules" SET ${date} "enabled" = ${dueAt !== null}, "paused" = NULL, "failures" = 0, "attempts" = 0, "claimed_at" = NULL, "updated_at" = ${now}
        WHERE "skill_id" = ${skillId}::uuid AND "user_id" = ${BigInt(userId)}`;
      return 'ok';
    });
  }

  async claimDue(now: Date, limit: number): Promise<SkillSchedule[]> {
    if (limit <= 0) return [];
    const stale = new Date(now.getTime() - SCHEDULE_CLAIM_LEASE_MS);
    const rows = await this.prisma.$queryRaw<Row[]>`
      UPDATE "skill_schedules" t SET "claimed_at" = ${now}, "attempts" = t."attempts" + 1
      FROM "skills" s
      WHERE s."id" = t."skill_id" AND t."skill_id" IN (
        SELECT "skill_id" FROM "skill_schedules"
        WHERE "enabled" AND "due_at" <= ${now} AND ("claimed_at" IS NULL OR "claimed_at" < ${stale})
        ORDER BY "due_at", "skill_id" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING ${COLUMNS}`;
    return rows.map(toSchedule).sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.skillId.localeCompare(b.skillId));
  }

  async release(skillId: string, claimedAt: Date): Promise<void> {
    await this.prisma.$executeRaw`UPDATE "skill_schedules" SET "claimed_at" = NULL WHERE ${held(skillId, claimedAt)}`;
  }

  async advance(skillId: string, claimedAt: Date, dueAt: Date): Promise<boolean> {
    return (await this.prisma.$executeRaw`UPDATE "skill_schedules" SET "due_at" = ${dueAt}, "attempts" = 0 WHERE ${held(skillId, claimedAt)}`) > 0;
  }

  async settle(skillId: string, claimedAt: Date, { dueAt, failures, off }: ScheduleOutcome): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "skill_schedules" SET "due_at" = ${dueAt}, "failures" = ${failures}, "enabled" = ${off === undefined}, "paused" = ${off === 'failed' ? 'failed' : null},
        "attempts" = 0, "claimed_at" = NULL
      WHERE ${held(skillId, claimedAt)}`;
    return count > 0;
  }

  async briefOn(userId: number): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ brief: boolean }[]>`SELECT "brief" FROM "memory_settings" WHERE "user_id" = ${BigInt(userId)}`;
    return rows[0]?.brief ?? true;
  }

  async setBrief(userId: number, on: boolean): Promise<void> {
    // A row made here leaves the notes on, as no row does.
    await this.prisma.$executeRaw`
      INSERT INTO "memory_settings" ("user_id", "enabled", "brief") VALUES (${BigInt(userId)}, true, ${on})
      ON CONFLICT ("user_id") DO UPDATE SET "brief" = EXCLUDED."brief"`;
  }
}

const held = (skillId: string, claimedAt: Date): Prisma.Sql => Prisma.sql`"skill_id" = ${skillId}::uuid AND "enabled" AND "claimed_at" = ${claimedAt}`;

const schedulesOf = async (db: Prisma.TransactionClient, userId: number): Promise<SkillSchedule[]> =>
  (await db.$queryRaw<Row[]>`SELECT ${COLUMNS} FROM "skill_schedules" t JOIN "skills" s ON s."id" = t."skill_id" WHERE t."user_id" = ${BigInt(userId)} ORDER BY s."name"`).map(toSchedule);

const writeSchedule = (tx: Prisma.TransactionClient, userId: number, skillId: string, { days, minuteOfDay, dueAt, on }: SchedulePlan & { dueAt: Date }, now: Date): Promise<number> => tx.$executeRaw`
  INSERT INTO "skill_schedules" ("skill_id", "user_id", "days", "minute_of_day", "due_at", "enabled", "created_at", "updated_at")
  VALUES (${skillId}::uuid, ${BigInt(userId)}, ${[...days]}::smallint[], ${minuteOfDay}, ${dueAt}, ${on}, ${now}, ${now})
  ON CONFLICT ("skill_id") DO UPDATE SET "days" = EXCLUDED."days", "minute_of_day" = EXCLUDED."minute_of_day", "due_at" = EXCLUDED."due_at",
    "enabled" = EXCLUDED."enabled", "paused" = NULL, "failures" = 0, "attempts" = 0, "claimed_at" = NULL, "updated_at" = EXCLUDED."updated_at"`;

const isFull = async (tx: Prisma.TransactionClient, userId: number, skillId: string | undefined): Promise<boolean> =>
  (await schedulesOf(tx, userId)).filter((schedule) => schedule.enabled && schedule.skillId !== skillId).length >= SCHEDULES_MAX;

function toSchedule(row: Row): SkillSchedule {
  return {
    skillId: row.skill_id,
    userId: Number(row.user_id),
    name: row.name,
    days: row.days,
    minuteOfDay: row.minute_of_day,
    dueAt: row.due_at,
    enabled: row.enabled,
    paused: row.paused !== null,
    failures: row.failures,
    claimedAt: row.claimed_at,
    attempts: row.attempts,
  };
}
