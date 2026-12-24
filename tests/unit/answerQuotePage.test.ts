import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { submitFollowUp } from '../../site/answer-page/page.js';
import { answerText, quoteAt } from '../../site/chat/assets/quote.js';
import type { FakeElement, FakeNode } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// Quoting a full answer in the real chat page: when the pop-up shows, how a quote comes over from the answer page, and
// what browser storage holds of it.

const PAGE = 'p'.repeat(22);
const MARKDOWN = 'Hall B holds **120** people.\n\n- Nilufar at night\n- Otabek by day';
const NILUFAR = { start: 25, end: 41 };
const ANSWER: Reply = { status: 200, body: { question: 'Who has the hall?', createdAt: '2026-03-02T10:00:00.000Z', removeAt: '2026-04-01T10:00:00.000Z', markdown: MARKDOWN } };
const FAILED: Reply = { status: 500, body: {} };
const SEND = '/api/chat/send';
const LIMIT: Reply = { status: 200, body: { answer: null, notice: 'limit' } };
const at = (minute: number): string => new Date(Date.UTC(2026, 2, 10, 9, minute)).toISOString();
const SENT: Reply = {
  status: 200,
  body: { question: { id: 500, at: at(5) }, answer: { id: 501, at: at(6), markdown: 'Noted.' }, conversation: { id: 't1', kind: 'thread', title: 'Until when?', at: at(6), pageId: PAGE, messageId: 2 } },
};

/** The server; a test sets what the answer page and a send give. */
function world() {
  const server = { page: ANSWER, send: SENT as Reply | Promise<Reply>, limited: false, thread: [] as object[] };
  const main = [
    { id: 1, role: 'user', at: at(1), markdown: 'The hall?' },
    { id: 2, role: 'rais', at: at(2), markdown: 'Hall B is booked.', pageId: PAGE, thread: 'button' },
  ];
  const serve = {
    '/api/chat/history': (body: Record<string, unknown>): Reply => ({ status: 200, body: { rows: body.conversation === undefined ? main : server.thread, mark: `m${server.thread.length}`, ...(server.limited ? { limit: true } : {}) } }),
    '/api/chat/changes': (): Reply => ({ status: 200, body: { mark: `m${server.thread.length}` } }),
    '/api/chat/conversations': (): Reply => ({ status: 200, body: { conversations: [] } }),
    [`/api/answers/${PAGE}`]: (): Reply => server.page,
    [SEND]: (): Reply | Promise<Reply> => server.send,
  };
  return Object.assign(server, { serve });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T12:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const sends = (page: Page) => page.requests.filter((request) => request.path === SEND).map((request) => request.body as { text: string; reply?: object });
const held = (storage: Map<string, string>): string => JSON.stringify([...storage]);
const msgs = (page: Page): FakeElement => page.byId('msgs');

/** Selects one whole piece of text on the page, as a double or triple click does. */
async function select(within: FakeElement, words: string, top = 200): Promise<void> {
  const nodes = (node: FakeNode): FakeNode[] => (node.nodeType === 3 ? [node] : node.childNodes.flatMap(nodes));
  const node = nodes(within).find((item) => (item as unknown as { data: string }).data === words)!;
  const range = { startContainer: node, startOffset: 0, endContainer: node, endOffset: words.length, intersectsNode: (other: FakeNode) => other === node, getBoundingClientRect: () => ({ top, bottom: top + 20, left: 0, right: 100 }), cloneRange: () => range };
  const { document: doc } = globalThis as unknown as { document: { getSelection: () => unknown; listeners: Map<string, Array<() => void>> } };
  doc.getSelection = () => ({ rangeCount: 1, isCollapsed: false, anchorNode: node, toString: () => words, getRangeAt: () => range, removeAllRanges: () => {} });
  for (const listener of doc.listeners.get('selectionchange') ?? []) listener();
  await flush();
}

/** The chat as the answer page opens it for a follow-up with a quote. */
async function handedOver(server: ReturnType<typeof world>, quote = NILUFAR) {
  const storage = new Map<string, string>();
  submitFollowUp({ setItem: (key: string, value: string) => void storage.set(key, value) }, PAGE, 'Until when?', '', () => {}, quote);
  const before = held(storage);
  const page = await openPage('index.html', { serve: server.serve, storage });
  await flush();
  return { page, storage, before };
}

const openThread = async (server: ReturnType<typeof world>): Promise<Page> => {
  const page = await openPage('index.html', { serve: server.serve });
  await page.click(page.find('.open', msgs(page)));
  await flush();
  return page;
};
const ask = async (page: Page, words: string): Promise<void> => {
  await page.type(page.byId('text'), words);
  await page.click(page.byId('go'));
  await flush();
};

describe('the place of a quote in an answer', () => {
  it('gives the words that stand there', () => {
    expect(quoteAt(answerText(MARKDOWN), NILUFAR)).toBe('Nilufar at night');
  });

  it.each([
    ['ends one character past the answer', { start: 42, end: 56 }],
    ['starts at a space', { start: 24, end: 41 }],
    ['ends at a space', { start: 25, end: 42 }],
  ])('gives no words when it %s', (_name, place) => {
    expect(quoteAt(answerText(MARKDOWN), place)).toBe('');
  });

  it('may end with the answer', () => {
    expect(quoteAt(answerText(MARKDOWN), { start: 42, end: 55 })).toBe('Otabek by day');
  });
});

describe('a follow-up with a quote from the answer page', () => {
  it('is sent with the words the page holds at that place, and storage never holds them', async () => {
    const { page, storage, before } = await handedOver(world());

    expect(sends(page).map(({ text, reply }) => ({ text, reply }))).toEqual([{ text: 'Until when?', reply: { quote: 'Nilufar at night' } }]);
    expect(before).toContain('Until when?');
    expect(before + held(storage)).not.toContain('Nilufar');
  });

  it('is sent without a quote when the place does not fit the answer', async () => {
    const { page } = await handedOver(world(), { start: 42, end: 56 });

    expect(sends(page).map(({ text, reply }) => ({ text, reply }))).toEqual([{ text: 'Until when?', reply: undefined }]);
  });

  it('waits unsent when the answer cannot be read, and goes with its quote on Try again', async () => {
    const server = world();
    server.page = FAILED;
    const { page, storage } = await handedOver(server);
    expect(sends(page)).toEqual([]);
    expect(msgs(page).textContent).toContain('Until when?');

    server.page = ANSWER;
    await page.click(page.find('[data-action="retry"]', msgs(page)));
    await flush();

    expect(sends(page).map(({ text, reply }) => ({ text, reply }))).toEqual([{ text: 'Until when?', reply: { quote: 'Nilufar at night' } }]);
    expect(held(storage)).not.toContain('Nilufar');
  });
});

const bar = (page: Page): FakeElement | null => page.doc.body.querySelector('.replybar');
const quoteNilufar = async (page: Page): Promise<void> => {
  await select(msgs(page).querySelector('.ans')!, 'Nilufar at night');
  await page.click(page.find('[data-action="quote-sel"]', msgs(page)));
};

describe('a quote of the answer kept while the details form is open', () => {
  /** The chat loaded again after the form cut off the first question of a thread, quoted from its answer. */
  async function backFromForm(server: ReturnType<typeof world>, answer: Reply = ANSWER): Promise<Page> {
    server.send = { status: 409, body: { state: 'details' } };
    const before = await openThread(server);
    await quoteNilufar(before);
    await ask(before, 'Until when?');
    server.send = SENT;
    server.page = answer;
    return openPage('index.html', { serve: server.serve, storage: before.storage });
  }

  it('stands in the bar with its words again and goes with the question', async () => {
    const page = await backFromForm(world());
    await flush();
    expect(bar(page)?.querySelector('.rb-t')?.textContent).toBe('Nilufar at night');

    await page.click(page.byId('go'));
    await flush();

    expect(sends(page).map(({ text, reply }) => ({ text, reply }))).toEqual([{ text: 'Until when?', reply: { quote: 'Nilufar at night' } }]);
  });

  it('holds the question back while the answer cannot be read, and never lets it go without the quote', async () => {
    const server = world();
    const page = await backFromForm(server, { status: 503, body: { state: 'busy' } });
    await flush();
    await page.click(page.byId('go'));
    await flush();
    expect(sends(page)).toEqual([]);

    server.page = ANSWER;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sends(page)).toEqual([]);
    const retry = page.find('[data-action="retry"]', msgs(page));
    expect(retry.getAttribute('aria-label')).toBe('Not sent. Try again');
    await page.click(retry);
    await flush();
    expect(sends(page).map(({ text, reply }) => ({ text, reply }))).toEqual([{ text: 'Until when?', reply: { quote: 'Nilufar at night' } }]);
  });
});

describe('the daily limit', () => {
  it('reached by a question from the answer page gives its text back with the quote, and never stores the quote', async () => {
    const server = world();
    server.send = LIMIT;
    const { page, storage } = await handedOver(server);

    expect(sends(page)).toHaveLength(1);
    expect(page.byId('text').value).toBe('Until when?');
    expect(bar(page)?.querySelector('.rb-t')?.textContent).toBe('Nilufar at night');
    expect(held(storage)).not.toContain('Nilufar');
  });

  it('reached by a question typed in the thread gives its text back with the quote of the answer', async () => {
    const server = world();
    server.send = LIMIT;
    const page = await openThread(server);
    await quoteNilufar(page);
    await ask(page, 'Until when?');

    expect(sends(page).map(({ text, reply }) => ({ text, reply }))).toEqual([{ text: 'Until when?', reply: { quote: 'Nilufar at night' } }]);
    expect(page.byId('text').value).toBe('Until when?');
    expect(bar(page)?.querySelector('.rb-t')?.textContent).toBe('Nilufar at night');
    expect(held(page.storage)).not.toContain('Nilufar');
  });

  it('reached before the answer page handed its question over leaves text and quote in the composer, unsent', async () => {
    const server = world();
    server.limited = true;
    const { page, storage } = await handedOver(server);
    await flush();

    expect(sends(page)).toEqual([]);
    expect(page.byId('text').value).toBe('Until when?');
    expect(bar(page)?.querySelector('.rb-t')?.textContent).toBe('Nilufar at night');
    expect(held(storage)).not.toContain('Nilufar');
  });
});

describe('a question with a quote of the answer above it', () => {
  it('is drawn from the history with its quote, and a tap on that boxes the words in the answer', async () => {
    const server = world();
    const page = await openThread(server);
    await ask(page, 'Until when?');
    server.thread = [
      { id: 500, role: 'user', at: at(5), markdown: 'Until when?' },
      { id: 501, role: 'rais', at: at(6), markdown: 'Noted.' },
      { id: 502, role: 'user', at: at(7), markdown: 'Every night?', reply: { quote: 'Nilufar at night' } },
    ];
    await vi.advanceTimersByTimeAsync(5000);
    const block = page.find('.qblock', page.find('.me[data-id="502"]', msgs(page)));
    expect(block.querySelector('.q-t')!.textContent).toBe('Nilufar at night');
    Object.assign(page.doc, { createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [{ left: 20, top: 120, width: 60, height: 27 }], getBoundingClientRect: () => ({ top: 120, height: 27 }) }) });
    const boxes = (): number => page.doc.body.querySelectorAll('.quotemarks i').length;
    expect(boxes()).toBe(0);

    await page.click(block);

    expect([boxes(), msgs(page).querySelector('.ans')!.classList.contains('hl')]).toEqual([1, false]);
  });
});

describe('quoting on the answer page', () => {
  const open = async (): Promise<Page> => {
    const page = await openPage('answer', { serve: world().serve, pathname: `/a/${PAGE}` });
    await flush();
    await select(page.byId('app'), 'Nilufar at night');
    return page;
  };
  const escape = (page: Page): void => {
    for (const listener of page.doc.listeners.get('keydown') ?? []) (listener as (event: object) => void)({ key: 'Escape', isComposing: false, preventDefault: () => {} });
  };

  it('puts the words in the bar and hands over their place with the follow-up', async () => {
    const page = await open();
    await page.click(page.find('[data-action="quote-sel"]'));
    expect(bar(page)?.querySelector('.rb-t')?.textContent).toBe('Nilufar at night');

    await page.type(page.byId('text'), 'Until when?');
    await page.click(page.byId('go'));

    expect(page.navigations).toEqual(['/app#tgWebAppData=TEST']);
    expect(held(page.storage)).toContain('\\"quote\\":{\\"start\\":25,\\"end\\":41}');
    expect(held(page.storage)).not.toContain('Nilufar');
  });

  it('gives up the pop-up on the first Escape and the quote on the second', async () => {
    const page = await open();
    await page.click(page.find('[data-action="quote-sel"]'));
    await select(page.byId('app'), 'Otabek by day');
    expect([page.doc.body.querySelector('.qpop') !== null, bar(page) !== null]).toEqual([true, true]);

    escape(page);
    expect([page.doc.body.querySelector('.qpop') !== null, bar(page) !== null]).toEqual([false, true]);

    escape(page);
    expect(bar(page)).toBeNull();
  });
});

describe('the pop-up over selected words', () => {
  it.each([
    ['above them with a mouse', { finePointer: true }, 200, '192px'],
    ['below them by touch, clear of the handles', { coarsePointer: true }, 200, '248px'],
    ['above the menu of the phone by touch at the end of the view', { coarsePointer: true }, 760, '696px'],
  ])('stands %s', async (_name, pointer, top, expected) => {
    vi.stubGlobal('innerHeight', 800);
    const page = await openPage('index.html', { serve: world().serve, ...pointer });
    Object.assign(page.doc.documentElement, { clientWidth: 390 });
    await select(msgs(page), 'Hall B is booked.', top);

    expect(page.find('.qpop', msgs(page)).style.top).toBe(expected);
  });

  it('quotes the answer on top of a thread', async () => {
    const page = await openThread(world());
    await select(msgs(page).querySelector('.ans')!, 'Nilufar at night');
    await page.click(page.find('[data-action="quote-sel"]', msgs(page)));
    await ask(page, 'Until when?');

    expect(sends(page)[0]!.reply).toEqual({ quote: 'Nilufar at night' });
  });

  it('leaves only the place of the quote in storage when the details form comes first', async () => {
    const server = world();
    server.send = { status: 409, body: { state: 'details' } };
    const page = await openThread(server);
    await select(msgs(page).querySelector('.ans')!, 'Nilufar at night');
    await page.click(page.find('[data-action="quote-sel"]', msgs(page)));
    await ask(page, 'Until when?');

    expect(held(page.storage)).toContain('Until when?');
    expect(held(page.storage)).toContain('\\"start\\":25,\\"end\\":41');
    expect(held(page.storage)).not.toContain('Nilufar');
  });

  it('stays over the selected words when an answer comes in below them', async () => {
    const server = world();
    const page = await openThread(server);
    let reply: (value: Reply) => void = () => undefined;
    server.send = new Promise<Reply>((resolve) => (reply = resolve));
    await ask(page, 'Until when?');
    await select(msgs(page).querySelector('.ans')!, 'Nilufar at night');
    const shown = msgs(page).querySelector('.qpop');

    reply(SENT);
    await flush();

    expect(msgs(page).querySelector('.ai[data-id="501"]')?.textContent).toContain('Noted.');
    expect(shown).not.toBeNull();
    expect(msgs(page).querySelector('.qpop') === shown).toBe(true);
  });

  it('goes when the daily limit is reached while it is open', async () => {
    const server = world();
    const page = await openThread(server);
    let reply: (value: Reply) => void = () => undefined;
    server.send = new Promise<Reply>((resolve) => (reply = resolve));
    await ask(page, 'Until when?');
    await select(msgs(page).querySelector('.ans')!, 'Nilufar at night');
    const during = msgs(page).querySelectorAll('.qpop').length;

    reply(LIMIT);
    await flush();

    expect([during, msgs(page).querySelectorAll('.qpop').length]).toEqual([1, 0]);
  });

  it('does not show over an answer or a message once the daily limit is reached', async () => {
    const server = world();
    const page = await openThread(server);
    await ask(page, 'Until when?');
    const answer = msgs(page).querySelector('.ans')!;
    const message = msgs(page).querySelector('.ai[data-id="501"]')!;
    await select(answer, 'Nilufar at night');
    expect(answer.querySelector('.qpop')).not.toBeNull();
    await select(message, 'Noted.');
    expect(message.querySelector('.qpop')).not.toBeNull();

    server.send = LIMIT;
    await ask(page, 'And then?');
    await select(msgs(page).querySelector('.ans')!, 'Nilufar at night');
    expect(msgs(page).querySelector('.qpop')).toBeNull();
    await select(msgs(page).querySelector('.ai[data-id="501"]')!, 'Noted.');
    expect(msgs(page).querySelector('.qpop')).toBeNull();
  });
});
