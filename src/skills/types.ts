/** The skills one person may keep. */
export const SKILLS_MAX = 20;
export const SKILL_TEXT_MAX = 1000;

/** A skill a person wrote: sending /name asks Rais `text`. */
export interface OwnSkill {
  id: string;
  name: string;
  text: string;
}

export interface SkillWords {
  name: string;
  text: string;
}

/** The skills people wrote. Every call reaches those of the one person it names, and an id of somebody else's is `gone`. */
export interface SkillStore {
  /** By name. */
  list(userId: number): Promise<OwnSkill[]>;
  byName(userId: number, name: string): Promise<OwnSkill | null>;
  /** `taken`: another skill of the person has the name. `full`: the person keeps `SKILLS_MAX` already. */
  create(userId: number, words: SkillWords, now: Date): Promise<OwnSkill | 'taken' | 'full'>;
  update(userId: number, id: string, words: SkillWords, now: Date): Promise<OwnSkill | 'taken' | 'gone'>;
  /** False when the person has no such skill. */
  delete(userId: number, id: string): Promise<boolean>;
}
