import { describe, expect, it } from 'vitest';
import type { FakeElement } from '../helpers/fakeDom';
import { card, cardRow, cardsNamed, checked, fakeClock, item, ok, oneByOne, open, pass, row, SEND, settled, world, type Card, type CardPage, type World } from '../helpers/cardWorld';

// A card and the new version that takes its place: what ties the two, and what of the old one goes over to the new one.

fakeClock();

const steps = () => [item('Pay the deposit'), item('Print posters'), item('Send the call')];
const batch = (name = 'b', messageId = 3, items = steps()) => card(name, messageId, { kind: 'linear_batch', title: 'Tasks in Linear', items });
/** A card as the server tells it once another took its place; without `replacedBy` after a restart. */
const gave = (old: Card, replacedBy?: string) => ({ id: old.id, messageId: old.messageId, kind: old.kind, state: 'changed', replaced: true as const, ...(replacedBy === undefined ? {} : { replacedBy }) });
const rows = (page: CardPage, index = 0): [string, string][] => page.kard(index).querySelectorAll('.rows li').map((li) => [li.querySelector('.rt')!.textContent, li.getAttribute('data-st')!]);
/** What each deck holds, as a list or as one card. */
const titles = (page: CardPage): string[][] => page.decks().map((_, index) => page.kard(index).querySelectorAll('.rt, h3').map((node) => node.textContent));
const foot = (page: CardPage, index = 0): [string, boolean][] => page.kard(index).querySelectorAll('.bfoot button').map((node) => [node.textContent, node.disabled]);
const sent = (page: CardPage) => page.requests.filter((request) => request.path === SEND).map((request) => {
  const { text, reply, change, files } = request.body as { text: string; reply?: unknown; change?: string; files?: unknown };
  return { text, reply, change, ...(files === undefined ? {} : { files }) };
});
const answer = (id: number) => ok({ question: { id, at: `2026-03-10T10:00:${id}.000Z` }, answer: { id: id + 1, at: `2026-03-10T10:00:${id + 1}.000Z`, markdown: 'Changed.' } });
/** Opens a row of the list, types into its field and sends the words. */
const change = async (page: CardPage, index: number, words: string): Promise<void> => {
  await page.click(page.kard().querySelectorAll('.rows .rtx')[index]!);
  const field: FakeElement = page.kard().querySelectorAll('.rows li')[index]!.querySelector('input')!;
  await page.type(field, words);
  await page.click(field.closest('form')!.querySelector('.snd')!);
};
/** The answer to the send at `index`, kept under the rows `id` and `id + 1`, with the cards as they stand after it. */
const answered = async (server: World, index: number, id: number, cards: World['cards'][string]): Promise<void> => {
  server.cards.main = cards;
  server.rows.main = [...server.rows.main!, row(id, 'user', 'A change'), row(id + 1, 'rais', 'Changed.'), cardRow(id + 2)];
  server.changed();
  await server.sends[index]!.finish(answer(id));
};

describe('a card that was replaced', () => {
  it('gives its place to the card it names, whatever else came with it and of whatever kind', async () => {
    const [first, second] = cardsNamed('OPS-1', 'OPS-2') as [Card, Card];
    const server = world([first, second]);
    const page = await open(server);
    await change(page, 0, 'Make it a comment');

    await answered(server, 0, 11, [gave(first, 'NEW'), second, card('OTHER', 13), card('NEW', 14, { kind: 'add_comment' })]);
    await checked();

    expect(titles(page)).toEqual([['Create NEW', 'Create OPS-2'], ['Create OTHER']]);
  });

  it('goes without a new version when the server no longer knows it, and the new card is one of its own', async () => {
    const [first, second] = cardsNamed('OPS-1', 'OPS-2') as [Card, Card];
    const server = world([first, second]);
    const page = await open(server);
    await change(page, 0, 'Friday');

    await answered(server, 0, 11, [gave(first), second, card('NEW', 13)]);
    await checked();

    expect(titles(page)).toEqual([['Create OPS-2'], ['Create NEW']]);
  });

  it('gives its place and the steps left out to the last of several versions', async () => {
    const server = world([batch()]);
    const page = await open(server);
    await page.press('Leave out: Pay the deposit');

    server.cards.main = [gave(batch(), 'b2'), gave(batch('b2', 6), 'b3'), batch('b3', 9)];
    server.changed();
    await checked();

    expect([page.decks().length, rows(page)]).toEqual([1, [['Pay the deposit', 'left'], ['Print posters', 'waiting'], ['Send the call', 'waiting']]]);
  });
});

describe('a card that ran after a change of it brought nothing new', () => {
  it('stays as done, and the next card stands by itself with nothing left out', async () => {
    const server = world([batch()]);
    const page = await open(server);
    await page.press('Leave out: Pay the deposit');
    await change(page, 1, 'Which size is it?');
    await server.sends[0]!.finish(answer(4));
    server.rows.main = [...server.rows.main!, row(4, 'user', 'A change'), row(5, 'rais', 'Changed.')];
    server.changed();
    await checked();
    await page.press('Do 2');
    await settled();

    server.cards.main = [...server.cards.main!.map(({ id, messageId, kind }) => ({ id, messageId, kind, state: 'done' })), batch('n', 9, [item('Pay the deposit'), item('Book the hall')])];
    server.rows.main = [...server.rows.main, row(7, 'user', 'Now the hall'), row(8, 'rais', 'Here.'), cardRow(9)];
    server.changed();
    await checked();

    expect(page.decks().length).toBe(2);
    expect(page.text(0)).toContain('2 tasks created in Linear');
    expect(rows(page, 1)).toEqual([['Pay the deposit', 'waiting'], ['Book the hall', 'waiting']]);
  });
});

describe('a second change of a card that was replaced meanwhile', () => {
  it('goes out for the new version, which takes no press until it is answered', async () => {
    const server = world([batch()]);
    const page = await open(server);
    await change(page, 1, 'Make it 300');
    await change(page, 2, 'Friday');
    await answered(server, 0, 4, [gave(batch(), 'b2'), batch('b2', 6)]);
    await checked();
    await settled();
    const during = foot(page);

    await answered(server, 1, 7, [gave(batch(), 'b2'), gave(batch('b2', 6), 'b3'), batch('b3', 9)]);
    await checked();
    await settled();

    expect(sent(page)).toEqual([
      { text: 'Print posters: Make it 300', reply: { messageId: 3 }, change: 'b' },
      { text: 'Send the call: Friday', reply: { messageId: 6 }, change: 'b2' },
    ]);
    expect(during).toEqual([['One by one', false]]);
    expect(foot(page)).toEqual([['Do all 3', false], ['One by one', false]]);
  });

  /** The change of the card failed with `reply`, and the card was replaced after that. */
  const failed = async (reply: Parameters<World['sends'][number]['finish']>[0]): Promise<CardPage> => {
    const server = world([batch()]);
    const page = await open(server);
    await change(page, 1, 'Make it 300');
    await server.sends[0]!.finish(reply);
    server.cards.main = [gave(batch(), 'b2'), batch('b2', 6)];
    server.changed();
    await checked();
    await settled();
    return page;
  };

  it('holds the new version while it stands as not sent, and is tried again for it', async () => {
    const page = await failed({ status: 503, body: { state: 'busy', reason: 'crowded' } });
    const held = foot(page);

    await page.click(page.find('[data-action="retry"]', page.msgs));

    expect(held).toEqual([['One by one', false]]);
    expect(sent(page)[1]).toEqual({ text: 'Print posters: Make it 300', reply: { messageId: 6 }, change: 'b2' });
  });

  it('is tried again word for word when the first send may be stored', async () => {
    const page = await failed({ status: 0, body: null });
    const held = foot(page);

    await page.click(page.find('[data-action="retry"]', page.msgs));

    expect(held).toEqual([['One by one', false]]);
    expect(sent(page)[1]).toEqual({ text: 'Print posters: Make it 300', reply: { messageId: 3 }, change: 'b' });
  });

  it('goes out for the new version from the message field it was taken back to', async () => {
    const server = world([batch()]);
    const page = await open(server);
    await page.type(page.byId('text'), 'What is left?');
    await page.click(page.byId('go'));
    await change(page, 1, 'Make it 300');
    await page.click(page.find('[data-action="waiting-edit"]', page.byId('waiting')));
    await answered(server, 0, 4, [gave(batch(), 'b2'), batch('b2', 6)]);
    await checked();
    await settled();
    const held = foot(page);

    await page.click(page.byId('go'));

    expect(held).toEqual([['One by one', false]]);
    expect(sent(page)[1]).toEqual({ text: 'Print posters: Make it 300', reply: { messageId: 6 }, change: 'b2' });
  });
});

describe('a tap as a card joins the deck on screen', () => {
  it.each([
    ['takes the place of another', (server: World, [first, second]: [Card, Card]) => [gave(first, 'NEW'), second, card('NEW', 5)], 'Do all 2', ['NEW', 'OPS-2']],
    ['comes on top', (server: World, [first, second]: [Card, Card]) => [first, second, card('NEW', 5)], 'Do all 3', ['OPS-1', 'OPS-2', 'NEW']],
  ])('does nothing for a moment in the list when it %s', async (_name, next, name, ids) => {
    const cards = cardsNamed('OPS-1', 'OPS-2') as [Card, Card];
    const server = world(cards);
    const page = await open(server);
    server.cards.main = next(server, cards);
    server.rows.main = [...server.rows.main!, cardRow(5)];
    server.changed();
    const came = (): boolean => page.kard().querySelectorAll('.rt').some((node) => node.textContent === 'Create NEW');
    for (let waited = 0; waited < 5000 && !came(); waited += 50) await pass(50);

    await page.press(name);
    const early = page.calls();
    await settled();
    await page.press(name);

    expect([early, page.calls()]).toEqual([[], [{ cards: ids }]]);
  });
});

describe('the steps of a card whose change is on its way', () => {
  it('stay in the new version when the change was for one that was skipped', async () => {
    const server = world([batch()]);
    const page = await oneByOne(server);
    await page.tap('Skip');
    await settled();
    await page.press('Previous request');
    await settled();
    await page.type(page.shown().querySelector('input')!, 'Make it 300');
    await page.click(page.button('Send the change'));
    const field = page.shown().querySelector('input')!.value;
    await page.press('Show list');
    const during = rows(page).map(([, state]) => state);

    await answered(server, 0, 4, [gave(batch(), 'b2'), batch('b2', 6)]);
    await checked();
    await settled();

    expect([field, during]).toEqual(['', ['queued', 'queued', 'queued']]);
    expect(rows(page).map(([, state]) => state)).toEqual(['waiting', 'waiting', 'waiting']);
  });

  it('are neither left out nor brought back until it is answered', async () => {
    const server = world([batch()]);
    const page = await open(server);
    await page.press('Leave out: Pay the deposit');
    await change(page, 1, 'Make it 300');

    await page.press('Bring back: Pay the deposit');
    await page.press('Leave out: Send the call');
    const during = rows(page).map(([, state]) => state);
    await answered(server, 0, 4, [batch()]);
    await checked();
    await page.press('Bring back: Pay the deposit');

    expect(during).toEqual(['left', 'queued', 'queued']);
    expect(rows(page).map(([, state]) => state)).toEqual(['waiting', 'waiting', 'waiting']);
  });

  it('send no skip of the card when each of them is skipped', async () => {
    const server = world([batch()]);
    const page = await oneByOne(server);
    await page.tap('Skip');
    await settled();
    await page.tap('Skip');
    await settled();
    await page.type(page.shown().querySelector('input')!, 'Make it Friday');
    await page.click(page.button('Send the change'));

    await page.tap('Skip');
    await settled();

    expect([page.calls(), page.button('Skip').disabled]).toEqual([[], true]);
  });
});
