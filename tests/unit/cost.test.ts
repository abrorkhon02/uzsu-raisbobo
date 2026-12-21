import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { costMicroUsd, maxInputRate, priceFor, PRICES, tokenCounts, totalInputTokens, usageCost, webSearchRequests } from '../../src/model/cost';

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

  it('prices Haiku 5.5: 0.10 in, 0.50 out, 1h cache write 2x and cache read 0.1x of input', () => {
    // Without a TTL breakdown the 4,000 writes go at the 1h rate: 12345*0.10 + 678*0.50 + 4000*0.20 + 20000*0.01 = 1234.5 + 339 + 800 + 200 = 2573.5, rounded up.
    expect(costMicroUsd('claude-haiku-5-5', tokenCounts(usage))).toBe(2574);
  });

  it('adds USD 10 per 1,000 searches to the token cost', () => {
    expect(costMicroUsd('claude-haiku-5-5', tokenCounts(usage), 3)).toBe(2574 + 30_000);
    expect(costMicroUsd('claude-haiku-5-5', tokenCounts(usage), 0)).toBe(2574);
  });

  it('reads the searches of a response from its server tool usage, 0 when absent', () => {
    expect(webSearchRequests({ ...usage, server_tool_use: { web_fetch_requests: 1, web_search_requests: 4 } })).toBe(4);
    expect(webSearchRequests(usage)).toBe(0);
  });

  it('prices Sonnet 5.5: 2.00 in, 10.00 out', () => {
    // 1h writes at 4.00 USD/M, cache reads at 0.10 USD/M: 12345*2 + 678*10 + 4000*4 + 20000*0.1 = 24690 + 6780 + 16000 + 2000 = 49470.
    expect(costMicroUsd('claude-sonnet-5-5', tokenCounts(usage))).toBe(49_470);
  });

  it('has the rates of the price table in nano-USD per token', () => {
    expect(PRICES['claude-haiku-5-5']).toEqual({ input: 100, output: 500, cacheRead: 10, cacheWrite5m: 125, cacheWrite1h: 200 });
    expect(PRICES['claude-sonnet-5-6']).toEqual({ input: 2000, output: 10_000, cacheRead: 100, cacheWrite5m: 2500, cacheWrite1h: 4000 });
    expect(PRICES['claude-sonnet-5-5']).toEqual({ input: 2000, output: 10_000, cacheRead: 100, cacheWrite5m: 2500, cacheWrite1h: 4000 });
  });

  it('takes the highest input rate of the price table', () => {
    expect(maxInputRate(PRICES['claude-haiku-5-5'])).toBe(200);
    expect(maxInputRate(PRICES['claude-sonnet-5-5'])).toBe(4000);
  });

  it('prices an id outside the table at the dearest rate', () => {
    expect(priceFor('claude-opus-5-5')).toBe(PRICES['claude-sonnet-5-5']);
    expect(priceFor('claude-haiku-6')).toBe(PRICES['claude-sonnet-5-5']);
  });

  describe('Haiku 5.5 above 100,000 input tokens in one request', () => {
    // Uncached, cache read and cache write tokens count together toward the boundary.
    const atBoundary = { inputTokens: 50_000, cacheReadTokens: 30_000, cacheWriteTokens: 20_000, outputTokens: 1_000 };
    const overBoundary = { ...atBoundary, cacheReadTokens: 30_001 };

    it('counts every input category toward the boundary', () => {
      expect(totalInputTokens(atBoundary)).toBe(100_000);
      expect(totalInputTokens(overBoundary)).toBe(100_001);
    });

    it('keeps the base rates at exactly 100,000', () => {
      // 50000*0.10 + 1000*0.50 + 30000*0.01 + 20000*0.20 = 5000 + 500 + 300 + 4000 = 9800.
      expect(costMicroUsd('claude-haiku-5-5', atBoundary)).toBe(9_800);
      expect(priceFor('claude-haiku-5-5', 100_000)).toBe(PRICES['claude-haiku-5-5']);
    });

    it('costs 5x on every category at 100,001, cache read and write included', () => {
      // 50000*0.50 + 1000*2.50 + 30001*0.05 + 20000*1.00 = 25000 + 2500 + 1500.05 + 20000, rounded up.
      expect(costMicroUsd('claude-haiku-5-5', overBoundary)).toBe(49_001);
      expect(priceFor('claude-haiku-5-5', 100_001)).toEqual({ input: 500, output: 2500, cacheRead: 50, cacheWrite5m: 625, cacheWrite1h: 1000 });
    });

    it('counts split cache writes toward the boundary', () => {
      const splitHeavy: Anthropic.Usage = {
        ...usage,
        input_tokens: 1_000,
        output_tokens: 100,
        cache_creation_input_tokens: 110_000,
        cache_read_input_tokens: 500,
        cache_creation: { ephemeral_5m_input_tokens: 50_000, ephemeral_1h_input_tokens: 60_000 },
      };
      expect(totalInputTokens(tokenCounts(splitHeavy))).toBe(111_500);
      // Long tier: 1000*0.50 + 100*2.50 + 50000*0.625 + 60000*1.00 + 500*0.05 = 500 + 250 + 31250 + 60000 + 25 = 92025.
      expect(usageCost('claude-haiku-5-5', splitHeavy).costMicroUsd).toBe(92_025);
    });

    it('leaves Sonnet 5.5 at its one rate on both sides', () => {
      // 50000*2 + 1000*10 + 30000*0.1 + 20000*4 = 193000; one more cache read token adds 0.1.
      expect(costMicroUsd('claude-sonnet-5-5', atBoundary)).toBe(193_000);
      expect(costMicroUsd('claude-sonnet-5-5', overBoundary)).toBe(193_001);
      expect(priceFor('claude-sonnet-5-5', 1_000_000)).toBe(PRICES['claude-sonnet-5-5']);
    });
  });

  describe('cache write TTLs', () => {
    const mixed: Anthropic.Usage = {
      ...usage,
      input_tokens: 1_000,
      output_tokens: 100,
      cache_creation_input_tokens: 2_000,
      cache_read_input_tokens: 1_000,
      cache_creation: { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 1_600 },
    };

    it('prices Sonnet 5.5 with 400 5m writes and 1600 1h writes', () => {
      // 1000*2 + 100*10 + 400*2.5 + 1600*4 + 1000*0.10 = 2000 + 1000 + 1000 + 6400 + 100 = 10500.
      expect(usageCost('claude-sonnet-5-5', mixed).costMicroUsd).toBe(10_500);
    });

    it('prices Haiku 5.5 with the same split: cache reads stay 0.1x', () => {
      // 1000*0.10 + 100*0.50 + 400*0.125 + 1600*0.20 + 1000*0.01 = 100 + 50 + 50 + 320 + 10 = 530.
      expect(usageCost('claude-haiku-5-5', mixed).costMicroUsd).toBe(530);
    });

    it('returns the four stored token counts and the split-aware cost', () => {
      expect(usageCost('claude-sonnet-5-5', mixed)).toEqual({
        counts: { inputTokens: 1_000, outputTokens: 100, cacheWriteTokens: 2_000, cacheReadTokens: 1_000 },
        costMicroUsd: 10_500,
      });
    });

    it('prices all writes at the 1h rate when usage.cache_creation is missing', () => {
      const noBreakdown: Anthropic.Usage = { ...mixed, cache_creation: null };
      expect(tokenCounts(noBreakdown)).toEqual({ inputTokens: 1_000, outputTokens: 100, cacheWriteTokens: 2_000, cacheReadTokens: 1_000 });
      // Sonnet: 1000*2 + 100*10 + 2000*4 + 1000*0.10 = 2000 + 1000 + 8000 + 100 = 11100.
      expect(usageCost('claude-sonnet-5-5', noBreakdown).costMicroUsd).toBe(11_100);
      // Haiku: 1000*0.10 + 100*0.50 + 2000*0.20 + 1000*0.01 = 100 + 50 + 400 + 10 = 560.
      expect(usageCost('claude-haiku-5-5', noBreakdown).costMicroUsd).toBe(560);
    });

    it('counts split writes when cache_creation_input_tokens is null', () => {
      const splitOnly: Anthropic.Usage = { ...mixed, cache_creation_input_tokens: null };
      expect(tokenCounts(splitOnly).cacheWriteTokens).toBe(2_000);
      expect(usageCost('claude-sonnet-5-5', splitOnly).costMicroUsd).toBe(10_500);
      expect(usageCost('claude-haiku-5-5', splitOnly).costMicroUsd).toBe(530);
    });

    it('prices a zeroed split at the 1h rate when cache_creation_input_tokens is positive', () => {
      const zeroSplit: Anthropic.Usage = {
        ...mixed,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
      };
      // Sonnet: 1000*2 + 100*10 + 2000*4 + 1000*0.10 = 11100; Haiku: 100 + 50 + 400 + 10 = 560.
      expect(usageCost('claude-sonnet-5-5', zeroSplit).costMicroUsd).toBe(11_100);
      expect(usageCost('claude-haiku-5-5', zeroSplit).costMicroUsd).toBe(560);
    });

    it('prices writes outside a partial split at the 1h rate', () => {
      const partial: Anthropic.Usage = {
        ...mixed,
        cache_creation: { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 1_000 },
      };
      // 2000 total writes: 400 at the 5m rate and 1600 at the 1h rate.
      expect(usageCost('claude-sonnet-5-5', partial).costMicroUsd).toBe(10_500);
      expect(usageCost('claude-haiku-5-5', partial).costMicroUsd).toBe(530);
    });
  });

  it('costs nothing for no tokens', () => {
    expect(costMicroUsd('claude-haiku-5-5', { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 })).toBe(0);
  });
});
