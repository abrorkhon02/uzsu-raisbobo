import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { costMicroUsd } from '../../src/model/cost';
import { maxRequestCostMicroUsd } from '../../src/model/spend';

/** The request bound the spend guard takes: UTF-8 bytes of the request plus 1,000 tokens of overhead. */
const OVERHEAD_TOKENS = 1_000;

const request = (model: string): Anthropic.MessageCreateParamsNonStreaming => ({
  model,
  max_tokens: 512,
  cache_control: { type: 'ephemeral' },
  system: [{ type: 'text', text: 'A system prompt.', cache_control: { type: 'ephemeral', ttl: '1h' } }],
  messages: [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Context block one.' },
        { type: 'text', text: 'The question.' },
      ],
    },
  ],
});

describe('maxRequestCostMicroUsd', () => {
  for (const model of ['claude-sonnet-5-5', 'claude-haiku-5-5']) {
    it(`is at least the cost of the same request billed fully as 1h cache writes on ${model}`, () => {
      const params = request(model);
      const inputTokens = Buffer.byteLength(JSON.stringify(params), 'utf8') + OVERHEAD_TOKENS;
      const billedAs1hWrites = costMicroUsd(model, {
        inputTokens: 0,
        outputTokens: params.max_tokens,
        cacheWriteTokens: inputTokens,
        cacheReadTokens: 0,
      });
      expect(maxRequestCostMicroUsd(params)).toBeGreaterThanOrEqual(billedAs1hWrites);
    });
  }
});
