import { describe, expect, it } from 'vitest';
import { card, cardRow, cardsNamed, checked, fakeClock, ok, open, row, SEND, world, type CardPage } from '../helpers/cardWorld';

fakeClock();

const field = (page: CardPage) => page.shown().querySelector('input')!;
const send = (page: CardPage) => page.click(page.button('Send the change'));
const sent = (page: CardPage) => page.requests.filter((request) => request.path === SEND).map((request) => request.body as { text: string; reply?: unknown });

describe('changing a card in own words', () => {
  it('sends the typed words as a reply to the card message', async () => {
    const page = await open(world(cardsNamed('OPS-1')));

    await page.type(field(page), 'Make it for Friday');
    await send(page);

    expect(sent(page).map(({ text, reply }) => [text, reply])).toEqual([['Make it for Friday', { messageId: 3 }]]);
    expect(field(page).value).toBe('');
  });

  it('takes Do it away while words are typed and not sent', async () => {
    const page = await open(world(cardsNamed('OPS-1')));
    const sendButton = () => page.shown().querySelector('.snd')!;
    expect([sendButton().hidden, page.button('Do it').disabled]).toEqual([true, false]);

    await page.type(field(page), 'Make it for Friday');
    expect([sendButton().hidden, page.button('Do it').disabled]).toEqual([false, true]);
    await page.type(field(page), '  ');

    expect([sendButton().hidden, page.button('Do it').disabled]).toEqual([true, false]);
  });

  it('keeps the typed words while another change waits that they cannot join', async () => {
    const page = await open(world(cardsNamed('OPS-1', 'OPS-2')));
    await page.type(page.byId('text'), 'What is left?');
    await page.click(page.byId('go'));

    await page.type(field(page), 'Call it OPS-5');
    await send(page);
    await page.type(field(page), 'Make it for Friday');
    await send(page);

    expect(sent(page).map(({ text }) => text)).toEqual(['What is left?']);
    expect(page.byId('waiting').querySelector('.wt')!.textContent).toBe('Call it OPS-5');
    expect(field(page).value).toBe('Make it for Friday');
  });

  it('puts the card that comes back into the place of the one it replaces', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await open(server);
    await page.type(field(page), 'Call it OPS-5');
    await send(page);

    server.cards.main = [card('OPS-2', 4), card('OPS-5', 7)];
    server.rows.main = [...server.rows.main!.map((entry) => (entry.id === 3 ? { ...entry, markdown: 'Card 3\nReplaced by the card below.' } : entry)), row(5, 'user', 'Call it OPS-5'), row(6, 'rais', 'Here.'), cardRow(7)];
    server.changed();
    await server.sends[0]!.finish(ok({ question: { id: 5, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 6, at: '2026-03-10T10:00:02.000Z', markdown: 'Here.' } }));
    await checked();

    expect(page.decks().length).toBe(1);
    expect(page.slides().map((slide) => slide.querySelector('h3')!.textContent)).toEqual(['Create OPS-5', 'Create OPS-2']);
  });

  it('asks Rais again with a reply to the card that did not go through', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = () => ok({ cards: [{ id: 'OPS-1', state: 'failed' }] });
    const page = await open(server);
    await page.tap('Do it');

    await page.tap('Ask Rais again');

    expect(sent(page).map(({ text, reply }) => [text, reply])).toEqual([['Try that again.', { messageId: 3 }]]);
  });
});
