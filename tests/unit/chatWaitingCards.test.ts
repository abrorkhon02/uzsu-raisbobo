import { describe, expect, it } from 'vitest';
import { card, cardRow, cardsNamed, CHANGES, checked, fakeClock, held, ok, open, pass, row, SEND, TRIP, turn, world, type CardPage, oneByOne } from '../helpers/cardWorld';

// A message that waits while Rais answers, where it meets action cards and the card of a turn that did not work.

fakeClock();

const field = (page: CardPage) => page.byId('text');
const change = async (page: CardPage, words: string): Promise<void> => {
  await page.type(page.shown().querySelector('input')!, words);
  await page.click(page.button('Send the change'));
};
const ask = async (page: CardPage, words: string): Promise<void> => {
  await page.type(field(page), words);
  await page.click(page.byId('go'));
};
const sent = (page: CardPage) => page.requests.filter((request) => request.path === SEND).map((request) => request.body as { text: string; reply?: unknown });
const texts = (page: CardPage): string[] => sent(page).map(({ text }) => text);
/** The name of the waiting row's mark and its words, null while nothing waits. */
const waits = (page: CardPage) => {
  const node = page.byId('waiting').children.find((child) => !child.inert);
  return node === undefined ? null : [node.querySelector('.wi')!.getAttribute('aria-label'), node.querySelector('.wt')!.textContent];
};
const answer = (id: number, markdown: string, more: object = {}) => ok({ question: { id, at: `2026-03-10T10:00:${id}.000Z` }, answer: { id: id + 1, at: `2026-03-10T10:00:${id + 1}.000Z`, markdown }, ...more });
const FAILED = '⚠️ That did not work, and it is my fault. Try again in a bit.';
/** A card as the server tells it once the card `replacedBy` took its place. */
const gave = (id: string, messageId: number, kind: string, replacedBy: string) => ({ id, messageId, kind, state: 'changed', replaced: true as const, replacedBy });
/** Longer than an answer takes to come into view, shorter than the next check. */
const shown = () => pass(1500);

describe('a message that waits for an answer with cards', () => {
  it('goes only once the card that answer put up is on the page', async () => {
    const server = world([], turn([]));
    const page = await open(server);
    await ask(page, 'Book the hall');
    await ask(page, 'Make it 20:00');
    const check = held();
    Object.assign(server.serve, { [CHANGES]: () => check.reply });
    server.rows.main = [...turn([]), row(11, 'user', 'Book the hall'), row(12, 'rais', 'This waits.'), cardRow(13)];
    server.cards.main = [card('HALL', 13)];
    server.changed();
    await server.sends[0]!.finish(answer(11, 'This waits.'));
    await shown();
    const before = [texts(page), waits(page), page.decks().length];

    await check.finish(ok({ mark: 'm2', cards: server.cards.main }));
    await shown();

    expect(before).toEqual([['Book the hall'], ['Waiting', 'Make it 20:00'], 0]);
    expect([texts(page), waits(page), page.title()]).toEqual([['Book the hall', 'Make it 20:00'], null, 'Create HALL']);
  });

  it('goes when the check of the cards fails', async () => {
    const server = world([], turn([]));
    const page = await open(server);
    await ask(page, 'Book the hall');
    await ask(page, 'Make it 20:00');
    server.check = { status: 503, body: { state: 'busy' } };

    await server.sends[0]!.finish(answer(11, 'This waits.'));
    await shown();

    expect([texts(page), waits(page)]).toEqual([['Book the hall', 'Make it 20:00'], null]);
  });

  it('leaves how a card ended to be read when it goes by itself, and takes it as read with the next message', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await open(server);
    await ask(page, 'What is left?');
    await ask(page, 'And by when?');
    server.end('OPS-1', 'expired');
    await checked();
    const closed = () => page.kard().classList.contains('closed');

    await server.sends[0]!.finish(answer(11, 'The venue.'));
    await shown();
    const alone = [texts(page).length, closed()];
    await server.sends[1]!.finish(answer(13, 'On Friday.'));
    await shown();
    await ask(page, 'Thanks');

    expect([alone, texts(page).length, closed()]).toEqual([[2, false], 3, true]);
  });

  it('goes while a card still runs its action', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = () => new Promise(() => undefined);
    const page = await open(server);
    await ask(page, 'What is left?');
    await ask(page, 'And by when?');
    await page.tap('Do it');

    await server.sends[0]!.finish(answer(11, 'The venue.'));
    await shown();

    expect([page.calls(), texts(page)]).toEqual([[{ own: 'OPS-1' }], ['What is left?', 'And by when?']]);
  });
});

describe('a message that waits for a turn that did not work', () => {
  it.each([
    ['the server broke', { status: 500, body: null }],
    ['the answer is the failed line', answer(11, FAILED, { unanswered: true })],
  ])('is held when %s, and goes once Try again on the error card is answered', async (_name, failure) => {
    const server = world([], turn([]));
    const page = await open(server);
    await ask(page, 'What is left?');
    await ask(page, 'And by when?');
    await server.sends[0]!.finish(failure);
    await shown();
    const questions = page.msgs.querySelectorAll('.me[data-id]').filter((node) => node.textContent.includes('What is left?')).length;
    const failed = [waits(page), questions, page.msgs.querySelectorAll('.kard.err').length, page.msgs.querySelectorAll('.retry').length];

    await page.click(page.find('.kard.err button', page.msgs));
    const again = [texts(page), waits(page)];
    await server.sends[1]!.finish(answer(21, 'The venue.'));
    await shown();

    expect(failed).toEqual([['Not sent', 'And by when?'], 1, 1, 0]);
    expect(again).toEqual([['What is left?', 'What is left?'], ['Waiting', 'And by when?']]);
    expect([texts(page), waits(page)]).toEqual([['What is left?', 'What is left?', 'And by when?'], null]);
  });

  it('leaves what is typed in the field alone at Try again on a failed answer', async () => {
    const server = world([], turn([]));
    const page = await open(server);
    await ask(page, 'What is left?');
    await ask(page, 'And by when?');
    await server.sends[0]!.finish(answer(11, FAILED, { unanswered: true }));
    await shown();
    await page.type(field(page), 'Later');

    await page.click(page.find('.kard.err button', page.msgs));

    expect([field(page).value, texts(page)]).toEqual(['Later', ['What is left?', 'What is left?']]);
  });
});

describe('a change typed into a card', () => {
  it('joins the message that waits while Rais answers, and goes with it as a reply to the card', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await open(server);
    await ask(page, 'What is left?');
    await ask(page, 'And by when?');

    await change(page, 'Make it Friday');
    const joined = [page.shown().querySelector('input')!.value, waits(page)];
    await server.sends[0]!.finish(answer(11, 'The venue.'));
    await shown();

    expect(joined).toEqual(['', ['Waiting', 'And by when?\nMake it Friday']]);
    expect(sent(page).map(({ text, reply }) => [text, reply])).toEqual([['What is left?', undefined], ['And by when?\nMake it Friday', { messageId: 3 }]]);
  });

  it('has the card that comes back take the place of the one it changes, once it has waited', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);
    await ask(page, 'What is left?');
    await change(page, 'Call it OPS-5');
    await server.sends[0]!.finish(answer(11, 'The venue.'));
    await shown();

    server.cards.main = [gave('OPS-1', 3, 'create_issue', 'OPS-5'), card('OPS-2', 4), card('OPS-5', 15)];
    server.rows.main = [...server.rows.main!, row(11, 'user', 'What is left?'), row(12, 'rais', 'The venue.'), row(13, 'user', 'Call it OPS-5'), row(14, 'rais', 'Here.'), cardRow(15)];
    server.changed();
    await server.sends[1]!.finish(answer(13, 'Here.'));
    await checked();

    expect(page.kard().querySelectorAll('h3').map((node) => node.textContent)).toEqual(['Create OPS-5', 'Create OPS-2']);
  });

  it('keeps its reply to a card whose message the chat does not hold', async () => {
    const server = world([card('OPS-1', 90)], turn([]));
    const page = await open(server);
    await ask(page, 'What is left?');
    await change(page, 'Make it Friday');

    await server.sends[0]!.finish(answer(11, 'The venue.'));
    await shown();

    expect(sent(page).map(({ text, reply }) => [text, reply])).toEqual([['What is left?', undefined], ['Make it Friday', { messageId: 90 }]]);
  });

  it('keeps Do it from its card while it waits, and gives it back once it is removed', async () => {
    const page = await open(world(cardsNamed('OPS-1')));
    await ask(page, 'What is left?');
    await change(page, 'Make it Friday');
    await page.tap('Do it');
    const waiting = [page.button('Do it').disabled, page.button('Skip').disabled, page.calls()];

    await page.click(page.find('[data-action="waiting-remove"]', page.byId('waiting')));
    await page.tap('Do it');

    expect([waiting, page.calls()]).toEqual([[true, false, []], [{ own: 'OPS-1' }]]);
  });

  it('keeps Do it from its card in the message field after the pencil, until its reply bar is closed', async () => {
    const page = await open(world(cardsNamed('OPS-1')));
    await ask(page, 'What is left?');
    await change(page, 'Make it Friday');
    await page.click(page.find('[data-action="waiting-edit"]', page.byId('waiting')));
    const back = [field(page).value, page.button('Do it').disabled];

    await page.click(page.find('[data-action="cancel-reply"]'));

    expect([back, page.button('Do it').disabled]).toEqual([['Make it Friday', true], false]);
  });

  it('is sent at once past a message that is held', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await open(server);
    await ask(page, 'What is left?');
    await ask(page, 'And by when?');
    await server.sends[0]!.finish({ status: 503, body: { state: 'busy' } });

    await change(page, 'Make it Friday');

    expect(sent(page).map(({ text, reply }) => [text, reply])).toEqual([['What is left?', undefined], ['Make it Friday', { messageId: 3 }]]);
    expect(waits(page)).toEqual(['Not sent', 'And by when?']);
  });
});

describe('a chat with cards that is gone', () => {
  /** The separate chat, with a card in it, on screen. */
  async function trip() {
    const server = world([], turn([]));
    server.rows[TRIP] = [...server.rows[TRIP]!, cardRow(53)];
    server.cards[TRIP] = [card('SAIL', 53)];
    const page = await open(server);
    await page.click(page.byId('menubtn'));
    await page.click(page.byId('drawer').querySelectorAll('.trow').find((node) => node.textContent.includes('Harbour trip'))!.querySelector('[data-nav="open"]')!);
    const lose = async (): Promise<void> => {
      const { serve } = server;
      const gone = { status: 410, body: { state: 'removed' } };
      const history = serve['/api/chat/history'];
      Object.assign(serve, {
        [CHANGES]: (body: Record<string, unknown>) => (body.conversation === TRIP ? gone : ok({ mark: 'm1', cards: [] })),
        '/api/chat/history': (body: Record<string, unknown>) => (body.conversation === TRIP ? gone : history(body)),
        '/api/chat/conversations': () => ok({ conversations: [] }),
      });
      await checked();
      await page.click(page.byId('menubtn'));
      await page.click(page.find('[data-nav="main"]', page.byId('drawer')));
    };
    return { page, lose };
  }

  it('hands over the message that waited, without the change to a card that joined it', async () => {
    const { page, lose } = await trip();
    await ask(page, 'When is lunch?');
    await ask(page, 'And dinner?');
    await change(page, 'Make it Friday');
    expect(waits(page)).toEqual(['Waiting', 'And dinner?\nMake it Friday']);

    await lose();

    expect(field(page).value).toBe('When is lunch?\nAnd dinner?');
  });

  it('hands over nothing of a change the pencil brought back', async () => {
    const { page, lose } = await trip();
    await ask(page, 'When is lunch?');
    await ask(page, 'And dinner?');
    await change(page, 'Make it Friday');
    await page.click(page.find('[data-action="waiting-edit"]', page.byId('waiting')));

    await lose();

    expect(field(page).value).toBe('When is lunch?\nAnd dinner?');
  });

  it('hands over nothing of a change that was under way', async () => {
    const { page, lose } = await trip();
    await change(page, 'Make it Friday');
    await ask(page, 'And dinner?');

    await lose();

    expect([texts(page), field(page).value]).toEqual([['Make it Friday'], 'And dinner?']);
  });
});
