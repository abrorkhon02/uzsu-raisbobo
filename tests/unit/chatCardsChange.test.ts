import { describe, expect, it } from 'vitest';
import { card, cardRow, cardsNamed, CHANGES, checked, fakeClock, ok, pass, row, SEND, turn, world, type CardPage, type World, oneByOne } from '../helpers/cardWorld';

fakeClock();

const field = (page: CardPage) => page.shown().querySelector('input')!;
const send = (page: CardPage) => page.click(page.button('Send the change'));
const sent = (page: CardPage) => page.requests.filter((request) => request.path === SEND).map((request) => request.body as { text: string; reply?: unknown; change?: string });

/** A card as the server tells it once the card `replacedBy` took its place. */
const gave = (id: string, messageId: number, kind: string, replacedBy: string) => ({ id, messageId, kind, state: 'changed', replaced: true as const, replacedBy });

describe('changing a card in own words', () => {
  it('sends the typed words as a change of the card and a reply to its message', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1')));

    await page.type(field(page), 'Make it for Friday');
    await send(page);

    expect(sent(page).map(({ text, reply, change }) => [text, reply, change])).toEqual([['Make it for Friday', { messageId: 3 }, 'OPS-1']]);
    expect(field(page).value).toBe('');
  });

  it('takes Do it away while words are typed and not sent', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1')));
    const sendButton = () => page.shown().querySelector('.snd')!;
    expect([sendButton().hidden, page.button('Do it').disabled]).toEqual([true, false]);

    await page.type(field(page), 'Make it for Friday');
    expect([sendButton().hidden, page.button('Do it').disabled]).toEqual([false, true]);
    await page.type(field(page), '  ');

    expect([sendButton().hidden, page.button('Do it').disabled]).toEqual([true, false]);
  });

  it('keeps the typed words while another change waits that they cannot join', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1', 'OPS-2')));
    await page.type(page.byId('text'), 'What is left?');
    await page.click(page.byId('go'));

    await page.type(field(page), 'Call it OPS-5');
    await send(page);
    await page.type(field(page), 'Make it for Friday');
    await send(page);

    expect(sent(page).map(({ text }) => text)).toEqual(['What is left?']);
    expect(page.byId('waiting').querySelector('.wt')!.textContent).toBe('Call it OPS-5');
    expect(field(page).value).toBe('Make it for Friday');
  });

  it('leaves the field and its focus alone as Do it goes', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1')));
    const used = field(page);
    used.focus();

    await page.type(used, 'M');

    expect([page.button('Do it').disabled, field(page) === used, page.doc.activeElement === used]).toEqual([true, true, true]);
  });

  it('takes a typed change of a skipped card into the message field', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1')));
    await page.type(page.byId('text'), 'What is left?');
    await page.type(field(page), 'Make it for Friday');

    await page.tap('Skip');

    expect([page.calls(), page.byId('text').value]).toEqual([[{ skip: ['OPS-1'] }], 'Make it for Friday\nWhat is left?']);
  });

  it('takes no Do it while the change is answered, until the cards are read after that', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await oneByOne(server);
    await page.type(field(page), 'Make it for Friday');
    await send(page);
    const doIt = () => page.button('Do it').disabled;
    const under = [doIt(), page.button('Skip').disabled];

    server.rows.main = [...server.rows.main!, row(5, 'user', 'Make it for Friday'), row(6, 'rais', 'Which Friday?')];
    server.changed();
    await server.sends[0]!.finish(ok({ question: { id: 5, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 6, at: '2026-03-10T10:00:02.000Z', markdown: 'Which Friday?' } }));
    await checked();

    expect([under, doIt()]).toEqual([[true, false], false]);
  });

  it('takes no Do it between the answer to a change and the cards it brings', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await oneByOne(server);
    await page.type(field(page), 'Make it for Friday');
    await send(page);
    server.check = { status: 503, body: { state: 'busy' } };

    await server.sends[0]!.finish(ok({ question: { id: 5, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 6, at: '2026-03-10T10:00:02.000Z', markdown: 'Here.' } }));
    await page.tap('Do it');

    expect([page.button('Do it').disabled, page.calls()]).toEqual([true, []]);
  });

  it('takes no Do it while the change stands as not sent, and takes it again once that is removed', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await oneByOne(server);
    await page.type(field(page), 'Make it for Friday');
    await send(page);
    await server.sends[0]!.finish({ status: 503, body: { state: 'busy' } });
    const unsent = page.button('Do it').disabled;

    await page.click(page.find('[data-action="unsent-remove"]', page.msgs));

    expect([unsent, page.button('Do it').disabled]).toEqual([true, false]);
  });

  it('puts the card that comes back into the place of the one it replaces', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);
    await page.type(field(page), 'Call it OPS-5');
    await send(page);

    server.cards.main = [gave('OPS-1', 3, 'create_issue', 'OPS-5'), card('OPS-2', 4), card('OPS-5', 7)];
    server.rows.main = [...server.rows.main!.map((entry) => (entry.id === 3 ? { ...entry, markdown: 'Card 3\nReplaced by the card below.' } : entry)), row(5, 'user', 'Call it OPS-5'), row(6, 'rais', 'Here.'), cardRow(7)];
    server.changed();
    await server.sends[0]!.finish(ok({ question: { id: 5, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 6, at: '2026-03-10T10:00:02.000Z', markdown: 'Here.' } }));
    await checked();

    expect(page.decks().length).toBe(1);
    expect(page.slides().map((slide) => slide.querySelector('h3')!.textContent)).toEqual(['Create OPS-5', 'Create OPS-2']);
  });

  it('asks Rais again with a reply to the card that did not go through', async () => {
    const server = world(cardsNamed('OPS-1'));
    server.confirm = () => ok({ cards: [{ id: 'OPS-1', state: 'failed' }] });
    const page = await oneByOne(server);
    await page.tap('Do it');

    await page.tap('Ask Rais again');

    expect(sent(page).map(({ text, reply, change }) => [text, reply, change])).toEqual([['Try that again.', { messageId: 3 }, undefined]]);
  });
});

const FAILED = '⚠️ That did not work, and it is my fault. Try again in a bit.';
const composer = (page: CardPage) => page.byId('text');
const inThread = (page: CardPage): string[] => page.msgs.querySelectorAll('.mw .me').map((node) => node.textContent);
const ask = async (page: CardPage, words: string): Promise<void> => {
  await page.type(composer(page), words);
  await page.click(page.byId('go'));
};

describe('a change that is asked again after its answer failed', () => {
  const failedChange = (messageId: number) => ({ ...row(11, 'user', 'Make it Friday'), reply: { messageId } });
  const askAgain = (page: CardPage) => page.click(page.find('[data-action="ask-again"]', page.msgs));

  it('takes no Do it from its card while it is under way', async () => {
    const cards = cardsNamed('OPS-1');
    const page = await oneByOne(world(cards, [...turn(cards), failedChange(3), row(12, 'rais', FAILED)]));
    expect(page.button('Do it').disabled).toBe(false);

    await askAgain(page);

    expect(sent(page).map(({ text, reply, change }) => [text, reply, change])).toEqual([['Make it Friday', { messageId: 3 }, 'OPS-1']]);
    expect(page.button('Do it').disabled).toBe(true);
  });

  it('leaves the other cards free', async () => {
    const cards = cardsNamed('OPS-1', 'OPS-2');
    const page = await oneByOne(world(cards, [...turn(cards), failedChange(4), row(12, 'rais', FAILED)]));

    await askAgain(page);

    expect([page.title(), page.button('Do it').disabled]).toEqual(['Create OPS-1', false]);
  });
});

describe('an answered change', () => {
  it('keeps Do it away while a check still says an answer is under way', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await oneByOne(server);
    await page.type(field(page), 'Make it Friday');
    await send(page);
    let answering = true;
    const told = () => ok({ rows: server.rows.main, mark: 'm1', cards: server.cards.main, answering });
    Object.assign(server.serve, { '/api/chat/history': told, [CHANGES]: told });
    await server.sends[0]!.finish(ok({ question: { id: 11, at: '2026-03-10T10:00:11.000Z' }, answer: { id: 12, at: '2026-03-10T10:00:12.000Z', markdown: 'Which Friday?' } }));
    await pass(30_000);
    const beside = page.button('Do it').disabled;

    answering = false;
    await pass(30_000);

    expect([beside, page.button('Do it').disabled]).toEqual([true, false]);
  });
});

describe('words typed on a card that is over', () => {
  it.each([
    ['ended elsewhere', (server: World) => server.end('OPS-1', 'expired')],
    ['was replaced', (server: World) => server.end('OPS-1', 'skipped', { replaced: true })],
    ['left with its whole deck', (server: World) => { server.end('OPS-1', 'skipped', { replaced: true }); server.end('OPS-2', 'skipped', { replaced: true }); }],
  ])('go to the message field once when it %s', async (_name, change) => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);
    await page.type(field(page), 'Give it to Olim');

    change(server);
    await checked();
    const first = composer(page).value;
    await page.type(composer(page), '');
    server.changed();
    await checked();

    expect([first, composer(page).value]).toEqual(['Give it to Olim', '']);
  });

  it('stay out of the message field when they were sent', async () => {
    const server = world(cardsNamed('OPS-1', 'OPS-2'));
    const page = await oneByOne(server);
    await page.type(field(page), 'Give it to Olim');
    await send(page);

    server.end('OPS-1', 'expired');
    await checked();
    await checked();

    expect([composer(page).value, sent(page).map(({ text }) => text)]).toEqual(['', ['Give it to Olim']]);
  });

  it('stay in the field of a card that runs, until it has ended', async () => {
    const server = world(cardsNamed('OPS-1'));
    const page = await oneByOne(server);
    await page.type(field(page), 'Give it to Olim');

    server.cards.main = [card('OPS-1', 3, { state: 'running' })];
    server.changed();
    await checked();

    expect([field(page).value, composer(page).value]).toEqual(['Give it to Olim', '']);
  });

  it('stand in the chat as not sent while a change of another card is in the message field', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1', 'OPS-2')));
    await ask(page, 'What is left?');
    await page.type(field(page), 'Make it Friday');
    await send(page);
    await page.click(page.find('[data-action="waiting-edit"]', page.byId('waiting')));
    await page.press('Next request');
    await pass(1000);
    await page.type(field(page), 'Give it to Olim');

    await page.tap('Skip');

    expect(composer(page).value).toBe('Make it Friday');
    expect(inThread(page)).toContain('Give it to Olim');
  });

  it('stand in the chat as not sent when the message field has no room for them', async () => {
    const page = await oneByOne(world(cardsNamed('OPS-1')));
    const long = 'y'.repeat(3990);
    await page.type(composer(page), long);
    await page.type(field(page), 'Give it to Olim');

    await page.tap('Skip');

    expect(composer(page).value).toBe(long);
    expect(inThread(page)).toContain('Give it to Olim');
  });
});
