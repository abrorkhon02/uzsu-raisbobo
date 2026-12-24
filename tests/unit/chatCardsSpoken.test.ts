import { describe, expect, it } from 'vitest';
import { card, cardsNamed, checked, fakeClock, held, item, ok, open, pass, settled, world, type CardPage, oneByOne } from '../helpers/cardWorld';

fakeClock();

/** What the live region was told since `from`. */
const since = (page: CardPage, from: number): string[] => page.said.slice(from);

describe('what is read out about cards', () => {
  it('is the card that came, once for each move', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1', 'OPS-2', 'OPS-3')));
    const from = page.said.length;

    await page.click(page.button('Next request', page.kard()));

    expect(since(page, from)).toEqual(['2 of 3, Create OPS-2']);
  });

  it('is the end of a card and then the one that follows it', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1', 'OPS-2')));
    const from = page.said.length;

    await page.tap('Do it');
    await checked();
    await settled();

    expect(since(page, from)).toEqual(['Create OPS-1, done', '2 of 2, Create OPS-2']);
  });

  it('is the end of a single card once, with no second line when it closes', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1')));
    const from = page.said.length;

    await page.tap('Do it');
    await settled();

    expect(page.kard().querySelector('.line .sum')!.textContent).toBe('1 task created in Linear');
    expect(since(page, from)).toEqual(['Create OPS-1, done']);
  });

  it('is an end that came from elsewhere, once', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await oneByOne(server);
    const from = page.said.length;

    server.end('OPS-1', 'skipped');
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

    await page.press('Confirm all');
    await call.finish(ok({ cards: ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'].map((id) => ({ id, state: 'done' })) }));
    await pass(2000);

    expect(page.kard().querySelector('.line .sum')!.textContent).toBe('4 tasks created in Linear');
    expect(since(page, from)).toEqual(['1 of 4, Create OPS-1', '4 tasks created in Linear']);
  });

  it('reads the run of a list card of three steps as the tasks it made', async () => {
    const batch = card('b', 3, { kind: 'linear_batch', title: '3 tasks in Linear', items: [item('Pay the deposit'), item('Print posters'), item('Send the call')] });
    const page = await open(world([batch]));
    const from = page.said.length;

    await page.press('Confirm all');
    await pass(2000);

    expect(since(page, from).at(-1)).toBe('3 tasks created in Linear');
  });

  it('does not read a list again when the next message folds it after its tally was read', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    server.confirm = () => ok({ cards: [{ id: 'OPS-1', state: 'done' }, { id: 'OPS-2', state: 'changed' }] });
    const page = await open(server);
    const from = page.said.length;
    await page.press('Confirm all');
    await pass(2000);

    await page.type(page.byId('text'), 'What is left?');
    await page.click(page.byId('go'));
    await pass(2000);

    expect(page.kard().querySelector('.line .sum')!.textContent).toBe('1 task created in Linear, 1 changed meanwhile');
    expect(since(page, from).filter((said) => said.includes('changed meanwhile'))).toEqual(['1 done, 1 changed meanwhile']);
  });

  it('goes into the one live region of the page only', async () => {
    const page = await open(world(cardsNamed('OPS-1', 'OPS-2', 'OPS-3', 'OPS-4')));

    const live = page.doc.body.querySelectorAll('[aria-live]').map((node) => node.id);
    const others = page.msgs.querySelectorAll('[role="status"], [role="alert"], [role="log"]');

    expect([live, others.length]).toEqual([['announce'], 0]);
  });
});
