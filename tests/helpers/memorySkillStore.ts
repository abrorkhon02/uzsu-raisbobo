import { randomUUID } from 'node:crypto';
import { SKILLS_MAX, type OwnSkill, type SkillStore, type SkillWords } from '../../src/skills/types';

/** The skills in memory, for whole turns; the limit under parallel saves is tested in tests/db. */
export class MemorySkillStore implements SkillStore {
  private readonly rows = new Map<number, OwnSkill[]>();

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

  delete(userId: number, id: string): Promise<boolean> {
    const own = this.of(userId);
    this.rows.set(userId, own.filter((skill) => skill.id !== id));
    return Promise.resolve(own.some((skill) => skill.id === id));
  }
}
