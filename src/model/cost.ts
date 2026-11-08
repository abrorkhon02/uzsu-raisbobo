import type Anthropic from '@anthropic-ai/sdk';

// Prices in nano-USD per token, which equals USD per thousand million
// tokens, so every rate stays a whole number. Source: USD per million tokens
// as set in docs/SPEC.md. Cache reads cost 0.1x the input rate, cache
// writes 1.25x.

export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

function price(inputUsdPerMillion: number, outputUsdPerMillion: number): Price {
  const input = Math.round(inputUsdPerMillion * 1000);
  return {
    input,
    output: Math.round(outputUsdPerMillion * 1000),
    cacheRead: Math.round(input * 0.1),
    cacheWrite: Math.round(input * 1.25),
  };
}

export const PRICES: Readonly<Record<'haiku' | 'sonnet', Price>> = {
  haiku: price(0.1, 0.5),
  sonnet: price(2.0, 10.0),
};

/**
 * The price of a model id by family. An id of an unknown family is priced
 * as Sonnet, the dearest model in the table, so the budget guard errs on the
 * safe side.
 */
export function priceFor(model: string): Price {
  return model.startsWith('claude-haiku') ? PRICES.haiku : PRICES.sonnet;
}

export interface TokenCounts {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
}

export function tokenCounts(usage: Anthropic.Usage): TokenCounts {
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
  };
}

/** Cost of one response in micro-USD, rounded up to the next whole micro-USD. */
export function costMicroUsd(model: string, counts: TokenCounts): number {
  const p = priceFor(model);
  const nano =
    counts.inputTokens * p.input +
    counts.outputTokens * p.output +
    counts.cacheWriteTokens * p.cacheWrite +
    counts.cacheReadTokens * p.cacheRead;
  return Math.ceil(nano / 1000);
}
