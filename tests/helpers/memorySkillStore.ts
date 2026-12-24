import { randomUUID } from 'node:crypto';
import { SKILLS_MAX, type OwnSkill, type Routine, type SchedulePlan, type SkillStore, type SkillWords } from '../../src/skills/types';

/** The skills in memory, for whole turns; the limit under parallel saves is tested in tests/db. */
export class MemorySkillStore implements SkillStore {
  private readonly rows = new Map<number, OwnSkill[]>();
  /** By id, which is the id of its skill for the routine of a skill: it goes with the skill. */
  readonly routines = new Map<string, Routine>();

  private of(userId: number): OwnSkill[] {
    return this.rows.get(userId) ?? [];
  }

  list(userId: number): Promise<OwnSkill[]> {
    return Promise.resolve(this.of(userId).toSorted((a, b) => (a.name < b.name ? -1 : 1)));
  }

  byName(userId: number, name: string): Promise<OwnSkill | null> {
    return Promise.resolve(this.of(userId).find((skill) => skill.name === name) ?? null);
  }

  create(userId: number, words: SkillWords): Promise<OwnSkill | 'taken' | 'full'> {
    const own = this.of(userId);
    if (own.some(({ name }) => name === words.name)) return Promise.resolve('taken');
    if (own.length >= SKILLS_MAX) return Promise.resolve('full');
    const skill = { id: randomUUID(), ...words };
    this.rows.set(userId, [...own, skill]);
    return Promise.resolve(skill);
  }

  update(userId: number, id: string, words: SkillWords): Promise<OwnSkill | 'taken' | 'gone'> {
    const own = this.of(userId);
    if (!own.some((skill) => skill.id === id)) return Promise.resolve('gone');
    if (own.some((skill) => skill.id !== id && skill.name === words.name)) return Promise.resolve('taken');
    const skill = { id, ...words };
    this.rows.set(userId, own.map((each) => (each.id === id ? skill : each)));
    return Promise.resolve(skill);
  }

  delete(userId: number, id: string): Promise<{ schedule: SchedulePlan | null } | null> {
    const own = this.of(userId);
    if (!own.some((skill) => skill.id === id)) return Promise.resolve(null);
    const schedule = this.routines.get(id);
    this.rows.set(userId, own.filter((skill) => skill.id !== id));
    this.routines.delete(id);
    return Promise.resolve({ schedule: schedule === undefined ? null : { days: schedule.days, minuteOfDay: schedule.minuteOfDay, on: schedule.enabled, quiet: schedule.quiet } });
  }
}
