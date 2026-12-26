import { describe, expect, it } from 'vitest';
import { card, checked, fakeClock, ok, open, row, TRIP, world, type CardPage } from '../helpers/cardWorld';

fakeClock();

async function openTrip(page: CardPage): Promise<void> {
  await page.click(page.byId('menubtn'));
  const found = page.byId('drawer').querySelectorAll('.trow').find((node) => node.querySelector('.rt')?.textContent === 'Harbour trip')!;
  await page.click(found.querySelector('[data-nav="open"]')!);
}
/** The list in order: the answers by id, the cards, and the rows of actions. */
const order = (page: CardPage): string[] =>
  page.msgs.children.flatMap((node) => {
    if (node.classList.contains('deckrow')) return ['cards'];
    if (node.classList.contains('acts')) return ['actions'];
    const answer = node.matches('.ai[data-id]') ? node : node.querySelector('.ai[data-id]');
    return answer === null ? [] : [`answer ${answer.dataset.id}`];
  });

/** A chat that holds no card message of its own, as a thread does: the card belongs to a message of the main chat. */
function thread() {
  const server = world();
  server.cards[TRIP] = [card('OPS-1', 90)];
  return server;
}

describe('cards in a thread', () => {
  it('stand under the newest answer and its row of actions', async () => {
    const page = await open(thread());

    await openTrip(page);

    expect(order(page)).toEqual(['actions', 'answer 51', 'actions', 'cards']);
  });

  it('stay under that answer when the reader writes on', async () => {
    const server = thread();
    const page = await open(server);
    await openTrip(page);

    await page.type(page.byId('text'), 'And the boats?');
    await page.click(page.byId('go'));
    await server.sends[0]!.finish(ok({ question: { id: 52, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 53, at: '2026-03-10T10:00:02.000Z', markdown: 'Two boats.' } }));
    server.rows[TRIP] = [...server.rows[TRIP]!, row(52, 'user', 'And the boats?'), row(53, 'rais', 'Two boats.')];
    server.changed();
    await checked();

    expect(order(page)).toEqual(['actions', 'answer 51', 'actions', 'cards', 'actions', 'answer 53', 'actions']);
  });
});
