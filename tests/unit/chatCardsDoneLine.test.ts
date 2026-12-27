import { describe, expect, it, vi } from 'vitest';
import type { FakeElement } from '../helpers/fakeDom';
import { answerButton, lines, question } from '../helpers/linkQuestion';
import { card, checked, fakeClock, item, open, settled, world, type Card, type CardPage, type Outcome } from '../helpers/cardWorld';

fakeClock();

const made = (title: string, extra: Partial<Outcome> = {}): Outcome => ({ what: 'New task in Linear', title, state: 'done', ...extra });
const batch = () => card('b', 3, { kind: 'linear_batch', title: '3 tasks in Linear', items: [item('Pay the deposit'), item('Print posters'), item('Send the call')] });

interface End {
  id: string;
  state: string;
  results?: Outcome[];
}

/** The page shows the cards waiting, then all of them end elsewhere and the line of their end is drawn. */
async function ended(cards: Card[], ends: End[]): Promise<CardPage> {
  const server = world(cards);
  const page = await open(server);
  for (const { id, state, results } of ends) server.end(id, state, results === undefined ? {} : { results });
  await checked();
  await settled();
  return page;
}

/** The mark and the words of the one closing line. */
const line = (page: CardPage): [string | null, string | null] => {
  const head = page.kard().querySelector('.phead') ?? page.kard().querySelector('.line');
  return [head?.querySelector('svg')?.getAttribute('class') ?? null, head?.querySelector('.sum')?.textContent ?? null];
};

async function openResults(page: CardPage): Promise<FakeElement[]> {
  await page.click(page.kard().querySelector('.phead')!);
  return page.kard().querySelectorAll('.done-list li');
}

describe('the closing line of ended cards', () => {
  it('counts the new tasks when every action is one', async () => {
    const page = await ended([card('one', 3), card('two', 4)], [{ id: 'one', state: 'done' }, { id: 'two', state: 'done' }]);

    expect(line(page)).toEqual(['done', '2 tasks created in Linear']);
  });

  it('says what the one action of another kind did', async () => {
    const due = card('due', 3, { kind: 'set_due_date', items: [item('Move the date', { what: 'Due date in Linear' })] });

    const page = await ended([due], [{ id: 'due', state: 'done' }]);

    expect(line(page)).toEqual(['done', 'Due date moved in Linear']);
  });

  it('says partly done for one action that was made in part', async () => {
    const removal = card('r', 3, { kind: 'notion_remove_text', items: [item('Spring event', { what: 'Remove from a Notion page' })] });

    const page = await ended([removal], [{ id: 'r', state: 'partly', results: [{ what: 'Remove from a Notion page', title: 'Spring event', state: 'failed', sentence: 'Only part was removed.' }] }]);

    expect(line(page)).toEqual(['failed', 'Partly done in Notion']);
  });

  it('counts actions when the kinds are mixed', async () => {
    const poll = card('poll', 4, { kind: 'create_poll', items: [item('Post the poll', { what: 'Post a poll' })] });

    const page = await ended([card('one', 3), poll], [{ id: 'one', state: 'done' }, { id: 'poll', state: 'done' }]);

    expect(line(page)).toEqual(['done', '2 actions done']);
  });

  it('says how many of a part were made, with the cross', async () => {
    const results = [made('Pay the deposit'), made('Print posters', { state: 'failed' }), made('Send the call')];

    const page = await ended([batch()], [{ id: 'b', state: 'partly', results }]);

    expect(line(page)).toEqual(['failed', '2 of 3 tasks created in Linear']);
  });

  it('says that an unconfirmed action is not confirmed, and where', async () => {
    const page = await ended([card('one', 3)], [{ id: 'one', state: 'unconfirmed', results: [made('Create one', { state: 'unconfirmed' })] }]);

    expect(line(page)).toEqual(['alert', 'Not confirmed in Linear']);
  });

  it('is one line for the several cards of one message', async () => {
    const page = await ended([card('one', 3), card('two', 4), card('three', 5)], [{ id: 'one', state: 'done' }, { id: 'two', state: 'done' }, { id: 'three', state: 'done' }]);

    expect([page.decks().length, line(page)[1]]).toEqual([1, '3 tasks created in Linear']);
  });

  it('comes by itself for a card made in part whose results are told', async () => {
    const results = [made('Pay the deposit'), made('Print posters', { state: 'failed' }), made('Send the call')];

    const page = await ended([batch()], [{ id: 'b', state: 'partly', results }]);

    expect([page.kard().querySelectorAll('.btns button').length, line(page)[1]]).toEqual([0, '2 of 3 tasks created in Linear']);
  });

  it('comes by itself for a card not confirmed whose results are told', async () => {
    const page = await ended([card('one', 3)], [{ id: 'one', state: 'unconfirmed', results: [made('Create one', { state: 'unconfirmed' })] }]);

    expect([page.kard().querySelectorAll('h3').length, line(page)[1]]).toEqual([0, 'Not confirmed in Linear']);
  });

  it('is not a button where no results are told', async () => {
    const page = await ended([card('one', 3)], [{ id: 'one', state: 'done' }]);

    expect([page.kard().querySelectorAll('button').length, line(page)[1]]).toEqual([0, '1 task created in Linear']);
  });
});

describe('the results under the closing line', () => {
  it('open a made one as a link, which asks before it opens a site that is not known', async () => {
    const results = [made('Pay the deposit', { url: 'https://tasks.example.com/OPS-1' })];
    const page = await ended([card('one', 3)], [{ id: 'one', state: 'done', results }]);
    const openLink = vi.fn();
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openLink });

    const [first] = await openResults(page);
    await page.click(first!.querySelector('a')!);
    const asked = [lines(question(page.doc.body))?.[0], openLink.mock.calls.length];
    await page.click(answerButton(page.doc.body, 'Open'));
    await settled();

    expect(asked).toEqual(['tasks.example.com', 0]);
    expect(openLink.mock.calls).toEqual([['https://tasks.example.com/OPS-1']]);
  });

  it('say why one failed or was not run, as text and never as markup, with no link', async () => {
    const results = [
      made('<img src=x>', { state: 'failed', sentence: '<img src=x> is not a member', url: 'https://linear.app/x' }),
      made('Print posters', { state: 'refused', sentence: 'It cannot be run here' }),
    ];
    const page = await ended([batch()], [{ id: 'b', state: 'partly', results }]);

    const rows = await openResults(page);

    expect(rows.map((row) => [row.querySelector('.tx span')!.textContent, row.querySelector('small')?.textContent])).toEqual([
      ['<img src=x>', '<img src=x> is not a member'],
      ['Print posters', 'It cannot be run here'],
    ]);
    expect([page.kard().querySelectorAll('img').length, page.kard().querySelectorAll('a').length]).toEqual([0, 0]);
  });
});
