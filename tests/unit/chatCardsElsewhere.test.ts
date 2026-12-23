import { describe, expect, it } from 'vitest';
import { cardsNamed, checked, fakeClock, oneByOne, open, settled, world, type CardPage } from '../helpers/cardWorld';

fakeClock();

/** The word and the line under it on the first card, and its buttons. */
const first = (page: CardPage): unknown[] => {
  const slide = page.slides()[0]!;
  return [slide.querySelector('.outcome b')?.textContent, slide.querySelector('.outcome small')?.textContent, slide.querySelectorAll('button').map((node) => node.textContent)];
};

describe('a card decided in Telegram meanwhile', () => {
  it.each([
    ['done', 'Done', undefined],
    ['skipped', 'Skipped', undefined],
    ['expired', 'Expired', 'Nothing was changed'],
    ['changed', 'Changed meanwhile', 'Left as it is'],
    ['partly', 'Partly done', 'Only some changes were made'],
    ['unconfirmed', 'Not confirmed', 'It may be done already'],
  ])('reads as the server says it ended: %s', async (state, word, small) => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);

    server.end('OPS-1', state);
    await checked();

    expect(first(page)).toEqual([word, small, []]);
  });

  it('is not judged by a last line of its message that looks like an end', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);

    server.rows.main = server.rows.main!.map((entry) => (entry.id === 3 ? { ...entry, markdown: `${entry.markdown}\n✅ Created OPS-1.` } : entry));
    server.end('OPS-1', 'expired');
    await checked();

    expect(first(page)).toEqual(['Expired', 'Nothing was changed', []]);
  });

  it('takes the end the server settles on after a first one', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);
    server.end('OPS-1', 'unconfirmed');
    await checked();

    server.end('OPS-1', 'partly');
    await checked();

    expect(first(page)).toEqual(['Partly done', 'Only some changes were made', []]);
  });

  it('is no longer waiting when it ended too long ago for the server to say how', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);

    server.forget('OPS-1');
    await checked();

    expect(first(page)).toEqual(['No longer waiting', 'It ended a while ago', []]);
  });

  it('stays the message it is for a page that opens after its end', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.end('OPS-1', 'done');

    const page = await oneByOne(server);

    expect([page.msgs.querySelectorAll('.kard').length, page.msgs.textContent.includes('Card 3')]).toEqual([0, true]);
  });

  it('gives way to the next card still waiting, and takes no press any more', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);

    server.end('OPS-1', 'done');
    await checked();
    await settled();

    expect([page.title(), page.counter()]).toEqual(['Create OPS-2', '2 of 2']);
    expect(page.calls()).toEqual([]);
  });

  it('leaves the deck when a newer card replaced it', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);

    server.end('OPS-1', 'changed', { replaced: true });
    await checked();

    expect([page.slides().length, page.title(), page.counter()]).toEqual([1, 'Create OPS-2', undefined]);
  });
});

describe('a card the server tells only by its state', () => {
  const bare = (state: string) => ({ id: 'OPS-1', messageId: 3, kind: 'create_issue', state });

  it('is still at work while it runs, and its end is told when it comes', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await open(server);

    server.cards.main = [bare('running')];
    server.changed();
    await checked();
    const running = [page.title(), page.button('Do it').getAttribute('aria-busy'), [...page.said]];
    server.end('OPS-1', 'done');
    await checked();
    await settled();

    expect(running).toEqual(['Create OPS-1', 'true', []]);
    expect(page.text()).toBe('1 task created in Linear');
  });

  it('can still be pressed while it waits', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await open(server);
    server.cards.main = [bare('waiting')];
    server.changed();
    await checked();

    await page.tap('Do it');

    expect(page.calls()).toEqual([{ own: 'OPS-1' }]);
  });

  it('is not shown as a new card', async () => {
    const server = world(cardsNamed('OPS-2'));
    const page = await open(server);

    server.cards.main = [...server.cards.main!, { ...bare('running'), id: 'OPS-9', messageId: 4 }];
    server.changed();
    await checked();

    expect([page.decks().length, page.slides().length, page.title()]).toEqual([1, 1, 'Create OPS-2']);
  });
});
