import Anthropic from '@anthropic-ai/sdk';
import type { ModelClient } from '../src/model/client';

const SILENT = { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined };

/**
 * The lab's own model client. It never retries: a retried request can be billed again, and the spending limit counts
 * each call once. Logging is off, as in the bot's client.
 */
export function labModelClient(apiKey: string, overrides: { fetch?: typeof fetch } = {}): ModelClient {
  const client = new Anthropic({ apiKey, maxRetries: 0, timeout: 180_000, logLevel: 'off', logger: SILENT, ...overrides });
  return { createMessage: (params) => client.messages.create(params) };
}
