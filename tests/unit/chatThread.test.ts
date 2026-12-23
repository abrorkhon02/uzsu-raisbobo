import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// A thread in the real page: the answer it follows with its messages under it, the way in and back, and what stays.

interface Row {
  id: number;
  role: 'user' | 'rais';
  at: string;
  markdown: string;
  pageId?: string;
  /** The part to show of a long answer without a page. */
  firstPart?: string;
  marks?: Array<{ at: number; n: number }>;
  /** The text of the whole page. */
  whole?: string;
  /** The way into a thread the server puts under it. */
  thread?: 'button' | 'offer';
  sources?: Array<{ title: string; url: string }>;
  reply?: { messageId?: number; quote?: string };
}

interface Told {
  id: string;
  kind: 'chat' | 'thread';
  title: string;
  at: string;
  unread?: boolean;
  startedBy?: string;
  parent?: string;
  pageId?: string;
  messageId?: number;
  messages?: number;
}

const PAGE = 'p'.repeat(22);
const OTHER = 'q'.repeat(22);
const HISTORY = '/api/chat/history';
const SEND = '/api/chat/send';
const REMOVE = '/api/chat/remove';

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const row = (id: number, role: 'user' | 'rais', markdown: string, extra: Partial<Row> = {}): Row => ({ id, role, at: new Date(Date.UTC(2026, 2, 10, 9, 0, id)).toISOString(), markdown, ...extra });

const answerPage = (question: string, markdown: string): Reply => ok({ question, createdAt: '2026-03-02T10:00:00.000Z', markdown });
const venue: Told = { id: 't1', kind: 'thread', title: 'Seats', at: '2026-03-10T11:00:00.000Z', pageId: PAGE, messageId: 2, messages: 2 };

/** The server: the listed conversations, the rows of each and the answer pages; a send stores its two rows. */
function world(conversations: Told[] = [], rows: Record<string, Row[]> = {}) {
  const server = {
    conversations: conversations.map((item) => ({ ...item })),
    rows: {
      main: [row(1, 'user', 'Venue?'), row(2, 'rais', 'Hall B is booked.', { pageId: PAGE, thread: 'button' }), row(3, 'user', 'Who has the keys?'), row(4, 'rais', 'Rustam has them.')],
      t1: [row(21, 'user', 'How many seats?'), row(22, 'rais', 'One hundred and twenty.')],
      ...rows,
    } as Record<string, Row[]>,
    mark: 'm',
    pages: { [PAGE]: answerPage('Venue meeting', 'Hall B holds 120 people.'), [OTHER]: answerPage('Catering cost', 'Lunch for 120.') } as Record<string, Reply>,
    history: (body: Record<string, unknown>): Reply => {
      const id = (body.conversation as string | undefined) ?? 'main';
      const conversation = server.conversations.find((item) => item.id === id);
      // A read of the newest rows is what marks a conversation seen.
      if (conversation !== undefined && body.before === undefined) conversation.unread = false;
      const before = body.before as { id: number } | undefined;
      // As the server does it: `from` reads that row and what follows, `before` what came ahead of one.
      const from = body.from as { id: number } | undefined;
      const stored = (server.rows[id] ?? []).filter((item) => (before === undefined || item.id < before.id) && (from === undefined || item.id >= from.id));
      return ok({ rows: stored, mark: server.mark, answering: false, ...(conversation === undefined ? {} : { conversation }) });
    },
    send: (body: Record<string, unknown>): Reply => {
      // A page starts a thread; a stored conversation takes none.
      if (body.new === undefined && body.conversation !== undefined && body.pageId !== undefined) return { status: 400, body: { state: 'bad_request' } };
      let id = (body.conversation as string | undefined) ?? 'main';
      let conversation: Told | undefined;
      if (body.new === 'thread') {
        id = 'n1';
        conversation = { id, kind: 'thread', title: body.text as string, at: '2026-03-10T12:00:00.000Z', ...(body.conversation === undefined ? {} : { parent: body.conversation as string }), pageId: body.pageId as string, messageId: body.messageId as number, messages: 2 };
        server.conversations = [conversation, ...server.conversations];
      }
      const stored = (server.rows[id] ??= []);
      const next = 500 + stored.length;
      stored.push(row(next, 'user', body.text as string, body.reply === undefined ? {} : { reply: body.reply as Row['reply'] }), row(next + 1, 'rais', 'Noted.'));
      // A send leaves its own answer unread until the history is read.
      for (const item of server.conversations) if (item.id === id) Object.assign(item, { unread: true, messages: stored.length });
      return ok({ question: { id: next, at: stored.at(-2)!.at }, answer: { id: next + 1, at: stored.at(-1)!.at, markdown: 'Noted.' }, ...(conversation === undefined ? {} : { conversation }) });
    },
  };
  const serve: Record<string, (body: Record<string, unknown>) => Reply | Promise<Reply>> = {
    [HISTORY]: (body) => server.history(body),
    [SEND]: (body) => server.send(body),
    [REMOVE]: (body) => ok({ removed: [body.message] }),
    '/api/chat/changes': () => ok({ mark: server.mark }),
    '/api/chat/conversations': () => ok({ conversations: server.conversations }),
    '/api/chat/delete': () => ok(),
    '/api/chat/restore': () => ok(),
    [`/api/answers/${PAGE}`]: () => server.pages[PAGE]!,
    [`/api/answers/${OTHER}`]: () => server.pages[OTHER]!,
  };
  return Object.assign(server, { serve });
}

/** localStorage, which outlasts the page. */
const lasting = new Map<string, string>();
let windowListeners: Map<string, Array<() => void>>;

beforeEach(() => {
  vi.stubEnv('TZ', 'UTC');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T12:00:00.000Z'));
  lasting.clear();
  windowListeners = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => lasting.get(key) ?? null,
    setItem: (key: string, value: string) => lasting.set(key, value),
    removeItem: (key: string) => lasting.delete(key),
  });
  vi.stubGlobal('addEventListener', (type: string, listener: () => void) => windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener]));
  vi.stubGlobal('removeEventListener', () => {});
});

afterEach(async () => {
  // A check under way ends while its page still has a `window`.
  await flush();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** The page with a list 2000 px high in a window of 500, and a Telegram Back button that says whether it shows. */
async function open(server: ReturnType<typeof world>, options: { storage?: Map<string, string>; userId?: number } = {}) {
  const page = await openPage('index.html', { serve: server.serve, layout: (element) => (element.id === 'msgs' ? 2000 : undefined), ...options });
  page.byId('msgs').clientHeight = 500;
  const button = { shown: false };
  Object.assign((globalThis as unknown as { Telegram: { WebApp: { BackButton: object } } }).Telegram.WebApp.BackButton, { show: () => (button.shown = true), hide: () => (button.shown = false) });
  return Object.assign(page, { button });
}

const msgs = (page: Page): FakeElement => page.byId('msgs');
/** The text of each message on screen, in order. */
const shown = (page: Page): string[] =>
  msgs(page)
    .querySelectorAll('.me[data-id], .ai[data-id]')
    .map((node) => node.querySelector('p')?.textContent ?? '');
const heading = (page: Page): string | null => msgs(page).querySelector('.ans')?.querySelector('h1')?.textContent ?? null;
const answerText = (page: Page): string | null =>
  msgs(page).querySelector('.ans')?.querySelectorAll('p').find((node) => node.className !== 'by')?.textContent ?? null;
/** The label and address of each source listed inside this element; an address behind the question for unknown sites reads `asks <address>`. */
const sourcesIn = (element: FakeElement | null) =>
  (element?.querySelector('.src')?.querySelectorAll('a') ?? []).map((node) => [(node.querySelector('.src-title') ?? node).textContent, node.getAttribute('href') ?? `asks ${node.getAttribute('data-url')}`]);
const way = (page: Page): FakeElement | null => page.byId('chattl').querySelector('.way');
const lines = (page: Page): FakeElement[] => msgs(page).querySelectorAll('.tline');
const lineLabels = (page: Page): Array<string | null> => lines(page).map((line) => line.getAttribute('aria-label'));
const menuTitles = (page: Page): string[] =>
  page
    .byId('drawer')
    .querySelectorAll('.rt')
    .map((node) => node.textContent);
const bodies = (page: Page, path: string) => page.requests.filter((request) => request.path === path).map((request) => request.body as Record<string, unknown>);
const toast = (page: Page): string | null => page.byId('toastw').querySelector('.toast')?.querySelector('span')?.textContent ?? null;
const wait = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const fullAnswer = (page: Page, id: number): FakeElement => page.find('.open', page.find(`.ai[data-id="${id}"]`, msgs(page)));
const openLine = async (page: Page): Promise<void> => {
  await page.click(lines(page)[0]!);
};
const goBack = async (page: Page): Promise<void> => {
  await page.click(way(page)!);
};
const ask = async (page: Page, words: string): Promise<void> => {
  await page.type(page.byId('text'), words);
  await page.click(page.byId('go'));
};
const enter = async (page: Page, element: FakeElement): Promise<void> => {
  element.focus();
  fire(element, 'click', { detail: 0 });
  await flush();
};
/** Presses an entry of a message's More menu. */
async function more(page: Page, id: number, action: 'thread-start' | 'delete'): Promise<void> {
  const control = () => msgs(page).querySelector(`[data-action="${action}"][data-id="${id}"]`);
  if (control() === null) await page.click(msgs(page).querySelector(`[data-action="more"][data-id="${id}"]`) ?? page.find(`[data-action="select"][data-id="${id}"]`, msgs(page)));
  await page.click(control()!);
}
/** Opens the menu, then the popover of the row that has this title. */
async function rowMenu(page: Page, title: string): Promise<void> {
  await page.click(page.byId('menubtn'));
  const rows = page.byId('drawer').querySelectorAll('.trow');
  const at = rows.find((item) => item.querySelector('.rt')?.textContent === title)!;
  await page.click(page.find('[data-nav="rowmenu"]', at));
}
const chooseRow = async (page: Page, title: string): Promise<void> => {
  await page.click(page.byId('menubtn'));
  const rows = page.byId('drawer').querySelectorAll('.trow');
  await page.click(page.find('[data-nav="open"]', rows.find((item) => item.querySelector('.rt')?.textContent === title)));
};

describe('a thread as a view in its chat', () => {
  it('opens the full answer in place, at its top, with the way back to its chat', async () => {
    const page = await open(world());

    await page.click(fullAnswer(page, 2));

    expect(heading(page)).toBe('Venue meeting');
    expect(answerText(page)).toBe('Hall B holds 120 people.');
    expect(msgs(page).scrollTop).toBe(0);
    expect(way(page)?.getAttribute('aria-label')).toBe('Thread, Venue meeting, back to Rais');
    expect(page.byId('text').getAttribute('aria-label')).toBe('Ask a follow-up');
    expect(page.button.shown).toBe(true);
    expect(page.navigations).toEqual([]);
  });

  it('opens on an offer under an answer shown whole, also one without a page', async () => {
    const server = world([], { main: [row(1, 'user', 'Venue?'), row(2, 'rais', 'Hall B.', { pageId: PAGE, whole: 'Hall B holds 120 people.', thread: 'offer' }), row(3, 'user', 'Keys?'), row(4, 'rais', 'Rustam has them.', { thread: 'offer' })] });
    const page = await open(server);
    expect(page.find('.ai[data-id="2"]', msgs(page)).querySelector('p')!.textContent).toBe('Hall B holds 120 people.');
    expect(msgs(page).querySelectorAll('button.open').map((node) => [node.className, node.textContent])).toEqual([['open quiet', 'Continue in a thread'], ['open quiet', 'Continue in a thread']]);

    await page.click(fullAnswer(page, 2));
    expect(heading(page)).toBe('Venue meeting');
    await goBack(page);
    await page.click(fullAnswer(page, 4));

    expect(answerText(page)).toBe('Rustam has them.');
  });

  it('takes the offer away once the answer has its thread, and leaves the button of a long one', async () => {
    const lunch: Told = { ...venue, id: 't2', pageId: OTHER, messageId: 4 };
    const page = await open(world([venue, lunch], { main: [row(1, 'user', 'Venue?'), row(2, 'rais', 'Hall B.', { pageId: PAGE, thread: 'offer' }), row(3, 'user', 'Lunch?'), row(4, 'rais', 'Soup.', { pageId: OTHER, thread: 'button' })] }));

    expect(msgs(page).querySelectorAll('button.open').map((node) => [node.getAttribute('data-id'), node.hidden])).toEqual([['2', true], ['4', false]]);
    expect(lines(page).length).toBe(2);
  });

  it('offers the thread again once it is deleted', async () => {
    const page = await open(world([venue], { main: [row(1, 'user', 'Venue?'), row(2, 'rais', 'Hall B.', { pageId: PAGE, thread: 'offer' })] }));
    expect(fullAnswer(page, 2).hidden).toBe(true);

    await rowMenu(page, 'Seats');
    await page.click(page.find('[data-nav="delete"]', page.byId('navpop')));

    expect(lines(page)).toEqual([]);
    expect(fullAnswer(page, 2).hidden).toBe(false);
  });

  it('shows the first part of a long answer without a page, and the whole with all its numbers on top of its thread', async () => {
    const sources = [{ title: 'Halls', url: 'https://example.org/halls' }, { title: 'Food', url: 'https://example.org/food' }];
    const long = row(2, 'rais', 'Hall B is free.\n\nSoup is served.', { firstPart: 'Hall B is free.', thread: 'button', sources, marks: [{ at: 14, n: 1 }, { at: 31, n: 2 }] });
    const page = await open(world([], { main: [row(1, 'user', 'Venue?'), long] }));
    const numbers = (element: FakeElement | null) => (element?.querySelectorAll('.cite') ?? []).map((node) => node.getAttribute('data-n'));
    const bubble = page.find('.ai[data-id="2"]', msgs(page));
    expect(bubble.textContent).toContain('Hall B is free');
    expect(bubble.textContent).not.toContain('Soup');
    expect(numbers(bubble)).toEqual(['1']);

    await page.click(fullAnswer(page, 2));

    const top = msgs(page).querySelector('.ans');
    expect(top?.textContent).toContain('Soup is served');
    expect(numbers(top)).toEqual(['1', '2']);
  });

  it('puts the whole on top of its thread as the server has it now, not as the page first read it', async () => {
    const server = world([], { main: [row(1, 'user', 'Venue?'), row(2, 'rais', 'Hall B is free.\n\nSoup is served.', { firstPart: 'Hall B is free.', thread: 'button' })] });
    const page = await open(server);
    server.rows.main![1] = row(2, 'rais', 'Hall C is free.\n\nTea is served.', { firstPart: 'Hall C is free.', thread: 'button' });
    server.mark = 'n';
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.find('.ai[data-id="2"]', msgs(page)).textContent).toContain('Hall C is free');

    await page.click(fullAnswer(page, 2));

    const top = msgs(page).querySelector('.ans')?.textContent;
    expect(top).toContain('Tea is served');
    expect(top).not.toContain('Soup');
  });

  it('has the whole on top from its first moment, never the part the chat shows', async () => {
    const page = await open(world([], { main: [row(1, 'user', 'Venue?'), row(2, 'rais', 'Hall B is free.\n\nSoup is served.', { firstPart: 'Hall B is free.', thread: 'button' })] }));

    fire(fullAnswer(page, 2), 'click');

    // Nothing was awaited since the tap.
    expect(msgs(page).querySelector('.ans')?.querySelectorAll('p').map((node) => node.textContent)).toEqual(['Hall B is free.', 'Soup is served.']);
  });

  it('shows placeholders and not the part of the chat while the page of its answer is read', async () => {
    let read: (reply: Reply) => void = () => undefined;
    const server = world();
    const page = await openPage('index.html', { serve: { ...server.serve, [`/api/answers/${PAGE}`]: () => new Promise<Reply>((resolve) => (read = resolve)) } });

    await page.click(fullAnswer(page, 2));
    const waiting = [msgs(page).querySelectorAll('.skb').length, msgs(page).textContent.includes('Hall B is booked.')];
    read(answerPage('Venue meeting', 'Hall B holds 120 people.'));
    await flush();

    expect([waiting, answerText(page)]).toEqual([[3, false], 'Hall B holds 120 people.']);
  });

  it('is one thread, whether the button or Start thread in More opens it', async () => {
    const page = await open(world([], { main: [row(1, 'user', 'Keys?'), row(2, 'rais', 'Rustam has them.', { thread: 'offer' })] }));
    // A second tap lands on the button that has just left the page.
    const button = fullAnswer(page, 2);
    fire(button, 'click');
    fire(button, 'click');
    await flush();
    await page.type(page.byId('text'), 'Until when');
    await goBack(page);

    await more(page, 2, 'thread-start');
    const typed = page.byId('text').value;
    await page.click(page.byId('go'));

    expect(typed).toBe('Until when');
    expect(bodies(page, SEND).map((body) => [body.new, body.messageId])).toEqual([['thread', 2]]);
    await goBack(page);
    expect(lineLabels(page)).toEqual(['Thread, 2 messages']);
  });

  it('is reopened, not started anew, by the button of an answer that has one', async () => {
    const page = await open(world([venue]));

    await page.click(fullAnswer(page, 2));

    expect(msgs(page).textContent).toContain('One hundred and twenty.');
  });

  it('leaves nothing behind when a thread is opened and left without a question', async () => {
    const page = await open(world());

    await page.click(fullAnswer(page, 2));
    await page.click(page.byId('menubtn'));
    expect(page.byId('drawer').querySelector('[data-nav="main"]')).not.toBeNull();
    expect(menuTitles(page)).toEqual([]);
    await page.back();
    await wait(400);
    await goBack(page);

    expect(bodies(page, SEND)).toEqual([]);
    expect(lineLabels(page)).toEqual([]);
    expect([...page.storage]).toEqual([]);
    expect([...lasting]).toEqual([]);
    expect(page.button.shown).toBe(false);
    await page.click(page.byId('menubtn'));
    expect(menuTitles(page)).toEqual([]);
  });

  it('keeps the text typed in a thread that was not asked yet, and draws no line for it', async () => {
    const page = await open(world());
    await page.click(fullAnswer(page, 2));
    await page.type(page.byId('text'), 'Who books lunch');

    await goBack(page);
    const inChat = [page.byId('text').value, lineLabels(page)];
    await page.click(fullAnswer(page, 2));
    await wait(400);

    expect([inChat, page.byId('text').value]).toEqual([['', []], 'Who books lunch']);
  });

  it('starts the thread with the first question, under the answer and apart from the chat', async () => {
    const page = await open(world());
    await page.click(fullAnswer(page, 2));

    await ask(page, 'Who books lunch?');

    expect(bodies(page, SEND)).toMatchObject([{ new: 'thread', pageId: PAGE, messageId: 2, text: 'Who books lunch?' }]);
    expect(heading(page)).toBe('Venue meeting');
    expect(shown(page)).toEqual(['Who books lunch?', 'Noted.']);
    await goBack(page);
    expect(shown(page)).toEqual(['Venue?', 'Hall B is booked.', 'Who has the keys?', 'Rustam has them.']);
    expect(lineLabels(page)).toEqual(['Thread, 2 messages']);
  });

  it('shows what a thread held before when the server takes a question into it', async () => {
    const server = world([venue]);
    // The list is still on its way, so the page does not know the answer has a thread.
    server.serve['/api/chat/conversations'] = () => new Promise<Reply>(() => {});
    server.send = (body) => {
      server.rows.t1!.push(row(501, 'user', body.text as string), row(502, 'rais', 'Noted.'));
      return ok({
        question: { id: 501, at: server.rows.t1!.at(-2)!.at },
        answer: { id: 502, at: server.rows.t1!.at(-1)!.at, markdown: 'Noted.' },
        conversation: { id: 't1', kind: 'thread', title: 'Seats', joined: true },
      });
    };
    const page = await open(server);
    await page.click(fullAnswer(page, 2));

    await ask(page, 'Is there a projector?');

    expect(shown(page)).toEqual(['How many seats?', 'One hundred and twenty.', 'Is there a projector?', 'Noted.']);
  });

  it.each([
    ['who was at the end to the end, under what came in there meanwhile', 1500, 1536],
    ['who was a little above the end to that place', 1460, 1460],
  ])('takes a reader %s', async (_who, left, back) => {
    const page = await open(world([venue]));
    msgs(page).scrollTop = left;
    fire(msgs(page), 'scroll');
    await openLine(page);
    // The line of the thread makes the chat 36 px longer.
    msgs(page).measure = () => 2036;

    await goBack(page);

    expect(msgs(page).scrollTop).toBe(back);
  });

  it('goes back to the place the reader left in the chat', async () => {
    const page = await open(world([venue]));
    msgs(page).scrollTop = 700;
    fire(msgs(page), 'scroll');

    await openLine(page);
    expect(msgs(page).scrollTop).toBe(1500);
    await goBack(page);

    expect(msgs(page).scrollTop).toBe(700);
  });

  /** The page with a composer that takes its height from the field, 24 px a line, and leaves the list the rest of 524 px. */
  async function draftInThread() {
    const page = await open(world([venue]));
    await openLine(page);
    const text = page.byId('text');
    let height = '';
    let stands = 24;
    // A height that eases is written at once and reached later.
    Object.defineProperty(text.style, 'height', { get: () => height, set: (value: string) => {
      height = value;
      if ((text.style as unknown as { transition: string }).transition === 'none') stands = Number.parseFloat(value);
    } });
    Object.defineProperty(text, 'clientHeight', { get: () => stands });
    Object.defineProperty(msgs(page), 'clientHeight', { get: () => 524 - stands });
    text.measure = () => Math.max(24 * text.value.split('\n').length, stands);
    await page.type(text, 'a\nb\nc\nd');
    stands = 96;
    return page;
  }
  const roomAndPlace = (page: Page) => [msgs(page).clientHeight, msgs(page).scrollTop];

  it('has the composer at the height of the chat’s draft as the chat comes back from a longer one', async () => {
    const page = await draftInThread();

    await goBack(page);

    expect(roomAndPlace(page)).toEqual([500, 1500]);
  });

  it('opens a thread at its end over the draft that waits in it', async () => {
    const page = await draftInThread();
    await goBack(page);

    await openLine(page);

    expect(roomAndPlace(page)).toEqual([428, 1572]);
  });

  it('opens the same thread from its menu row, at its newest message, and leads back to the chat', async () => {
    const page = await open(world([venue]));
    await openLine(page);
    msgs(page).scrollTop = 100;
    await goBack(page);

    await chooseRow(page, 'Seats');
    expect(msgs(page).scrollTop).toBe(1500);

    expect(heading(page)).toBe('Venue meeting');
    expect(shown(page)).toEqual(['How many seats?', 'One hundred and twenty.']);
    expect(way(page)?.getAttribute('aria-label')).toBe('Thread, Seats, back to Rais');
    await goBack(page);
    expect(way(page)).toBeNull();
    expect(shown(page)).toEqual(['Venue?', 'Hall B is booked.', 'Who has the keys?', 'Rustam has them.']);
  });

  it('says a removed thread was removed and takes the text field away', async () => {
    const server = world([venue]);
    const history = server.history;
    server.history = (body) => (body.conversation === 't1' ? { status: 410, body: { state: 'removed' } } : history(body));
    const page = await open(server);

    await openLine(page);

    expect(msgs(page).querySelector('h2')?.textContent).toBe('This thread was removed');
    expect(page.byId('composer').hidden).toBe(true);
    // With no title under it, the way back stands alone in the middle of the header.
    expect(page.find('.hdr').classList.contains('titled')).toBe(false);
    await goBack(page);
    expect(page.byId('composer').hidden).toBe(false);
  });

  it('takes the line and the menu row of a removed thread away once the reader has left it', async () => {
    const server = world([venue]);
    const history = server.history;
    server.history = (body) => (body.conversation === 't1' ? { status: 410, body: { state: 'removed' } } : history(body));
    const page = await open(server);

    await openLine(page);
    await page.click(page.byId('menubtn'));
    expect(menuTitles(page)).toContain('Seats');
    await page.back();
    await wait(400);
    await goBack(page);

    expect(lineLabels(page)).toEqual([]);
    await page.click(page.byId('menubtn'));
    expect(menuTitles(page)).not.toContain('Seats');
  });

  it('brings the reader back into a deleted thread once the server has restored it', async () => {
    const server = world([venue]);
    let deleted = false;
    let restored!: () => void;
    const refused: Reply = { status: 403, body: { state: 'not_available' } };
    const history = server.history;
    server.history = (body) => (deleted && body.conversation === 't1' ? refused : history(body));
    server.serve['/api/chat/changes'] = (body) => (deleted && body.conversation === 't1' ? refused : ok({ mark: server.mark }));
    server.serve['/api/chat/delete'] = () => {
      deleted = true;
      return ok();
    };
    server.serve['/api/chat/restore'] = () =>
      new Promise<Reply>((resolve) => {
        restored = () => {
          deleted = false;
          resolve(ok());
        };
      });
    const page = await open(server);
    await openLine(page);
    await page.click(page.byId('thdots'));
    await page.click(page.find('[data-nav="delete"]', page.byId('navpop')));
    await wait(400);

    await page.click(page.find('[data-nav="undo"]', page.byId('toastw')));
    expect(way(page)?.getAttribute('aria-label') ?? null).toBeNull();
    restored();
    await wait(400);

    expect(way(page)?.getAttribute('aria-label')).toBe('Thread, Seats, back to Rais');
    expect(shown(page)).toEqual(['How many seats?', 'One hundred and twenty.']);
  });

  it('leaves the chat where it stands when Undo comes up over it after its thread is deleted from the thread', async () => {
    const observers: Array<() => void> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly changed: () => void) {}
        // A browser tells of a size only where a node is watched.
        observe(): void {
          observers.push(this.changed);
        }
        disconnect(): void {}
      },
    );
    const resized = (): void => observers.forEach((changed) => changed());
    const page = await open(world([venue]));
    await openLine(page);
    resized();

    await page.click(page.byId('thdots'));
    await page.click(page.find('[data-nav="delete"]', page.byId('navpop')));
    await wait(400);
    msgs(page).scrollTop = 1436;
    resized();

    expect(toast(page)).toBe('Thread deleted');
    expect(msgs(page).scrollTop).toBe(1436);
  });

  it('asks a busy server again after 4 and then 8 seconds, with the answer alone until the messages come', async () => {
    const server = world([venue]);
    const history = server.history;
    let busy = 2;
    server.history = (body) => (body.conversation === 't1' && busy-- > 0 ? { status: 503, body: null } : history(body));
    const page = await open(server);
    const reads = () => bodies(page, HISTORY).filter((body) => body.conversation === 't1').length;

    await openLine(page);
    expect(answerText(page)).toBe('Hall B holds 120 people.');
    expect(msgs(page).querySelector('h2')).toBeNull();
    await wait(3999);
    expect(reads()).toBe(1);
    await wait(1);
    expect(reads()).toBe(2);
    await wait(7999);
    expect(reads()).toBe(2);
    await wait(1);

    expect(reads()).toBe(3);
    expect(shown(page)).toEqual(['How many seats?', 'One hundred and twenty.']);
  });

  it('shows an answer inside a thread whole, after a load and as it arrives, with no way into another thread', async () => {
    const under: Told = { ...venue, id: 't2', title: 'Catering', pageId: OTHER, messageId: 22, parent: 't1' };
    const server = world([venue, under], { t1: [row(21, 'user', 'And the food?'), row(22, 'rais', 'Ask for a quote.', { pageId: OTHER, whole: 'Ask for a quote.\n\nLunch for 120 is 900 euros.' })] });
    server.send = () => ok({ question: { id: 30, at: '2026-03-10T12:00:01.000Z' }, answer: { id: 31, at: '2026-03-10T12:00:02.000Z', markdown: 'On Monday.', whole: 'On Monday.\n\nThe caterer calls first.', pageId: 'r'.repeat(22) } });
    const page = await open(server);
    await openLine(page);
    const paragraphs = (id: number) => page.find(`.ai[data-id="${id}"]`, msgs(page)).querySelectorAll('p').map((node) => node.textContent);

    expect(paragraphs(22)).toEqual(['Ask for a quote.', 'Lunch for 120 is 900 euros.']);
    await ask(page, 'When?');

    expect(paragraphs(31)).toEqual(['On Monday.', 'The caterer calls first.']);
    expect([msgs(page).querySelectorAll('.open').length, lines(page).length]).toEqual([0, 0]);
    await page.click(page.find('[data-action="more"][data-id="31"]', msgs(page)));
    expect(msgs(page).querySelectorAll('[data-action="delete"]').length).toBe(1);
    expect(msgs(page).querySelectorAll('[data-action="thread-start"]').length).toBe(0);
  });

  it('shows the first part alone once the page of an answer inside a thread no longer opens', async () => {
    const lunch = row(22, 'rais', 'Ask for a quote.', { pageId: OTHER });
    const server = world([venue], { t1: [row(21, 'user', 'And the food?'), { ...lunch, whole: 'Ask for a quote.\n\nLunch for 120 is 900 euros.' }] });
    server.send = () => ok({ question: { id: 30, at: '2026-03-10T12:00:01.000Z' }, answer: { id: 31, at: '2026-03-10T12:00:02.000Z', markdown: 'On Monday.', whole: 'On Monday.\n\nThe caterer calls first.', pageId: 'r'.repeat(22) } });
    const page = await open(server);
    await openLine(page);
    // One answer has been read with the history, the other has come with a send only.
    await ask(page, 'When?');
    expect(msgs(page).textContent).toContain('900 euros');
    expect(msgs(page).textContent).toContain('The caterer calls first.');

    server.rows.t1 = [row(21, 'user', 'And the food?'), lunch, row(30, 'user', 'When?'), row(31, 'rais', 'On Monday.', { pageId: 'r'.repeat(22) })];
    server.mark = 'm2';
    await wait(60_000);

    expect(shown(page)).toEqual(['And the food?', 'Ask for a quote.', 'When?', 'On Monday.']);
    expect(msgs(page).textContent).not.toContain('900 euros');
    expect(msgs(page).textContent).not.toContain('caterer');
  });

  it('leads back to the chat a thread was opened from when the thread belongs to another one', async () => {
    const chat: Told = { id: 'c1', kind: 'chat', title: 'January', at: '2026-03-10T11:00:00.000Z' };
    const page = await open(world([chat, venue], { c1: [row(11, 'user', 'Again?'), row(12, 'rais', 'See the page.', { pageId: PAGE })] }));
    await chooseRow(page, 'January');

    await openLine(page);

    expect(way(page)?.getAttribute('aria-label')).toBe('Thread, Seats, back to January');
    await goBack(page);
    expect(shown(page)).toEqual(['Again?', 'See the page.']);
  });

  it('starts a thread from the More menu of a short answer, with that answer on top', async () => {
    const page = await open(world());

    await more(page, 4, 'thread-start');

    expect(answerText(page)).toBe('Rustam has them.');
    expect(shown(page)).toEqual([]);
    await ask(page, 'Until when?');
    expect(bodies(page, SEND)).toMatchObject([{ new: 'thread', messageId: 4, text: 'Until when?' }]);
    expect(bodies(page, SEND)[0]).not.toHaveProperty('pageId');
  });

  it('lists the sources under the full answer and under the answers of its thread', async () => {
    const server = world([venue], { t1: [row(21, 'user', 'How many seats?'), row(22, 'rais', 'One hundred and twenty.', { sources: [{ title: 'Seat plan', url: 'https://example.org/seats' }] })] });
    server.pages[PAGE] = ok({ ...(server.pages[PAGE]!.body as object), sources: [{ title: 'Venue list', url: 'https://example.org/venues' }] });
    const page = await open(server);
    await openLine(page);

    expect(sourcesIn(msgs(page).querySelector('.ans'))).toEqual([['Venue list', 'asks https://example.org/venues']]);
    expect(sourcesIn(page.find('.ai[data-id="22"]', msgs(page)))).toEqual([['Seat plan', 'asks https://example.org/seats']]);
  });

  it('opens a source of an unknown site under an answer of the thread only after a yes', async () => {
    const page = await open(world([venue], { t1: [row(21, 'user', 'How many seats?'), row(22, 'rais', 'One hundred and twenty.', { sources: [{ title: 'Seat plan', url: 'https://example.org/seats' }] })] }));
    const opened: string[] = [];
    const asked: string[] = [];
    let press: (button: string | null) => void = () => {};
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, {
      openLink: (url: string) => void opened.push(url),
      showPopup: (params: { title: string }, callback: (button: string | null) => void) => {
        asked.push(params.title);
        press = callback;
      },
    });
    await openLine(page);

    fire(page.find('.src', page.find('.ai[data-id="22"]', msgs(page))).querySelector('a')!, 'click');
    await flush();
    expect([asked, opened]).toEqual([['Open this link?'], []]);

    press('open');
    await flush();
    expect(opened).toEqual(['https://example.org/seats']);
  });

  describe('on a short answer with sources', () => {
    const source = { title: 'Key list', url: 'https://example.org/keys' };
    const LISTED = [['Key list', 'asks https://example.org/keys']];
    const told: Told & { origin?: string; sources?: Array<typeof source> } = { id: 't2', kind: 'thread', title: 'Keys', at: '2026-03-10T11:00:00.000Z', messageId: 4, messages: 2 };
    const answer = (extra: Partial<Row>) => [row(3, 'user', 'Who has the keys?'), row(4, 'rais', 'Rustam has them.', extra)];

    it('lists them at its top before its first message', async () => {
      const page = await open(world([], { main: answer({ sources: [source] }) }));
      await more(page, 4, 'thread-start');
      expect(sourcesIn(msgs(page).querySelector('.ans'))).toEqual(LISTED);
    });

    it('lists those its history names, and takes them away when a later history names none', async () => {
      const server = world([told], { main: answer({}), t2: [row(31, 'user', 'Until when?'), row(32, 'rais', 'Friday.')] });
      let sources: object = { sources: [source] };
      const { history } = server;
      server.history = (body) => {
        const reply = history(body);
        const read = reply.body as { conversation?: object };
        return body.conversation === 't2' ? { ...reply, body: { ...read, conversation: { ...read.conversation, origin: 'Rustam has them.', ...sources } } } : reply;
      };
      const page = await open(server);
      await openLine(page);
      expect(sourcesIn(msgs(page).querySelector('.ans'))).toEqual(LISTED);

      sources = {};
      server.mark = 'm2';
      server.rows.t2!.push(row(33, 'user', 'Thanks.'));
      await wait(30_000);
      expect(shown(page)).toEqual(['Until when?', 'Friday.', 'Thanks.']);
      expect(answerText(page)).toBe('Rustam has them.');
      expect(sourcesIn(msgs(page).querySelector('.ans'))).toEqual([]);
    });
  });

  it('marks the line and the menu when a thread was answered, until it is opened', async () => {
    const server = world([venue]);
    const page = await open(server);
    expect(lineLabels(page)).toEqual(['Thread, 2 messages']);

    server.conversations = [{ ...venue, unread: true, messages: 4 }];
    await page.telegram('activated');

    expect(lineLabels(page)).toEqual(['Thread, 4 messages, new reply']);
    expect(lines(page)[0]!.querySelector('.nd')).not.toBeNull();
    expect(lines(page)[0]!.className).toBe('tline new');
    expect(page.byId('menubtn').getAttribute('aria-label')).toBe('Open history, new reply');
    server.conversations = [{ ...venue, unread: false, messages: 4 }];
    await openLine(page);
    await goBack(page);
    expect(lines(page)[0]!.querySelector('.nd')).toBeNull();
    expect(lines(page)[0]!.className).toBe('tline');
    expect(page.byId('menubtn').getAttribute('aria-label')).toBe('Open history');
  });

  it('reads the thread on screen at once after its answer, so it is not left marked as new', async () => {
    const page = await open(world([venue]));
    await openLine(page);

    await ask(page, 'Is there a projector?');
    await goBack(page);
    await wait(400);
    await page.click(page.byId('menubtn'));

    expect(lineLabels(page)).toEqual(['Thread, 4 messages']);
  });

  it('keeps what is typed with the view it was typed in', async () => {
    const page = await open(world([venue]));
    await openLine(page);
    await page.type(page.byId('text'), 'seats for guests');

    await goBack(page);
    expect(page.byId('text').value).toBe('');
    await openLine(page);

    expect(page.byId('text').value).toBe('seats for guests');
  });

  it('comes back to the thread and its text after the details form', async () => {
    const storage = new Map<string, string>();
    const server = world([venue]);
    const send = server.send;
    server.send = () => ({ status: 409, body: { state: 'details' } });
    const first = await open(server, { storage });
    await openLine(first);
    await ask(first, 'Seats for speakers?');
    expect(first.navigations).toEqual(['/app/details#tgWebAppData=TEST']);

    server.send = send;
    const next = await open(server, { storage });

    expect(way(next)!.getAttribute('aria-label')).toBe('Thread, Seats, back to Rais');
    expect(shown(next)).toEqual(['How many seats?', 'One hundred and twenty.']);
    expect(next.byId('text').value).toBe('Seats for speakers?');
  });

  it('comes back to a thread not stored yet, with its text, after the details form', async () => {
    const storage = new Map<string, string>();
    const server = world();
    server.send = () => ({ status: 409, body: { state: 'details' } });
    const first = await open(server, { storage });
    await first.click(fullAnswer(first, 2));
    await ask(first, 'Seats for speakers?');

    const next = await open(server, { storage });

    expect(heading(next)).toBe('Venue meeting');
    expect(next.byId('text').value).toBe('Seats for speakers?');
  });

  it('shows the answer again when a thread not stored yet in a chat of its own comes back after a reload', async () => {
    const storage = new Map<string, string>();
    const chat: Told = { id: 'c1', kind: 'chat', title: 'January', at: '2026-03-10T11:00:00.000Z' };
    const server = world([chat], { c1: [row(11, 'user', 'Plan the events'), row(12, 'rais', 'Which one first?')] });
    server.send = () => ({ status: 409, body: { state: 'details' } });
    const first = await open(server, { storage });
    await chooseRow(first, 'January');
    await more(first, 12, 'thread-start');
    await ask(first, 'The cheaper one?');
    // The chat the thread follows is read last, after everything else has been drawn.
    let arrive = (): void => {};
    server.serve[HISTORY] = (body) => (body.conversation === 'c1' ? new Promise<Reply>((done) => (arrive = () => done(server.history(body)))) : server.history(body));

    const next = await open(server, { storage });
    arrive();
    await flush();

    expect(answerText(next)).toBe('Which one first?');
    expect(way(next)!.getAttribute('aria-label')).toBe('Thread, Plan the events, back to January');
    expect(way(next)!.querySelector('.ttl')!.textContent).toBe('Plan the events');
    expect(next.byId('text').value).toBe('The cheaper one?');
  });

  it('takes the line off the answer at once when its thread is deleted from the menu, and Undo brings it back', async () => {
    const page = await open(world([venue]));
    await rowMenu(page, 'Seats');

    await page.click(page.find('[data-nav="delete"]', page.byId('navpop')));

    expect(toast(page)).toBe('Thread deleted');
    expect(lineLabels(page)).toEqual([]);
    await page.click(page.find('[data-nav="undo"]', page.byId('toastw')));
    expect(lineLabels(page)).toEqual(['Thread, 2 messages']);
  });

  it('keeps the keyboard on the line when its words change', async () => {
    const server = world([venue]);
    const page = await open(server);
    lines(page)[0]!.focus();

    server.conversations = [{ ...venue, unread: true, messages: 4 }];
    await page.telegram('activated');

    expect(lineLabels(page)).toEqual(['Thread, 4 messages, new reply']);
    expect(page.doc.activeElement.getAttribute('aria-label')).toBe('Thread, 4 messages, new reply');
  });

  it('takes the keyboard to the way back of a thread opened with it', async () => {
    const page = await open(world([venue]));

    await enter(page, lines(page)[0]!);

    expect(page.doc.activeElement.getAttribute('aria-label')).toBe('Thread, Seats, back to Rais');
  });

  it('takes the keyboard back to the button a thread was opened with when nothing was asked in it', async () => {
    const page = await open(world());
    await enter(page, fullAnswer(page, 2));

    await enter(page, way(page)!);

    const { activeElement } = page.doc;
    expect([activeElement.tagName.toLowerCase(), activeElement.getAttribute('data-action'), activeElement.getAttribute('data-id')]).toEqual(['button', 'thread-start', '2']);
  });

  it('takes the keyboard to the field of a thread just started on a short answer', async () => {
    const page = await open(world());
    await page.click(msgs(page).querySelector('[data-action="more"][data-id="4"]')!);

    await enter(page, page.find('[data-action="thread-start"][data-id="4"]', msgs(page)));

    expect(page.doc.activeElement.id).toBe('text');
  });
});

describe('a new thread whose first question is being answered', () => {
  it('has one row when the list names it before the reply arrives', async () => {
    const server = world();
    let reply!: (value: Reply) => void;
    server.serve[SEND] = (body) => {
      server.conversations = [{ id: 'n1', kind: 'thread', title: 'Lunch', at: '2026-03-10T12:00:00.000Z', pageId: PAGE, messageId: 2, messages: 2, startedBy: body.clientId as string }];
      return new Promise((resolve) => (reply = resolve));
    };
    const page = await open(server);
    await page.click(fullAnswer(page, 2));
    await ask(page, 'Who books lunch?');

    await page.click(page.byId('menubtn'));
    expect(menuTitles(page)).toEqual(['Lunch']);

    reply(ok({ question: { id: 30, at: '2026-03-10T12:00:01.000Z' }, answer: { id: 31, at: '2026-03-10T12:00:02.000Z', markdown: 'Malika books it.' }, conversation: { id: 'n1', kind: 'thread', title: 'Lunch' } }));
    await flush();
    expect(menuTitles(page)).toEqual(['Lunch']);
    expect(shown(page)).toEqual(['Who books lunch?', 'Malika books it.']);
  });
});

describe('a new thread whose first reply is lost', () => {
  it('shows its answer in one thread of one row', async () => {
    const server = world();
    server.send = (body) => {
      server.rows.n1 = [row(30, 'user', 'Who books lunch?'), row(31, 'rais', 'Malika books it.')].map((item) => ({ ...item, clientId: body.clientId }));
      server.conversations = [{ id: 'n1', kind: 'thread', title: 'Lunch', at: '2026-03-10T12:00:00.000Z', pageId: PAGE, messageId: 2, messages: 2 }];
      return { status: 0, body: null };
    };
    const page = await open(server);
    await page.click(fullAnswer(page, 2));

    await ask(page, 'Who books lunch?');
    // The look through the newest conversations takes a few calls of its own.
    await flush();

    expect(shown(page)).toEqual(['Who books lunch?', 'Malika books it.']);
    await page.click(page.byId('menubtn'));
    expect(menuTitles(page)).toEqual(['Lunch']);
  });
});

describe('older messages in a thread', () => {
  /** A thread of 60 messages under an answer `answerHeight` high; each other block of the list is 200 high. */
  async function long(answerHeight: number) {
    const stored = Array.from({ length: 60 }, (_, at) => row(101 + at, at % 2 === 0 ? 'user' : 'rais', `Message ${101 + at}`));
    const server = world([{ ...venue, messages: 60 }], { t1: stored });
    const history = server.history;
    // As the server does it: the newest 50, or the 50 ahead of `before`.
    server.history = (body) => {
      const reply = history(body);
      if (body.conversation !== 't1') return reply;
      const read = reply.body as { rows: Row[] };
      return ok({ ...read, rows: read.rows.slice(-50) });
    };
    const page = await open(server);
    const list = msgs(page);
    const heightOf = (node: FakeElement): number => (node.classList.contains('ans') ? answerHeight : 200);
    const blocks = () => list.childNodes as FakeElement[];
    const topOf = (node: FakeElement): number => blocks().slice(0, blocks().findIndex((block) => block.contains(node))).reduce((sum, block) => sum + heightOf(block), 0) - list.scrollTop;
    vi.spyOn(Object.getPrototypeOf(list) as FakeElement, 'getBoundingClientRect').mockImplementation(function (this: FakeElement) {
      const top = this === list ? 0 : topOf(this);
      const height = this === list ? 500 : heightOf(this);
      return { top, bottom: top + height, left: 0, right: 0, width: 0, height };
    });
    list.measure = () => blocks().reduce((sum, block) => sum + heightOf(block), 0);
    await openLine(page);
    return { page, list, topOf: (id: number) => topOf(list.querySelector(`[data-id="${id}"]`)!) };
  }

  it('leaves a reader of the answer where they are when older messages arrive under it', async () => {
    const { page, list } = await long(3000);

    list.scrollTop = 100;
    fire(list, 'scroll');
    await flush();

    expect(shown(page)).toHaveLength(60);
    expect(list.scrollTop).toBe(100);
  });

  it('keeps the first message in view at its place with a part of the answer over it', async () => {
    const { page, list, topOf } = await long(400);
    list.scrollTop = 150;
    const before = topOf(111);

    fire(list, 'scroll');
    await flush();

    expect(shown(page)).toHaveLength(60);
    expect([before, topOf(111)]).toEqual([450, 450]);
  });

  it('keeps the first message in view at its place once the answer has scrolled away', async () => {
    const { page, list, topOf } = await long(40);
    list.scrollTop = 100;
    const before = topOf(111);

    fire(list, 'scroll');
    await flush();

    expect(shown(page)).toHaveLength(60);
    expect([before, topOf(111)]).toEqual([140, 140]);
  });
});

describe('Telegram Back above a thread', () => {
  it('closes the popover of the thread before it leaves the thread', async () => {
    const page = await open(world([venue]));
    await openLine(page);
    await page.click(page.byId('thdots'));

    await page.back();

    expect(page.byId('navpop').querySelector('.moremenu')?.inert ?? true).toBe(true);
    expect(way(page)).not.toBeNull();
    await page.back();
    expect(way(page)).toBeNull();
    expect(page.button.shown).toBe(false);
  });

  it('closes the More menu of a message before it leaves the thread', async () => {
    const page = await open(world([venue]));
    await openLine(page);
    const trigger = () => msgs(page).querySelector('[data-action="more"][data-id="22"]')!;
    await page.click(trigger());
    expect(trigger()?.getAttribute('aria-expanded')).toBe('true');

    await page.back();

    expect(trigger()?.getAttribute('aria-expanded')).toBe('false');
    expect(way(page)).not.toBeNull();
  });

  it('ends an offer of Undo before it leaves the thread', async () => {
    const page = await open(world([venue]));
    await openLine(page);
    await more(page, 21, 'delete');
    expect(toast(page)).toBe('Message deleted');

    await page.back();

    expect(toast(page)).toBeNull();
    expect(bodies(page, REMOVE)).toMatchObject([{ message: 21, conversation: 't1' }]);
    expect(way(page)).not.toBeNull();
  });

  it('shows in the main chat while something stands above it, and closes that', async () => {
    const page = await open(world());
    expect(page.button.shown).toBe(false);
    await page.click(msgs(page).querySelector('[data-action="more"][data-id="4"]')!);
    expect(page.button.shown).toBe(true);
    await page.back();
    expect(page.button.shown).toBe(false);

    await more(page, 3, 'delete');
    expect(page.button.shown).toBe(true);
    await page.back();

    expect(toast(page)).toBeNull();
    expect(page.button.shown).toBe(false);
  });

  it('cancels a rename in the menu and leaves the menu open', async () => {
    const page = await open(world([venue]));
    await rowMenu(page, 'Seats');
    await page.click(page.find('[data-nav="rename"]', page.byId('navpop')));

    await page.back();

    expect(page.byId('drawer').querySelector('.rin')?.getAttribute('aria-label') ?? null).toBeNull();
    expect(page.byId('menubtn').getAttribute('aria-expanded')).toBe('true');
    expect(bodies(page, '/api/chat/rename')).toEqual([]);
  });

  it('shows while a chat is renamed under its title, and cancels that', async () => {
    const chat: Told = { id: 'c1', kind: 'chat', title: 'January', at: '2026-03-10T11:00:00.000Z' };
    const page = await open(world([chat], { c1: [row(11, 'user', 'Plan'), row(12, 'rais', 'Done.')] }));
    await chooseRow(page, 'January');
    await page.click(page.find('[data-nav="titlemenu"]', page.byId('chattl')));
    await page.click(page.find('[data-nav="rename"]', page.byId('navpop')));
    expect(page.button.shown).toBe(true);

    await page.back();

    expect(page.byId('chattl').querySelector('.rin')).toBeNull();
    expect(page.button.shown).toBe(false);
  });
});

describe('a file brought to a thread', () => {
  const note = (page: Page): string | null => (page.byId('note').hidden ? null : page.byId('note').textContent);
  const plan = { name: 'floor-plan.png', type: 'image/png', size: 1000 };
  const paste = (page: Page, text: string): boolean => {
    let taken = false;
    fire(page.byId('text'), 'paste', { clipboardData: { files: [plan], getData: () => text }, preventDefault: () => (taken = true) } as never);
    return taken;
  };
  const inThread = async () => {
    const page = await open(world([venue]));
    await openLine(page);
    return page;
  };

  it('says where files go when one is dropped, and keeps the browser from opening it', async () => {
    const page = await inThread();
    let held = false;

    fire(msgs(page), 'drop', { dataTransfer: { types: ['Files'], files: [plan] }, preventDefault: () => (held = true) } as never);

    expect([note(page), held]).toEqual(['Files go in a chat, not in a thread.', true]);
  });

  it('says where files go when a picture is pasted', async () => {
    const page = await inThread();

    const taken = paste(page, '');

    expect([note(page), taken]).toEqual(['Files go in a chat, not in a thread.', true]);
  });

  it('leaves copied text that brings a picture of itself to the field', async () => {
    const page = await inThread();

    const taken = paste(page, 'Quarterly numbers');

    expect([note(page), taken]).toEqual([null, false]);
  });
});

describe('a delete kept for the next opening', () => {
  const kept = () => lasting.get('rais.delete') ?? null;

  it.each([
    ['there is no network', 0],
    ['the server is busy', 503],
    ['the server asks to slow down', 429],
  ])('stays kept and is asked again when %s', async (_why, status) => {
    lasting.set('rais.delete', '{"message":1}');
    const server = world();
    server.serve[REMOVE] = () => ({ status, body: null });

    await open(server);
    expect(kept()).toBe('{"message":1}');

    server.serve[REMOVE] = () => ok({ removed: [1, 2] });
    const next = await open(server);
    expect(bodies(next, REMOVE)).toMatchObject([{ message: 1 }]);
    expect(kept()).toBeNull();
  });

  it('is let go of once the page has said it could not delete, also for a delete asked as the page was hidden', async () => {
    const server = world([venue]);
    server.serve[REMOVE] = () => ({ status: 503, body: null });
    const page = await open(server);
    await openLine(page);
    await more(page, 21, 'delete');

    Object.assign(page.doc, { visibilityState: 'hidden' });
    fire(page.doc.body, 'visibilitychange');
    await flush();

    expect([page.byId('note').textContent, kept()]).toEqual(['Couldn’t delete. Try again.', null]);
  });

  it('is kept with the id of the account that asked for it', async () => {
    const page = await open(world([venue]), { userId: 7 });
    await openLine(page);

    await more(page, 21, 'delete');

    expect(kept()).toBe('{"message":21,"conversation":"t1","user":7}');
  });

  it('is left alone by another account, and asked by the one that made it', async () => {
    lasting.set('rais.delete', '{"message":1,"user":7}');

    const other = await open(world(), { userId: 8 });
    expect([bodies(other, REMOVE), kept()]).toEqual([[], '{"message":1,"user":7}']);

    const own = await open(world(), { userId: 7 });
    expect([bodies(own, REMOVE).map((body) => body.message), kept()]).toEqual([[1], null]);
  });

  it('is let go of when the server refuses it', async () => {
    lasting.set('rais.delete', '{"message":1}');
    const server = world();
    server.serve[REMOVE] = () => ({ status: 403, body: null });

    await open(server);

    expect(kept()).toBeNull();
  });

  it('is asked again by Try again when the chat could not be read either', async () => {
    lasting.set('rais.delete', '{"message":1}');
    const server = world();
    const history = server.history;
    server.history = () => ({ status: 0, body: null });
    server.serve[REMOVE] = () => ({ status: 0, body: null });
    const page = await open(server);

    server.history = history;
    server.serve[REMOVE] = () => ok({ removed: [1, 2] });
    await page.click(page.find('[data-action="reload"]', msgs(page)));

    expect(bodies(page, REMOVE)).toHaveLength(2);
    expect(kept()).toBeNull();
  });

  it('stays kept when the page closes before the server has answered', async () => {
    const server = world();
    server.serve[REMOVE] = () => ({ status: 0, body: null });
    const page = await open(server);
    await more(page, 3, 'delete');

    for (const listener of windowListeners.get('pagehide') ?? []) listener();
    await flush();

    expect(bodies(page, REMOVE)).toHaveLength(1);
    expect(kept()).toBe('{"message":3}');
  });

  it('is not replaced by a later delete while it has no answer', async () => {
    lasting.set('rais.delete', '{"message":1}');
    const server = world();
    server.serve[REMOVE] = () => ({ status: 503, body: null });
    const page = await open(server);

    await more(page, 3, 'delete');

    expect(kept()).toBe('[{"message":1},{"message":3}]');
  });
});

describe('a follow-up from an answer page', () => {
  const followUp = (pageId: string, text = 'Why Hall B?') => new Map([['rais.followup', JSON.stringify({ pageId, text })]]);
  const sends = (page: Page) => bodies(page, SEND).map(({ clientId: _, initData: __, ...body }) => body);

  it('starts the thread of that page under its answer in the main chat and is sent there', async () => {
    const page = await open(world(), { storage: followUp(PAGE) });

    expect(sends(page)).toEqual([{ new: 'thread', pageId: PAGE, messageId: 2, text: 'Why Hall B?' }]);
    expect(heading(page)).toBe('Venue meeting');
    expect(shown(page)).toEqual(['Why Hall B?', 'Noted.']);
    expect(way(page)?.getAttribute('aria-label')).toBe('Thread, Why Hall B?, back to Rais');
    expect(page.byId('text').value).toBe('');
  });

  it('goes into the thread the page already has, without naming the page again', async () => {
    const page = await open(world([venue]), { storage: followUp(PAGE) });

    expect(sends(page)).toEqual([{ conversation: 't1', text: 'Why Hall B?' }]);
    expect(shown(page)).toEqual(['How many seats?', 'One hundred and twenty.', 'Why Hall B?', 'Noted.']);
  });

  it('starts a thread of its own for a page the main chat does not hold', async () => {
    const page = await open(world(), { storage: followUp(OTHER, 'How much was lunch?') });

    expect(sends(page)).toEqual([{ new: 'thread', pageId: OTHER, text: 'How much was lunch?' }]);
    expect(heading(page)).toBe('Catering cost');
    expect(shown(page)).toEqual(['How much was lunch?', 'Noted.']);
  });

  it('is sent once the thread is read, after a load of the thread that failed', async () => {
    const server = world([venue]);
    const history = server.history;
    let failures = 1;
    server.history = (body) => (body.conversation === 't1' && failures-- > 0 ? { status: 500, body: null } : history(body));
    const page = await open(server, { storage: followUp(PAGE) });
    expect(sends(page)).toEqual([]);

    await page.click(page.find('[data-action="reload"]', msgs(page)));

    expect(sends(page)).toEqual([{ conversation: 't1', text: 'Why Hall B?' }]);
    expect(shown(page)).toEqual(['How many seats?', 'One hundred and twenty.', 'Why Hall B?', 'Noted.']);
  });

  it('comes back to the composer of the main chat when its thread refuses it and closes', async () => {
    const server = world([venue]);
    const history = server.history;
    let refused = false;
    server.send = () => {
      refused = true;
      return { status: 403, body: { state: 'not_available' } };
    };
    server.history = (body) => (refused && body.conversation === 't1' ? { status: 403, body: { state: 'not_available' } } : history(body));
    const page = await open(server, { storage: followUp(PAGE) });

    expect(shown(page)).toEqual(['Venue?', 'Hall B is booked.', 'Who has the keys?', 'Rustam has them.']);
    expect(page.byId('text').value).toBe('Why Hall B?');
  });

  it('comes back to the composer of the main chat when its thread was removed', async () => {
    const server = world([venue]);
    server.send = () => ({ status: 410, body: { state: 'removed' } });
    const page = await open(server, { storage: followUp(PAGE) });

    await goBack(page);
    await wait(400);

    expect(page.byId('text').value).toBe('Why Hall B?');
  });

  it('waits in the composer of the thread when today’s limit is reached', async () => {
    const server = world([venue]);
    const history = server.history;
    server.history = (body) => {
      const reply = history(body);
      return { status: reply.status, body: { ...(reply.body as object), limit: true } };
    };
    const page = await open(server, { storage: followUp(PAGE) });

    expect(sends(page)).toEqual([]);
    expect(heading(page)).toBe('Venue meeting');
    expect(page.byId('text').value).toBe('Why Hall B?');
  });

  describe('leads back', () => {
    const budget: Told = { id: 'c1', kind: 'chat', title: 'Budget', at: '2026-03-10T10:00:00.000Z' };
    const lunch: Told = { id: 't2', kind: 'thread', title: 'Lunch', at: '2026-03-10T11:00:00.000Z', pageId: OTHER, messageId: 32, messages: 2 };
    const inBudget = { c1: [row(31, 'user', 'What does lunch cost?'), row(32, 'rais', 'Lunch for 120.', { pageId: OTHER, thread: 'button' })], t2: [row(41, 'user', 'Per head?'), row(42, 'rais', 'Nine euros.')] };
    /** The page of an answer in the Budget chat, as the server names that chat with it. */
    const held = (conversations: Told[]) => {
      const server = world(conversations, { c1: [...inBudget.c1], t2: [...inBudget.t2] });
      const read = server.pages[OTHER]!;
      server.pages[OTHER] = { ...read, body: { ...(read.body as object), conversation: 'c1' } };
      return server;
    };

    it.each([
      ['a new thread', [budget]],
      ['the thread the page has already', [lunch, budget]],
    ])('from %s to the separate chat that holds the answer', async (_name, conversations) => {
      const page = await open(held(conversations), { storage: followUp(OTHER, 'How much was lunch?') });
      expect(shown(page).slice(-2)).toEqual(['How much was lunch?', 'Noted.']);
      expect(way(page)?.getAttribute('aria-label')).toMatch(/back to Budget$/);

      await goBack(page);
      await wait(400);

      expect(shown(page)).toEqual(['What does lunch cost?', 'Lunch for 120.']);
    });

    it.each([
      ['a new thread', [budget], { new: 'thread', pageId: OTHER, conversation: 'c1' }, 'n1'],
      ['the thread the page has already', [lunch, budget], { conversation: 't2' }, 't2'],
    ])('nobody away who went to another chat while it waited: %s answers off screen and is marked as new', async (_name, conversations, target, id) => {
      const server = held(conversations);
      const page = server.pages[OTHER]!;
      let told!: (reply: Reply) => void;
      server.serve[`/api/answers/${OTHER}`] = () => new Promise<Reply>((resolve) => (told = resolve));
      const app = await open(server, { storage: followUp(OTHER, 'How much was lunch?') });
      await chooseRow(app, 'Budget');
      server.serve[`/api/answers/${OTHER}`] = () => page;

      told(page);
      await flush();
      await flush();

      expect(shown(app)).toEqual(['What does lunch cost?', 'Lunch for 120.']);
      expect(way(app)).toBeNull();
      expect(sends(app)).toEqual([{ ...target, text: 'How much was lunch?' }]);
      expect(server.rows[id]!.slice(-2).map((item) => item.markdown)).toEqual(['How much was lunch?', 'Noted.']);
      expect(lineLabels(app)).toEqual([`Thread, ${id === 'n1' ? 2 : 4} messages, new reply`]);
    });

    it('to the main chat when the server names no chat the answer is in', async () => {
      const page = await open(world([budget], inBudget), { storage: followUp(OTHER, 'How much was lunch?') });

      await goBack(page);
      await wait(400);

      expect(shown(page)).toEqual(['Venue?', 'Hall B is booked.', 'Who has the keys?', 'Rustam has them.']);
    });
  });
});

describe('a reload', () => {
  const budget: Told = { id: 'c1', kind: 'chat', title: 'Budget', at: '2026-03-10T10:00:00.000Z' };
  const MAIN = ['Venue?', 'Hall B is booked.', 'Who has the keys?', 'Rustam has them.'];
  const inBudget = { c1: [row(31, 'user', 'What does lunch cost?'), row(32, 'rais', 'Nine euros.')] };

  it('opens the separate chat that was open', async () => {
    const storage = new Map<string, string>();
    const server = world([budget], inBudget);
    await chooseRow(await open(server, { storage }), 'Budget');

    expect(shown(await open(server, { storage }))).toEqual(['What does lunch cost?', 'Nine euros.']);
  });

  it('opens the thread that was open, under its answer', async () => {
    const storage = new Map<string, string>();
    const server = world([venue]);
    await openLine(await open(server, { storage }));

    const page = await open(server, { storage });

    expect(heading(page)).toBe('Venue meeting');
    expect(shown(page)).toEqual(['How many seats?', 'One hundred and twenty.']);
    await goBack(page);
    await wait(400);
    expect(shown(page)).toEqual(MAIN);
  });

  it('opens a full answer nothing was asked under yet', async () => {
    const storage = new Map<string, string>();
    const before = await open(world(), { storage });
    await before.click(fullAnswer(before, 2));

    const page = await open(world(), { storage });

    expect(heading(page)).toBe('Venue meeting');
    await ask(page, 'Why Hall B?');
    expect(bodies(page, SEND)).toMatchObject([{ new: 'thread', pageId: PAGE, messageId: 2, text: 'Why Hall B?' }]);
  });

  it('opens the main chat after the way back to it', async () => {
    const storage = new Map<string, string>();
    const server = world([venue]);
    const before = await open(server, { storage });
    await openLine(before);
    await goBack(before);
    await wait(400);

    expect(shown(await open(server, { storage }))).toEqual(MAIN);
  });

  it.each([
    ['a chat that was deleted', budget, { status: 403, body: { state: 'not_available' } }],
    ['a thread that was removed', venue, { status: 410, body: { state: 'removed' } }],
  ])('opens the main chat without a word in place of %s', async (_name, was, refusal) => {
    const storage = new Map<string, string>();
    const before = await open(world([was], inBudget), { storage });
    await (was.kind === 'thread' ? openLine(before) : chooseRow(before, was.title));
    const server = world();
    const history = server.history;
    server.history = (body) => (body.conversation === was.id ? refusal : history(body));

    const page = await open(server, { storage });
    await wait(400);

    expect(shown(page)).toEqual(MAIN);
    expect(toast(page)).toBeNull();
    expect(way(page)).toBeNull();
    expect([...storage]).toEqual([]);
  });

  it('opens the main chat without a word in place of a full answer that is gone, with nothing asked under it', async () => {
    const storage = new Map<string, string>();
    const before = await open(world(), { storage });
    await before.click(fullAnswer(before, 2));
    const server = world();
    server.pages[PAGE] = { status: 410, body: { state: 'removed' } };

    const page = await open(server, { storage });
    await wait(400);

    expect(shown(page)).toEqual(MAIN);
    expect(way(page)).toBeNull();
    expect([...storage]).toEqual([]);
  });

  it.each(['{', '{"conversation":7}', '{"conversation":"new"}', '{"conversation":"new","thread":{"pageId":"../x"}}'])('opens the main chat for the note %s', async (note) => {
    const page = await open(world(), { storage: new Map([['rais.open', note]]) });

    expect(shown(page)).toEqual(MAIN);
    expect(way(page)).toBeNull();
  });
});

describe('a question refused with 503', () => {
  const why = (page: Page) => msgs(page).querySelectorAll('.why').map((node) => node.textContent);

  it('says under it that three others are still being answered, and is sent by Retry once one is done', async () => {
    const server = world();
    const send = server.send;
    server.send = () => ({ status: 503, body: { state: 'busy', reason: 'crowded' } });
    const page = await open(server);

    await ask(page, 'And parking?');

    expect(why(page)).toEqual(['Rais is still answering three other questions. Try again when one is done.']);
    server.send = send;
    await page.click(page.find('[data-action="retry"]', msgs(page)));
    expect(why(page)).toEqual([]);
    expect(shown(page).slice(-2)).toEqual(['And parking?', 'Noted.']);
  });

  it('for any other reason says no more than that it was not sent', async () => {
    const server = world();
    server.send = () => ({ status: 503, body: { state: 'busy' } });
    const page = await open(server);

    await ask(page, 'And parking?');

    expect(msgs(page).querySelectorAll('.retry')).toHaveLength(1);
    expect(why(page)).toEqual([]);
  });
});

describe('a question that waits while its answer page cannot be read', () => {
  const BUSY: Reply = { status: 503, body: { state: 'busy' } };
  const RETRY = '[data-action="retry"]';
  /** The first `count` reads of the page answer 503. */
  const failing = (server: ReturnType<typeof world>, count: number) => {
    let left = count;
    server.serve[`/api/answers/${PAGE}`] = () => ((left -= 1) >= 0 ? BUSY : server.pages[PAGE]!);
  };
  const followUp = (quote?: { start: number; end: number }) => new Map([['rais.followup', JSON.stringify({ pageId: PAGE, text: 'Why Hall B?', ...(quote === undefined ? {} : { quote }) })]]);
  const HALL_B = { start: 0, end: 6 };
  /** The questions on screen in order: the text, whether it can be tried again, and the quote it shows. */
  const questions = (page: Page) =>
    msgs(page)
      .querySelectorAll('.me[data-id]')
      .map((node) => [node.querySelector('.q-t')?.textContent ?? null, node.querySelectorAll('p').at(-1)!.textContent, msgs(page).querySelector(`${RETRY}[data-id="${node.dataset.id}"]`) === null ? 'sent' : 'not sent']);
  const tryAgain = (page: Page, at: number) => page.click(msgs(page).querySelectorAll(RETRY)[at]!);
  const skeleton = (page: Page) => msgs(page).querySelectorAll('.skb').length;
  const sends = (page: Page) => bodies(page, SEND).map(({ text, reply }) => [text, (reply as { quote?: string } | undefined)?.quote ?? null]);
  const ids = (page: Page) => new Set(bodies(page, SEND).map((body) => body.clientId)).size;

  it.each([2, 5])('stands under the skeleton through %i failed reads when it was handed over, then with its quote', async (reads) => {
    const server = world();
    failing(server, reads);
    const page = await open(server, { storage: followUp(HALL_B) });

    const during = [skeleton(page), questions(page)];
    await wait(120_000);

    expect(during).toEqual([3, [[null, 'Why Hall B?', 'not sent']]]);
    expect([skeleton(page), questions(page), sends(page)]).toEqual([0, [['Hall B', 'Why Hall B?', 'not sent']], []]);
    await tryAgain(page, 0);
    expect([questions(page), sends(page)]).toEqual([[['Hall B', 'Why Hall B?', 'sent']], [['Why Hall B?', 'Hall B']]]);
  });

  it.each([2, 5])('stands under the skeleton through %i failed reads when it was typed in the thread, and at the end of the list after them', async (reads) => {
    const server = world();
    failing(server, reads);
    const send = server.send;
    server.send = () => BUSY;
    const page = await open(server);
    await page.click(fullAnswer(page, 2));

    await ask(page, 'Who books lunch?');
    const during = [skeleton(page), questions(page)];
    await wait(120_000);

    expect(during).toEqual([3, [[null, 'Who books lunch?', 'not sent']]]);
    expect([skeleton(page), questions(page), msgs(page).scrollTop]).toEqual([0, [[null, 'Who books lunch?', 'not sent']], 1500]);
    server.send = send;
    await tryAgain(page, 0);
    expect([questions(page), sends(page).length, ids(page)]).toEqual([[[null, 'Who books lunch?', 'sent']], 2, 1]);
  });

  it('stands under the skeleton as sending while the words of its quote are being read', async () => {
    const server = world();
    server.serve[`/api/answers/${PAGE}`] = () => new Promise<Reply>(() => {});

    const page = await open(server, { storage: followUp(HALL_B) });

    expect([skeleton(page), questions(page), msgs(page).querySelectorAll('.think').length]).toEqual([3, [[null, 'Why Hall B?', 'sent']], 1]);
  });

  it('stands under the answer while the messages of its thread cannot be read', async () => {
    const server = world([venue]);
    const history = server.history;
    server.history = (body) => (body.conversation === 't1' ? BUSY : history(body));

    const page = await open(server, { storage: followUp(HALL_B) });

    expect([heading(page), questions(page), sends(page)]).toEqual(['Venue meeting', [['Hall B', 'Why Hall B?', 'sent']], []]);
    server.history = history;
    await wait(4000);
    expect([questions(page).at(-1), sends(page)]).toEqual([['Hall B', 'Why Hall B?', 'sent'], [['Why Hall B?', 'Hall B']]]);
  });

  /** Two questions that wait in the thread with messages, each with a quote: of the answer and of a message. */
  const both = async () => {
    const server = world([venue]);
    failing(server, 4);
    const send = server.send;
    server.send = () => BUSY;
    const page = await open(server, { storage: followUp(HALL_B) });
    await page.click(msgs(page).querySelector('[data-action="reply"][data-id="22"]')!);
    await ask(page, 'And parking?');
    server.send = send;
    return { server, page };
  };
  const EARLIER = [null, 'How many seats?', 'sent'];

  it('stays above a second one that waits too, and both go out once, in order, each with its quote', async () => {
    const { server, page } = await both();
    const during = questions(page);
    server.mark = 'm2';
    await wait(120_000);

    expect(during).toEqual([EARLIER, [null, 'Why Hall B?', 'not sent'], ['One hundred and twenty.', 'And parking?', 'not sent']]);
    expect(questions(page)).toEqual([EARLIER, ['Hall B', 'Why Hall B?', 'not sent'], ['One hundred and twenty.', 'And parking?', 'not sent']]);
    await tryAgain(page, 0);
    expect(shown(page)).toEqual(['How many seats?', 'One hundred and twenty.', 'Why Hall B?', 'Noted.', 'And parking?']);
    await tryAgain(page, 0);
    expect(shown(page)).toEqual(['How many seats?', 'One hundred and twenty.', 'Why Hall B?', 'Noted.', 'And parking?', 'Noted.']);
    // The first send of the second one was refused; its id stays the same.
    expect([sends(page), ids(page)]).toEqual([[['And parking?', 'One hundred and twenty.'], ['Why Hall B?', 'Hall B'], ['And parking?', 'One hundred and twenty.']], 2]);
  });

  it('is left waiting by Try again of the second one, and is asked below it later', async () => {
    const { server, page } = await both();
    await wait(120_000);

    await tryAgain(page, 1);
    expect(questions(page)).toEqual([EARLIER, ['Hall B', 'Why Hall B?', 'not sent'], ['One hundred and twenty.', 'And parking?', 'sent']]);
    let arrive = () => {};
    server.serve[SEND] = (body) => new Promise<Reply>((resolve) => (arrive = () => resolve(server.send(body))));
    await tryAgain(page, 0);
    const onItsWay = shown(page);
    arrive();
    await flush();

    expect(onItsWay).toEqual(['How many seats?', 'One hundred and twenty.', 'And parking?', 'Noted.', 'Why Hall B?']);
    expect(shown(page)).toEqual(['How many seats?', 'One hundred and twenty.', 'And parking?', 'Noted.', 'Why Hall B?', 'Noted.']);
    expect(sends(page).slice(1)).toEqual([['And parking?', 'One hundred and twenty.'], ['Why Hall B?', 'Hall B']]);
  });

  it('offers no Try again of the other one while one is on its way', async () => {
    const { server, page } = await both();
    await wait(120_000);
    server.serve[SEND] = () => new Promise<Reply>(() => {});

    await tryAgain(page, 0);

    expect(msgs(page).querySelectorAll(RETRY).map((node) => node.hasAttribute('disabled'))).toEqual([true]);
    const list = msgs(page).children.map((node) => node.className);
    expect(list.indexOf('turn think')).toBe(list.indexOf('mw') - 1);
  });

  it('is still there with the second one after the thread was left and opened again', async () => {
    const { page } = await both();

    await goBack(page);
    await wait(400);
    await openLine(page);
    const during = questions(page);
    await wait(120_000);

    expect(during).toEqual([EARLIER, [null, 'Why Hall B?', 'not sent'], ['One hundred and twenty.', 'And parking?', 'not sent']]);
    expect(questions(page).slice(1)).toEqual([['Hall B', 'Why Hall B?', 'not sent'], ['One hundred and twenty.', 'And parking?', 'not sent']]);
  });

  it('comes back with the second one to the composer of the main chat when the page turns out to be gone', async () => {
    const { server, page } = await both();
    server.pages[PAGE] = { status: 410, body: { state: 'removed' } };

    await wait(120_000);

    expect(page.byId('msgs').textContent).toBe('This thread was removed');
    await goBack(page);
    await wait(400);
    expect(page.byId('text').value).toBe('Why Hall B?\nAnd parking?');
  });

  it('leaves no word of the answer in storage, with its quote on screen', async () => {
    const { page } = await both();
    await wait(120_000);

    expect(questions(page)[1]).toEqual(['Hall B', 'Why Hall B?', 'not sent']);
    expect(JSON.stringify([[...page.storage], [...lasting]])).not.toMatch(/Hall B|holds/);
  });

  it('gives way to the stored one, as does the second, once their lost answers are found', async () => {
    const server = world([venue]);
    const page = await open(server);
    await openLine(page);
    const send = server.send;
    server.send = (body) => {
      send(body);
      const stored = server.rows.t1!;
      for (const item of stored.slice(-2)) Object.assign(item, { clientId: body.clientId });
      return { status: 500, body: null };
    };
    await ask(page, 'Who books lunch?');
    await ask(page, 'And parking?');
    const during = questions(page);
    server.mark = 'm2';

    await wait(60_000);

    expect(during).toEqual([EARLIER, [null, 'Who books lunch?', 'not sent'], [null, 'And parking?', 'not sent']]);
    expect(shown(page)).toEqual(['How many seats?', 'One hundred and twenty.', 'Who books lunch?', 'Noted.', 'And parking?', 'Noted.']);
    expect(msgs(page).querySelectorAll(RETRY)).toEqual([]);
  });
});
