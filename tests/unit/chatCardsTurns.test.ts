import { describe, expect, it } from 'vitest';
import { card, cardRow, cardsNamed, checked, fakeClock, row, world, oneByOne } from '../helpers/cardWorld';

fakeClock();

const twoTurns = () => {
  const cards = [card('OPS-1', 3), card('OPS-2', 4), card('OPS-9', 7)];
  return world(cards, [row(1, 'user', 'Sort the venue.'), row(2, 'rais', 'Two for you.'), cardRow(3), cardRow(4), row(5, 'user', 'And the printer?'), row(6, 'rais', 'One for you.'), cardRow(7)]);
};

describe('the cards of a chat', () => {
  it('stand as one group under each turn that asked for them', async () => {
    const page = await oneByOne(twoTurns());

    expect(page.decks().length).toBe(2);
    expect([page.kard(0).getAttribute('aria-label'), page.kard(0).querySelectorAll('.slide').length]).toEqual(['Requests waiting for you', 2]);
    expect([page.kard(1).getAttribute('aria-label'), page.kard(1).querySelectorAll('.slide').length]).toEqual(['Request waiting for you', 1]);
    const order = page.msgs.children.map((node) => (node.classList.contains('deckrow') ? 'cards' : node.textContent)).filter((value) => value === 'cards' || /for you|printer|venue/.test(value));
    expect(order).toEqual(['Sort the venue.', 'Two for you.', 'cards', 'And the printer?', 'One for you.', 'cards']);
  });

  it('show none of their card messages in the list', async () => {
    const page = await oneByOne(twoTurns());

    expect(page.msgs.querySelectorAll('.ai[data-id]').map((node) => node.dataset.id)).toEqual(['2', '6']);
    expect(page.msgs.textContent).not.toContain('Card 3');
    expect(page.msgs.textContent).not.toContain('Card 7');
  });

  it('are not shown in another chat', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);
    expect(page.decks().length).toBe(1);

    await page.click(page.byId('menubtn'));
    const found = page.byId('drawer').querySelectorAll('.trow').find((node) => node.querySelector('.rt')?.textContent === 'Harbour trip')!;
    await page.click(found.querySelector('[data-nav="open"]')!);
    await checked();

    expect(page.msgs.textContent).toContain('On Friday.');
    expect([page.decks().length, page.msgs.textContent.includes('Create OPS-1')]).toEqual([0, false]);
  });

  it('come back with the chat they belong to', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);
    await page.tap('Skip');
    await page.click(page.byId('menubtn'));
    const found = page.byId('drawer').querySelectorAll('.trow').find((node) => node.querySelector('.rt')?.textContent === 'Harbour trip')!;
    await page.click(found.querySelector('[data-nav="open"]')!);

    await page.click(page.byId('menubtn'));
    await page.click(page.find('[data-nav="main"]', page.byId('drawer')));

    expect([page.decks().length, page.kard().querySelectorAll('.slide').length]).toEqual([1, 2]);
    expect(page.text()).toContain('Skipped');
  });
});
