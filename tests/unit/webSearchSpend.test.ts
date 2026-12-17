import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { maxRequestCostMicroUsd, WEB_SEARCH_RESULT_TOKENS } from '../../src/model/spend';

const params = (model: string, maxUses: number): Anthropic.MessageCreateParamsNonStreaming => ({
  model,
  max_tokens: 100,
  messages: [{ role: 'user', content: 'hi' }],
  ...(maxUses > 0 ? { tools: [{ type: 'web_search_20250305' as const, name: 'web_search', max_uses: maxUses }] } : {}),
});

describe('spend admission of a web search', () => {
  it('reserves 25,000 input tokens of results, plus the USD 0.01 fee, per allowed search', () => {
    expect(WEB_SEARCH_RESULT_TOKENS).toBe(25_000);
    // Sonnet: 25,000 tokens at the dearest rate, cache write at 2.50 USD per million = 62,500 micro-USD, plus 10,000 for the fee.
    expect(maxRequestCostMicroUsd(params('claude-sonnet-5-5', 3)) - maxRequestCostMicroUsd(params('claude-sonnet-5-5', 2))).toBe(72_500);
  });

  it('prices the added input at the long-input tier once the allowance passes 100,000 tokens', () => {
    // Haiku, 1 search: 25,000 tokens at the cache-write rate of 0.125 USD per million = 3,125; 4 searches: 100,000 tokens at the long tier's 0.625.
    const one = maxRequestCostMicroUsd(params('claude-haiku-5-5', 1));
    const four = maxRequestCostMicroUsd(params('claude-haiku-5-5', 4));
    const none = maxRequestCostMicroUsd(params('claude-haiku-5-5', 0));
    expect(one).toBeGreaterThan(none + 3_125 + 10_000 - 1);
    // 4 searches cross 100,000 input tokens: every token at 0.625 USD per million, not 0.125.
    expect(four).toBeGreaterThan(none + (100_000 * 625) / 1000 + 4 * 10_000);
  });
});
