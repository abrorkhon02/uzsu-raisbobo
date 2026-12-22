import { describe, expect, it } from 'vitest';
import { IDEA_PROMPT, memberSystemBlocks, officerSystemBlocks, systemBlocks } from '../../src/model/prompt';

const textOf = (blocks: { text: string }[]): string => blocks.map((block) => block.text).join('\n');

describe('the idea prompt follows the inbox flag in every prompt builder', () => {
  const builders: [string, (ideas: boolean) => { text: string }[]][] = [
    ['exec', (ideas) => systemBlocks(null, { ideas })],
    ['member', (ideas) => memberSystemBlocks(null, { ideas })],
    ['linked officer', (ideas) => officerSystemBlocks(null, { ideas })],
    ['unlinked officer', (ideas) => officerSystemBlocks(null, { linked: false, ideas })],
  ];

  it.each(builders)('the %s prompt holds it with the inbox on and omits it with the inbox off', (_tier, build) => {
    expect(textOf(build(true))).toContain(IDEA_PROMPT);
    expect(textOf(build(false))).not.toContain(IDEA_PROMPT);
  });
});

describe('a caller that does not pass the inbox flag', () => {
  it('gets no idea prompt from any builder', () => {
    for (const blocks of [systemBlocks(null), memberSystemBlocks(null), officerSystemBlocks(null), officerSystemBlocks(null, { linked: false })]) {
      expect(textOf(blocks)).not.toContain(IDEA_PROMPT);
    }
  });
});
