import { describe, expect, it } from 'vitest';
import { card, cardsNamed, checked, fakeClock, item, ok, pass, settled, world, type CardPage, type Result, type World, oneByOne } from '../helpers/cardWorld';
import type { Reply } from '../helpers/miniApp';

fakeClock();

/** A press of the single card, answered with one result. */
async function answered(result: Omit<Result, 'id'>, cards = cardsNamed('OPS-1')) {
  const server = world(cards);
  server.confirm = () => ok({ cards: [{ id: cards[0]!.id, ...result }] });
  const page = await oneByOne(server);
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

  it('opens the share sheet from a card that made an invite, with the link in no part of the page', async () => {
    const server = world([card('invite', 3, { kind: 'invite_person', doAll: false })]);
    const share = 'https://t.me/share/url?url=secret-code';
    server.confirm = () => ok({ cards: [{ id: 'invite', state: 'done', invite: { link: 'https://t.me/RaisBot?start=secret-code', text: 'Join UzSU Germany', share } }] });
    const page = await oneByOne(server);
    const opened: string[] = [];
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openTelegramLink: (url: string) => opened.push(url) });

    await page.tap('Create link');
    await page.tap('Share link');

    const written = page.doc.body.querySelectorAll('a, button, input').flatMap((node) => [node.getAttribute('href'), node.getAttribute('data-id'), node.getAttribute('value')]);
    expect([opened, [page.doc.body.textContent, ...written].filter((held) => held?.includes('secret-code'))]).toEqual([[share], []]);
  });

  const deletion = card('gone', 3, { kind: 'delete_tasks', doAll: false, title: 'Delete "Order the banners"?', items: [item('Delete "Order the banners"?', { what: 'Delete in Linear' })] });

  it('asks Delete or Cancel on a card that deletes a task, then offers Undo for a minute', async () => {
    const server = world([deletion]);
    server.confirm = (body) => ok({ cards: [{ id: 'gone', state: 'done', ...('undo' in body ? {} : { undo: true }) }] });
    const page = await oneByOne(server);
    expect(controls(page).filter(Boolean)).toEqual(['Delete', 'Cancel']);

    await page.tap('Delete');
    await settled();
    await page.press('Undo');
    await settled();

    expect(page.calls()).toEqual([{ own: 'gone' }, { undo: 'gone' }]);
    expect([page.text(), page.kard().querySelectorAll('button').map((node) => node.textContent)]).toEqual(['Task restored', []]);
  });

  it('says that Undo brought back only a part and keeps Undo, and shows all of it back once it was taken back in Telegram', async () => {
    const server = world([deletion]);
    server.confirm = (body) => ok({ cards: [{ id: 'gone', ...('undo' in body ? { state: 'failed', restored: 'part', undo: true } : { state: 'done', undo: true }) }] });
    const page = await oneByOne(server);
    const offered = (): string[] => page.kard().querySelectorAll('button').map((node) => node.textContent);

    await page.tap('Delete');
    await settled();
    await pass(30_000);
    await page.press('Undo');
    await settled();

    expect([page.text(), offered()]).toEqual(['Restored, but not every partUndo', ['Undo']]);
    // The minute runs from the press that brought a part back.
    await pass(40_000);
    expect(offered()).toEqual(['Undo']);

    server.end('gone', 'done', { restored: 'all' });
    await checked();

    expect([page.text(), offered()]).toEqual(['Task restored', []]);
  });

  it('takes the Undo of a deleted task away after its minute', async () => {
    const server = world([deletion]);
    server.confirm = () => ok({ cards: [{ id: 'gone', state: 'done', undo: true }] });
    const page = await oneByOne(server);
    const offered = (): string[] => page.kard().querySelectorAll('button').map((node) => node.textContent);

    await page.tap('Delete');
    await settled();
    expect(offered()).toEqual(['Undo']);
    await pass(55_000);

    expect([offered(), page.text()]).toEqual([[], 'Task deleted']);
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
    const page = await oneByOne(server);

    await page.tap('Do it');
    expect(page.button('Do it').disabled).toBe(true);
    server.confirm = () => ok({ cards: [{ id: 'OPS-1', state: 'done' }] });
    await checked();

    expect(page.calls()).toEqual([{ own: 'OPS-1' }, { own: 'OPS-1' }]);
    await settled();
    expect(page.kard().querySelector('.line .sum')!.textContent).toBe('1 task created in Linear');
  });

  it('keeps the nodes of a card at work while the checks bring nothing new', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = () => ok({ cards: [{ id: 'OPS-1', state: 'running' }] });
    const page = await oneByOne(server);
    await page.tap('Do it');
    server.cards.main = [card('OPS-1', 3, { state: 'running' })];
    server.changed();
    const before = page.shown().querySelector('.field');

    await checked();
    await checked();

    expect(page.calls().length).toBeGreaterThan(1);
    expect(page.shown().querySelector('.field') === before).toBe(true);
    expect(page.button('Do it').getAttribute('aria-busy')).toBe('true');
  });

  it('shows Skip at work between the checks of a skip', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = () => ok({ cards: [{ id: 'OPS-1', state: 'running' }] });
    const page = await oneByOne(server);

    await page.tap('Skip');

    expect(['Do it', 'Skip'].map((name) => page.button(name).getAttribute('aria-busy'))).toEqual([null, 'true']);
  });

  it.each([
    ['a network failure', () => Promise.reject(new Error('offline'))],
    ['a gateway that gave up waiting', (): Reply => ({ status: 504, body: null })],
  ])('is not confirmed after %s, and offers no press', async (_name, confirm) => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = confirm;
    const page = await oneByOne(server);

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
    const page = await oneByOne(server);
    await page.tap('Do it');

    change(server);
    await pass(1600);

    expect([outcome(page), controls(page)]).toEqual([word, buttons]);
  });

  it('offers Try again after a busy server', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = (): Reply => ({ status: 503, body: { state: 'busy' } });
    const page = await oneByOne(server);

    await page.tap('Do it');

    expect([outcome(page), controls(page)]).toEqual([['Not done', 'It did not get through'], ['Try again']]);
  });

  it('closes the page when the reader may not press any more', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = () => ({ status: 403, body: { state: 'denied' } });
    const page = await oneByOne(server);

    await page.tap('Do it');

    expect([page.msgs.textContent, page.decks().length]).toEqual(['This chat isn’t available to you.', 0]);
  });
});

const LOST = () => Promise.reject(new Error('offline'));
const NOT_THROUGH: [string, () => Reply | Promise<Reply>][] = [
  ['refused by a busy server', () => ({ status: 503, body: { state: 'busy' } })],
  ['answered as still waiting', () => ok({ cards: [{ id: 'OPS-1', state: 'failed', again: true }] })],
  ['answered as not allowed', () => ok({ cards: [{ id: 'OPS-1', state: 'refused' }] })],
  ['lost on the way', LOST],
];

describe('a skip that did not get through', () => {
  it.each(NOT_THROUGH)('leaves the card waiting when it was %s, also after the next check, and Skip skips once more', async (_name, confirm) => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = confirm;
    const page = await oneByOne(server);
    const seen = () => [page.shown().querySelector('.unskipped')?.textContent, controls(page), page.button('Do it').disabled];

    await page.tap('Skip');
    const first = seen();
    await checked();
    const later = seen();
    await page.tap('Skip');

    const waiting = ['Not skipped. It did not get through.', ['', 'Do it', 'Skip'], false];
    expect([first, later]).toEqual([waiting, waiting]);
    expect(page.calls()).toEqual([{ skip: ['OPS-1'] }, { skip: ['OPS-1'] }]);
  });

  it('is read out', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = LOST;
    const page = await oneByOne(server);

    await page.tap('Skip');

    expect(page.said.at(-1)).toBe('Create OPS-1, not skipped');
  });

  it.each([
    ['skipped', (server: World) => server.end('OPS-1', 'skipped'), 'Skipped'],
    ['no longer told of', (server: World) => server.forget('OPS-1'), 'No longer waiting'],
  ] as const)('gives way to what the next check says: %s', async (_name, change, word) => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    server.confirm = LOST;
    const page = await oneByOne(server);
    await page.tap('Skip');

    change(server);
    await pass(1600);

    expect(outcome(page)[0]).toBe(word);
  });

  it('says nothing of the skip any more once Do it is pressed', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = LOST;
    const page = await oneByOne(server);
    await page.tap('Skip');

    server.confirm = () => new Promise<Reply>(() => undefined);
    await page.tap('Do it');

    expect(page.text()).not.toContain('Not skipped');
    expect(page.calls()).toEqual([{ skip: ['OPS-1'] }, { own: 'OPS-1' }]);
  });
});
