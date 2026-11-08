import Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { anthropicModelClient } from '../../src/model/client';

const RESPONSE = {
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-haiku-5-5',
  content: [{ type: 'text', text: 'ok' }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
};

const REQUEST: Anthropic.MessageCreateParamsNonStreaming = {
  model: 'claude-haiku-5-5',
  max_tokens: 16,
  messages: [{ role: 'user', content: 'secret-body-words' }],
};

const stubFetch = () =>
  vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify(RESPONSE), { status: 200, headers: { 'content-type': 'application/json', 'request-id': 'req_1' } })),
  );

let consoleCalls: unknown[][];
beforeEach(() => {
  vi.stubEnv('ANTHROPIC_LOG', 'debug');
  consoleCalls = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      consoleCalls.push(args);
    });
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the Messages API client', () => {
  it('writes nothing to the console with ANTHROPIC_LOG=debug', async () => {
    const fetch = stubFetch();

    const response = await anthropicModelClient('test-key', { fetch }).createMessage(REQUEST);

    expect(response.content).toEqual([{ type: 'text', text: 'ok' }]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(consoleCalls).toEqual([]);
  });

  it('differs from an SDK client with default logging, which prints the request at debug', async () => {
    await new Anthropic({ apiKey: 'test-key', fetch: stubFetch() }).messages.create(REQUEST);

    expect(JSON.stringify(consoleCalls)).toContain('secret-body-words');
  });
});
