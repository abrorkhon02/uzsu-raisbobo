import { describe, expect, it } from 'vitest';
import { IDEA_PROMPT, memberSystemBlocks, officerSystemBlocks, systemBlocks } from '../../src/model/prompt';

const textOf = (blocks: { text: string }[]): string => blocks.map((block) => block.text).join('\n');

describe('the idea prompt follows the inbox flag in every prompt builder', () => {
  const builders: [string, (ideas: boolean) => { text: string }[]][] = [
    ['exec', (ideas) => systemBlocks(null, false, false, false, ideas)],
    ['member', (ideas) => memberSystemBlocks(null, false, false, ideas)],
    ['linked officer', (ideas) => officerSystemBlocks(null, false, true, ideas)],
    ['unlinked officer', (ideas) => officerSystemBlocks(null, false, false, ideas)],
  ];

  it.each(builders)('the %s prompt holds it with the inbox on and omits it with the inbox off', (_tier, build) => {
    expect(textOf(build(true))).toContain(IDEA_PROMPT);
    expect(textOf(build(false))).not.toContain(IDEA_PROMPT);
  });
});
