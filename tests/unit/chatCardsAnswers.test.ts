import { describe, expect, it } from 'vitest';
import { card, cardsNamed, checked, fakeClock, ok, open, pass, settled, world, type CardPage, type Result, type World } from '../helpers/cardWorld';
import type { Reply } from '../helpers/miniApp';

fakeClock();

/** A press of the single card, answered with one result. */
async function answered(result: Omit<Result, 'id'>, cards = cardsNamed('OPS-1')) {
  const server = world(cards);
  server.confirm = () => ok({ cards: [{ id: cards[0]!.id, ...result }] });
  const page = await open(server);
  await page.tap('Do it');
  return { server, page };
}

const outcome = (page: CardPage): (string | undefined)[] => [page.shown().querySelector('.outcome b')?.textContent, page.shown().querySelector('.outcome small')?.textContent];
const controls = (page: CardPage): string[] => page.shown().querySelectorAll('.answer button').map((node) => node.textContent);

describe('what a press of a card can answer', () => {
  it.each([
    ['done', { state: 'done' }, 'Done', undefined, []],
    ['skipped', { state: 'skipped' }, 'Skipped', undefined, []],
    ['partly', { state: 'partly' }, 'Partly done', 'Only some changes were made', []],
    ['unconfirmed', { state: 'unconfirmed' }, 'Not confirmed', 'It may be done already', []],
    ['failed', { state: 'failed' }, 'Not done', 'Nothing was changed', ['Ask Rais again']],
    ['failed and still waiting', { state: 'failed', again: true }, 'Not done', 'It did not get through', ['Try again']],
    ['changed', { state: 'changed' }, 'Changed meanwhile', 'Left as it is', []],
    ['refused', { state: 'refused' }, 'Not run', 'It cannot be run here', []],
  ])('shows a card answered %s', async (_name, result, word, small, buttons) => {
    const { page } = await answered(result);

    expect([outcome(page), controls(page)]).toEqual([[word, small], buttons]);
  });

  it('tells the reader to press in Telegram for a refused saved fact', async () => {
    const { page } = await answered({ state: 'refused' }, [card('fact', 3, { kind: 'save_fact', doAll: false })]);

    expect(outcome(page)).toEqual(['Not run', 'Press it in Telegram']);
  });

  it('keeps a card that did not go through in view, and lets Try again press it once more', async () => {
    const { server, page } = await answered({ state: 'failed', again: true });
    await settled();
    server.confirm = () => ok({ cards: [{ id: 'OPS-1', state: 'done' }] });

    await page.tap('Try again');

    expect(page.calls()).toEqual([{ own: 'OPS-1' }, { own: 'OPS-1' }]);
    expect(outcome(page)).toEqual(['Done', undefined]);
  });

  it('asks again with the next check about a card that is still running', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = () => ok({ cards: [{ id: 'OPS-1', state: 'running' }] });
    const page = await open(server);

    await page.tap('Do it');
    expect(page.button('Do it').disabled).toBe(true);
    server.confirm = () => ok({ cards: [{ id: 'OPS-1', state: 'done' }] });
    await checked();

    expect(page.calls()).toEqual([{ own: 'OPS-1' }, { own: 'OPS-1' }]);
    await settled();
    expect(page.kard().querySelector('.line .sum')!.textContent).toBe('Create OPS-1');
  });

  it.each([
    ['a network failure', () => Promise.reject(new Error('offline'))],
    ['a gateway that gave up waiting', (): Reply => ({ status: 504, body: null })],
  ])('is not confirmed after %s, and offers no press', async (_name, confirm) => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = confirm;
    const page = await open(server);

    await page.tap('Do it');

    expect([outcome(page), controls(page)]).toEqual([['Not confirmed', 'It may be done already'], []]);
  });

  it.each([
    ['done', (server: World) => server.end('OPS-1', 'done'), ['Done', undefined], []],
    ['still waiting', () => undefined, ['Not done', 'It did not get through'], ['Try again']],
    ['no longer told of', (server: World) => server.forget('OPS-1'), ['Not confirmed', 'It may be done already'], []],
  ] as const)('is settled by the next check after a lost answer: %s', async (_name, change, word, buttons) => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    server.confirm = () => Promise.reject(new Error('offline'));
    const page = await open(server);
    await page.tap('Do it');

    change(server);
    await pass(1600);

    expect([outcome(page), controls(page)]).toEqual([word, buttons]);
  });

  it('offers Try again after a busy server', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = (): Reply => ({ status: 503, body: { state: 'busy' } });
    const page = await open(server);

    await page.tap('Do it');

    expect([outcome(page), controls(page)]).toEqual([['Not done', 'It did not get through'], ['Try again']]);
  });

  it('closes the page when the reader may not press any more', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = () => ({ status: 403, body: { state: 'denied' } });
    const page = await open(server);

    await page.tap('Do it');

    expect([page.msgs.textContent, page.decks().length]).toEqual(['This chat isn’t available to you.', 0]);
  });
});
