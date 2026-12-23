import { describe, expect, it } from 'vitest';
import { createChat, type ChatApi } from '../../site/chat/assets/chat.js';
import { cardsNamed, fakeClock, held, ok, open, turn, world } from '../helpers/cardWorld';

fakeClock();

describe('the chat behind the cards', () => {
  it('sends no second press of a card whose first one is not answered yet', async () => {
    const calls: unknown[] = [];
    const api = {
      history: () => Promise.resolve(ok({ rows: turn(cardsNamed('OPS-1')), mark: 'm1', cards: cardsNamed('OPS-1') })),
      confirm: (body: unknown) => (calls.push(body), held().reply),
    } as unknown as ChatApi;
    const chat = createChat({ api, newId: () => 'client-id-0001', now: () => new Date('2026-03-10T10:00:00.000Z') });
    await chat.load();

    void chat.press(['OPS-1'], 'own');
    void chat.press(['OPS-1'], 'own');

    expect(calls).toEqual([{ own: 'OPS-1' }]);
  });
});

async function waiting(names: string[]) {
  const server = world(cardsNamed(...names));
  const call = held();
  server.confirm = () => call.reply;
  return { server, call, page: await open(server) };
}

describe('a card pressed twice', () => {
  it('runs once for two taps on Do it', async () => {
    const { page } = await waiting(['OPS-1']);

    await page.tap('Do it');
    await page.tap('Do it');

    expect(page.calls()).toEqual([{ own: 'OPS-1' }]);
  });

  it('is not skipped while its Do it is under way', async () => {
    const { page } = await waiting(['OPS-1']);

    await page.tap('Do it');
    await page.tap('Skip');

    expect(page.calls()).toEqual([{ own: 'OPS-1' }]);
  });

  it('skips once for two taps on Skip', async () => {
    const { call, page } = await waiting(['OPS-1']);

    await page.tap('Skip');
    await page.tap('Skip');
    await call.finish(ok({ cards: [{ id: 'OPS-1', state: 'skipped' }] }));

    expect(page.calls()).toEqual([{ skip: ['OPS-1'] }]);
  });

  it('runs a list once for two taps on Do 4', async () => {
    const { page } = await waiting(['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4']);
    await page.press('Do all');

    await page.press('Do 4');
    await page.press('Do 4');

    expect(page.calls()).toEqual([{ cards: ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'] }]);
  });
});
