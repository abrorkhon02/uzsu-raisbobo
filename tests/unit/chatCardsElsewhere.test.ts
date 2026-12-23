import { describe, expect, it } from 'vitest';
import { cardsNamed, checked, fakeClock, open, settled, world } from '../helpers/cardWorld';

fakeClock();

describe('a card decided in Telegram meanwhile', () => {
  it.each([
    ['pressed Do it', '✅ Created OPS-1.', 'Done', undefined],
    ['cancelled', 'Cancelled.', 'Skipped', undefined],
    ['expired', '⏳ Expired', 'Changed meanwhile', 'Left as it is'],
    ['left without a status line', 'Handled.', 'No longer waiting', 'It was answered elsewhere'],
  ])('shows how it ended when it was %s there', async (_name, line, word, small) => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await open(server);

    server.end('OPS-1', line);
    await checked();

    const first = page.slides()[0]!;
    expect([first.querySelector('.outcome b')!.textContent, first.querySelector('.outcome small')?.textContent]).toEqual([word, small]);
    expect(first.querySelectorAll('button').map((node) => node.textContent)).toEqual([]);
  });

  it('gives way to the next card still waiting, and takes no press any more', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await open(server);

    server.end('OPS-1', '✅ Created OPS-1.');
    await checked();
    await settled();

    expect([page.title(), page.counter()]).toEqual(['Create OPS-2', '2 of 2']);
    expect(page.calls()).toEqual([]);
  });

  it('leaves the deck when a newer card replaced it', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await open(server);

    server.end('OPS-1', 'Replaced by the card below.');
    await checked();

    expect([page.slides().length, page.title(), page.counter()]).toEqual([1, 'Create OPS-2', undefined]);
  });
});
