import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { memberSystemBlocks, officerSystemBlocks, systemBlocks } from '../../src/model/prompt';

function expectTtl1hOnLast(blocks: Anthropic.TextBlockParam[]): void {
  expect(blocks.length).toBeGreaterThan(0);
  for (const block of blocks.slice(0, -1)) expect(block.cache_control).toBeUndefined();
  expect(blocks.at(-1)?.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
}

describe('system cache breakpoint', () => {
  it('puts a 1h TTL on the last block of the exec system prompt, with and without knowledge', () => {
    expectTtl1hOnLast(systemBlocks(null));
    expectTtl1hOnLast(systemBlocks('fact sheet'));
    expect(systemBlocks('fact sheet')).toHaveLength(2);
  });

  it('puts a 1h TTL on the last block of the member system prompt, with and without knowledge', () => {
    expectTtl1hOnLast(memberSystemBlocks(null));
    expectTtl1hOnLast(memberSystemBlocks('member fact sheet', { notion: true, webSearch: true }));
    expect(memberSystemBlocks('member fact sheet')).toHaveLength(2);
  });

  it('puts a 1h TTL on the last block of every officer system prompt', () => {
    expectTtl1hOnLast(officerSystemBlocks(null));
    expectTtl1hOnLast(officerSystemBlocks('member fact sheet', { notion: true }));
    expectTtl1hOnLast(officerSystemBlocks('member fact sheet', { linked: false }));
    expect(officerSystemBlocks('member fact sheet')).toHaveLength(2);
  });
});
