import type { Composer } from 'grammy';
import { describe, expect, it, vi } from 'vitest';
import type { BotContext } from '../../src/bot/context';
import { actionsComposer } from '../../src/reminders/actions';

/** A callback_query context that records its answers; downstream handlers are the `next` chain. */
function press(data: string, calls: string[]): BotContext {
  const callbackQuery = { id: 'cb1', data, from: { id: 1 } };
  return {
    update: { update_id: 1, callback_query: callbackQuery },
    callbackQuery,
    answerCallbackQuery: (other?: { text?: string }) => {
      calls.push(other?.text ?? '');
      return Promise.resolve(true);
    },
  } as unknown as BotContext;
}

function build(): Composer<BotContext> {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return actionsComposer({
    store: {} as never,
    linear: {} as never,
    people: {} as never,
    logger: logger as never,
    doneStateName: 'In Review',
    clock: () => new Date(),
    departments: { groups: [], leadership: {} },
    posts: {} as never,
    users: {} as never,
    shared: {} as never,
  });
}

describe('the reminder button error wrapper', () => {
  it.each(['x:1', 'done:7001', 'a:abc', 'c:abc'])('does not answer the %s button when a later handler fails', async (data) => {
    const answers: string[] = [];
    const run = build().middleware();

    await expect(
      run(press(data, answers), () => {
        throw new Error('later handler failed');
      }),
    ).rejects.toThrow('later handler failed');

    expect(answers).toEqual([]);
  });
});
