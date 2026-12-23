import { describe, expect, it } from 'vitest';
import type { FakeElement } from '../helpers/fakeDom';
import { card, checked, fakeClock, ok, open, settled, pass, world, type CardPage } from '../helpers/cardWorld';

fakeClock();

/** Four that Do all may run and two that need their own yes. */
const mixed = () => [card('OPS-1', 3), card('OPS-2', 4), card('OPS-3', 5), card('OPS-4', 6), card('poll', 7, { kind: 'poll', title: 'Post the poll', doAll: false }), card('pin', 8, { kind: 'pin', title: 'Pin the note', doAll: false })];
const four = () => [card('OPS-1', 3), card('OPS-2', 4), card('OPS-3', 5), card('OPS-4', 6)];

const rows = (page: CardPage): [string, string][] => page.kard().querySelectorAll('.rows li').map((li) => [li.querySelector('.rt')!.textContent, li.getAttribute('data-st')!]);
const foot = (page: CardPage): string[] => page.kard().querySelectorAll('.bfoot button').map((node) => node.textContent);
const ownRow = (page: CardPage): FakeElement | undefined => page.kard().querySelectorAll('button').find((node) => node.classList.contains('own'));
const closedLine = (page: CardPage): string => page.kard().querySelector('.phead .sum')!.textContent;

async function listOf(cards = four()) {
  const server = world(cards);
  const page = await open(server);
  await page.press('Do all');
  return { server, page };
}

describe('four or more cards of a turn', () => {
  it('offer the choice of all at once or one by one', async () => {
    const page = await open(world(mixed()));

    expect([page.kard().querySelector('h3')!.textContent, page.kard().querySelectorAll('.choose button').map((node) => node.textContent)]).toEqual(['6 actions', ['Do all', 'One by one']]);
    expect(page.text()).toContain('Linear, Telegram');
    await page.press('One by one');
    expect([page.title(), page.counter()]).toEqual(['Create OPS-1', '1 of 6']);
  });

  it('list the ones Do all may run and count the others apart', async () => {
    const { page } = await listOf(mixed());

    expect(rows(page)).toEqual([['Create OPS-1', 'waiting'], ['Create OPS-2', 'waiting'], ['Create OPS-3', 'waiting'], ['Create OPS-4', 'waiting']]);
    expect(page.text()).toContain('2 need their own yes');
    expect(foot(page)).toEqual(['Do 4', 'One by one']);
  });

  it('leave a row out and bring it back, and do the rest', async () => {
    const { page } = await listOf();

    await page.press('Leave out: Create OPS-2');
    expect([rows(page)[1], foot(page)]).toEqual([['Create OPS-2', 'left'], ['Do 3', 'One by one']]);
    await page.press('Bring back: Create OPS-2');
    expect([rows(page)[1], foot(page)]).toEqual([['Create OPS-2', 'waiting'], ['Do 4', 'One by one']]);
    await page.press('Leave out: Create OPS-3');
    await page.press('Do 3');

    expect(page.calls()).toEqual([{ cards: ['OPS-1', 'OPS-2', 'OPS-4'] }]);
  });

  it('leave out of the count and of Do all a card with a change typed in its field', async () => {
    const page = await open(world(four()));
    await page.press('One by one');
    await page.type(page.shown().querySelector('input')!, 'Make it Friday');

    await page.press('Do all');
    const drawn = [rows(page), foot(page)];
    await page.press('Do 3');

    expect(drawn).toEqual([[['Create OPS-1', 'queued'], ['Create OPS-2', 'waiting'], ['Create OPS-3', 'waiting'], ['Create OPS-4', 'waiting']], ['Do 3', 'One by one']]);
    expect(page.calls()).toEqual([{ cards: ['OPS-2', 'OPS-3', 'OPS-4'] }]);
  });

  it('keep the way to the cards when every one not left out has a change typed', async () => {
    const page = await open(world(four()));
    await page.press('One by one');
    for (const next of [true, true, true, false]) {
      await page.type(page.shown().querySelector('input')!, 'Make it Friday');
      if (next) await page.press('Next request');
      await settled();
    }

    await page.press('Do all');
    const all = [foot(page), page.button('Do all', page.kard()).disabled];
    await page.press('Leave out: Create OPS-2');

    expect([all, foot(page)]).toEqual([[['Do all', 'One by one'], true], ['Do all', 'One by one']]);
  });

  it('skip everything once every row is left out', async () => {
    const { page } = await listOf();
    for (const name of ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4']) await page.press(`Leave out: Create ${name}`);
    expect(foot(page)).toEqual(['Skip all', 'One by one']);

    await page.press('Skip all');

    expect(page.calls()).toEqual([{ skip: ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'] }]);
  });

  it('skip only the row left out once the others are done', async () => {
    const { page } = await listOf();
    await page.press('Leave out: Create OPS-2');
    await page.press('Do 3');
    await pass(1000);
    expect(foot(page)).toEqual(['Skip 1', 'One by one']);

    await page.press('Skip 1');

    expect(page.calls()).toEqual([{ cards: ['OPS-1', 'OPS-3', 'OPS-4'] }, { skip: ['OPS-2'] }]);
  });

  it.each([
    ['refused', () => ({ status: 503, body: { state: 'busy' } })],
    ['lost', () => Promise.reject(new Error('offline'))],
  ])('stay left out when Skip all was %s, and Skip all skips once more', async (_name, confirm) => {
    const { server, page } = await listOf();
    const names = ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'];
    for (const name of names) await page.press(`Leave out: Create ${name}`);
    server.confirm = confirm;

    await page.press('Skip all');
    const first = [rows(page), foot(page)];
    await checked();
    const later = [rows(page), foot(page)];
    const line = page.kard().querySelector('.rows .rs')!.textContent;
    await page.press('Skip all');

    const left = [names.map((name) => [`Create ${name}`, 'left']), ['Skip all', 'One by one']];
    expect([first, later, line]).toEqual([left, left, 'Not skipped · Operations']);
    expect(page.calls()).toEqual([{ skip: names }, { skip: names }]);
  });

  it('bring a row back as waiting, not as one to try again, after its skip was lost', async () => {
    const { server, page } = await listOf();
    for (const name of ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4']) await page.press(`Leave out: Create ${name}`);
    server.confirm = () => Promise.reject(new Error('offline'));
    await page.press('Skip all');

    await page.press('Bring back: Create OPS-2');
    await checked();

    expect([rows(page)[1], foot(page)]).toEqual([['Create OPS-2', 'waiting'], ['Do 1', 'One by one']]);
    expect(page.calls()).toEqual([{ skip: ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'] }]);
  });

  it('take the own-yes cards one by one after Do all, and then close by themselves', async () => {
    const { page } = await listOf(mixed());

    await page.press('Do 4');
    await pass(1000);
    expect([page.title(), page.counter()]).toEqual(['Post the poll', '1 of 2']);

    await page.tap('Do it');
    await settled();
    await page.tap('Do it');
    await settled();

    expect(page.calls()).toEqual([{ cards: ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'] }, { own: 'poll' }, { own: 'pin' }]);
    expect(closedLine(page)).toBe('6 done');
  });

  it('go back from the first own-yes card to the list', async () => {
    const { page } = await listOf(mixed());
    await page.press('Do 4');
    await pass(1000);

    await page.press('Back to the list');

    expect(rows(page).map(([, state]) => state)).toEqual(['done', 'done', 'done', 'done']);
    expect(ownRow(page)!.textContent).toBe('2 need their own yes');
  });

  it('keep a changed row in the list and count it in the closing line that comes by itself', async () => {
    const { server, page } = await listOf(mixed());
    server.confirm = (body) => ok({ cards: body.own === undefined ? body.cards!.map((id) => ({ id, state: id === 'OPS-2' ? 'changed' : 'done' })) : [{ id: body.own, state: 'done' }] });

    await page.press('Do 4');
    await pass(1000);
    expect(rows(page).map(([, state]) => state)).toEqual(['done', 'changed', 'done', 'done']);

    await page.click(ownRow(page)!);
    await page.tap('Do it');
    await settled();
    await page.tap('Do it');
    await settled();

    expect(closedLine(page)).toBe('5 done, 1 changed');
  });
});
