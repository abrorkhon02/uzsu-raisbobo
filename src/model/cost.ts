import type Anthropic from '@anthropic-ai/sdk';

// Prices in nano-USD per token, which equals USD per thousand million
// tokens, so every rate stays a whole number. Source: USD per million tokens
// as set in docs/SPEC.md. Cache reads cost 0.1x the input rate (0.05x on
// Sonnet 5.5). Cache writes cost 1.25x input for the 5 minute TTL and 2x for
// the 1 hour TTL; `cacheWrite5m` is the 5 minute rate. A request whose input
// (uncached, cache read and cache write together) is above a model's
// long-input threshold is priced at the long tier on every category.

export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

/** The dearest rate a model charges per input token, cache writes and reads included. */
export function maxInputRate(price: Price): number {
  return Math.max(price.input, price.cacheWrite5m, price.cacheWrite1h, price.cacheRead);
}

function price(inputUsdPerMillion: number, outputUsdPerMillion: number, cacheReadMultiplier = 0.1): Price {
  const input = Math.round(inputUsdPerMillion * 1000);
  return {
    input,
    output: Math.round(outputUsdPerMillion * 1000),
    cacheRead: Math.round(input * cacheReadMultiplier),
    cacheWrite5m: Math.round(input * 1.25),
    cacheWrite1h: Math.round(input * 2),
  };
}

/** The model ids the bot may use: exactly the ids of the price table. */
export const PRICED_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6'] as const;
export type PricedModel = (typeof PRICED_MODELS)[number];

export const PRICES: Readonly<Record<PricedModel, Price>> = {
  'claude-haiku-5-5': price(0.1, 0.5),
  'claude-sonnet-5-5': price(2.0, 10.0, 0.05),
  'claude-sonnet-5-6': price(2.0, 10.0, 0.05),
};

function isPricedModel(model: string): model is PricedModel {
  return (PRICED_MODELS as readonly string[]).includes(model);
}

export interface LongInputTier {
  /** The tier applies when a request's total input tokens are above this. */
  above: number;
  price: Price;
}

/** Haiku 5.5 costs 5x on every category above 100,000 input tokens per request. */
export const LONG_INPUT_TIERS: Readonly<Partial<Record<PricedModel, LongInputTier>>> = {
  'claude-haiku-5-5': { above: 100_000, price: price(0.5, 2.5) },
};

/**
 * The price of a model id for a request with this many input tokens in all.
 * The configuration accepts only ids of the table; any other id would be
 * priced as the dearest model, so the budget guard errs on the safe side.
 */
export function priceFor(model: string, totalInputTokens = 0): Price {
  if (!isPricedModel(model)) return PRICES['claude-sonnet-5-5'];
  const tier = LONG_INPUT_TIERS[model];
  return tier && totalInputTokens > tier.above ? tier.price : PRICES[model];
}

export interface TokenCounts {
  inputTokens: number;
  outputTokens: number;
  /** Total cache writes of both TTLs. */
  cacheWriteTokens: number;
  cacheReadTokens: number;
}

export function tokenCounts(usage: Anthropic.Usage): TokenCounts {
  const split = usage.cache_creation;
  const fromSplit = split ? split.ephemeral_5m_input_tokens + split.ephemeral_1h_input_tokens : 0;
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheWriteTokens: Math.max(usage.cache_creation_input_tokens ?? 0, fromSplit),
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
  };
}

/** Input tokens of a request in all: uncached, cache read and cache write. */
export function totalInputTokens(counts: TokenCounts): number {
  return counts.inputTokens + counts.cacheReadTokens + counts.cacheWriteTokens;
}

/** Web search is billed per search, not per token: USD 10 per 1,000 searches. */
export const WEB_SEARCH_MICRO_USD = 10_000;

/** The searches a response made, from its usage; 0 when it made none. */
export function webSearchRequests(usage: Anthropic.Usage): number {
  return usage.server_tool_use?.web_search_requests ?? 0;
}

function costWithSplit(model: string, counts: TokenCounts, split: Anthropic.Usage['cache_creation'], searches: number): number {
  const p = priceFor(model, totalInputTokens(counts));
  const writes5m = split?.ephemeral_5m_input_tokens ?? 0;
  const writeCost = writes5m * p.cacheWrite5m + (counts.cacheWriteTokens - writes5m) * p.cacheWrite1h;
  const nano =
    counts.inputTokens * p.input +
    counts.outputTokens * p.output +
    writeCost +
    counts.cacheReadTokens * p.cacheRead;
  return Math.ceil(nano / 1000) + searches * WEB_SEARCH_MICRO_USD;
}

/** Cost of one response in micro-USD, rounded up to the next whole micro-USD; `searches` is the web searches it made. Counts carry no TTL split, so every write is priced at the 1 hour rate. */
export function costMicroUsd(model: string, counts: TokenCounts, searches = 0): number {
  return costWithSplit(model, counts, null, searches);
}

/** The four stored token counts of one response and its cost in micro-USD, pricing cache writes by the TTL split the usage carries. */
export function usageCost(model: string, usage: Anthropic.Usage, searches = 0): { counts: TokenCounts; costMicroUsd: number } {
  const counts = tokenCounts(usage);
  return { counts, costMicroUsd: costWithSplit(model, counts, usage.cache_creation ?? null, searches) };
}
