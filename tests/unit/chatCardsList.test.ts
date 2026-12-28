import { describe, expect, it } from 'vitest';
import type { FakeElement } from '../helpers/fakeDom';
import { card, checked, fakeClock, item, ok, open, settled, pass, world, key, type CardPage } from '../helpers/cardWorld';

fakeClock();

/** Four that Confirm all may run and two that need their own yes. */
const mixed = () => [card('OPS-1', 3), card('OPS-2', 4), card('OPS-3', 5), card('OPS-4', 6), card('poll', 7, { kind: 'poll', title: 'Post the poll', doAll: false, items: [item('Post the poll', { what: 'Post a poll' })] }), card('pin', 8, { kind: 'pin', title: 'Pin the note', doAll: false })];
const four = () => [card('OPS-1', 3), card('OPS-2', 4), card('OPS-3', 5), card('OPS-4', 6)];

const rows = (page: CardPage): [string, string][] => page.kard().querySelectorAll('.rows li').map((li) => [li.querySelector('.rt')!.textContent, li.getAttribute('data-st')!]);
const foot = (page: CardPage): string[] => page.kard().querySelectorAll('.bfoot button').map((node) => node.textContent);
const closedLine = (page: CardPage): string => page.kard().querySelector('.line .sum')!.textContent;

async function listOf(cards = four()) {
  const server = world(cards);
  const page = await open(server);
  return { server, page };
}

const disabled = (page: CardPage): boolean[] => page.kard().querySelectorAll('.bfoot button').map((node) => (node as unknown as { disabled: boolean }).disabled);
const openRow = (page: CardPage, index: number): Promise<void> => page.click(page.kard().querySelectorAll('.rows .rtx')[index]!);
const fieldOfRow = (page: CardPage, index: number): FakeElement => page.kard().querySelectorAll('.rows li')[index]!.querySelector('input')!;

describe('two or more actions of a turn', () => {
  it('open as one list with no summary card in between', async () => {
    const page = await open(world(mixed()));

    expect([page.kard().querySelector('h3')!.textContent, foot(page), page.slides().length]).toEqual(['6 actions', ['Confirm 4', 'Check each', 'Cancel'], 0]);
  });

  it('list the ones that ask first with the others and leave them out of the count', async () => {
    const { page } = await listOf(mixed());

    expect(rows(page).map(([title]) => title)).toEqual(['Create OPS-1', 'Create OPS-2', 'Create OPS-3', 'Create OPS-4', 'Post the poll', 'Pin the note']);
    expect(page.kard().querySelectorAll('.rows .rs').map((node) => node.textContent).slice(3, 5)).toEqual(['New task · Operations', 'Post a poll, asks you first']);
    expect(foot(page)).toEqual(['Confirm 4', 'Check each', 'Cancel']);
  });

  it('say who a new task is for and when it is due', async () => {
    const facts = [{ label: 'Team', value: 'Operations' }, { label: 'Assignee', value: 'Bek' }, { label: 'Due', value: '20 January' }, { label: 'Priority', value: 'High' }];
    const { page } = await listOf([card('OPS-1', 3, { items: [item('Print menus', { facts })] }), card('OPS-2', 4)]);

    expect(page.kard().querySelectorAll('.rows .rs')[0]!.textContent).toBe('New task · Bek · 20 January');
  });

  it.each([
    ['only its assignee', [{ label: 'Assignee', value: 'Bek' }], 'New task · Bek'],
    ['only its due date', [{ label: 'Due', value: '20 January' }], 'New task · 20 January'],
    ['its team when it has neither', [], 'New task · UK Operations'],
  ])('show for a new task %s', async (_name, facts, line) => {
    const { page } = await listOf([card('OPS-1', 3, { items: [item('Print menus', { facts: [{ label: 'Team', value: 'UK Operations' }, ...facts] })] }), card('OPS-2', 4)]);

    expect(page.kard().querySelectorAll('.rows .rs')[0]!.textContent).toBe(line);
  });

  const NOTE = 'the budget, <b>no team</b>';
  it.each([
    ['under its steps', ['Tea', 'Hall'], '.bnote'],
    ['under the words of its only step', ['Tea'], '.slide'],
  ])('say as text what is not on a list card, %s, and no more once it has ended', async (_where, titles, place) => {
    const { server, page } = await listOf([card('list', 3, { kind: 'linear_batch', notIncluded: NOTE, items: titles.map((title) => item(title)) })]);

    expect(page.kard().querySelector(place)!.querySelectorAll('.notin').map((node) => node.textContent)).toEqual([`Not included: ${NOTE}`]);

    server.end('list', 'expired');
    await checked();
    await settled();

    expect(page.kard().querySelectorAll('.notin')).toHaveLength(0);
  });

  it('say it on every one of the actions once each is checked', async () => {
    const { page } = await listOf([card('list', 3, { kind: 'linear_batch', notIncluded: NOTE, items: ['Tea', 'Hall'].map((title) => item(title)) })]);

    await page.press('Check each');

    expect(page.slides().map((slide) => slide.querySelectorAll('.notin').map((node) => node.textContent))).toEqual([[`Not included: ${NOTE}`], [`Not included: ${NOTE}`]]);
  });

  const HALF = [{ what: 'New task in Linear', title: 'Tea', state: 'done' }, { what: 'New task in Linear', title: 'Hall', state: 'unconfirmed' }];
  it.each([
    ['done', undefined, 1],
    ['partly', HALF, 1],
    ['failed', undefined, 1],
    ['unconfirmed', HALF, 1],
    ['unconfirmed', undefined, 0],
    ['skipped', undefined, 0],
  ])('say what was not on a list card that ended %s with the results %j as often as its message does: %i', async (state, results, times) => {
    const { server, page } = await listOf([card('list', 3, { kind: 'linear_batch', notIncluded: NOTE, items: ['Tea', 'Hall'].map((title) => item(title)) })]);

    server.end('list', state, results === undefined ? {} : { results });
    await checked();
    await settled();

    expect(page.kard().querySelectorAll('.notin').map((node) => node.textContent)).toEqual(Array.from({ length: times }, () => `Not included: ${NOTE}`));
  });

  it('say once, where the buttons were, that nobody confirmed them in time', async () => {
    const { server, page } = await listOf([card('list', 3, { kind: 'linear_batch', items: ['Tea', 'Hall'].map((title) => item(title)) })]);

    server.end('list', 'expired');
    await checked();
    await settled();

    expect(page.kard().querySelector('.bfoot')!.textContent).toBe('Not confirmed in time. Nothing was changed.');
  });

  it('do not say that nothing was changed when one of them was done', async () => {
    const { server, page } = await listOf();

    server.end('OPS-1', 'done');
    for (const name of ['OPS-2', 'OPS-3', 'OPS-4']) server.end(name, 'expired');
    await checked();
    await settled();

    expect(page.kard().querySelector('.bfoot')!.textContent).toBe('');
  });

  it('leave a row out and bring it back, and do the rest', async () => {
    const { page } = await listOf();

    await page.press('Leave out: Create OPS-2');
    expect([rows(page)[1], foot(page)]).toEqual([['Create OPS-2', 'left'], ['Confirm 3', 'Check each', 'Cancel']]);
    await page.press('Bring back: Create OPS-2');
    expect([rows(page)[1], foot(page)]).toEqual([['Create OPS-2', 'waiting'], ['Confirm all', 'Check each', 'Cancel']]);
    await page.press('Leave out: Create OPS-3');
    await page.press('Confirm 3');

    expect(page.calls()).toEqual([{ cards: ['OPS-1', 'OPS-2', 'OPS-4'] }]);
  });

  it('switch Confirm and Check each off while a field holds words, and on again once Escape empties it', async () => {
    const { page } = await listOf();
    await openRow(page, 0);
    await page.type(fieldOfRow(page, 0), 'Make it Friday');
    const typed = [foot(page), disabled(page), (page.button('Leave out: Create OPS-2', page.kard()) as unknown as { disabled: boolean }).disabled];
    await openRow(page, 1);
    const still = page.kard().querySelectorAll('.rows input').map((node) => (node as unknown as { value: string }).value);

    await key(fieldOfRow(page, 0), 'Escape');

    expect(typed).toEqual([['Confirm all', 'Check each', 'Cancel'], [true, true, false], false]);
    expect(still).toEqual(['Make it Friday', '']);
    expect(disabled(page)).toEqual([false, false, false]);
    expect(page.calls()).toEqual([]);
  });

  it('are all cancelled at once from the start, with those left out and those that ask first', async () => {
    const { server, page } = await listOf(mixed());
    await page.press('Leave out: Create OPS-2');
    server.confirm = () => new Promise(() => undefined);

    await page.press('Cancel');

    expect(page.calls()).toEqual([{ skip: ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4', 'poll', 'pin'] }]);
    expect([foot(page), disabled(page)]).toEqual([['Confirm 3', 'Check each', 'Cancel'], [true, true, true]]);
  });

  it('have no Cancel while they run', async () => {
    const { server, page } = await listOf();
    server.confirm = () => new Promise(() => undefined);

    await page.press('Leave out: Create OPS-2');
    await page.press('Confirm 3');

    expect(foot(page)).toEqual(['Confirm 3', 'Check each']);
  });

  it('skip everything once every row is left out', async () => {
    const { page } = await listOf();
    for (const name of ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4']) await page.press(`Leave out: Create ${name}`);
    expect(foot(page)).toEqual(['Cancel']);

    await page.press('Cancel');

    expect(page.calls()).toEqual([{ skip: ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'] }]);
  });

  it('keep Check each while a card that asks first is still open, with every row left out', async () => {
    const { page } = await listOf(mixed());
    for (const name of ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4']) await page.press(`Leave out: Create ${name}`);

    expect(foot(page)).toEqual(['Check each', 'Cancel']);
  });

  it('keep the buttons as they were while Cancel is on its way, also beside a card that did not get through', async () => {
    const { server, page } = await listOf(mixed());
    server.confirm = () => ok({ cards: [{ id: 'OPS-1', state: 'failed', again: true }, ...['OPS-2', 'OPS-3', 'OPS-4'].map((id) => ({ id, state: 'done' }))] });
    await page.press('Confirm 4');
    await pass(1000);
    const before = foot(page);
    server.confirm = () => new Promise(() => undefined);

    await page.press('Cancel');

    expect([before, foot(page)]).toEqual([['Try again', 'Check each', 'Cancel'], ['Try again', 'Check each', 'Cancel']]);
  });

  it('say under its row whose part of a task for several people is missing', async () => {
    const { server, page } = await listOf();
    server.confirm = () => ok({ cards: [{ id: 'OPS-1', state: 'failed', again: true, half: { identifier: 'OPS-101', missing: ['Nodira', 'Farrux'] } }, ...['OPS-2', 'OPS-3', 'OPS-4'].map((id) => ({ id, state: 'done' }))] });
    await page.press('Confirm all');
    await pass(1000);

    await openRow(page, 0);

    expect(page.kard().querySelector('.whyt p')!.textContent).toBe('Not everyone has OPS-101. Missing: Nodira, Farrux.');
  });

  it('skip only the row left out once the others are done', async () => {
    const { page } = await listOf();
    await page.press('Leave out: Create OPS-2');
    await page.press('Confirm 3');
    await pass(1000);
    expect(foot(page)).toEqual(['Cancel']);

    await page.press('Cancel');

    expect(page.calls()).toEqual([{ cards: ['OPS-1', 'OPS-3', 'OPS-4'] }, { skip: ['OPS-2'] }]);
  });

  it.each([
    ['refused', () => ({ status: 503, body: { state: 'busy' } })],
    ['lost', () => Promise.reject(new Error('offline'))],
  ])('stay left out when Cancel was %s, and Cancel skips once more', async (_name, confirm) => {
    const { server, page } = await listOf();
    const names = ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'];
    for (const name of names) await page.press(`Leave out: Create ${name}`);
    server.confirm = confirm;

    await page.press('Cancel');
    const first = [rows(page), foot(page)];
    await checked();
    const later = [rows(page), foot(page)];
    const line = page.kard().querySelector('.rows .rs')!.textContent;
    await page.press('Cancel');

    const left = [names.map((name) => [`Create ${name}`, 'left']), ['Cancel']];
    expect([first, later, line]).toEqual([left, left, 'Not skipped · Left out']);
    expect(page.calls()).toEqual([{ skip: names }, { skip: names }]);
  });

  it('bring a row back as waiting, not as one to try again, after its skip was lost', async () => {
    const { server, page } = await listOf();
    for (const name of ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4']) await page.press(`Leave out: Create ${name}`);
    server.confirm = () => Promise.reject(new Error('offline'));
    await page.press('Cancel');

    await page.press('Bring back: Create OPS-2');
    await checked();

    expect([rows(page)[1], foot(page)]).toEqual([['Create OPS-2', 'waiting'], ['Confirm 1', 'Check each', 'Cancel']]);
    expect(page.calls()).toEqual([{ skip: ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'] }]);
  });

  it('take the own-yes cards one by one after Confirm all, and then close by themselves', async () => {
    const { page } = await listOf(mixed());

    await page.press('Confirm 4');
    await pass(1000);
    expect([page.title(), page.counter()]).toEqual(['Post the poll', '1 of 2']);

    await page.tap('Do it');
    await settled();
    await page.tap('Do it');
    await settled();

    expect(page.calls()).toEqual([{ cards: ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'] }, { own: 'poll' }, { own: 'pin' }]);
    expect(closedLine(page)).toBe('6 actions done');
  });

  it('go back from the first card that asks first to the list', async () => {
    const { page } = await listOf(mixed());
    await page.press('Confirm 4');
    await pass(1000);

    await page.press('Show list');

    expect(rows(page).map(([, state]) => state)).toEqual(['done', 'done', 'done', 'done', 'waiting', 'waiting']);
    expect(foot(page)).toEqual(['Check each', 'Cancel']);
  });

  it('keep a changed row in the list and count it in the closing line that comes by itself', async () => {
    const { server, page } = await listOf(mixed());
    server.confirm = (body) => ok({ cards: body.own === undefined ? body.cards!.map((id) => ({ id, state: id === 'OPS-2' ? 'changed' : 'done' })) : [{ id: body.own, state: 'done' }] });

    await page.press('Confirm 4');
    await pass(1000);
    expect(rows(page).map(([, state]) => state)).toEqual(['done', 'changed', 'done', 'done', 'waiting', 'waiting']);

    await page.press('Check each');
    await page.tap('Do it');
    await settled();
    await page.tap('Do it');
    await settled();

    expect(closedLine(page)).toBe('5 actions done, 1 changed meanwhile');
  });
});
