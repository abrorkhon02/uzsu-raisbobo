import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardsNamed, oneByOne, world as cardWorld } from '../helpers/cardWorld';
import { fire } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// What a question names with "@", from the list of the message field to the body of the send. The real page is driven
// over a server that offers two pages and whose answers the test gives when it wants to.

const SEND = '/api/chat/send';
const WAITING = 'rais.waiting';
const FAILED_ANSWER = '⚠️ That did not work, and it is my fault. Try again in a bit.';
const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const FERRY = { kind: 'page', id: 'ferry-plan' };
const CREW = { kind: 'page', id: 'crew-list' };
const PAGES = [
  { ...FERRY, name: 'Ferry timetable' },
  { ...CREW, name: 'Crew roster' },
];
const offered = (body: Record<string, unknown>): Reply => ok({ rows: PAGES.filter(({ name }) => body.query !== '' && name.toLowerCase().startsWith(String(body.query).toLowerCase())), kinds: body.query === '' ? ['page'] : [] });

/** The answer to a question stored as `id`. */
const stored = (id: number, answer: string, question: Record<string, unknown> = {}): Reply =>
  ok({ question: { id, at: `2026-03-10T10:00:${id}.000Z`, ...question }, answer: { id: id + 1, at: `2026-03-10T10:00:${id + 1}.000Z`, markdown: answer } });

function server() {
  const finish: Array<(reply: Reply) => void> = [];
  const serve: NonNullable<OpenOptions['serve']> = {
    '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
    '/api/chat/changes': () => ok({ mark: 'm' }),
    '/api/chat/conversations': () => ok({ conversations: [{ id: 'n1', kind: 'chat', title: 'Budget', at: '2026-03-10T09:30:00.000Z' }] }),
    '/api/chat/mentions': offered,
    [SEND]: () => new Promise<Reply>((resolve) => finish.push(resolve)),
  };
  return {
    open: (options: OpenOptions = {}) => openPage('index.html', { serve, reduced: true, ...options }),
    async answer(at: number, reply: Reply): Promise<void> {
      finish[at]!(reply);
      await flush();
    },
  };
}

const field = (page: Page) => page.byId('text');
/** What each send carried beside its ids and its sign-in. */
const sends = (page: Page) =>
  page.requests.filter(({ path }) => path === SEND).map(({ body }) => {
    const { text, files, change, reply, mentions } = body as Record<string, unknown>;
    return { text, files, change, reply, mentions };
  });
const plain = { files: undefined, change: undefined, reply: undefined, mentions: undefined };
/** Types "@" and the start of a title after what the field holds, and takes the row of the list. */
async function name(page: Page, start: string): Promise<void> {
  await page.type(field(page), `${field(page).value}@${start}`);
  await page.click(page.find('.atpanel [role="option"]'));
}
async function ask(page: Page, words: string, ...starts: string[]): Promise<void> {
  await page.type(field(page), `${words} `);
  for (const start of starts) await name(page, start);
  await page.click(page.byId('go'));
}
const chips = (page: Page) => page.byId('composer').querySelectorAll('.chip .t').map((node) => node.textContent);

class FakeXhr {
  static sent: FakeXhr[] = [];
  upload = {};
  onload?: () => void;
  status = 200;
  responseText = JSON.stringify({ fileId: 'any', kind: 'pdf', name: 'x', bytes: 1, pages: 2 });
  headers: Record<string, string> = {};
  open(): void {}
  setRequestHeader(header: string, value: string): void {
    this.headers[header] = value;
  }
  send(): void {
    FakeXhr.sent.push(this);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
  FakeXhr.sent = [];
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('what a waiting message names with "@"', () => {
  it('is joined with what the next one names, and goes with both', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Read it', 'fer');
    await ask(page, 'And this', 'crew');
    await rais.answer(0, stored(20, 'Done.'));

    expect(sends(page)).toEqual([
      { ...plain, text: 'First' },
      { ...plain, text: 'Read it\nAnd this', mentions: [FERRY, CREW] },
    ]);
  });

  it('is kept for a reload as kind and id, without its name', async () => {
    const page = await server().open();
    await ask(page, 'First');
    await ask(page, 'Read it', 'fer');

    const kept = page.storage.get(WAITING)!;
    expect((JSON.parse(kept) as { mentions: unknown }[]).map(({ mentions }) => mentions)).toEqual([[FERRY]]);
    expect(kept).not.toContain('Ferry timetable');
  });

  it('is back in the field after a reload and goes from there', async () => {
    const rais = server();
    const before = await rais.open();
    await ask(before, 'First');
    await ask(before, 'Read it', 'fer');

    const page = await rais.open({ storage: before.storage });
    const shown = [field(page).value, chips(page)];
    await page.click(page.byId('go'));

    expect(shown).toEqual(['Read it', ['Page']]);
    expect(sends(page)).toEqual([{ ...plain, text: 'Read it', mentions: [FERRY] }]);
  });
});

describe('what the message field names with "@"', () => {
  it('stays with its chat while another one is open', async () => {
    const page = await server().open();
    await page.type(field(page), 'Read it ');
    await name(page, 'fer');
    const drawer = page.byId('drawer');

    await page.click(page.byId('menubtn'));
    await page.click(page.find('.trow [data-nav="open"]', drawer));
    const there = chips(page);
    await page.click(page.byId('menubtn'));
    await page.click(page.find('[data-nav="main"]', drawer));

    expect([there, chips(page)]).toEqual([[], ['Ferry timetable']]);
  });

  it('comes back from the details form with that of the message that waited behind it', async () => {
    const rais = server();
    const before = await rais.open();
    await ask(before, 'First', 'crew');
    await ask(before, 'Second', 'fer');
    await rais.answer(0, { status: 409, body: { state: 'details' } });

    const page = await rais.open({ storage: before.storage });
    await page.click(page.byId('go'));

    expect(sends(page)).toEqual([{ ...plain, text: 'First\nSecond', mentions: [CREW, FERRY] }]);
  });
});

describe('what a question names with "@"', () => {
  it('goes beside its files, each in its own field', async () => {
    const page = await server().open();
    Object.assign(page.byId('pick-file'), { files: [{ name: 'plan.pdf', type: 'application/pdf', size: 1000 }] });
    fire(page.byId('pick-file'), 'change');
    await flush();
    FakeXhr.sent[0]!.onload!();
    await flush();

    await ask(page, 'Compare them', 'fer');

    expect(sends(page)).toEqual([{ ...plain, text: 'Compare them', files: [FakeXhr.sent[0]!.headers['x-file-id']], mentions: [FERRY] }]);
  });

  it('makes words said to a card a plain reply to it', async () => {
    const cards = cardWorld(cardsNamed('OPS-1'));
    Object.assign(cards.serve, { '/api/chat/mentions': offered });
    const page = await oneByOne(cards);
    await ask(page, 'What is left?');
    // A change said to the card waits, and the pencil takes it into the message field.
    await page.type(page.shown().querySelector('input')!, 'Make it like');
    await page.click(page.button('Send the change'));
    await page.click(page.find('[data-action="waiting-edit"]', page.byId('waiting')));
    await cards.sends[0]!.finish(stored(20, 'One task.'));

    await ask(page, field(page).value, 'fer');

    expect(sends(page).at(-1)).toEqual({ ...plain, text: 'Make it like', reply: { messageId: 3 }, mentions: [FERRY] });
  });

  it('goes again with the second try of a send that failed', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'Read it', 'fer');
    await rais.answer(0, { status: 500, body: {} });

    await page.click(page.find('[data-action="retry"]'));

    expect(sends(page)).toEqual([
      { ...plain, text: 'Read it', mentions: [FERRY] },
      { ...plain, text: 'Read it', mentions: [FERRY] },
    ]);
  });

  it('goes again when a failed answer is asked for once more', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'Read it', 'fer');
    await rais.answer(0, stored(20, FAILED_ANSWER, { mentions: [PAGES[0]] }));

    await page.click(page.find('[data-action="ask-again"]'));

    expect(sends(page)).toEqual([
      { ...plain, text: 'Read it', mentions: [FERRY] },
      { ...plain, text: 'Read it', mentions: [FERRY] },
    ]);
  });
});
