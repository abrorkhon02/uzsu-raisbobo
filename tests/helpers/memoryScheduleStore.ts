import { SCHEDULE_CLAIM_LEASE_MS, SCHEDULES_MAX, type ScheduleOutcome, type ScheduleSet, type ScheduleStore, type ScheduleWords, type SkillSchedule } from '../../src/skills/types';
import type { MemorySkillStore } from './memorySkillStore';

/** The schedules in memory, for whole turns; the claim and the limit under parallel calls are tested in tests/db. */
export class MemoryScheduleStore implements ScheduleStore {
  readonly rows = new Map<string, SkillSchedule>();
  private readonly briefOff = new Set<number>();

  constructor(private readonly skills: MemorySkillStore) {}

  async list(userId: number): Promise<SkillSchedule[]> {
    const names = new Map((await this.skills.list(userId)).map(({ id, name }) => [id, name]));
    return [...this.rows.values()]
      .filter((row) => row.userId === userId && names.has(row.skillId))
      .map((row) => ({ ...row, name: names.get(row.skillId)! }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  private async full(userId: number, skillId: string | undefined): Promise<boolean> {
    return (await this.list(userId)).filter((row) => row.enabled && row.skillId !== skillId).length >= SCHEDULES_MAX;
  }

  async set(userId: number, { name, days, minuteOfDay, dueAt, text }: ScheduleWords): Promise<ScheduleSet> {
    const found = await this.skills.byName(userId, name);
    if (found === null && text === undefined) return { state: 'unknown' };
    if (found !== null && text !== undefined) return { state: 'exists' };
    if (await this.full(userId, found?.id)) return { state: 'full' };
    const skill = found ?? (await this.skills.create(userId, { name, text: text! }));
    if (typeof skill === 'string') return { state: 'skills_full' };
    const schedule: SkillSchedule = { skillId: skill.id, userId, name, days, minuteOfDay, dueAt, enabled: true, paused: false, failures: 0, claimedAt: null, attempts: 0 };
    this.rows.set(skill.id, schedule);
    return { state: 'set', schedule: { ...schedule }, saved: found === null };
  }

  async switch(userId: number, skillId: string, dueAt: Date | null): Promise<'ok' | 'gone' | 'full'> {
    if (!(await this.list(userId)).some((row) => row.skillId === skillId)) return 'gone';
    if (dueAt !== null && (await this.full(userId, skillId))) return 'full';
    Object.assign(this.rows.get(skillId)!, { enabled: dueAt !== null, paused: false, failures: 0, attempts: 0, claimedAt: null, ...(dueAt === null ? {} : { dueAt }) });
    return 'ok';
  }

  async claimDue(now: Date, limit: number): Promise<SkillSchedule[]> {
    const claimed: SkillSchedule[] = [];
    for (const row of [...this.rows.values()].toSorted((a, b) => a.dueAt.getTime() - b.dueAt.getTime())) {
      const mine = (await this.list(row.userId)).find(({ skillId }) => skillId === row.skillId);
      const taken = row.claimedAt !== null && now.getTime() - row.claimedAt.getTime() <= SCHEDULE_CLAIM_LEASE_MS;
      if (mine === undefined || !row.enabled || row.dueAt > now || taken || claimed.length >= limit) continue;
      row.claimedAt = now;
      row.attempts += 1;
      claimed.push({ ...row, name: mine.name });
    }
    return claimed;
  }

  private held(skillId: string, claimedAt: Date): SkillSchedule | undefined {
    const row = this.rows.get(skillId);
    return row?.enabled === true && row.claimedAt?.getTime() === claimedAt.getTime() ? row : undefined;
  }

  release(skillId: string, claimedAt: Date): Promise<void> {
    const row = this.held(skillId, claimedAt);
    if (row) row.claimedAt = null;
    return Promise.resolve();
  }

  advance(skillId: string, claimedAt: Date, dueAt: Date): Promise<boolean> {
    const row = this.held(skillId, claimedAt);
    if (row) Object.assign(row, { dueAt, attempts: 0 });
    return Promise.resolve(row !== undefined);
  }

  settle(skillId: string, claimedAt: Date, { dueAt, failures, off }: ScheduleOutcome): Promise<boolean> {
    const row = this.held(skillId, claimedAt);
    if (row) Object.assign(row, { dueAt, failures, enabled: off === undefined, paused: off === 'failed', attempts: 0, claimedAt: null });
    return Promise.resolve(row !== undefined);
  }

  briefOn(userId: number): Promise<boolean> {
    return Promise.resolve(!this.briefOff.has(userId));
  }

  setBrief(userId: number, on: boolean): Promise<void> {
    if (on) this.briefOff.delete(userId);
    else this.briefOff.add(userId);
    return Promise.resolve();
  }
}
