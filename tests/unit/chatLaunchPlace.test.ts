import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// The chat opened by an address that names a conversation and a message in it, as the button of a recap does.

interface Row {
  id: number;
  role: 'user' | 'rais';
  at: string;
  markdown: string;
}

interface Told {
  id: string;
  kind: 'chat' | 'thread';
  title: string;
  at: string;
  pageId?: string;
  messageId?: number;
}

const HISTORY = '/api/chat/history';
const PAGE = 'p'.repeat(22);
const BUDGET = '11111111-2222-8333-8444-555555555555';
const SEATS = 'aaaaaaaa-bbbb-8ccc-8ddd-eeeeeeeeeeee';
const END = 1500;

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const DOWN: Reply = { status: 500, body: null };
/** The `n`th message of a chat; ids of the app are negative and fall as time goes on. */
const row = (n: number, markdown = `Message ${n}`): Row => ({ id: -n, role: n % 2 === 1 ? 'user' : 'rais', at: new Date(Date.UTC(2026, 2, 10, 9, 0, n)).toISOString(), markdown });
const rowsTo = (last: number): Row[] => Array.from({ length: last }, (_, at) => row(at + 1));
const budget: Told = { id: BUDGET, kind: 'chat', title: 'Budget', at: '2026-03-10T10:00:00.000Z' };
const seats: Told = { id: SEATS, kind: 'thread', title: 'Seats', at: '2026-03-10T11:00:00.000Z', pageId: PAGE, messageId: -2 };

/** The server: 50 messages to a page, the newest first. */
function world(rows: Record<string, Row[]> = {}, conversations: Told[] = [budget, seats]) {
  const server = {
    rows: { main: rowsTo(4), [BUDGET]: [row(31, 'What does lunch cost?'), row(32, 'Nine euros.')], [SEATS]: [row(41, 'How many seats?'), row(42, 'One hundred.')], ...rows } as Record<string, Row[]>,
    history: (body: Record<string, unknown>): Reply | Promise<Reply> => {
      const id = (body.conversation as string | undefined) ?? 'main';
      const conversation = conversations.find((item) => item.id === id);
      const before = body.before as { id: number } | undefined;
      const stored = (server.rows[id] ?? []).filter((item) => before === undefined || item.id > before.id);
      return ok({ rows: stored.slice(-50), mark: 'm', answering: false, ...(conversation === undefined || before !== undefined ? {} : { conversation }) });
    },
  };
  const serve: NonNullable<OpenOptions['serve']> = {
    [HISTORY]: (body) => server.history(body),
    '/api/chat/changes': () => ok({ mark: 'm' }),
    '/api/chat/conversations': () => ok({ conversations }),
    [`/api/answers/${PAGE}`]: () => ok({ question: 'Venue meeting', createdAt: '2026-03-02T10:00:00.000Z', markdown: 'Hall B holds 120 people.' }),
  };
  return Object.assign(server, { serve });
}

/** A reply the test gives when it wants to. */
function held() {
  let give!: (reply: Reply) => void;
  const reply = new Promise<Reply>((resolve) => {
    give = resolve;
  });
  return { reply, give };
}

/** Lets every call that can be answered, and what follows from it, end. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await flush();
};

let windowListeners: Map<string, Array<(event: unknown) => void>>;

/** The page at `/app` with this query, its list 2000 px high in a window of 500. `address()` is where it stands now. */
async function open(server: ReturnType<typeof world>, search: string, options: OpenOptions = {}) {
  let address = '';
  const stub = vi.stubGlobal.bind(vi);
  const at = vi.spyOn(vi, 'stubGlobal').mockImplementation((name, value) => {
    if (name !== 'location') return stub(name, value);
    const place = Object.assign(value as { pathname: string; hash: string }, { search });
    address = `${place.pathname}${search}${place.hash}`;
    return stub(name, place);
  });
  vi.stubGlobal('history', { state: null, replaceState: (_state: unknown, _title: string, url: string) => (address = url) });
  const page = await openPage('index.html', {
    pathname: '/app',
    serve: server.serve,
    layout: (element) => {
      if (element.id !== 'msgs') return undefined;
      element.clientHeight = 500;
      return element.querySelector('.skb') === null ? 2000 : 500;
    },
    ...options,
  });
  at.mockRestore();
  await settle();
  return Object.assign(page, { address: () => address });
}

const at = (message: number | string, chat?: string): string => `?${chat === undefined ? '' : `chat=${chat}&`}message=${message}`;
const msgs = (page: Page): FakeElement => page.byId('msgs');
const shown = (page: Page): string[] =>
  msgs(page)
    .querySelectorAll('.me[data-id], .ai[data-id]')
    .map((node) => node.querySelector('p')?.textContent ?? '');
/** The messages marked as jumped to. */
const lit = (page: Page): string[] =>
  msgs(page)
    .querySelectorAll('.hl')
    .map((node) => node.querySelector('p')?.textContent ?? '');
/** Whether the list has left its end for a message. */
const moved = (page: Page): boolean => msgs(page).scrollTop < END;
const notices = (page: Page) => [page.byId('toastw').querySelector('.toast'), page.byId('note').hidden];
const olderReads = (page: Page): number => page.requests.filter(({ path, body }) => path === HISTORY && (body as { before?: unknown }).before !== undefined).length;
const chooseRow = async (page: Page, title: string): Promise<void> => {
  await page.click(page.byId('menubtn'));
  const rows = page.byId('drawer').querySelectorAll('.trow');
  await page.click(page.find('[data-nav="open"]', rows.find((item) => item.querySelector('.rt')?.textContent === title)));
};
const MAIN = ['Message 1', 'Message 2', 'Message 3', 'Message 4'];

beforeEach(() => {
  vi.stubEnv('TZ', 'UTC');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T12:00:00.000Z'));
  windowListeners = new Map();
  vi.stubGlobal('addEventListener', (type: string, listener: (event: unknown) => void) => windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener]));
  vi.stubGlobal('removeEventListener', () => {});
});

afterEach(async () => {
  await flush();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('an address that names a message', () => {
  it('goes to a message of the main chat, also when another chat was open before', async () => {
    const page = await open(world(), at(-2), { storage: new Map([['rais.open', `{"conversation":"${BUDGET}"}`]]) });

    expect([shown(page), lit(page), moved(page)]).toEqual([MAIN, ['Message 2'], true]);
  });

  it('reads two older pages for a message that stands there', async () => {
    const page = await open(world({ main: rowsTo(160) }), at(-20));

    expect([olderReads(page), lit(page), moved(page)]).toEqual([2, ['Message 20'], true]);
  });

  it.each([
    ['finds a message on the tenth older page', 90, ['Message 90']],
    ['does not look further than ten older pages', 89, []],
  ])('%s', async (_name, message, found) => {
    const server = world();
    // Full pages of which only the last row is one the page can show, so that eleven of them stay quick to draw.
    server.history = (body) => {
      const { id } = (body.before as { id: number } | undefined) ?? { id: -101 };
      return ok({ rows: [...Array.from({ length: 49 }, () => null), row(-id - 1)], mark: 'm', answering: false });
    };
    const page = await open(server, at(-message));

    expect([olderReads(page), lit(page), moved(page)]).toEqual([10, found, found.length > 0]);
  });

  it('opens a separate chat at its message', async () => {
    const page = await open(world(), at(-31, BUDGET));

    expect([shown(page), lit(page), page.byId('chattl').textContent]).toEqual([['What does lunch cost?', 'Nine euros.'], ['What does lunch cost?'], 'Budget']);
    expect([...page.storage]).toEqual([['rais.open', `{"conversation":"${BUDGET}"}`]]);
  });

  it('opens a thread under its answer and goes to the message once that answer is read', async () => {
    const server = world();
    const answer = held();
    const read = server.serve[`/api/answers/${PAGE}`]!;
    const page = await open(server, at(-41, SEATS), { serve: { ...server.serve, [`/api/answers/${PAGE}`]: () => answer.reply } });
    expect(shown(page)).toEqual([]);

    answer.give(await read({}));
    await settle();

    expect(msgs(page).querySelector('.ans')?.querySelector('h1')?.textContent).toBe('Venue meeting');
    expect([shown(page), lit(page), moved(page)]).toEqual([['How many seats?', 'One hundred.'], ['How many seats?'], true]);
  });

  it.each([
    ['a chat that is not theirs', BUDGET, { status: 403, body: { state: 'not_available' } }],
    ['a thread that was removed', SEATS, { status: 410, body: { state: 'removed' } }],
  ])('opens the main chat at its end, without a word, for %s', async (_name, id, refusal) => {
    const server = world({}, []);
    const { history } = server;
    server.history = (body) => (body.conversation === id ? refusal : history(body));

    const page = await open(server, at(-2, id));

    expect([shown(page), lit(page), moved(page), notices(page)]).toEqual([MAIN, [], false, [null, true]]);
    expect([...page.storage]).toEqual([]);
  });

  it('leaves the chat at its end, without a word, when the message is gone', async () => {
    const page = await open(world({ main: rowsTo(160).filter(({ id }) => id !== -20) }), at(-20));

    expect([olderReads(page), lit(page), moved(page), notices(page)]).toEqual([3, [], false, [null, true]]);
  });

  it.each(['7', `${BUDGET}0`, 'new', '../x', ''])('opens the main chat at its end for the conversation "%s"', async (id) => {
    const page = await open(world(), at(-2, encodeURIComponent(id)), { storage: new Map([['rais.open', `{"conversation":"${BUDGET}"}`]]) });

    expect([shown(page), lit(page)]).toEqual([MAIN, []]);
    expect(page.requests.filter(({ body }) => 'conversation' in (body as object))).toEqual([]);
  });

  it.each([['-9007199254740991', 1], ['-9007199254740992', 0], ['0', 0], ['-0', 0], ['7', 0], ['-7.5', 0], ['-7x', 0], ['', 0]])('opens the chat at its end for the message "%s" and reads %i older pages for it', async (message, reads) => {
    const page = await open(world({ [BUDGET]: rowsTo(60) }), at(encodeURIComponent(message), BUDGET));

    expect([olderReads(page), lit(page), moved(page)]).toEqual([reads, [], false]);
  });

  it('takes the place out of the address and leaves the launch data and what else stands there', async () => {
    const page = await open(world(), `?chat=${BUDGET}&v=2&message=-31`);

    expect(page.address()).toBe('/app?v=2#tgWebAppData=TEST');
  });

  it('does what the start_param of the launch asks for and not what the address says', async () => {
    const page = await open(world(), at(-31, BUDGET), { startParam: 'memory', authDate: '1773144000' });

    expect([shown(page), lit(page), page.find('.mempage').hidden]).toEqual([MAIN, [], false]);
  });

  it('goes to the message once Try again has read the chat', async () => {
    const server = world();
    const { history } = server;
    server.history = () => DOWN;
    const page = await open(server, at(-2));
    expect(shown(page)).toEqual([]);

    server.history = history;
    const again = page.find('[data-action="reload"]', msgs(page));
    fire(again, 'pointerdown');
    await page.click(again);
    await settle();

    expect([shown(page), lit(page)]).toEqual([MAIN, ['Message 2']]);
  });

  it('puts the words an earlier visit left into their own chat', async () => {
    const page = await open(world(), at(-31, BUDGET), { storage: new Map([['rais.draft', JSON.stringify({ text: 'And on Friday?', reply: null, pageId: null })]]) });
    const here = [lit(page), page.byId('text').value];

    await page.click(page.byId('menubtn'));
    await page.click(page.find('[data-nav="main"]', page.byId('drawer')));

    expect([here, shown(page), page.byId('text').value]).toEqual([[['What does lunch cost?'], ''], MAIN, 'And on Friday?']);
  });
});

describe('a message that is still looked for', () => {
  /** The page while its first older page is on the way; `arrive` lets that page come, with the message on it. */
  async function looking() {
    const server = world({ main: rowsTo(90) });
    const { history } = server;
    const older = held();
    server.history = (body) => (body.before === undefined ? history(body) : older.reply);
    const page = await open(server, at(-20));
    return {
      page,
      arrive: async (): Promise<void> => {
        older.give(await history({ before: { id: -41 } }));
        await settle();
      },
    };
  }

  it('is gone to when its page comes and the reader did nothing', async () => {
    const { page, arrive } = await looking();
    await arrive();

    expect([shown(page).length, lit(page)]).toEqual([90, ['Message 20']]);
  });

  it.each<[string, (page: Page) => Promise<void> | void]>([
    ['scrolls', (page) => void fire(msgs(page), 'wheel')],
    ['writes', (page) => page.type(page.byId('text'), 'And')],
    ['goes to another chat and back', async (page) => {
      await chooseRow(page, 'Budget');
      await page.click(page.byId('menubtn'));
      await page.click(page.find('[data-nav="main"]', page.byId('drawer')));
    }],
    ['goes down to the latest', (page) => page.click(page.find('[data-action="latest"]'))],
    ['comes back to the page through the history of the browser', (page) => {
      for (const listener of windowListeners.get('pageshow') ?? []) listener({ persisted: true });
      return page.telegram('nothing');
    }],
  ])('is let go when the person %s', async (_name, act) => {
    const { page, arrive } = await looking();
    await act(page);
    await arrive();

    expect([shown(page).length, lit(page)]).toEqual([90, []]);
  });
});

it('goes on to the message when the page is drawn anew on the way', async () => {
  const server = world();
  const main = held();
  const { history } = server;
  server.history = (body) => (body.conversation === undefined ? main.reply : history(body));
  // A smooth scroll takes time, and setting the scroll place ends it.
  let aim: number | null = null;
  await open(server, at(-41, SEATS), {
    layout: (element) => {
      if (element.id !== 'msgs') return undefined;
      if (element.clientHeight === 0) {
        element.clientHeight = 500;
        let top = 0;
        Object.defineProperty(element, 'scrollTop', { get: () => top, set: (value: number) => {
          top = Math.max(0, Math.min(value, END));
          aim = null;
        } });
        element.scrollTo = (to) => (aim = (to as { top: number }).top);
      }
      return 2000;
    },
  });
  const before = aim;

  main.give(await history({}));
  await settle();

  expect(before).toBeLessThan(END);
  expect(aim).toBe(before);
});
