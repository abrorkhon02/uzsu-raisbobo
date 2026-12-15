import { describe, expect, it } from 'vitest';
import { MEMBER_PROMPT, SYSTEM_PROMPT } from '../../src/model/prompt';

describe('off-topic humour', () => {
  it('turns the exec humour up on off-topic banter without the answer structure', () => {
    expect(SYSTEM_PROMPT).toContain('here the humour goes up');
    expect(SYSTEM_PROMPT).toContain('(off-topic banter is the exception, see above)');
    expect(SYSTEM_PROMPT).toContain('one short \"no idea\" is enough before the joke; no longer disclaimers');
    expect(SYSTEM_PROMPT).toContain('The joke may tease a team, a rivalry or a shared situation, never the person.');
  });

  it('asks members for a real joke on off-topic, not a dry disclaimer', () => {
    expect(MEMBER_PROMPT).toContain('a real joke with some cheek, warm teasing of the situation or yourself, never a dry disclaimer');
    expect(MEMBER_PROMPT).toContain('short, playful, proud grandpa lines praising UzSU Adlers');
  });
});
