import { describe, expect, it } from 'vitest';
import { cardsNamed, checked, fakeClock, key, pass, settled, swipe, world, type CardPage, oneByOne } from '../helpers/cardWorld';

fakeClock();

const three = () => world(cardsNamed('OPS-1', 'OPS-2', 'OPS-3'));
/** Where the focus is, in words: the title of a card, or the name of a control. */
const focus = (page: CardPage): string => {
  const node = page.doc.activeElement;
  return node.classList.contains('slide') ? node.querySelector('h3')!.textContent : node.textContent || (node.getAttribute('aria-label') ?? node.tagName);
};
/** Lets time pass in small parts until the card on screen is another one. */
const nextCheck = async (page: CardPage): Promise<void> => {
  const before = page.title();
  for (let waited = 0; waited < 6000 && page.title() === before; waited += 50) await pass(50);
};
const arrowButton = (page: CardPage, name: 'Previous request' | 'Next request') => page.button(name, page.kard());

describe('one to three cards of a turn', () => {
  it('show a single card without a counter or arrows', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1')));

    expect([page.title(), page.counter(), page.kard().querySelectorAll('.pager').length]).toEqual(['Create OPS-1', undefined, 0]);
    expect(page.button('Do it').textContent).toBe('Do it');
  });

  it('count up and down with the arrows, which stop at the ends', async () => {
    const page = await oneByOne(three());
    expect([page.counter(), arrowButton(page, 'Previous request').disabled, arrowButton(page, 'Next request').disabled]).toEqual(['1 of 3', true, false]);

    await page.click(arrowButton(page, 'Next request'));
    expect([page.title(), page.counter()]).toEqual(['Create OPS-2', '2 of 3']);
    await pass(400);
    await page.click(arrowButton(page, 'Next request'));
    expect([page.counter(), arrowButton(page, 'Previous request').disabled, arrowButton(page, 'Next request').disabled]).toEqual(['3 of 3', false, true]);
    await pass(400);
    await page.click(arrowButton(page, 'Previous request'));

    expect(page.counter()).toBe('2 of 3');
  });

  it('take no tap on the next card while it is still on its way', async () => {
    const page = await oneByOne(three());

    await page.click(arrowButton(page, 'Next request'));
    await page.tap('Do it');
    expect(page.calls()).toEqual([]);

    await pass(360);
    await page.tap('Do it');

    expect(page.calls()).toEqual([{ own: 'OPS-2' }]);
  });

  it('move by a swipe of more than 48 points, and not by a shorter one or past an end', async () => {
    const page = await oneByOne(three());

    await swipe(page, 200, 250);
    expect(page.counter()).toBe('1 of 3');
    await swipe(page, 200, 160);
    expect(page.counter()).toBe('1 of 3');
    await swipe(page, 200, 140);
    expect(page.counter()).toBe('2 of 3');
    await swipe(page, 200, 260);

    expect([page.counter(), page.title()]).toEqual(['1 of 3', 'Create OPS-1']);
  });

  it('move by the arrow keys and put the focus on the card that came', async () => {
    const page = await oneByOne(three());
    page.shown().focus();

    await key(page.shown(), 'ArrowRight');
    expect([page.counter(), focus(page)]).toEqual(['2 of 3', 'Create OPS-2']);
    await key(page.shown(), 'ArrowRight');
    await key(page.shown(), 'ArrowRight');
    expect([page.counter(), focus(page)]).toEqual(['3 of 3', 'Create OPS-3']);
    await key(page.shown(), 'ArrowLeft');

    expect([page.counter(), focus(page)]).toEqual(['2 of 3', 'Create OPS-2']);
  });

  it('leave the arrow keys to a text being typed', async () => {
    const page = await oneByOne(three());

    await key(page.shown().querySelector('input')!, 'ArrowRight');

    expect(page.counter()).toBe('1 of 3');
  });

  it('move the focus from an arrow that reached its end to the other one', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1', 'OPS-2')));
    arrowButton(page, 'Next request').focus();

    await page.click(arrowButton(page, 'Next request'));

    expect(focus(page)).toBe('Previous request');
  });

  it('put the focus on the card, never on Do it, after a press and on the card that follows it', async () => {
    const page = await oneByOne(three());
    const yes = page.button('Do it');
    yes.focus();

    await page.click(yes);
    expect(focus(page)).toBe('Create OPS-1');
    await settled();

    expect([page.title(), focus(page)]).toEqual(['Create OPS-2', 'Create OPS-2']);
  });
});

describe('the shown card while the others change', () => {
  it('stays when one before it goes, and takes its own press', async () => {
    const server = three();
    const page = await oneByOne(server);
    await page.click(arrowButton(page, 'Next request'));
    await settled();

    server.end('OPS-1', 'changed', { replaced: true });
    await checked();
    const shown = [page.title(), page.counter()];
    await page.tap('Do it');

    expect(shown).toEqual(['Create OPS-2', '1 of 2']);
    expect(page.calls()).toEqual([{ own: 'OPS-2' }]);
  });

  it('gives way to the next one when it goes itself, which takes no tap for a moment', async () => {
    const server = three();
    const page = await oneByOne(server);
    await page.click(arrowButton(page, 'Next request'));
    await settled();

    server.end('OPS-2', 'changed', { replaced: true });
    await nextCheck(page);
    const shown = [page.title(), page.counter()];
    await page.tap('Do it');
    const early = page.calls();
    await settled();
    await page.tap('Do it');

    expect(shown).toEqual(['Create OPS-3', '2 of 2']);
    expect([early, page.calls()]).toEqual([[], [{ own: 'OPS-3' }]]);
  });

  it('is not skipped when the person swiped to it right after an answer', async () => {
    const page = await oneByOne(three());
    await page.tap('Do it');
    await swipe(page, 300, 100);
    const swiped = page.title();

    await settled();

    expect([swiped, page.title()]).toEqual(['Create OPS-2', 'Create OPS-2']);
  });
});
