import { describe, expect, it } from 'vitest';
import type { FakeElement } from '../helpers/fakeDom';
import { card, fakeClock, item, open, SEND, settled, world, type CardPage } from '../helpers/cardWorld';

fakeClock();

const steps = () => [item('Pay the deposit'), item('Print posters'), item('Send the call')];
const batch = (extra = {}) => card('b', 3, { kind: 'linear_batch', title: '3 tasks in Linear', items: steps(), ...extra });

const rows = (page: CardPage): [string, string][] => page.kard().querySelectorAll('.rows li').map((li) => [li.querySelector('.rt')!.textContent, li.getAttribute('data-st')!]);
const foot = (page: CardPage): string[] => page.kard().querySelectorAll('.bfoot button').map((node) => node.textContent);
const pressed = (page: CardPage): [string, string | null][] => page.shown().querySelectorAll('.btns button').map((node) => [node.textContent, node.getAttribute('aria-pressed')]);
const off = (node: FakeElement): boolean => (node as unknown as { disabled: boolean }).disabled;
const step = async (page: CardPage, name: string): Promise<void> => {
  await page.tap(name);
  await settled();
};

describe('the steps of a list card', () => {
  it('are rows of one list with no summary card', async () => {
    const page = await open(world([batch()]));

    expect(rows(page)).toEqual([['Pay the deposit', 'waiting'], ['Print posters', 'waiting'], ['Send the call', 'waiting']]);
    expect([page.kard().querySelector('.bhead')!.hasAttribute('hidden'), foot(page)]).toEqual([true, ['Confirm all', 'Check each', 'Cancel']]);
  });

  it('send the left out one in without for Do 2', async () => {
    const page = await open(world([batch()]));
    await page.press('Leave out: Print posters');
    expect([rows(page)[1], foot(page)]).toEqual([['Print posters', 'left'], ['Confirm 2', 'Check each', 'Cancel']]);

    await page.press('Confirm 2');

    expect(page.calls()).toEqual([{ cards: ['b'], without: { b: [2] } }]);
  });

  it('are all skipped by Cancel', async () => {
    const page = await open(world([batch()]));
    for (const name of ['Pay the deposit', 'Print posters', 'Send the call']) await page.press(`Leave out: ${name}`);
    expect(foot(page)).toEqual(['Cancel']);

    await page.press('Cancel');

    expect(page.calls()).toEqual([{ skip: ['b'] }]);
  });

  it('are only marked one by one until the last, which sends the card with the skipped in without', async () => {
    const page = await open(world([batch()]));
    await page.press('Check each');
    await step(page, 'Do it');
    await step(page, 'Skip');
    const before = [page.calls(), page.counter()];

    await step(page, 'Do it');

    expect(before).toEqual([[], '3 of 3']);
    expect(page.calls()).toEqual([{ cards: ['b'], without: { b: [2] } }]);
  });

  it('show what was chosen when seen again and can be changed before the card is sent', async () => {
    const page = await open(world([batch()]));
    await page.press('Check each');
    await step(page, 'Skip');
    await step(page, 'Do it');
    await page.press('Previous request');
    await settled();
    await page.press('Previous request');
    await settled();
    const chosen = pressed(page);

    await step(page, 'Do it');
    const changed = page.calls();
    await step(page, 'Do it');

    expect(chosen).toEqual([['Do it', 'false'], ['Skip', 'true']]);
    expect(changed).toEqual([]);
    expect(page.calls()).toEqual([{ cards: ['b'] }]);
  });

  it('run nothing when the person goes back to the list in the middle', async () => {
    const page = await open(world([batch()]));
    await page.press('Check each');
    await step(page, 'Do it');
    await step(page, 'Skip');

    await page.press('Show list');

    expect([page.calls(), rows(page).map(([, state]) => state), foot(page)]).toEqual([[], ['waiting', 'left', 'waiting'], ['Confirm 2', 'Check each', 'Cancel']]);
  });

  it('are skipped as a card when every one was skipped one by one', async () => {
    const page = await open(world([batch()]));
    await page.press('Check each');
    for (let at = 0; at < 3; at += 1) await step(page, 'Skip');

    expect(page.calls()).toEqual([{ skip: ['b'] }]);
  });

  it('run on their own yes when the one card asks first', async () => {
    const page = await open(world([batch({ doAll: false })]));
    await page.press('Leave out: Send the call');

    await page.press('Confirm 2');

    expect(page.calls()).toEqual([{ own: 'b', without: { b: [3] } }]);
  });

  it('count with the other cards of the turn, and the one that asks first is asked for afterwards', async () => {
    const poll = card('poll', 5, { kind: 'create_poll', title: 'Post the poll', doAll: false, items: [item('Post the poll', { what: 'Post a poll' })] });
    const page = await open(world([batch(), card('OPS-9', 4), poll]));
    expect([page.kard().querySelector('h3')!.textContent, foot(page)]).toEqual(['5 actions', ['Confirm 4', 'Check each', 'Cancel']]);
    await page.press('Leave out: Pay the deposit');

    await page.press('Confirm 3');
    await settled();
    await settled();

    expect(page.calls()).toEqual([{ cards: ['b', 'OPS-9'], without: { b: [1] } }]);
    expect([page.title(), page.slides().length]).toEqual(['Post the poll', 1]);
  });

  it('leave another step open to be marked while words stand in one step field', async () => {
    const page = await open(world([batch()]));
    await page.press('Check each');
    await page.type(page.shown().querySelector('input')!, 'Make it 300');
    const own = off(page.button('Do it'));

    await page.press('Next request');
    await settled();

    expect([own, page.counter(), off(page.button('Do it'))]).toEqual([true, '2 of 3', false]);
  });

  it('are not sent by the last mark while words stand on a marked step, and go once the words are gone', async () => {
    const page = await open(world([batch()]));
    await page.press('Check each');
    await step(page, 'Do it');
    await step(page, 'Do it');
    const back = async (): Promise<void> => {
      await page.press('Previous request');
      await settled();
    };
    await back();
    await back();
    await page.type(page.shown().querySelector('input')!, 'Make it 300');
    await page.press('Next request');
    await settled();
    await page.press('Next request');
    await settled();

    await step(page, 'Do it');
    const held = [page.calls(), page.said.at(-1)];
    const own = off(page.button('Do it'));
    await page.type(page.shown().querySelector('input')!, '');
    await step(page, 'Do it');

    expect([held, own, page.calls()]).toEqual([[[], '1 of 3, Pay the deposit'], true, [{ cards: ['b'] }]]);
  });

  it('send the words typed on a step under its title', async () => {
    const page = await open(world([batch()]));
    await page.click(page.kard().querySelectorAll('.rows .rtx')[1]!);
    const field = page.kard().querySelectorAll('.rows li')[1]!.querySelector('input')!;
    await page.type(field, 'Make it 300');

    await page.click(field.closest('form')!.querySelector('.snd')!);

    expect(page.requests.filter((request) => request.path === SEND).map((request) => (request.body as { text: string }).text)).toEqual(['Print posters: Make it 300']);
  });
});

describe('one action as a card', () => {
  const due = item('Pay the deposit', { what: 'Change a task in Linear', facts: [{ label: 'Due', value: 'Mon 4 Jan', before: 'Wed 30 Dec' }] });
  const single = (extra = {}) => card('one', 3, { kind: 'set_due_date', title: 'Move the deposit', items: [due], ...extra });
  const textClass = (page: CardPage): (string | null)[] => [page.shown().querySelector('.desc')!.getAttribute('class'), page.shown().querySelector('.more')?.textContent ?? null];

  it('names what happens and shows the old value struck through before the new one', async () => {
    const page = await open(world([single()]));

    expect([page.shown().querySelector('.where')!.textContent, page.title()]).toEqual(['Change a task in Linear', 'Pay the deposit']);
    expect([page.shown().querySelector('dd s')!.textContent, page.shown().querySelector('dd b')!.textContent, page.shown().querySelector('dd')!.textContent]).toEqual(['Wed 30 Dec', 'Mon 4 Jan', 'Wed 30 Dec to Mon 4 Jan']);
  });

  it('keeps the field above Do it and Skip, and switches Do it off while it holds words', async () => {
    const page = await open(world([single()]));
    const field = page.shown().querySelector('input')!;
    const order = page.shown().querySelector('.answer')!.children.map((node) => node.getAttribute('class'));
    await page.type(field, 'Friday');
    const typed = [off(page.button('Do it')), off(page.button('Skip'))];

    await page.type(field, '');

    expect([order, typed, off(page.button('Do it'))]).toEqual([['field', 'btns'], [true, false], false]);
  });

  it.each([
    ['meeting_cancel', 'Cancel meeting'],
    ['forget_message', 'Delete'],
    ['unpin_message', 'Remove'],
    ['linear_remove', 'Remove'],
    ['linear_suspend', 'Suspend'],
    ['linear_cancel_invite', 'Cancel invite'],
  ])('names the act on the red button for %s', async (kind, name) => {
    const page = await open(world([single({ kind })]));

    expect(page.shown().querySelectorAll('.btns button').map((node) => [node.textContent, node.classList.contains('danger')])).toEqual([[name, true], ['Skip', false]]);
  });

  it.each([
    ['send_idea', 'Send'],
    ['linear_reactivate', 'Let back in'],
  ])('names the act on the button for %s, which is not red', async (kind, name) => {
    const page = await open(world([single({ kind })]));

    expect(page.shown().querySelectorAll('.btns button').map((node) => [node.textContent, node.classList.contains('danger')])).toEqual([[name, false], ['Skip', false]]);
  });

  it('cuts a description to four lines with Show more, and opens it', async () => {
    const page = await open(world([single({ kind: 'create_issue', items: [item('Task', { text: 'A long description' })] })]));
    const cut = textClass(page);

    await page.press('Show more');

    expect([cut, textClass(page)]).toEqual([['desc clamp', 'Show more'], ['desc', 'Show less']]);
  });

  it.each(['add_comment', 'chat_reminder', 'send_idea', 'notion_remove_text', 'notion_change_text'])('never cuts the words of %s', async (kind) => {
    const page = await open(world([single({ kind, items: [item('Events team', { text: 'The fair is on Friday.' })] })]));

    expect(textClass(page)).toEqual(['desc', null]);
  });
});

describe('a list card with a step the page cannot read', () => {
  it('is one request that runs as a whole, with no step to leave out', async () => {
    const page = await open(world([batch({ items: [item('Pay the deposit'), { what: 'New task in Linear', facts: [] } as never, item('Send the call')] })]));
    const buttons = page.kard().querySelectorAll('button').filter((node) => !node.hidden).map((node) => node.textContent);
    const shown = [page.title(), page.shown().querySelector('.desc')!.textContent, buttons];

    await page.tap('Do it');

    expect(shown).toEqual(['3 tasks in Linear', 'Pay the deposit\nSend the call', ['Do it', 'Skip']]);
    expect(page.calls()).toEqual([{ own: 'b' }]);
  });
});
