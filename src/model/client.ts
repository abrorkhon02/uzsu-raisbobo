import Anthropic from '@anthropic-ai/sdk';

/**
 * The one Messages API call the bot makes. The app receives this interface,
 * so tests replace it with a scripted fake and never reach the network.
 */
export interface ModelClient {
  createMessage(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
}

/** Retries of a 429, 5xx or connection failure, done by the SDK before the error reaches the bot. */
const MAX_RETRIES = 2;
/** Long enough for an answer of the exec ceiling (16,384 tokens, a 100-step Linear card) to finish at ordinary speed. */
const TIMEOUT_MS = 180_000;

const SILENT = { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined };

/**
 * The SDK's own logging is off and its logger is silent, whatever
 * ANTHROPIC_LOG says: at debug level it would print request and response
 * bodies to the console, past the privacy rules of the bot's logger.
 */
export function anthropicModelClient(apiKey: string, overrides: { fetch?: typeof fetch } = {}): ModelClient {
  const client = new Anthropic({
    apiKey,
    maxRetries: MAX_RETRIES,
    timeout: TIMEOUT_MS,
    logLevel: 'off',
    logger: SILENT,
    ...(overrides.fetch ? { fetch: overrides.fetch } : {}),
  });
  return {
    createMessage: (params) => client.messages.create(params),
  };
}
