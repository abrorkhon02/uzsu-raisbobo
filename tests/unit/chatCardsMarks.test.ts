import { describe, expect, it } from 'vitest';
import { createChat, type ChatApi } from '../../site/chat/assets/chat.js';
import type { FakeElement } from '../helpers/fakeDom';
import { card, cardRow, cardsNamed, checked, fakeClock, held, item, ok, open, row, SEND, settled, turn, world, type CardPage, type World } from '../helpers/cardWorld';

// The marks on the steps of a list card: what holds them back, what sends them, and what a correction keeps of them.

fakeClock();

const steps = () => [item('Pay the deposit'), item('Print posters'), item('Send the call')];
const batch = (extra = {}) => card('b', 3, { kind: 'linear_batch', title: '3 tasks in Linear', items: steps(), ...extra });
const rows = (page: CardPage): [string, string][] => page.kard().querySelectorAll('.rows li').map((li) => [li.querySelector('.rt')!.textContent, li.getAttribute('data-st')!]);
const foot = (page: CardPage): [string, boolean][] => page.kard().querySelectorAll('.bfoot button').map((node) => [node.textContent, node.disabled]);
/** The buttons under the field of the shown step that can be seen, and those of them that take a tap. */
const buttons = (page: CardPage): FakeElement[] => page.shown().querySelectorAll('.answer button').filter((node) => !node.classList.contains('snd') && !node.hidden);
const seen = (page: CardPage): string[] => buttons(page).map((node) => node.textContent);
const live = (page: CardPage): string[] => buttons(page).filter((node) => !node.disabled).map((node) => node.textContent);
const sent = (page: CardPage): string[] => page.requests.filter((request) => request.path === SEND).map((request) => (request.body as { text: string }).text);
const step = async (page: CardPage, name: string): Promise<void> => {
  await page.tap(name);
  await settled();
};
const back = async (page: CardPage): Promise<void> => {
  await page.press('Previous request');
  await settled();
};
/** Opens a row of the list, types into its field and sends the words. */
const change = async (page: CardPage, index: number, words: string): Promise<void> => {
  await page.click(page.kard().querySelectorAll('.rows .rtx')[index]!);
  const field: FakeElement = page.kard().querySelectorAll('.rows li')[index]!.querySelector('input')!;
  await page.type(field, words);
  await page.click(field.closest('form')!.querySelector('.snd')!);
};
const ANSWER = ok({ question: { id: 4, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 5, at: '2026-03-10T10:00:02.000Z', markdown: 'Changed.' } });
/** The answer to the change of the card `b` comes, with a new version of it that holds `items`. */
const corrected = async (server: World, items: ReturnType<typeof steps>): Promise<void> => {
  const old = { id: 'b', messageId: 3, kind: 'linear_batch', state: 'changed', replaced: true as const, replacedBy: 'b2' };
  server.cards.main = [old, card('b2', 6, { kind: 'linear_batch', title: 'Tasks in Linear', items })];
  server.rows.main = [...server.rows.main!, row(4, 'user', 'A change'), row(5, 'rais', 'Changed.'), cardRow(6)];
  server.changed();
  await server.sends[0]!.finish(ANSWER);
  await checked();
  await settled();
};
/** The answer to the change comes and brings no new card. */
const answered = async (server: World): Promise<void> => {
  server.rows.main = [...server.rows.main!, row(4, 'user', 'A change'), row(5, 'rais', 'Changed.')];
  server.changed();
  await server.sends[0]!.finish(ANSWER);
  await checked();
  await settled();
};

describe('a step left out before a correction', () => {
  it('stays left out of the new version where it is the same action', async () => {
    const server = world([batch()]);
    const page = await open(server);
    await page.press('Leave out: Pay the deposit');
    await change(page, 1, 'Make it 300');

    await corrected(server, [item('Print 300 posters'), item('Pay the deposit'), item('Send the call')]);
    const shown = rows(page);
    await page.press('Confirm 2');

    expect(shown).toEqual([['Print 300 posters', 'waiting'], ['Pay the deposit', 'left'], ['Send the call', 'waiting']]);
    expect(page.calls()).toEqual([{ cards: ['b2'], without: { b2: [2] } }]);
  });

  it('leaves the new version undecided where two of its steps are the same action', async () => {
    const server = world([batch()]);
    const page = await open(server);
    await page.press('Leave out: Pay the deposit');
    await change(page, 1, 'Make it 300');

    await corrected(server, [item('Pay the deposit'), item('Pay the deposit'), item('Send the call')]);

    expect(rows(page).map(([, state]) => state)).toEqual(['waiting', 'waiting', 'waiting']);
  });

  it('is gone from the new version Rais made without it, which alone is done, also after a reload', async () => {
    const server = world([batch()]);
    const page = await open(server);
    await page.press('Leave out: Pay the deposit');
    await change(page, 1, 'Make it due 20 January');

    await corrected(server, [item('Print posters', { facts: [{ label: 'Team', value: 'Operations' }, { label: 'Due', value: '20 January' }] }), item('Send the call')]);
    const again = await open(server);
    const lists = [page, again].map((each) => [rows(each).map(([title]) => title), foot(each)[0], each.decks().length]);
    await again.press('Confirm all');

    expect(lists).toEqual([[['Print posters', 'Send the call'], ['Confirm all', false], 1], [['Print posters', 'Send the call'], ['Confirm all', false], 1]]);
    expect(again.calls()).toEqual([{ cards: ['b2'] }]);
  });

  it('is named in the change sent to Rais', async () => {
    const page = await open(world([batch()]));
    await page.press('Leave out: Pay the deposit');
    await page.press('Leave out: Send the call');

    await change(page, 1, 'Make it 300');

    expect(sent(page)).toEqual(['Print posters: Make it 300\nLeave out: Pay the deposit\nLeave out: Send the call']);
  });
});

describe('a change sent from a row of the list', () => {
  it('gives the buttons back at once for the cards it does not touch', async () => {
    const page = await open(world(cardsNamed('OPS-1', 'OPS-2', 'OPS-3')));

    await change(page, 0, 'Friday');
    const after = foot(page);
    await page.press('Confirm 2');

    expect(after).toEqual([['Confirm 2', false], ['Check each', false], ['Cancel', false]]);
    expect(page.calls()).toEqual([{ cards: ['OPS-2', 'OPS-3'] }]);
  });
});

describe('a list card with every step marked', () => {
  it('goes to the step whose words hold it, and Do 3 sends it once they are gone', async () => {
    const page = await open(world([batch()]));
    await page.press('Check each');
    await step(page, 'Do it');
    await step(page, 'Do it');
    await back(page);
    await page.type(page.shown().querySelector('input')!, 'Make it 300');
    await page.press('Next request');
    await settled();

    await step(page, 'Do it');
    const holding = [page.title(), seen(page), live(page)];
    const button = page.button('Confirm 3');
    await page.click(button);
    const pressed = page.calls();
    await page.type(page.shown().querySelector('input')!, '');
    const free = [page.button('Confirm 3') === button, live(page)];
    await page.click(button);
    await page.click(button);
    await settled();

    expect(holding).toEqual(['Print posters', ['Do it', 'Skip', 'Confirm 3'], ['Skip']]);
    expect(pressed).toEqual([]);
    expect(free).toEqual([true, ['Do it', 'Skip', 'Confirm 3']]);
    expect(page.calls()).toEqual([{ cards: ['b'] }]);
  });

  it('waits for a change on its way, and Do 3 sends it when that brings nothing new', async () => {
    const server = world([batch()]);
    const page = await open(server);
    await page.press('Check each');
    await step(page, 'Do it');
    await step(page, 'Do it');
    await back(page);
    await page.type(page.shown().querySelector('input')!, 'Send it later');
    await page.press('Next request');
    await settled();
    await step(page, 'Do it');
    await page.click(page.button('Send the change'));
    await page.click(page.button('Confirm 3'));
    const during = [page.calls(), seen(page), live(page)];

    await answered(server);
    const after = live(page);
    await page.tap('Confirm 3');

    expect(during).toEqual([[], ['Do it', 'Skip', 'Confirm 3'], []]);
    expect(after).toEqual(['Do it', 'Skip', 'Confirm 3']);
    expect(page.calls()).toEqual([{ cards: ['b'] }]);
  });

  /** Every step marked, with words in the field of the second one, which the page went to. */
  const heldPage = async (): Promise<CardPage> => {
    const page = await open(world([batch()]));
    await page.press('Check each');
    await step(page, 'Do it');
    await step(page, 'Do it');
    await back(page);
    await page.type(page.shown().querySelector('input')!, 'Make it 300');
    await page.press('Next request');
    await settled();
    await page.tap('Do it');
    return page;
  };

  it('gets its button with the step the page goes to, not on the step just marked', async () => {
    const page = await heldPage();
    const marked = [page.title(), seen(page)];
    await settled();

    expect(marked).toEqual(['Send the call', ['Do it', 'Skip']]);
    expect([page.title(), seen(page)]).toEqual(['Print posters', ['Do it', 'Skip', 'Confirm 3']]);
  });

  it('keeps its button, switched off again, when words are typed anew', async () => {
    const page = await heldPage();
    await settled();
    const input = page.shown().querySelector('input')!;
    await page.type(input, '');
    await page.type(input, 'Make it 400');

    expect([seen(page), live(page)]).toEqual([['Do it', 'Skip', 'Confirm 3'], ['Skip']]);
  });

  it('keeps its button in place when the mark of another step is changed', async () => {
    const page = await heldPage();
    await settled();
    await back(page);
    await page.tap('Skip');

    expect([page.title(), seen(page), live(page)]).toEqual(['Pay the deposit', ['Do it', 'Skip', 'Confirm 2'], ['Do it', 'Skip']]);
  });

  it('loses its button when a mark is taken back', async () => {
    const page = await heldPage();
    await settled();
    await page.press('Show list');
    await page.press('Leave out: Pay the deposit');
    await page.press('Bring back: Pay the deposit');
    await page.type(page.kard().querySelector('.rows input')!, '');
    await page.press('Check each');
    await settled();

    expect([page.title(), seen(page), page.calls()]).toEqual(['Pay the deposit', ['Do it', 'Skip'], []]);
  });

  it('is taken back with Do it when all were left out, and sent by its own button', async () => {
    const page = await open(world([batch(), card('OPS-9', 4)]));
    for (const name of ['Pay the deposit', 'Print posters', 'Send the call']) await page.press(`Leave out: ${name}`);
    await page.press('Check each');
    await settled();
    await back(page);

    await step(page, 'Do it');
    const taken = [page.title(), page.calls()];
    await page.tap('Confirm 1');

    expect(taken).toEqual(['Send the call', []]);
    expect(page.calls()).toEqual([{ cards: ['b'], without: { b: [1, 2] } }]);
  });
});

describe('the press of a list card', () => {
  it('is its own yes from one by one when the card asks first', async () => {
    const page = await open(world([batch({ doAll: false })]));
    await page.press('Check each');
    await step(page, 'Do it');
    await step(page, 'Skip');
    await step(page, 'Do it');

    expect(page.calls()).toEqual([{ own: 'b', without: { b: [2] } }]);
  });

  it('is its own yes again from Try again when the card asks first', async () => {
    const server = world([batch({ doAll: false })]);
    server.confirm = () => ok({ cards: [{ id: 'b', state: 'failed', again: true }] });
    const page = await open(server);
    await page.press('Check each');
    for (let at = 0; at < 3; at += 1) await step(page, 'Do it');

    await page.tap('Try again');

    expect(page.calls()).toEqual([{ own: 'b' }, { own: 'b' }]);
  });

  it('is not given by a second tap right after a step was taken back', async () => {
    const page = await open(world([batch(), card('OPS-9', 4)]));
    for (const name of ['Pay the deposit', 'Print posters', 'Send the call']) await page.press(`Leave out: ${name}`);
    await page.press('Check each');
    await settled();
    await back(page);

    await page.tap('Do it');
    await page.tap('Do it');

    expect([page.title(), page.calls()]).toEqual(['Send the call', []]);
  });

  it('keeps its steps when one is changed while it is under way', async () => {
    const calls: unknown[] = [];
    const answer = held();
    const api = {
      history: () => Promise.resolve(ok({ rows: turn([batch()]), mark: 'm1', cards: [batch()] })),
      confirm: (body: unknown) => (calls.push(body), answer.reply),
    } as unknown as ChatApi;
    const chat = createChat({ api, newId: () => 'client-id-0001', now: () => new Date('2026-03-10T10:00:00.000Z') });
    await chat.load();
    chat.leaveCard('b', 2);

    void chat.press(['b'], 'cards');
    chat.leaveCard('b', 2);
    chat.chooseStep('b', 1, 'out');
    await answer.finish(ok({ cards: [{ id: 'b', state: 'failed', again: true }] }));
    void chat.press(['b'], 'cards');

    expect(calls).toEqual([{ cards: ['b'], without: { b: [2] } }, { cards: ['b'], without: { b: [2] } }]);
  });
});
