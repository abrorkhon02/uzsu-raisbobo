import { describe, expect, it } from 'vitest';
import { runBriefTick } from '../../src/brief/schedule';
import type { BriefResult } from '../../src/brief/types';
import { createLogger } from '../../src/logger';
import { MemoryStore } from '../helpers/memoryStore';

const logger = createLogger('silent');

const RESULT: BriefResult = {
  text: 'brief',
  counts: { overdue: 0, dueToday: 0, stuck: 0, pulls: 0, failingCi: 0, healthDown: 0 },
};

function setup(start: Date) {
  const store = new MemoryStore();
  const state = { now: start, failNextSend: false, builds: 0 };
  const sent: string[] = [];
  const tick = (): Promise<boolean> =>
    runBriefTick({
      store,
      clock: () => state.now,
      logger,
      hour: 8,
      build: () => {
        state.builds += 1;
        return Promise.resolve(RESULT);
      },
      send: (text) => {
        if (state.failNextSend) {
          state.failNextSend = false;
          return Promise.reject(new Error('send failed'));
        }
        sent.push(text);
        return Promise.resolve();
      },
    });
  return { store, state, sent, tick };
}

// Berlin is UTC+1 in November: 08:00 Berlin is 07:00Z.
describe('the daily brief job', () => {
  it('sends nothing before the Berlin hour', async () => {
    const { state, sent, tick } = setup(new Date('2026-11-08T06:59:00.000Z'));

    expect(await tick()).toBe(false);
    expect(sent).toEqual([]);
    expect(state.builds).toBe(0);
  });

  it('sends exactly one message at the hour, and nothing on a later tick that day', async () => {
    const { store, state, sent, tick } = setup(new Date('2026-11-08T07:00:00.000Z'));

    expect(await tick()).toBe(true);
    expect(sent).toEqual(['brief']);
    expect(store.jobRuns.has('brief:2026-11-08')).toBe(true);

    state.now = new Date('2026-11-08T15:00:00.000Z');
    expect(await tick()).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('releases the claim when sending fails, and retries on the next tick', async () => {
    const { store, state, sent, tick } = setup(new Date('2026-11-08T07:00:00.000Z'));

    state.failNextSend = true;
    expect(await tick()).toBe(false);
    expect(sent).toEqual([]);
    expect(store.jobRuns.has('brief:2026-11-08')).toBe(false);

    expect(await tick()).toBe(true);
    expect(sent).toEqual(['brief']);
  });

  it('sends again on a new Berlin day', async () => {
    const { state, sent, tick } = setup(new Date('2026-11-08T07:00:00.000Z'));

    await tick();
    state.now = new Date('2026-11-09T07:00:01.000Z');
    expect(await tick()).toBe(true);
    expect(sent).toEqual(['brief', 'brief']);
  });
});
