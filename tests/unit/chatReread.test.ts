import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// Opening a chat or a thread, and coming back to the page, read the history again. Losing access to a summary or to a
// thread changes no conversation, so the cheap check answers with the same mark and only that read says so.

const PAGE = 'p'.repeat(22);
const HISTORY = '/api/chat/history';
const SEND = '/api/chat/send';
const ANSWER = `/api/answers/${PAGE}`;
const LINE = 'Summary: DE Infocom, 3 Mar 2026';
const SECRET = 'The venue moved to Hall C.';
const CLOSED = 'This answer isn’t available to you.';
const REMOVED: Reply = { status: 410, body: { state: 'removed' } };
const BUSY: Reply = { status: 503, body: { state: 'busy' } };

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const at = (second: number): string => new Date(Date.UTC(2026, 2, 10, 9, 0, second)).toISOString();
const q = (id: number, markdown: string) => ({ id, role: 'user', at: at(id), markdown });
const a = (id: number, markdown: string, extra: object = {}) => ({ id, role: 'rais', at: at(id), markdown, ...extra });

/** The server: the main chat with a summary in it, one more chat and a thread under the summary. */
function world({ thread = true } = {}) {
  const server = {
    /** The reader left the group the summary was made from. */
    lost: false,
    /** What every history read answers instead, when set. */
    broken: null as Reply | Promise<Reply> | null,
    answering: null as Promise<Reply> | null,
    mark: 'm',
    main: [q(1, 'What happened there?'), a(2, LINE), q(3, 'Thanks')],
    history: (body: Record<string, unknown>): Reply | Promise<Reply> => {
      if (server.broken !== null) return server.broken;
      const id = body.conversation as string | undefined;
      if (id === 'c1') return ok({ rows: [q(11, 'What does a stall cost?'), a(12, server.lost ? 'Ask the exec team.' : 'It costs 40 EUR.')], mark: server.mark, answering: false });
      if (id === 't1') return server.lost ? REMOVED : ok({ rows: [q(21, 'How many seats?'), a(22, 'One hundred and twenty.')], mark: server.mark, answering: false });
      const rows = server.main.map((row) => (row.id === 2 ? { ...row, pageId: PAGE, thread: 'button', summary: true, ...(server.lost ? { closed: true } : { firstPart: SECRET }) } : row));
      return ok({ rows, mark: server.mark, answering: false });
    },
  };
  const conversations = [
    { id: 'c1', kind: 'chat', title: 'Stall fees', at: '2026-03-10T11:00:00.000Z' },
    ...(thread ? [{ id: 't1', kind: 'thread', title: 'Seats', at: '2026-03-10T11:30:00.000Z', pageId: PAGE, messageId: 2, messages: 2 }] : []),
  ];
  const serve: Record<string, (body: Record<string, unknown>) => Reply | Promise<Reply>> = {
    [HISTORY]: (body) => server.history(body),
    // The check compares marks from a cached tier: a lost summary or thread leaves the mark as it was.
    '/api/chat/changes': () => ok({ mark: server.mark }),
    '/api/chat/conversations': () => ok({ conversations }),
    [SEND]: () => server.answering!,
    [ANSWER]: () => (server.lost ? REMOVED : ok({ question: 'Venue meeting', createdAt: '2026-03-02T10:00:00.000Z', markdown: SECRET })),
  };
  return Object.assign(server, { serve });
}

let windowListeners: Map<string, Array<(event: object) => void>>;

beforeEach(() => {
  vi.stubEnv('TZ', 'UTC');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T12:00:00.000Z'));
  windowListeners = new Map();
  vi.stubGlobal('addEventListener', (type: string, listener: (event: object) => void) => windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener]));
  vi.stubGlobal('removeEventListener', () => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function open(server: ReturnType<typeof world>, options: { storage?: Map<string, string> } = {}): Promise<Page> {
  const page = await openPage('index.html', { ...options, serve: server.serve, layout: (element) => (element.id === 'msgs' ? 2000 : undefined) });
  page.byId('msgs').clientHeight = 500;
  return page;
}

const msgs = (page: Page): FakeElement => page.byId('msgs');
const shown = (page: Page): string[] =>
  msgs(page)
    .querySelectorAll('.me[data-id], .ai[data-id]')
    .map((node) => node.querySelector('p')?.textContent ?? '');
const lines = (page: Page): Array<string | null> => msgs(page).querySelectorAll('.tline').map((line) => line.getAttribute('aria-label'));
const reads = (page: Page): number => page.requests.filter((request) => request.path === HISTORY).length;
const chooseRow = async (page: Page, title: string): Promise<void> => {
  await page.click(page.byId('menubtn'));
  const rows = page.byId('drawer').querySelectorAll('.trow');
  await page.click(page.find('[data-nav="open"]', rows.find((item) => item.querySelector('.rt')?.textContent === title)));
};
const chooseMain = async (page: Page): Promise<void> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('[data-nav="main"]', page.byId('drawer')));
};
const openThread = (page: Page) => page.click(msgs(page).querySelector('.tline')!);
const goBack = (page: Page) => page.click(page.byId('chattl').querySelector('.way')!);

async function visibility(page: Page, state: 'hidden' | 'visible'): Promise<void> {
  Object.assign(page.doc, { visibilityState: state });
  fire(page.doc.body, 'visibilitychange');
  await flush();
}
async function windowEvent(type: string, extra: object = {}): Promise<void> {
  for (const listener of windowListeners.get(type) ?? []) listener(extra);
  await flush();
}
/** The phone brings the Mini App back: the WebView and Telegram each say so. */
async function comeBack(page: Page): Promise<void> {
  await visibility(page, 'hidden');
  await visibility(page, 'visible');
  await page.telegram('activated');
}
const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

const BEFORE = ['What happened there?', SECRET, 'Thanks'];
const AFTER = ['What happened there?', CLOSED, 'Thanks'];

describe('the main chat, come back to', () => {
  it.each([
    ['the page is visible again', (page: Page) => visibility(page, 'visible')],
    ['Telegram brings the Mini App back', (page: Page) => page.telegram('activated')],
    ['the window gets the focus', () => windowEvent('focus')],
    ['the back cache returns it', () => windowEvent('pageshow', { persisted: true })],
  ])('replaces a summary the reader lost, with one read, when %s', async (_how, back) => {
    const server = world();
    const page = await open(server);
    expect(shown(page)).toEqual(BEFORE);
    server.lost = true;
    const before = reads(page);

    await back(page);

    expect([shown(page), reads(page) - before]).toEqual([AFTER, 1]);
  });

  it('reads again when the reader leaves and comes back once more', async () => {
    const server = world();
    const page = await open(server);
    await comeBack(page);
    await pass(2000);
    server.lost = true;
    const before = reads(page);

    await comeBack(page);

    expect([shown(page), reads(page) - before]).toEqual([AFTER, 1]);
  });

  it('keeps the text while nothing brings the reader back', async () => {
    const server = world();
    const page = await open(server);
    server.lost = true;

    await pass(60_000);

    expect([shown(page), reads(page)]).toEqual([BEFORE, 1]);
  });

  it('keeps what it shows when the read fails, and reads again with the next check', async () => {
    const server = world();
    const page = await open(server);
    server.lost = true;
    server.broken = BUSY;

    await comeBack(page);
    const during = shown(page);
    server.broken = null;
    await pass(8000);

    expect([during, shown(page)]).toEqual([BEFORE, AFTER]);
  });

  it('neither scrolls nor draws the list again when the rows are the same', async () => {
    const page = await open(world());
    msgs(page).scrollTop = 300;
    fire(msgs(page), 'scroll');
    const drawn = msgs(page).querySelector('.ai[data-id="2"]');
    const before = reads(page);

    await comeBack(page);

    expect([reads(page) - before, msgs(page).scrollTop]).toEqual([1, 300]);
    expect(msgs(page).querySelector('.ai[data-id="2"]')).toBe(drawn);
  });

  it('leaves the typed text and the question that waits for its answer', async () => {
    const server = world();
    server.answering = new Promise<Reply>(() => {});
    const page = await open(server);
    await page.type(page.byId('text'), 'And the keys?');
    await page.click(page.byId('go'));
    await page.type(page.byId('text'), 'Half a thought');
    server.lost = true;

    await comeBack(page);

    expect(msgs(page).querySelectorAll('.me').map((node) => node.querySelector('p')?.textContent)).toEqual(['What happened there?', 'Thanks', 'And the keys?']);
    expect(shown(page)).toContain(CLOSED);
    expect(msgs(page).querySelector('.think')).not.toBeNull();
    expect(page.byId('text').value).toBe('Half a thought');
  });

  it('reads once more when the read under way was asked before the reader came back', async () => {
    const server = world();
    const page = await open(server);
    let answer!: (reply: Reply) => void;
    server.broken = new Promise<Reply>((resolve) => (answer = resolve));
    server.mark = 'n';
    await pass(4000);
    const stale = ok({ rows: server.main.map((row) => (row.id === 2 ? { ...row, pageId: PAGE, thread: 'button', summary: true, firstPart: SECRET } : row)), mark: 'n', answering: false });
    server.lost = true;

    await comeBack(page);
    server.broken = null;
    answer(stale);
    await flush();

    expect(shown(page)).toEqual(AFTER);
  });
});

describe('a chat or thread opened again', () => {
  it('shows a chat as it was held at once and then as the server has it now', async () => {
    const server = world();
    const page = await open(server);
    await chooseRow(page, 'Stall fees');
    await chooseMain(page);
    server.lost = true;
    let answer!: (reply: Reply) => void;
    server.broken = new Promise<Reply>((resolve) => (answer = resolve));
    const before = reads(page);

    await chooseRow(page, 'Stall fees');
    const held = shown(page);
    server.broken = null;
    answer(ok({ rows: [q(11, 'What does a stall cost?'), a(12, 'Ask the exec team.')], mark: 'm', answering: false }));
    await flush();
    expect([held, shown(page), reads(page) - before]).toEqual([['What does a stall cost?', 'It costs 40 EUR.'], ['What does a stall cost?', 'Ask the exec team.'], 1]);
  });

  it('reads the main chat again on the way back to it', async () => {
    const server = world();
    const page = await open(server);
    await chooseRow(page, 'Stall fees');
    server.lost = true;
    const before = reads(page);

    await chooseMain(page);

    expect([shown(page), reads(page) - before]).toEqual([AFTER, 1]);
  });

  it('says a thread the reader lost was removed, and drops the line under its answer', async () => {
    const server = world();
    const page = await open(server);
    await openThread(page);
    await goBack(page);
    expect(lines(page)).toEqual(['Thread, 2 messages']);
    server.lost = true;

    await openThread(page);
    const inside = msgs(page).textContent;
    await goBack(page);

    expect(inside).toBe('This thread was removed');
    expect([shown(page), lines(page)]).toEqual([AFTER, []]);
  });

  it('says so for a thread on screen when the page is come back to', async () => {
    const server = world();
    const page = await open(server);
    await openThread(page);
    server.lost = true;

    await comeBack(page);

    expect(msgs(page).textContent).toBe('This thread was removed');
  });
});

describe('a thread nothing was asked in yet, come back to', () => {
  const fullAnswer = (page: Page) => page.click(page.find('[data-action="thread-start"][data-id="2"]', msgs(page)));

  it('says it was removed once its page is refused', async () => {
    const server = world({ thread: false });
    const page = await open(server);
    await fullAnswer(page);
    expect(msgs(page).textContent).toContain(SECRET);
    server.lost = true;

    await comeBack(page);

    expect(msgs(page).textContent).toBe('This thread was removed');
  });

  it('keeps the answer when its page cannot be read', async () => {
    const server = world({ thread: false });
    const page = await open(server);
    await fullAnswer(page);
    server.serve[ANSWER] = () => BUSY;

    await comeBack(page);

    expect(msgs(page).textContent).toContain(SECRET);
  });
});

describe('the sources under an answer, come back to', () => {
  const plan = { title: 'Hall plan', url: 'https://example.org/hall' };
  const listed = (page: Page) =>
    page
      .find('.ai[data-id="4"]', msgs(page))
      .querySelectorAll('.src')
      .flatMap((node) => node.querySelectorAll('a'))
      .map((node) => node.getAttribute('data-url'));

  it.each([
    ['go once the history lists none', [plan], undefined, []],
    ['show once the history lists them', undefined, [plan], ['https://example.org/hall']],
  ])('%s', async (_what, before, after, expected) => {
    const server = world();
    const main = server.main;
    server.main = [...main, a(4, 'Hall C it is.', { sources: before })];
    const page = await open(server);

    server.main = [...main, a(4, 'Hall C it is.', { sources: after })];
    await comeBack(page);

    expect(listed(page)).toEqual(expected);
  });
});

describe('a reply to an answer, come back to', () => {
  const bar = (page: Page) => page.doc.body.querySelector('.replybar')?.querySelector('.rb-t')?.textContent ?? null;
  const replyTo = async (page: Page, id: number) => {
    const control = () => msgs(page).querySelector(`[data-action="reply"][data-id="${id}"]`);
    if (control() === null) await page.click(page.find(`.ai[data-id="${id}"]`, msgs(page)));
    await page.click(control()!);
  };
  const quoted = (page: Page) => msgs(page).querySelectorAll('.q-t').map((node) => node.textContent);
  const DRAFT = 'rais.draft';
  const kept = (messageId: number) => new Map([[DRAFT, JSON.stringify({ text: 'Which one?', reply: { messageId, quote: 'An older answer', label: 'Quoting', icon: 'quote' }, pageId: null })]]);
  const many = (count: number) => Array.from({ length: count }, (_, k) => q(100 + k, `Line ${k}`));

  it('loses its quote and keeps the typed words when the summary closes', async () => {
    const server = world();
    const page = await open(server);
    await replyTo(page, 2);
    await page.type(page.byId('text'), 'Since when?');
    expect(bar(page)).toBe(SECRET);
    server.lost = true;

    await comeBack(page);

    expect([bar(page), page.byId('text').value]).toEqual([null, 'Since when?']);
  });

  it('loses its quote when the answer is gone from the history', async () => {
    const server = world();
    const page = await open(server);
    await replyTo(page, 2);
    server.main = [q(1, 'What happened there?'), q(3, 'Thanks')];

    await comeBack(page);

    expect(bar(page)).toBeNull();
  });

  it('stays while the answer does', async () => {
    const server = world();
    const page = await open(server);
    await replyTo(page, 2);
    server.main = [...server.main, q(4, 'Bye')];

    await comeBack(page);

    expect([shown(page).at(-1), bar(page)]).toEqual(['Bye', SECRET]);
  });

  it('is not brought back by an Undo once the summary closed', async () => {
    const server = world();
    const page = await open(server);
    await replyTo(page, 2);
    await page.click(page.find('[data-action="more"][data-id="2"]', msgs(page)));
    await page.click(page.find('[data-action="delete"][data-id="2"]', msgs(page)));
    server.lost = true;
    server.mark = 'n';
    await pass(4000);

    await page.click(page.find('[data-nav="undo"]', page.byId('toastw')));

    expect([shown(page), bar(page)]).toEqual([AFTER, null]);
  });

  it('leaves the bubble of a question that failed when the summary closes', async () => {
    const server = world();
    server.answering = Promise.resolve({ status: 500, body: null });
    const page = await open(server);
    await replyTo(page, 2);
    await page.type(page.byId('text'), 'Since when?');
    await page.click(page.byId('go'));
    expect(quoted(page)).toEqual([SECRET]);
    server.lost = true;

    await comeBack(page);

    expect(quoted(page)).toEqual([]);
    expect(msgs(page).textContent).toContain('Since when?');
  });

  it('kept for the details form is dropped when the whole history no longer has its answer', async () => {
    const page = await open(world(), { storage: kept(50) });

    expect([bar(page), page.byId('text').value]).toEqual([null, 'Which one?']);
  });

  it('kept for the details form stays while its answer may be further up, and goes when that one shows as closed', async () => {
    const server = world();
    server.main = many(50);
    const page = await open(server, { storage: kept(2) });
    const before = bar(page);
    server.lost = true;
    server.main = [q(1, 'What happened there?'), a(2, LINE)];

    msgs(page).scrollTop = 0;
    fire(msgs(page), 'scroll');
    await flush();

    expect([before, shown(page).slice(0, 2), bar(page)]).toEqual(['An older answer', ['What happened there?', CLOSED], null]);
  });
});

describe('a thread on a short answer nothing was asked in yet, come back to', () => {
  const FEE = 'It costs 40 EUR.';
  const startThread = async (page: Page) => {
    await chooseRow(page, 'Stall fees');
    await page.click(page.find('[data-action="more"][data-id="12"]', msgs(page)));
    await page.click(page.find('[data-action="thread-start"][data-id="12"]', msgs(page)));
    expect(msgs(page).querySelector('.ans')?.textContent).toContain(FEE);
  };
  const inChat = (rows: object[]) => (body: Record<string, unknown>): Reply => ok({ rows: body.conversation === 'c1' ? rows : [], mark: 'm', answering: false });

  it('says it is not available once the chat of the answer is refused', async () => {
    const server = world();
    const page = await open(server);
    await startThread(page);
    server.broken = { status: 403, body: { state: 'not_available' } };

    await comeBack(page);

    expect(msgs(page).textContent).toBe('This thread isn’t available to you');
  });

  it('says it was removed once that chat no longer has the answer', async () => {
    const server = world();
    const page = await open(server);
    await startThread(page);
    server.history = inChat([q(11, 'What does a stall cost?')]);

    await comeBack(page);

    expect(msgs(page).textContent).toBe('This thread was removed');
  });

  it('shows the answer as that chat has it now', async () => {
    const server = world();
    const page = await open(server);
    await startThread(page);
    server.lost = true;

    await comeBack(page);

    expect(msgs(page).querySelector('.ans')?.querySelector('p')?.textContent).toBe('Ask the exec team.');
    expect(msgs(page).textContent).not.toContain(FEE);
  });

  it('keeps the answer while that chat cannot be read, and asks again until it can', async () => {
    const server = world();
    const page = await open(server);
    await startThread(page);
    server.broken = BUSY;
    await comeBack(page);
    const during = msgs(page).querySelector('.ans')?.textContent ?? '';

    server.broken = { status: 403, body: { state: 'not_available' } };
    await pass(4000);

    expect(during).toContain(FEE);
    expect(msgs(page).textContent).toBe('This thread isn’t available to you');
  });
});
