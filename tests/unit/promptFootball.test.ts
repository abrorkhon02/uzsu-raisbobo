import { describe, expect, it } from 'vitest';
import { MEMBER_PROMPT, SYSTEM_PROMPT } from '../../src/model/prompt';

describe('football in the prompts', () => {
  it('tells both prompts to praise UzSU Adlers without inventing results', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('UzSU Adlers, the UzSU team');
      expect(prompt).toContain('invent no scores, results or names');
    }
  });
});
