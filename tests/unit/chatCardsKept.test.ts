import { describe, expect, it } from 'vitest';
import { cardsNamed, checked, fakeClock, ok, world, oneByOne } from '../helpers/cardWorld';

fakeClock();

describe('cards a reply says nothing about', () => {
  it('stay when the server cannot say who may see them', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);
    expect([page.title(), page.counter()]).toEqual(['Create OPS-1', '1 of 2']);

    server.check = ok({ mark: 'm1', cardsUnknown: true });
    await checked();

    expect([page.title(), page.counter(), page.button('Do it').disabled]).toEqual(['Create OPS-1', '1 of 2', false]);
  });

  it('stay when the reply carries only the work of a send', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);

    server.check = ok({ unborn: true, work: { verb: 'Thinking it over', startedAt: '2026-03-10T10:00:00.000Z' } });
    await checked();

    expect([page.title(), page.counter(), page.button('Do it').disabled]).toEqual(['Create OPS-1', '1 of 2', false]);
  });

  it('end when a reply does list them and they are gone', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await oneByOne(server);

    server.check = ok({ mark: 'm1' });
    await checked();

    expect(page.text()).toContain('No longer waiting');
  });
});
