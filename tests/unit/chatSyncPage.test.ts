import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChat, type ChatApi, type ChatReply } from '../../site/chat/assets/chat.js';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// An open chat page and a server whose chat changes under it: questions asked in Telegram or in another window,
// answers to them, forgotten messages. The clock is faked, so the page's checks run when a test lets time pass.

interface Row {
  id: number;
  role: 'user' | 'rais';
  at: string;
  markdown: string;
  clientId?: string;
  reaction?: string;
}

/** A time on the day of the tests, `second` seconds after 09:00. */
const at = (second: number): string => new Date(Date.UTC(2026, 2, 10, 9, 0, second)).toISOString();
const q = (id: number, markdown: string, more: Partial<Row> = {}): Row => ({ id, role: 'user', at: at(id), markdown, ...more });
const a = (id: number, markdown: string, more: Partial<Row> = {}): Row => ({ id, role: 'rais', at: at(id), markdown, ...more });
const ok = (body: unknown = {}): Reply => ({ status: 200, body });

/** The server's side of one private chat: its rows, whether Rais is answering, and what each call gets. */
function chatServer(rows: Row[]) {
  const server = {
    rows,
    answering: false,
    limited: false,
    /** Set to answer every check with this. */
    broken: null as Reply | null,
    /** The most rows one catch-up gives. */
    cap: 1000,
    send: (): Reply | Promise<Reply> => ({ status: 500, body: null }),
    remove: (id: number) => void (server.rows = server.rows.filter((row) => row.id !== id)),
  };
  const state = () => ({ mark: JSON.stringify(server.rows.map(({ id, markdown, reaction }) => [id, markdown, reaction])), ...(server.answering ? { answering: true } : {}) });
  const key = (row: { at: string; id: number }) => `${row.at}#${String(row.id).padStart(6, '0')}`;
  const serve = {
    '/api/chat/changes': (body: Record<string, unknown>) => server.broken ?? ok({ ...state(), ...(body.limited === true && server.limited ? { limit: true } : {}) }),
    '/api/chat/history': (body: Record<string, unknown>) => {
      const before = body.before as { at: string; id: number } | undefined;
      const from = body.from as { at: string; id: number } | undefined;
      if (before !== undefined) return ok({ rows: server.rows.filter((row) => key(row) < key(before)).slice(-50) });
      const all = from === undefined ? server.rows.slice(-50) : server.rows.filter((row) => key(row) >= key(from));
      return ok({ ...state(), ...(server.limited ? { limit: true } : {}), ...(all.length > server.cap ? { more: true } : {}), rows: all.slice(-server.cap) });
    },
    '/api/chat/send': () => server.send(),
    '/api/chat/unload': () => ok({ state: 'unloaded' }),
  };
  return Object.assign(server, { serve });
}

type Server = ReturnType<typeof chatServer>;

const open = (server: Server, options: OpenOptions = {}): Promise<Page> => openPage('index.html', { serve: server.serve, ...options });

const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

const messages = (page: Page): string[] => page.byId('msgs').querySelectorAll('.me[data-id], .ai[data-id]').map((node) => node.textContent);
const thinking = (page: Page): boolean => page.byId('msgs').querySelector('.think') !== null;
const count = (page: Page, path: string): number => page.requests.filter((request) => request.path === path).length;
const CHANGES = '/api/chat/changes';
const HISTORY = '/api/chat/history';

async function sendText(page: Page, value: string): Promise<void> {
  await page.type(page.byId('text'), value);
  await page.click(page.byId('go'));
}

/** The page's own events, such as the return from the back cache. */
function pageEvents(): (type: string, extra?: Record<string, unknown>) => Promise<void> {
  const target = new EventTarget();
  vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
  vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target));
  return async (type, extra = {}) => {
    target.dispatchEvent(Object.assign(new Event(type), extra));
    await flush();
  };
}

async function show(page: Page, visible: boolean): Promise<void> {
  Object.assign(page.doc, { visibilityState: visible ? 'visible' : 'hidden' });
  fire(page.doc.body, 'visibilitychange');
  await flush();
}

const START = (): Row[] => [q(1, 'Who approves leave?'), a(2, 'Your line manager.')];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('an open chat: when it checks', () => {
  it('shows a question and its answer from elsewhere within five seconds', async () => {
    const server = chatServer(START());
    const page = await open(server);

    server.rows.push(q(3, 'When is the hall free?'), a(4, 'On Friday.'));
    await pass(5000);

    expect(messages(page)).toEqual(['Who approves leave?', 'Your line manager.', 'When is the hall free?', 'On Friday.']);
  });

  it('reads the history once for a chat in which nothing changes', async () => {
    const page = await open(chatServer(START()));

    await pass(20_000);

    expect([count(page, HISTORY), count(page, CHANGES)]).toEqual([1, 5]);
  });

  it('sends nothing while the page is hidden', async () => {
    const page = await open(chatServer(START()));
    await show(page, false);
    const before = page.requests.length;

    await pass(10 * 60_000);

    expect(page.requests.length - before).toBe(0);
  });

  it.each([
    ['the page is shown again', (page: Page) => show(page, true)],
    ['the back cache returns it', (_page: Page, event: (type: string, extra?: Record<string, unknown>) => Promise<void>) => event('pageshow', { persisted: true })],
    ['the network is back', (_page: Page, event: (type: string) => Promise<void>) => event('online')],
    ['the window gets the focus', (_page: Page, event: (type: string) => Promise<void>) => event('focus')],
    ['Telegram brings the Mini App back', (page: Page) => page.telegram('activated')],
  ])('catches up at once when %s', async (_name, back) => {
    const event = pageEvents();
    const server = chatServer(START());
    const page = await open(server);
    await show(page, false);
    server.rows.push(q(3, 'Asked meanwhile'), a(4, 'Answered meanwhile'));
    Object.assign(page.doc, { visibilityState: 'visible' });

    await back(page, event);

    expect(messages(page).slice(2)).toEqual(['Asked meanwhile', 'Answered meanwhile']);
  });

  it('checks every 15 seconds after two minutes without a touch, and every 4 again after a key', async () => {
    const page = await open(chatServer(START()));
    await pass(120_000);
    const quiet = count(page, CHANGES);
    await pass(60_000);
    const slow = count(page, CHANGES) - quiet;
    fire(page.doc.body, 'keydown');
    await pass(12_000);

    expect([slow, count(page, CHANGES) - quiet - slow]).toEqual([4, 3]);
  });

  it('waits longer after each failed check, up to a minute, and shows nothing of it', async () => {
    const server = chatServer(START());
    const page = await open(server);
    server.broken = { status: 500, body: null };
    const shown = page.doc.body.textContent;
    const times: number[] = [];
    let seen = 0;
    for (let second = 1; second <= 240; second += 1) {
      await pass(1000);
      if (count(page, CHANGES) > seen) times.push(second);
      seen = count(page, CHANGES);
    }

    expect(times).toEqual([4, 12, 28, 60, 120, 180, 240]);
    expect(page.doc.body.textContent).toBe(shown);
  });

  it('locks a page whose reader lost access', async () => {
    const server = chatServer(START());
    const page = await open(server);
    server.broken = { status: 403, body: { state: 'not_available' } };

    await pass(4000);

    expect(page.byId('msgs').textContent).toBe('This chat isn’t available to you.');
  });
});

describe('an open chat: what stays', () => {
  const lateNews = async (server: Server) => {
    server.rows.push(q(3, 'Asked elsewhere'), a(4, 'Answered elsewhere'));
    await pass(4000);
  };

  it('keeps the open menu, the draft and the reply bar when news comes in', async () => {
    const server = chatServer(START());
    const page = await open(server);
    await page.click(page.find('[data-action="reply"]'));
    await page.type(page.byId('text'), 'half a thought');
    await page.click(page.find('[data-action="more"]'));
    const bar = page.find('.replybar').textContent;
    expect(bar).toContain('Your line manager.');

    server.rows[0]!.reaction = '👍';
    await pass(4000);

    expect(page.find('.rxs').textContent).toContain('👍');
    expect(page.byId('msgs').querySelectorAll('.moremenu')).toHaveLength(1);
    expect(page.find('.replybar').textContent).toBe(bar);
    expect(page.byId('text').value).toBe('half a thought');
  });

  it('keeps the place of a reader who scrolled up, and offers the way down', async () => {
    const server = chatServer(START());
    const page = await open(server);
    const msgs = page.byId('msgs');
    msgs.clientHeight = 100;
    msgs.measure = () => msgs.childNodes.length * 200;
    msgs.scrollTop = 40;
    fire(msgs, 'scroll');

    await lateNews(server);

    expect(messages(page)).toHaveLength(4);
    expect(msgs.scrollTop).toBe(40);
    expect(msgs.classList.contains('up')).toBe(true);
  });

  it('keeps the place of a reader who scrolled up when a question arrives alone', async () => {
    const server = chatServer(START());
    const page = await open(server);
    const msgs = page.byId('msgs');
    msgs.clientHeight = 100;
    msgs.measure = () => msgs.childNodes.length * 200;
    msgs.scrollTop = 40;
    fire(msgs, 'scroll');

    server.rows.push(q(3, 'Asked elsewhere'));
    server.answering = true;
    await pass(4000);

    expect(messages(page)).toEqual(['Who approves leave?', 'Your line manager.', 'Asked elsewhere']);
    expect(thinking(page)).toBe(true);
    expect(msgs.scrollTop).toBe(40);
    expect(msgs.classList.contains('up')).toBe(true);
  });

  it('follows a reader at the end to the new message', async () => {
    const server = chatServer(START());
    const page = await open(server);
    const msgs = page.byId('msgs');
    msgs.clientHeight = 100;
    msgs.measure = () => msgs.childNodes.length * 200;
    msgs.scrollTop = msgs.scrollHeight;
    fire(msgs, 'scroll');

    server.rows.push(q(3, 'Asked elsewhere'));
    await pass(4000);

    expect(msgs.scrollTop).toBe(msgs.scrollHeight - 100);
  });

  it('announces an answer from elsewhere once', async () => {
    const server = chatServer(START());
    const page = await open(server);
    let said = 0;
    const live = page.byId('announce');
    const replace = live.replaceChildren.bind(live);
    live.replaceChildren = (...nodes) => {
      if (nodes.length > 0) said += 1;
      replace(...nodes);
    };

    await lateNews(server);
    await pass(20_000);

    expect(said).toBe(1);
  });

  it('removes a forgotten message of an older page and keeps the rest in order, with one read', async () => {
    const rows = Array.from({ length: 80 }, (_, index) => (index % 2 === 0 ? q(index + 1, `Question ${index + 1}`) : a(index + 1, `Answer ${index + 1}`)));
    const server = chatServer(rows);
    const page = await open(server);
    const msgs = page.byId('msgs');
    msgs.scrollTop = 0;
    fire(msgs, 'scroll');
    await flush();
    expect(messages(page)).toHaveLength(80);
    const reads = count(page, HISTORY);

    server.remove(5);
    server.remove(6);
    await pass(20_000);

    expect(messages(page)).toEqual(rows.filter((row) => row.id !== 5 && row.id !== 6).map((row) => row.markdown));
    expect(count(page, HISTORY) - reads).toBe(1);
  });

  it('leaves the newest rows and the way to older ones when the catch-up cannot reach the oldest row', async () => {
    const server = chatServer(START());
    const page = await open(server);
    const msgs = page.byId('msgs');
    msgs.clientHeight = 100;
    msgs.scrollHeight = 5000;
    msgs.scrollTop = 4900;
    server.cap = 3;
    server.rows.push(q(3, 'three'), a(4, 'four'), q(5, 'five'));

    await pass(4000);
    expect(messages(page)).toEqual(['three', 'four', 'five']);

    msgs.scrollTop = 0;
    fire(msgs, 'scroll');
    await flush();
    expect(messages(page)).toEqual(['Who approves leave?', 'Your line manager.', 'three', 'four', 'five']);
  });
});

describe('an open chat: Rais answering elsewhere', () => {
  it('shows the thinking bubble under a question from elsewhere until its answer is there', async () => {
    const server = chatServer(START());
    const page = await open(server);
    server.rows.push(q(3, 'Asked elsewhere'));
    server.answering = true;
    await pass(4000);
    const during = [messages(page).at(-1), thinking(page)];

    server.rows.push(a(4, 'Answered elsewhere'));
    server.answering = false;
    await pass(4000);

    expect(during).toEqual(['Asked elsewhere', true]);
    expect([messages(page).at(-1), thinking(page)]).toEqual(['Answered elsewhere', false]);
  });

  it('takes the thinking bubble away when the turn ends without an answer', async () => {
    const server = chatServer([...START(), q(3, 'Asked elsewhere')]);
    server.answering = true;
    const page = await open(server);
    const during = thinking(page);

    server.answering = false;
    await pass(4000);

    expect([during, thinking(page)]).toEqual([true, false]);
  });
});

describe('an open chat: the reader’s own send', () => {
  /** A send whose reply a test lets through, or loses, when it wants. */
  function heldSend(server: Server) {
    let finish!: (reply: Reply) => void;
    server.send = () => new Promise<Reply>((resolve) => (finish = resolve));
    return { finish: async (reply: Reply) => (finish(reply), await flush()) };
  }
  const clientId = (page: Page): string => (page.requests.find((request) => request.path === '/api/chat/send')!.body as { clientId: string }).clientId;
  const LOST: Reply = { status: 504, body: null };

  it('shows a question from elsewhere while its own send runs, and its own question and answer once', async () => {
    const server = chatServer(START());
    const page = await open(server);
    const send = heldSend(server);
    await sendText(page, 'My own question');
    const mine = { clientId: clientId(page) };

    server.rows.push(q(3, 'My own question', mine), q(4, 'Asked elsewhere'));
    await pass(4000);
    expect(messages(page).slice(2)).toEqual(['My own question', 'Asked elsewhere']);
    expect(thinking(page)).toBe(true);

    server.rows.push(a(5, 'My own answer', mine));
    await pass(4000);
    await send.finish(ok({ question: { id: 3, at: at(3) }, answer: { id: 5, at: at(5), markdown: 'My own answer' } }));
    await pass(8000);

    expect(messages(page).slice(2)).toEqual(['My own question', 'Asked elsewhere', 'My own answer']);
  });

  it('puts a question from elsewhere above its own when its own is not stored yet', async () => {
    const server = chatServer(START());
    const page = await open(server);
    heldSend(server);
    await sendText(page, 'My own question');

    server.rows.push(q(3, 'Asked elsewhere'));
    await pass(4000);

    expect(messages(page).slice(2)).toEqual(['Asked elsewhere', 'My own question']);
  });

  it('replaces a failed question by the stored one once its answer is found, with no duplicate', async () => {
    const server = chatServer(START());
    const page = await open(server);
    const send = heldSend(server);
    await sendText(page, 'My own question');
    const mine = { clientId: clientId(page) };
    server.rows.push(q(3, 'My own question', mine));
    await pass(4000);
    server.rows.push(a(4, 'My own answer', mine));
    await pass(4000);
    await send.finish(LOST);
    const failed = page.byId('msgs').querySelectorAll('[data-action="retry"]').length;

    await pass(4000);

    expect(failed).toBe(1);
    expect(messages(page).slice(2)).toEqual(['My own question', 'My own answer']);
    expect(page.byId('msgs').querySelectorAll('[data-action="retry"]')).toHaveLength(0);
  });

  it('keeps a failed question with its retry when the same words were asked and answered elsewhere', async () => {
    const server = chatServer(START());
    const page = await open(server);
    const send = heldSend(server);
    await sendText(page, 'Same words');
    await send.finish(LOST);

    server.rows.push(q(3, 'Same words', { clientId: 'another-window' }), a(4, 'Answered elsewhere', { clientId: 'another-window' }));
    await pass(4000);

    expect(page.byId('msgs').textContent.split('Same words')).toHaveLength(3);
    expect(page.byId('msgs').querySelectorAll('[data-action="retry"]')).toHaveLength(1);
  });

  it('keeps an answer the server gave but did not store', async () => {
    const server = chatServer(START());
    const page = await open(server);
    const send = heldSend(server);
    await sendText(page, 'Summarise the group');
    server.rows.push(q(3, 'Summarise the group', { clientId: clientId(page) }));
    await send.finish(ok({ question: { id: 3, at: at(3) }, answer: { id: 4, at: at(4), markdown: 'The summary.' } }));
    server.rows.push(q(5, 'Asked elsewhere'));

    await pass(4000);

    expect(messages(page).slice(2)).toEqual(['Summarise the group', 'The summary.', 'Asked elsewhere']);
  });

  it('keeps the recording of a voice message whose lost reply is found', async () => {
    const reply = (status: number, body: unknown): ChatReply => ({ status, body });
    const stored = [
      { id: 3, role: 'user', at: at(3), markdown: '[voice message] When is it?', clientId: 'voice-send-01' },
      { id: 4, role: 'rais', at: at(4), markdown: 'On Friday.', clientId: 'voice-send-01' },
    ];
    const api = {
      history: () => Promise.resolve(reply(200, { mark: 'one', rows: START() })),
      changes: () => Promise.resolve(reply(200, { mark: 'two' })),
      news: () => Promise.resolve(reply(200, { mark: 'two', rows: [...START(), ...stored] })),
      voice: () => Promise.resolve(reply(200, { transcript: 'When is it?' })),
      sendVoice: () => Promise.resolve(reply(0, null)),
    } as unknown as ChatApi;
    const urls = { createObjectURL: () => 'blob:recording', revokeObjectURL: () => undefined };
    const chat = createChat({ api, newId: () => 'voice-send-01', now: () => new Date(), urls });
    await chat.load();
    await chat.sendVoice({ blob: new Blob(['spoken']), type: 'audio/webm', seconds: 2, bars: [1, 2] });
    expect(chat.state.failed?.clientId).toBe('voice-send-01');

    await chat.sync();

    expect(chat.state.failed).toBeNull();
    expect(chat.state.rows.slice(2).map((row) => [row.id, row.markdown, row.voice?.url])).toEqual([
      [3, 'When is it?', 'blob:recording'],
      [4, 'On Friday.', undefined],
    ]);
  });
});

describe('an open chat: the daily limit', () => {
  it('unlocks a chat locked at the limit once the day has requests again', async () => {
    const server = chatServer(START());
    server.limited = true;
    const page = await open(server);
    const field: FakeElement = page.byId('text');
    await pass(8000);
    const locked = field.disabled;

    server.limited = false;
    await pass(4000);

    expect([locked, field.disabled]).toEqual([true, false]);
  });
});
