import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage } from '../helpers/miniApp';
import { card, cardRow, cardsNamed, checked, fakeClock, item, ok, oneByOne, open, pass, row, SEND, settled, turn, world, type Card, type CardPage, type World } from '../helpers/cardWorld';

// A card and the new version that takes its place: what ties the two, and what of the old one goes over to the new one.

fakeClock();

const steps = () => [item('Pay the deposit'), item('Print posters'), item('Send the call')];
const batch = (name = 'b', messageId = 3, items = steps()) => card(name, messageId, { kind: 'linear_batch', title: 'Tasks in Linear', items });
/** A card as the server tells it once another took its place; without `replacedBy` after a restart. */
const gave = (old: Card, replacedBy?: string) => ({ id: old.id, messageId: old.messageId, kind: old.kind, state: 'changed', replaced: true as const, ...(replacedBy === undefined ? {} : { replacedBy }) });
const rows = (page: CardPage, index = 0): [string, string][] => page.kard(index).querySelectorAll('.rows li').map((li) => [li.querySelector('.rt')!.textContent, li.getAttribute('data-st')!]);
/** What each deck holds, as a list or as one card. */
const titles = (page: CardPage): string[][] => page.decks().map((_, index) => page.kard(index).querySelectorAll('.rt, h3').map((node) => node.textContent));
const foot = (page: Pick<CardPage, 'kard'>, index = 0): [string, boolean][] => page.kard(index).querySelectorAll('.bfoot button').map((node) => [node.textContent, node.disabled]);
const sent = (page: CardPage) => page.requests.filter((request) => request.path === SEND).map((request) => {
  const { text, reply, change, files } = request.body as { text: string; reply?: unknown; change?: string; files?: unknown };
  return { text, reply, change, ...(files === undefined ? {} : { files }) };
});
/** The answer the bot gives to a turn that did not work. */
const FAILED = '⚠️ That did not work, and it is my fault. Try again in a bit.';
/** A stored question that was a reply to the message of the card. */
const asReply = (id: number, words: string) => ({ ...row(id, 'user', words), reply: { messageId: 3 } });
const answer = (id: number) => ok({ question: { id, at: `2026-03-10T10:00:${id}.000Z` }, answer: { id: id + 1, at: `2026-03-10T10:00:${id + 1}.000Z`, markdown: 'Changed.' } });
/** Opens a row of the list, types into its field and sends the words. */
const change = async (page: Pick<CardPage, 'kard' | 'click' | 'type'>, index: number, words: string): Promise<void> => {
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
  it('keeps a card of one action left out in the version that takes its place, when it was left out on the way', async () => {
    const [first, second] = cardsNamed('OPS-1', 'OPS-2') as [Card, Card];
    const server = world([first, second]);
    const page = await open(server);
    await change(page, 0, 'Friday');
    await page.press('Leave out: Create OPS-1');

    await answered(server, 0, 11, [gave(first, 'NEW'), second, card('NEW', 13)]);
    await checked();
    await settled();

    expect(rows(page)).toEqual([['Create NEW', 'left'], ['Create OPS-2', 'waiting']]);
    await page.press('Confirm 1');
    await settled();
    await page.press('Cancel');
    expect(page.calls()).toEqual([{ cards: ['OPS-2'] }, { skip: ['NEW'] }]);
  });

  it('leaves out the whole of a new version with several steps of a card of one action that was left out', async () => {
    const [first, second] = cardsNamed('OPS-1', 'OPS-2') as [Card, Card];
    const server = world([first, second]);
    const page = await open(server);
    await change(page, 0, 'Make it two');
    await page.press('Leave out: Create OPS-1');

    await answered(server, 0, 11, [gave(first, 'NEW'), second, batch('NEW', 13, [item('Book the hall'), item('Print posters')])]);
    await checked();
    await settled();

    expect(rows(page)).toEqual([['Book the hall', 'left'], ['Print posters', 'left'], ['Create OPS-2', 'waiting']]);
  });

  it('moves a new version that a check brought first into the place of the old card once that ends', async () => {
    const [first, second] = cardsNamed('OPS-1', 'OPS-2') as [Card, Card];
    const server = world([first, second]);
    const page = await open(server);
    await change(page, 0, 'Friday');
    server.cards.main = [first, second, card('NEW', 13)];
    server.rows.main = [...server.rows.main!, row(11, 'user', 'A change'), cardRow(13)];
    server.changed();
    await checked();
    await settled();
    expect(titles(page)).toEqual([['Create OPS-1', 'Create OPS-2'], ['Create NEW']]);

    server.cards.main = [gave(first, 'NEW'), second, card('NEW', 13)];
    server.changed();
    await server.sends[0]!.finish(answer(11));
    await checked();
    await settled();

    expect(titles(page)).toEqual([['Create NEW', 'Create OPS-2']]);
  });

  it('leaves out of a new version that already stood alone the steps left out of the old card', async () => {
    const server = world([batch()]);
    const page = await open(server);
    await page.press('Leave out: Pay the deposit');
    await change(page, 1, 'Make it 300');
    server.cards.main = [batch(), batch('b2', 6)];
    server.rows.main = [...server.rows.main!, row(4, 'user', 'A change'), cardRow(6)];
    server.changed();
    await checked();
    await settled();
    expect(page.decks()).toHaveLength(2);

    server.cards.main = [gave(batch(), 'b2'), batch('b2', 6)];
    server.changed();
    await server.sends[0]!.finish(answer(4));
    await checked();
    await settled();

    expect(page.decks()).toHaveLength(1);
    expect(rows(page)).toEqual([['Pay the deposit', 'left'], ['Print posters', 'waiting'], ['Send the call', 'waiting']]);
  });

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
    await page.press('Confirm 2');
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
    expect(during).toEqual([['Confirm all', true], ['Check each', true], ['Cancel', true]]);
    expect(foot(page)).toEqual([['Confirm all', false], ['Check each', false], ['Cancel', false]]);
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

    expect(held).toEqual([['Confirm all', true], ['Check each', true], ['Cancel', true]]);
    expect(sent(page)[1]).toEqual({ text: 'Print posters: Make it 300', reply: { messageId: 6 }, change: 'b2' });
  });

  it('is tried again word for word when the first send may be stored', async () => {
    const page = await failed({ status: 0, body: null });
    const held = foot(page);

    await page.click(page.find('[data-action="retry"]', page.msgs));

    expect(held).toEqual([['Confirm all', true], ['Check each', true], ['Cancel', true]]);
    expect(sent(page)[1]).toEqual({ text: 'Print posters: Make it 300', reply: { messageId: 3 }, change: 'b' });
  });

  it('is asked again for the new version after its answer failed', async () => {
    const server = world([batch()]);
    const page = await open(server);
    await change(page, 1, 'Make it 300');
    server.cards.main = [gave(batch(), 'b2'), batch('b2', 6)];
    server.rows.main = [...server.rows.main!, asReply(4, 'Print posters: Make it 300'), row(5, 'rais', FAILED), cardRow(6)];
    server.changed();
    await server.sends[0]!.finish(ok({ question: { id: 4, at: '2026-03-10T10:00:04.000Z' }, answer: { id: 5, at: '2026-03-10T10:00:05.000Z', markdown: FAILED }, unanswered: true }));
    await checked();
    await settled();

    await page.click(page.find('[data-action="ask-again"]', page.msgs));

    expect(sent(page)[1]).toEqual({ text: 'Print posters: Make it 300', reply: { messageId: 6 }, change: 'b2' });
    expect(foot(page)).toEqual([['Confirm all', true], ['Check each', true], ['Cancel', true]]);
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

    expect(held).toEqual([['Confirm all', true], ['Check each', true], ['Cancel', true]]);
    expect(sent(page)[1]).toEqual({ text: 'Print posters: Make it 300', reply: { messageId: 6 }, change: 'b2' });
  });
});

/** An upload of a file or a recording, which a test ends when it wants to. */
class FakeXhr {
  static sent: FakeXhr[] = [];
  upload = {};
  onload?: () => void;
  status = 0;
  responseText = '';
  headers: Record<string, string> = {};
  open(): void {}
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  send(): void {
    FakeXhr.sent.push(this);
  }
  abort(): void {}
}

class FakeRecorder {
  static isTypeSupported = (type: string): boolean => type === 'audio/mp4';
  state = 'inactive';
  mimeType = 'audio/mp4';
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  start(): void {
    this.state = 'recording';
  }
  stop(): void {
    this.state = 'inactive';
    void Promise.resolve().then(() => {
      this.ondataavailable!({ data: new Blob(['spoken']) });
      this.onstop!();
    });
  }
}

const microphone = { mediaDevices: { getUserMedia: () => Promise.resolve({ getTracks: () => [{ addEventListener: () => {}, stop: () => {} }] }) } };

describe('a change taken back to the message field', () => {
  beforeEach(() => {
    FakeXhr.sent = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    vi.stubGlobal('MediaRecorder', FakeRecorder);
  });

  /** The chat page in a browser that can record. */
  const recording = async (server: World) => {
    const page = await openPage('index.html', { serve: server.serve, navigator: microphone });
    return { ...page, kard: () => page.byId('msgs').querySelector('.kard')! };
  };
  type Recording = Awaited<ReturnType<typeof recording>>;
  const answeredUpload = async (body: unknown): Promise<void> => {
    Object.assign(FakeXhr.sent[0]!, { status: 200, responseText: JSON.stringify(body) });
    FakeXhr.sent[0]!.onload!();
    await flush();
  };
  const attach = async (page: Recording): Promise<void> => {
    const input = page.byId('pick-file');
    Object.assign(input, { files: [{ name: 'plan.pdf', type: 'application/pdf', size: 1000 }] });
    fire(input, 'change');
    await flush();
    await answeredUpload({ fileId: 'any', kind: 'pdf', name: 'plan.pdf', bytes: 1, pages: 2 });
  };
  const record = async (page: Recording): Promise<void> => {
    await page.type(page.byId('text'), '');
    await page.click(page.byId('mic'));
    // The microphone opens once the pill has been painted, one frame later.
    await pass(17);
    await pass(2000);
    await page.click(page.byId('rsend'));
  };
  const addFile = async (page: Recording): Promise<void> => {
    await attach(page);
    await page.click(page.byId('go'));
  };
  /** A recording is uploaded only when it goes. */
  const heard = (): Promise<void> => answeredUpload({ state: 'heard', transcript: 'Make it 300' });
  const addRecording = async (page: Recording): Promise<void> => {
    await record(page);
    await heard();
  };
  const nothingMore = async (): Promise<void> => {};
  const bodies = (page: Recording) => page.requests.filter((request) => request.path === SEND).map((request) => {
    const { text, reply, change, files, voice } = request.body as Record<string, unknown>;
    return { text, reply, change, files, voice };
  });
  /** A change of the second step that waited behind a question, taken back with the pencil. */
  const takenBack = async (server: World): Promise<Recording> => {
    const page = await recording(server);
    await page.type(page.byId('text'), 'What is left?');
    await page.click(page.byId('go'));
    await change(page, 1, 'Make it 300');
    await page.click(page.find('[data-action="waiting-edit"]', page.byId('waiting')));
    return page;
  };
  const held: [string, boolean][] = [['Confirm all', true], ['Check each', true], ['Cancel', true]];
  const free: [string, boolean][] = [['Confirm all', false], ['Check each', false], ['Cancel', false]];

  it('goes out as a change of its card while it is words alone', async () => {
    const server = world([batch()]);
    const page = await takenBack(server);
    await answered(server, 0, 4, [batch()]);
    await checked();
    await settled();
    const before = foot(page);

    await page.click(page.byId('go'));

    expect(before).toEqual(held);
    expect(bodies(page)[1]).toEqual({ text: 'Print posters: Make it 300', reply: { messageId: 3 }, change: 'b' });
    expect(foot(page)).toEqual(held);
  });

  const file = { text: 'Print posters: Make it 300', reply: { messageId: 3 }, files: [expect.any(String)] };
  const spoken = { voice: true, reply: { messageId: 3 } };

  it.each([
    ['a file', addFile, file],
    ['a recording', addRecording, spoken],
  ])('goes as a plain reply with %s, and lets go of the card', async (_name, add, body) => {
    const server = world([batch()]);
    const page = await takenBack(server);
    await answered(server, 0, 4, [batch()]);
    await checked();
    await settled();
    const before = foot(page);

    await add(page);

    expect(before).toEqual(held);
    expect(bodies(page)[1]).toStrictEqual({ text: undefined, change: undefined, files: undefined, voice: undefined, ...body });
    expect(foot(page)).toEqual(free);
  });

  it.each([
    ['a file', addFile, nothingMore, file],
    ['a recording', record, heard, spoken],
  ])('waits as a plain reply with %s while Rais still answers', async (_name, add, goes, body) => {
    const server = world([batch()]);
    const page = await takenBack(server);
    const before = foot(page);

    await add(page);
    const waiting = [bodies(page).length, foot(page)];
    await answered(server, 0, 4, [batch()]);
    await checked();
    await settled();
    await goes();

    expect(before).toEqual(held);
    expect(waiting).toEqual([1, free]);
    expect(bodies(page)[1]).toStrictEqual({ text: undefined, change: undefined, files: undefined, voice: undefined, ...body });
  });

  it('stays in the card field while a message with a file waits, which goes without it', async () => {
    const server = world([batch()]);
    const page = await recording(server);
    await page.type(page.byId('text'), 'What is left?');
    await page.click(page.byId('go'));
    await page.type(page.byId('text'), 'Read it');
    await addFile(page);

    await change(page, 1, 'Make it 300');
    const kept = [page.kard().querySelectorAll('.rows li')[1]!.querySelector('input')!.value, page.byId('waiting').querySelector('.wt')!.textContent];
    await answered(server, 0, 4, [batch()]);
    await checked();
    await settled();

    expect(kept).toEqual(['Make it 300', 'Read it']);
    expect(bodies(page).slice(1)).toStrictEqual([{ text: 'Read it', reply: undefined, change: undefined, files: [expect.any(String)], voice: undefined }]);
  });
});

describe('a tap as a card joins the deck on screen', () => {
  it.each([
    ['takes the place of another', (server: World, [first, second]: [Card, Card]) => [gave(first, 'NEW'), second, card('NEW', 5)], 'Confirm all', ['NEW', 'OPS-2']],
    ['comes on top', (server: World, [first, second]: [Card, Card]) => [first, second, card('NEW', 5)], 'Confirm all', ['OPS-1', 'OPS-2', 'NEW']],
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

    const locked = () => page.kard().querySelectorAll('.rdrop').map((node) => node.disabled);
    const off = locked();
    await page.press('Bring back: Pay the deposit');
    await page.press('Leave out: Send the call');
    const during = rows(page).map(([, state]) => state);
    await answered(server, 0, 4, [batch()]);
    await checked();
    const on = locked();
    await page.press('Bring back: Pay the deposit');

    expect([off, on]).toEqual([[true, true, true], [false, false, false]]);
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

  it('send no skip of the card when all were left out and the failed change is asked again', async () => {
    const cards = [batch()];
    const server = world(cards, [...turn(cards), asReply(11, 'Make it Friday'), row(12, 'rais', FAILED)]);
    const page = await open(server);
    await page.press('Leave out: Pay the deposit');
    await page.press('Leave out: Print posters');
    await page.press('Leave out: Send the call');
    const before = foot(page);

    await page.click(page.find('[data-action="ask-again"]', page.msgs));
    await page.press('Cancel');

    expect([before, foot(page), page.calls()]).toEqual([[['Cancel', false]], [['Cancel', true]], []]);
  });
});
