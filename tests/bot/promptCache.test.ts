import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { privateText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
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
  it('marks the conversation tail on every request of a tool round without touching history blocks', async () => {
    h.model.script(tool('list_teams', {}), text('One team.'));
    await h.send(privateText(TG.amina, 'which teams?'));

    expect(h.model.requests).toHaveLength(2);
    const first = h.model.requests[0]!;
    const second = h.model.requests[1]!;

    expect(first.cache_control).toEqual({ type: 'ephemeral' });
    expect(second.cache_control).toEqual({ type: 'ephemeral' });

    const system = first.system as Anthropic.TextBlockParam[];
    expect(system.at(-1)?.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
    for (const block of system.slice(0, -1)) expect(block.cache_control).toBeUndefined();

    // One system breakpoint plus the top-level automatic marker, well under the limit of four.
    expect(countCacheControl(first)).toBe(2);
    expect(countCacheControl(second)).toBe(2);
    expect(countCacheControl(first)).toBeLessThanOrEqual(4);
    expect(countCacheControl(second)).toBeLessThanOrEqual(4);

    expect(countCacheControl(first.messages)).toBe(0);
    expect(countCacheControl(second.messages)).toBe(0);
    expect(second.messages[0]).toEqual(first.messages[0]);
    expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);
  });
});
