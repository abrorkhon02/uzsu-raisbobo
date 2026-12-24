import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { addSkill, insertSkill, ownSkills, withSkillsLock } from './prismaSkillStore';
import {
  ROUTINE_CLAIM_LEASE_MS,
  ROUTINES_KEPT_MAX,
  ROUTINES_MAX,
  SKILLS_MAX,
  type BriefPlan,
  type NewRoutine,
  type OwnSkill,
  type Routine,
  type RoutineChange,
  type RoutineStore,
  type ScheduleOutcome,
  type SchedulePlan,
  type ScheduleSet,
  type ScheduleWords,
  type SkillWords,
} from './types';

interface Row {
  id: string;
  user_id: bigint;
  title: string | null;
  text: string | null;
  skill_id: string | null;
  skill_name: string | null;
  days: number[];
  minute_of_day: number;
  due_at: Date;
  enabled: boolean;
  quiet: boolean;
  paused: string | null;
  failures: number;
  claimed_at: Date | null;
  attempts: number;
}

type Dated = SchedulePlan & { dueAt: Date };

/** The routines in Postgres. Whatever adds, changes or switches one holds the person's lock, so the limits hold under parallel calls. */
export class PrismaRoutineStore implements RoutineStore {
  constructor(private readonly prisma: PrismaClient) {}

  list(userId: number): Promise<Routine[]> {
    return routinesOf(this.prisma, userId);
  }

  setSkill(userId: number, { name, days, minuteOfDay, dueAt, text }: ScheduleWords, now: Date): Promise<ScheduleSet> {
    return withSkillsLock(this.prisma, userId, async (tx) => {
      const skills = await ownSkills(tx, userId);
      const found = skills.find((skill) => skill.name === name);
      if (found === undefined && text === undefined) return { state: 'unknown' };
      if (found !== undefined && text !== undefined) return { state: 'exists' };
      if (found === undefined && skills.length >= SKILLS_MAX) return { state: 'skills_full' };
      const kept = await routinesOf(tx, userId);
      const own = found === undefined ? undefined : ofSkill(kept, found.id);
      if (isFull(kept, own?.id)) return { state: 'full' };
      if (own === undefined && kept.length >= ROUTINES_KEPT_MAX) return { state: 'kept_full' };
      const skill = found ?? (await insertSkill(tx, userId, { name, text: text! }, now));
      if (own === undefined) await insertRoutine(tx, userId, { skillId: skill.id, days, minuteOfDay, dueAt, on: true, quiet: false }, now);
      else {
        await tx.$executeRaw`
          UPDATE "routines" SET "days" = ${[...days]}::smallint[], "minute_of_day" = ${minuteOfDay}, "due_at" = ${dueAt}, "enabled" = true, ${FRESH}, "updated_at" = ${now}
          WHERE ${ownRow(userId, own.id)}`;
      }
      return { state: 'set', routine: ofSkill(await routinesOf(tx, userId), skill.id)!, saved: found === undefined };
    });
  }

  createWithSkill(userId: number, words: SkillWords, { days, minuteOfDay, on, quiet, dueAt }: Dated, now: Date): Promise<{ skill: OwnSkill; schedule: SchedulePlan | null } | 'taken' | 'full'> {
    return withSkillsLock(this.prisma, userId, async (tx) => {
      const skill = await addSkill(tx, userId, words, now);
      if (typeof skill === 'string') return skill;
      const kept = await routinesOf(tx, userId);
      if (kept.length >= ROUTINES_KEPT_MAX) return { skill, schedule: null };
      const schedule = { days, minuteOfDay, on: on && !isFull(kept), quiet };
      await insertRoutine(tx, userId, { skillId: skill.id, ...schedule, dueAt }, now);
      return { skill, schedule };
    });
  }

  create(userId: number, routine: NewRoutine, whenFull: 'refuse' | 'off', now: Date): Promise<Routine | 'full' | 'kept_full' | 'gone'> {
    return withSkillsLock(this.prisma, userId, async (tx) => {
      const kept = await routinesOf(tx, userId);
      if ('skillId' in routine) {
        if (!(await ownSkills(tx, userId)).some(({ id }) => id === routine.skillId)) return 'gone';
        const standing = ofSkill(kept, routine.skillId);
        if (standing !== undefined) return standing;
      } else if (routine.id !== undefined) {
        const standing = byId(kept, routine.id);
        if (standing !== undefined) return standing;
      }
      if (kept.length >= ROUTINES_KEPT_MAX) return 'kept_full';
      const full = routine.on && isFull(kept);
      if (full && whenFull === 'refuse') return 'full';
      const id = await insertRoutine(tx, userId, { ...routine, on: routine.on && !full }, now);
      return byId(await routinesOf(tx, userId), id) ?? 'gone';
    });
  }

  change(userId: number, id: string, { days, minuteOfDay, dueAt, quiet, words }: RoutineChange, now: Date): Promise<Routine | 'gone'> {
    return withSkillsLock(this.prisma, userId, async (tx) => {
      const routine = byId(await routinesOf(tx, userId), id);
      if (routine === undefined || (words !== undefined && routine.skill !== null)) return 'gone';
      const asks = words === undefined ? Prisma.empty : Prisma.sql`"title" = ${words.title}, "text" = ${words.text},`;
      await tx.$executeRaw`
        UPDATE "routines" SET ${asks} "days" = ${[...days]}::smallint[], "minute_of_day" = ${minuteOfDay}, "due_at" = ${dueAt}, "quiet" = ${quiet ?? routine.quiet},
          "failures" = 0, "attempts" = 0, "claimed_at" = NULL, "updated_at" = ${now}
        WHERE ${ownRow(userId, id)}`;
      return byId(await routinesOf(tx, userId), id)!;
    });
  }

  delete(userId: number, id: string): Promise<Routine | null> {
    return withSkillsLock(this.prisma, userId, async (tx) => {
      const routine = byId(await routinesOf(tx, userId), id);
      if (routine === undefined) return null;
      await tx.$executeRaw`DELETE FROM "routines" WHERE ${ownRow(userId, id)}`;
      return routine;
    });
  }

  switch(userId: number, id: string, dueAt: Date | null, now: Date): Promise<'ok' | 'gone' | 'full'> {
    return withSkillsLock(this.prisma, userId, async (tx) => {
      const kept = await routinesOf(tx, userId);
      if (byId(kept, id) === undefined) return 'gone';
      if (dueAt !== null && isFull(kept, id)) return 'full';
      const date = dueAt === null ? Prisma.empty : Prisma.sql`"due_at" = ${dueAt},`;
      await tx.$executeRaw`UPDATE "routines" SET ${date} "enabled" = ${dueAt !== null}, ${FRESH}, "updated_at" = ${now} WHERE ${ownRow(userId, id)}`;
      return 'ok';
    });
  }

  async claimDue(now: Date, limit: number): Promise<Routine[]> {
    if (limit <= 0) return [];
    const stale = new Date(now.getTime() - ROUTINE_CLAIM_LEASE_MS);
    const rows = await this.prisma.$queryRaw<Row[]>`
      WITH claimed AS (
        UPDATE "routines" SET "claimed_at" = ${now}, "attempts" = "attempts" + 1
        WHERE "id" IN (
          SELECT "id" FROM "routines"
          WHERE "enabled" AND "due_at" <= ${now} AND ("claimed_at" IS NULL OR "claimed_at" < ${stale})
          ORDER BY "due_at", "id" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        RETURNING *)
      SELECT ${COLUMNS} FROM claimed r LEFT JOIN "skills" s ON s."id" = r."skill_id" ORDER BY r."due_at", r."id"`;
    return rows.map(toRoutine);
  }

  async advance(id: string, claimedAt: Date, dueAt: Date): Promise<boolean> {
    return (await this.prisma.$executeRaw`UPDATE "routines" SET "due_at" = ${dueAt}, "attempts" = 0 WHERE ${held(id, claimedAt)}`) > 0;
  }

  async settle(id: string, claimedAt: Date, { dueAt, failures, off }: ScheduleOutcome): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "routines" SET "due_at" = ${dueAt}, "failures" = ${failures}, "enabled" = ${off === undefined}, "paused" = ${off === 'failed' ? 'failed' : null},
        "attempts" = 0, "claimed_at" = NULL
      WHERE ${held(id, claimedAt)}`;
    return count > 0;
  }

  async brief(userId: number): Promise<{ on: boolean; plan: BriefPlan | null }> {
    const [row] = await this.prisma.$queryRaw<{ brief: boolean; days: number[] | null; minute: number | null; set_at: Date | null }[]>`
      SELECT "brief", "brief_days" AS "days", "brief_minute" AS "minute", "brief_set_at" AS "set_at" FROM "memory_settings" WHERE "user_id" = ${BigInt(userId)}`;
    if (row === undefined) return { on: true, plan: null };
    const { brief: on, days, minute, set_at: setAt } = row;
    return { on, plan: days === null || minute === null || setAt === null ? null : { days, minuteOfDay: minute, setAt } };
  }

  // A row made by the two below leaves the notes and the brief on, as no row does.
  async setBriefOn(userId: number, on: boolean): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO "memory_settings" ("user_id", "enabled", "brief") VALUES (${BigInt(userId)}, true, ${on})
      ON CONFLICT ("user_id") DO UPDATE SET "brief" = EXCLUDED."brief"`;
  }

  async setBriefPlan(userId: number, { days, minuteOfDay }: { days: readonly number[]; minuteOfDay: number }, now: Date): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO "memory_settings" ("user_id", "enabled", "brief_days", "brief_minute", "brief_set_at") VALUES (${BigInt(userId)}, true, ${[...days]}::smallint[], ${minuteOfDay}, ${now})
      ON CONFLICT ("user_id") DO UPDATE SET "brief_days" = EXCLUDED."brief_days", "brief_minute" = EXCLUDED."brief_minute", "brief_set_at" = EXCLUDED."brief_set_at"`;
  }
}

const COLUMNS = Prisma.sql`r."id", r."user_id", r."title", r."text", r."skill_id", s."name" AS "skill_name", r."days", r."minute_of_day", r."due_at", r."enabled", r."quiet", r."paused", r."failures", r."claimed_at", r."attempts"`;

/** What the person's own hand clears: the failures counted so far, the pause and a run under way. */
const FRESH = Prisma.sql`"paused" = NULL, "failures" = 0, "attempts" = 0, "claimed_at" = NULL`;

const ownRow = (userId: number, id: string): Prisma.Sql => Prisma.sql`"id" = ${id}::uuid AND "user_id" = ${BigInt(userId)}`;

const held = (id: string, claimedAt: Date): Prisma.Sql => Prisma.sql`"id" = ${id}::uuid AND "enabled" AND "claimed_at" = ${claimedAt}`;

const routinesOf = async (db: Prisma.TransactionClient, userId: number): Promise<Routine[]> =>
  (await db.$queryRaw<Row[]>`SELECT ${COLUMNS} FROM "routines" r LEFT JOIN "skills" s ON s."id" = r."skill_id" WHERE r."user_id" = ${BigInt(userId)} ORDER BY COALESCE(s."name", r."title"), r."id"`).map(toRoutine);

const byId = (routines: readonly Routine[], id: string): Routine | undefined => routines.find((routine) => routine.id === id);

const ofSkill = (routines: readonly Routine[], skillId: string): Routine | undefined => routines.find(({ skill }) => skill?.id === skillId);

const isFull = (routines: readonly Routine[], except?: string): boolean => routines.filter(({ enabled, id }) => enabled && id !== except).length >= ROUTINES_MAX;

/** The routine of a skill has the id of its skill, as those of the migration do; so it keeps its id over a deletion and its undo. */
async function insertRoutine(tx: Prisma.TransactionClient, userId: number, routine: NewRoutine, now: Date): Promise<string> {
  const { days, minuteOfDay, dueAt, on, quiet } = routine;
  const { id, title, text, skillId } = 'skillId' in routine ? { id: routine.skillId, title: null, text: null, skillId: routine.skillId } : { id: routine.id ?? randomUUID(), title: routine.title, text: routine.text, skillId: null };
  await tx.$executeRaw`
    INSERT INTO "routines" ("id", "user_id", "title", "text", "skill_id", "days", "minute_of_day", "due_at", "enabled", "quiet", "created_at", "updated_at")
    VALUES (${id}::uuid, ${BigInt(userId)}, ${title}, ${text}, ${skillId}::uuid, ${[...days]}::smallint[], ${minuteOfDay}, ${dueAt}, ${on}, ${quiet}, ${now}, ${now})
    ON CONFLICT ("id") DO NOTHING`;
  return id;
}

function toRoutine(row: Row): Routine {
  return {
    ...(row.skill_id === null ? { title: row.title!, text: row.text!, skill: null } : { title: null, text: null, skill: { id: row.skill_id, name: row.skill_name! } }),
    id: row.id,
    userId: Number(row.user_id),
    days: row.days,
    minuteOfDay: row.minute_of_day,
    dueAt: row.due_at,
    enabled: row.enabled,
    quiet: row.quiet,
    paused: row.paused !== null,
    failures: row.failures,
    claimedAt: row.claimed_at,
    attempts: row.attempts,
  };
}
