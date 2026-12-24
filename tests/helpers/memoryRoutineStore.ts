import { randomUUID } from 'node:crypto';
import {
  ROUTINE_CLAIM_LEASE_MS,
  ROUTINES_KEPT_MAX,
  ROUTINES_MAX,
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
} from '../../src/skills/types';
import type { MemorySkillStore } from './memorySkillStore';

const FRESH = { paused: false, failures: 0, attempts: 0, claimedAt: null };

/** The routines in memory, for whole turns; the claim and the limits under parallel calls are tested in tests/db. */
export class MemoryRoutineStore implements RoutineStore {
  private readonly briefs = new Map<number, { on: boolean; plan: BriefPlan | null }>();

  constructor(private readonly skills: MemorySkillStore) {}

  private get rows(): Map<string, Routine> {
    return this.skills.routines;
  }

  /** The row as it stands, with the name its skill has now. */
  private async shown(row: Routine): Promise<Routine> {
    if (row.skill === null) return { ...row };
    const { id } = row.skill;
    const { name } = (await this.skills.list(row.userId)).find((skill) => skill.id === id)!;
    return { ...row, skill: { id, name } };
  }

  async list(userId: number): Promise<Routine[]> {
    const own = await Promise.all([...this.rows.values()].filter((row) => row.userId === userId).map((row) => this.shown(row)));
    const named = (routine: Routine): string => routine.skill?.name ?? routine.title!;
    return own.sort((a, b) => (named(a) < named(b) ? -1 : 1));
  }

  private own(userId: number, id: string): Routine | undefined {
    const row = this.rows.get(id);
    return row?.userId === userId ? row : undefined;
  }

  private kept(userId: number): Routine[] {
    return [...this.rows.values()].filter((row) => row.userId === userId);
  }

  private full(userId: number, except?: string): boolean {
    return this.kept(userId).filter(({ enabled, id }) => enabled && id !== except).length >= ROUTINES_MAX;
  }

  private insert(userId: number, routine: NewRoutine, skill: OwnSkill | null): Routine {
    const { days, minuteOfDay, dueAt, on, quiet } = routine;
    const asks = 'skillId' in routine ? { title: null, text: null, skill: { id: skill!.id, name: skill!.name } } : { title: routine.title, text: routine.text, skill: null };
    const row: Routine = { ...asks, id: skill?.id ?? ('text' in routine ? routine.id : undefined) ?? randomUUID(), userId, days, minuteOfDay, dueAt, enabled: on, quiet, ...FRESH };
    this.rows.set(row.id, row);
    return { ...row };
  }

  async setSkill(userId: number, { name, days, minuteOfDay, dueAt, text }: ScheduleWords): Promise<ScheduleSet> {
    const found = await this.skills.byName(userId, name);
    if (found === null && text === undefined) return { state: 'unknown' };
    if (found !== null && text !== undefined) return { state: 'exists' };
    const own = found === null ? undefined : this.rows.get(found.id);
    if (this.full(userId, own?.id)) return { state: 'full' };
    if (own === undefined && this.kept(userId).length >= ROUTINES_KEPT_MAX) return { state: 'kept_full' };
    const skill = found ?? (await this.skills.create(userId, { name, text: text! }));
    if (typeof skill === 'string') return { state: 'skills_full' };
    if (own === undefined) return { state: 'set', routine: this.insert(userId, { skillId: skill.id, days, minuteOfDay, dueAt, on: true, quiet: false }, skill), saved: found === null };
    Object.assign(own, { days, minuteOfDay, dueAt, enabled: true, ...FRESH });
    return { state: 'set', routine: await this.shown(own), saved: false };
  }

  async createWithSkill(userId: number, words: SkillWords, plan: SchedulePlan & { dueAt: Date }): Promise<{ skill: OwnSkill; schedule: SchedulePlan | null } | 'taken' | 'full'> {
    const skill = await this.skills.create(userId, words);
    if (typeof skill === 'string') return skill;
    if (this.kept(userId).length >= ROUTINES_KEPT_MAX) return { skill, schedule: null };
    const { days, minuteOfDay, quiet, enabled: on } = this.insert(userId, { skillId: skill.id, ...plan, on: plan.on && !this.full(userId) }, skill);
    return { skill, schedule: { days, minuteOfDay, on, quiet } };
  }

  async create(userId: number, routine: NewRoutine, whenFull: 'refuse' | 'off'): Promise<Routine | 'full' | 'kept_full' | 'gone'> {
    let skill: OwnSkill | null = null;
    if ('skillId' in routine) {
      skill = (await this.skills.list(userId)).find(({ id }) => id === routine.skillId) ?? null;
      if (skill === null) return 'gone';
      const standing = this.rows.get(skill.id);
      if (standing !== undefined) return this.shown(standing);
    } else if (routine.id !== undefined) {
      const standing = this.rows.get(routine.id);
      if (standing !== undefined) return standing.userId === userId ? this.shown(standing) : 'gone';
    }
    if (this.kept(userId).length >= ROUTINES_KEPT_MAX) return 'kept_full';
    const full = routine.on && this.full(userId);
    if (full && whenFull === 'refuse') return 'full';
    return this.insert(userId, { ...routine, on: routine.on && !full }, skill);
  }

  async change(userId: number, id: string, { days, minuteOfDay, dueAt, quiet, words }: RoutineChange): Promise<Routine | 'gone'> {
    const row = this.own(userId, id);
    if (row === undefined || (words !== undefined && row.skill !== null)) return 'gone';
    Object.assign(row, { days, minuteOfDay, dueAt, quiet: quiet ?? row.quiet, ...words, failures: 0, attempts: 0, claimedAt: null });
    return this.shown(row);
  }

  async delete(userId: number, id: string): Promise<Routine | null> {
    const row = this.own(userId, id);
    if (row === undefined) return null;
    const routine = await this.shown(row);
    this.rows.delete(id);
    return routine;
  }

  switch(userId: number, id: string, dueAt: Date | null): Promise<'ok' | 'gone' | 'full'> {
    const row = this.own(userId, id);
    if (row === undefined) return Promise.resolve('gone');
    if (dueAt !== null && this.full(userId, id)) return Promise.resolve('full');
    Object.assign(row, { enabled: dueAt !== null, ...FRESH, ...(dueAt === null ? {} : { dueAt }) });
    return Promise.resolve('ok');
  }

  claimDue(now: Date, limit: number): Promise<Routine[]> {
    const due = [...this.rows.values()]
      .filter(({ enabled, dueAt, claimedAt }) => enabled && dueAt <= now && (claimedAt === null || now.getTime() - claimedAt.getTime() > ROUTINE_CLAIM_LEASE_MS))
      .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime())
      .slice(0, limit);
    for (const row of due) Object.assign(row, { claimedAt: now, attempts: row.attempts + 1 });
    return Promise.all(due.map((row) => this.shown(row)));
  }

  private held(id: string, claimedAt: Date): Routine | undefined {
    const row = this.rows.get(id);
    return row?.enabled === true && row.claimedAt?.getTime() === claimedAt.getTime() ? row : undefined;
  }

  advance(id: string, claimedAt: Date, dueAt: Date): Promise<boolean> {
    const row = this.held(id, claimedAt);
    if (row) Object.assign(row, { dueAt, attempts: 0 });
    return Promise.resolve(row !== undefined);
  }

  settle(id: string, claimedAt: Date, { dueAt, failures, off }: ScheduleOutcome): Promise<boolean> {
    const row = this.held(id, claimedAt);
    if (row) Object.assign(row, { dueAt, failures, enabled: off === undefined, paused: off === 'failed', attempts: 0, claimedAt: null });
    return Promise.resolve(row !== undefined);
  }

  brief(userId: number): Promise<{ on: boolean; plan: BriefPlan | null }> {
    return Promise.resolve(this.briefs.get(userId) ?? { on: true, plan: null });
  }

  async setBriefOn(userId: number, on: boolean): Promise<void> {
    this.briefs.set(userId, { ...(await this.brief(userId)), on });
  }

  async setBriefPlan(userId: number, { days, minuteOfDay }: { days: readonly number[]; minuteOfDay: number }, now: Date): Promise<void> {
    this.briefs.set(userId, { ...(await this.brief(userId)), plan: { days, minuteOfDay, setAt: now } });
  }
}
