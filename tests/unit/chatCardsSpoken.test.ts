import { describe, expect, it } from 'vitest';
import { cardsNamed, checked, fakeClock, held, ok, open, pass, settled, world, type CardPage } from '../helpers/cardWorld';

fakeClock();

/** What the live region was told since `from`. */
const since = (page: CardPage, from: number): string[] => page.said.slice(from);

describe('what is read out about cards', () => {
  it('is the card that came, once for each move', async () => {
    const page = await open(world(cardsNamed('OPS-1', 'OPS-2', 'OPS-3')));
    const from = page.said.length;

    await page.click(page.button('Next request', page.kard()));

    expect(since(page, from)).toEqual(['2 of 3, Create OPS-2']);
  });

  it('is the end of a card and then the one that follows it', async () => {
    const page = await open(world(cardsNamed('OPS-1', 'OPS-2')));
    const from = page.said.length;

    await page.tap('Do it');
    await checked();
    await settled();

    expect(since(page, from)).toEqual(['Create OPS-1, done', '2 of 2, Create OPS-2']);
  });

  it('is the end of a single card once, with no second line when it closes', async () => {
    const page = await open(world(cardsNamed('OPS-1')));
    const from = page.said.length;

    await page.tap('Do it');
    await settled();

    expect(page.kard().querySelector('.line .sum')!.textContent).toBe('Create OPS-1');
    expect(since(page, from)).toEqual(['Create OPS-1, done']);
  });

  it('is an end that came from elsewhere, once', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await open(server);
    const from = page.said.length;

    server.end('OPS-1', 'Cancelled.');
    await checked();
    await checked();

    expect(since(page, from)).toEqual(['Create OPS-1, skipped']);
  });

  it('is the list, the row at work and the tally, each once', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'));
    const call = held();
    server.confirm = () => call.reply;
    const page = await open(server);
    const from = page.said.length;

    await page.press('Do all');
    await page.press('Do 4');
    await call.finish(ok({ cards: ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'].map((id) => ({ id, state: 'done' })) }));
    await pass(2000);

    expect(page.kard().querySelector('.phead .sum')!.textContent).toBe('4 done');
    expect(since(page, from)).toEqual(['4 actions to do, in one list', '1 of 4, Create OPS-1', '4 done']);
  });

  it('goes into the one live region of the page only', async () => {
    const page = await open(world(cardsNamed('OPS-1', 'OPS-2', 'OPS-3', 'OPS-4')));
    await page.press('Do all');

    const live = page.doc.body.querySelectorAll('[aria-live]').map((node) => node.id);
    const others = page.msgs.querySelectorAll('[role="status"], [role="alert"], [role="log"]');

    expect([live, others.length]).toEqual([['announce'], 0]);
  });
});
