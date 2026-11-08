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
const TIMEOUT_MS = 90_000;

export function anthropicModelClient(apiKey: string): ModelClient {
  const client = new Anthropic({ apiKey, maxRetries: MAX_RETRIES, timeout: TIMEOUT_MS });
  return {
    createMessage: (params) => client.messages.create(params),
  };
}
