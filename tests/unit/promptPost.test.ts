import { describe, expect, it } from 'vitest';
import { memberSystemBlocks, officerSystemBlocks, systemBlocks } from '../../src/model/prompt';

describe('a request in words to post an answer to a group', () => {
  it.each([
    ['exec', systemBlocks(null)],
    ['member', memberSystemBlocks(null)],
    ['linked officer', officerSystemBlocks(null)],
    ['unlinked officer', officerSystemBlocks(null, { linked: false })],
  ])('is pointed to Post to chat in the %s prompt', (_tier, blocks) => {
    expect(blocks.map((block) => block.text).join('\n')).toContain('tap More under the answer and choose "Post to chat"');
  });
});
