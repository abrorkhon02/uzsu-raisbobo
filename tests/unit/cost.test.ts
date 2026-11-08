import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { costMicroUsd, priceFor, PRICES, tokenCounts } from '../../src/model/cost';

const usage: Anthropic.Usage = {
  input_tokens: 12_345,
  output_tokens: 678,
  cache_creation_input_tokens: 4_000,
  cache_read_input_tokens: 20_000,
  cache_creation: null,
  inference_geo: null,
  output_tokens_details: null,
  server_tool_use: null,
  service_tier: 'standard',
  speed: null,
};

describe('cost', () => {
  it('reads the four token counts from a usage object', () => {
    expect(tokenCounts(usage)).toEqual({ inputTokens: 12_345, outputTokens: 678, cacheWriteTokens: 4_000, cacheReadTokens: 20_000 });
  });

  it('treats missing cache counts as zero', () => {
    expect(tokenCounts({ ...usage, cache_creation_input_tokens: null, cache_read_input_tokens: null })).toMatchObject({
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    });
  });

  it('prices Haiku 5.5: 0.10 in, 0.50 out, cache write 1.25x and cache read 0.1x of input', () => {
    // 12345*0.10 + 678*0.50 + 4000*0.125 + 20000*0.01 = 1234.5 + 339 + 500 + 200 = 2273.5, rounded up.
    expect(costMicroUsd('claude-haiku-5-5', tokenCounts(usage))).toBe(2274);
  });

  it('prices Sonnet 5.5: 2.00 in, 10.00 out', () => {
    // 12345*2 + 678*10 + 4000*2.5 + 20000*0.2 = 24690 + 6780 + 10000 + 4000.
    expect(costMicroUsd('claude-sonnet-5-5', tokenCounts(usage))).toBe(45_470);
  });

  it('has the rates of the price table in nano-USD per token', () => {
    expect(PRICES['claude-haiku-5-5']).toEqual({ input: 100, output: 500, cacheRead: 10, cacheWrite: 125 });
    expect(PRICES['claude-sonnet-5-5']).toEqual({ input: 2000, output: 10_000, cacheRead: 200, cacheWrite: 2500 });
  });

  it('prices an id outside the table at the dearest rate', () => {
    expect(priceFor('claude-opus-5-5')).toBe(PRICES['claude-sonnet-5-5']);
    expect(priceFor('claude-haiku-6')).toBe(PRICES['claude-sonnet-5-5']);
  });

  it('costs nothing for no tokens', () => {
    expect(costMicroUsd('claude-haiku-5-5', { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 })).toBe(0);
  });
});
