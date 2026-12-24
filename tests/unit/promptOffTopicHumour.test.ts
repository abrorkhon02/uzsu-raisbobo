import { describe, expect, it } from 'vitest';
import { MEMBER_PROMPT, SYSTEM_PROMPT } from '../../src/model/prompt';

describe('off-topic humour', () => {
  it('turns the exec humour up on off-topic banter without the answer structure', () => {
    expect(SYSTEM_PROMPT).toContain('here the humour goes up');
    expect(SYSTEM_PROMPT).toContain('(off-topic banter is the exception, see above)');
    expect(SYSTEM_PROMPT).toContain('one short "no idea" is enough before the joke; no longer disclaimers');
    expect(SYSTEM_PROMPT).toContain('The joke may tease a team, a rivalry or a shared situation, never the person.');
  });

  it('asks members for a real joke on off-topic, not a dry disclaimer', () => {
    expect(MEMBER_PROMPT).toContain('a real joke with some cheek, warm teasing of the situation or yourself, never a dry disclaimer');
    expect(MEMBER_PROMPT).toContain('short, playful, proud lines praising UzSU Adlers');
  });

  it('keeps jokes out of concrete questions about working with UzSU, for every tier', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('gets a friendly, plain answer with no joke, no sarcasm and no teasing');
      expect(prompt).not.toContain('Every answer carries a little humour');
    }
  });

  it('offers Linear as the target of a joke to nobody, and shows no joke about it', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('never joke about Linear');
      expect(prompt).not.toMatch(/yourself or Linear|deadlines, Linear and yourself|Linear backlog|Linear is waiting/);
    }
  });
});
