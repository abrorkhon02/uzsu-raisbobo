import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { privateText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness({ knowledge: 'UzSU Germany was founded in Berlin.' });
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** Counts every cache_control marker in a request, wherever it sits. */
function countCacheControl(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + countCacheControl(item), 0);
  if (typeof value !== 'object' || value === null) return 0;
  return Object.entries(value).reduce(
    (sum, [key, entry]) => sum + (key === 'cache_control' ? 1 : 0) + countCacheControl(entry),
    0,
  );
}

describe('conversation cache', () => {
  it('marks the conversation tail on every request of a tool round, keeping earlier messages intact', async () => {
    h.model.script(tool('list_teams', {}), tool('list_teams', {}), text('One team.'));
    await h.send(privateText(TG.amina, 'which teams?'));

    expect(h.model.requests).toHaveLength(3);
    const [first, second, third] = h.model.requests as [
      Anthropic.MessageCreateParamsNonStreaming,
      Anthropic.MessageCreateParamsNonStreaming,
      Anthropic.MessageCreateParamsNonStreaming,
    ];

    expect(first.cache_control).toEqual({ type: 'ephemeral' });
    expect(second.cache_control).toEqual({ type: 'ephemeral' });
    expect(third.cache_control).toEqual({ type: 'ephemeral' });

    for (const request of [first, second, third]) {
      const system = request.system as Anthropic.TextBlockParam[];
      expect(system).toHaveLength(2);
      expect(system[0]!.cache_control).toBeUndefined();
      expect(system[1]!.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });

      // One system breakpoint plus the top-level automatic marker.
      expect(countCacheControl(request)).toBe(2);
      expect(countCacheControl(request.messages)).toBe(0);
    }

    expect(second.messages.length).toBeGreaterThan(first.messages.length);
    expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);
    expect(third.messages.length).toBeGreaterThan(second.messages.length);
    expect(third.messages.slice(0, second.messages.length)).toEqual(second.messages);

    expect(second.messages[1]!.role).toBe('assistant');
    expect(second.messages[1]!.content as Anthropic.ContentBlockParam[]).toContainEqual(expect.objectContaining({ type: 'tool_use' }));
    expect(second.messages[2]!.role).toBe('user');
    expect(second.messages[2]!.content as Anthropic.ContentBlockParam[]).toContainEqual(expect.objectContaining({ type: 'tool_result' }));
  });
});
