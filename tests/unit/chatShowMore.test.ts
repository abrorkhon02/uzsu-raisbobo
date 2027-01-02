import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// Show more on a person's own long messages: the real shell and module, on a page whose texts have a height.

interface Row {
  id: number;
  role: 'user' | 'rais';
  at: string;
  markdown: string;
  reply?: { messageId: number; quote: string };
}

/** A time on the day of the tests, `second` seconds after 09:00. */
const at = (second: number): string => new Date(Date.UTC(2026, 2, 10, 9, 0, second)).toISOString();
const q = (id: number, markdown: string, more: Partial<Row> = {}): Row => ({ id, role: 'user', at: at(id), markdown, ...more });
const a = (id: number, markdown: string): Row => ({ id, role: 'rais', at: at(id), markdown });
const lines = (count: number): string => Array.from({ length: count }, (_, at) => `Point ${at + 1}`).join('\n');

/** A paragraph or transcript is as high as the lines it holds, 20 px each, as the page's line height. */
const layout = (element: FakeElement): number | undefined => {
  if (element.tagName !== 'P') return undefined;
  const breaks = element.querySelectorAll('br').length + element.textContent.split('\n').length - 1;
  return (breaks + 1) * 20;
};

const ok = (body: unknown): Reply => ({ status: 200, body });

/** The server's side of the chat: the history of `rows`, older ones before them, and a mark that changes with them. */
function chatServer(rows: Row[], older: Row[] = []) {
  const server = {
    rows,
    send: (): Reply | Promise<Reply> => ({ status: 500, body: null }),
  };
  const mark = () => String(server.rows.length);
  const serve = {
    '/api/chat/changes': () => ok({ mark: mark() }),
    '/api/chat/history': (body: Record<string, unknown>) => ok({ rows: body.before === undefined ? server.rows : older, mark: mark() }),
    '/api/chat/send': () => server.send(),
  };
  return Object.assign(server, { serve });
}

const open = (server: ReturnType<typeof chatServer>): Promise<Page> => openPage('index.html', { serve: server.serve, layout });

const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

const list = (page: Page): FakeElement => page.byId('msgs');
const bubble = (page: Page, id: number): FakeElement => page.find(`.me[data-id="${id}"]`, list(page));
const textOfMessage = (page: Page, id: number): FakeElement => bubble(page, id).children.find((node) => node.tagName === 'P')!;
const buttonUnder = (page: Page, id: number): FakeElement => page.find('.fold', bubble(page, id));
/** What a reader meets on a message: whether its text is shortened, and what its button says. */
const shown = (page: Page, id: number) => {
  const button = bubble(page, id).querySelector('.fold');
  return { shortened: textOfMessage(page, id).classList.contains('cut'), button: button?.textContent ?? null, expanded: button?.getAttribute('aria-expanded') ?? null };
};
const WHOLE = { shortened: false, button: null, expanded: null };
const SHORTENED = { shortened: true, button: 'Show more', expanded: 'false' };
const OPENED = { shortened: false, button: 'Show less', expanded: 'true' };

async function sendText(page: Page, value: string): Promise<void> {
  await page.type(page.byId('text'), value);
  await page.click(page.byId('go'));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('show more: which messages are shortened', () => {
  it('shows a message of 12 lines whole', async () => {
    const page = await open(chatServer([q(1, lines(12)), a(2, 'Noted.')]));

    expect(shown(page, 1)).toEqual(WHOLE);
  });

  it('shortens a message of 13 lines and puts Show more under its text', async () => {
    const page = await open(chatServer([q(1, lines(13)), a(2, 'Noted.')]));

    expect(shown(page, 1)).toEqual(SHORTENED);
    expect(bubble(page, 1).children.map((node) => node.tagName)).toEqual(['P', 'BUTTON', 'SPAN']);
  });

  it('leaves an answer of Rais whole however long it is', async () => {
    const page = await open(chatServer([q(1, 'Everything, please.'), a(2, lines(40))]));

    expect([list(page).querySelectorAll('.cut').length, list(page).querySelectorAll('.fold').length]).toEqual([0, 0]);
  });

  it('shortens the text alone: the files and the quoted words stay outside it', async () => {
    const page = await open(chatServer([a(1, 'The line manager approves leave.'), q(2, `[PDF: budget.pdf]\n${lines(13)}`, { reply: { messageId: 1, quote: 'approves leave' } }), a(3, 'Noted.')]));

    expect(list(page).querySelectorAll('.cut').map((node) => node.tagName)).toEqual(['P']);
    expect(shown(page, 2)).toEqual(SHORTENED);
    const cut = list(page).querySelector('.cut')!;
    expect([cut.textContent.includes('budget.pdf'), cut.textContent.includes('approves leave')]).toEqual([false, false]);
    expect([bubble(page, 2).textContent.includes('budget.pdf'), page.find('.q-t', bubble(page, 2)).textContent]).toEqual([true, 'approves leave']);
  });

  it('shortens the transcript of a long voice message', async () => {
    const page = await open(chatServer([q(1, `[voice message] ${lines(13)}`), a(2, 'Noted.')]));

    const words = page.find('.tr', list(page));
    const under = list(page).children[list(page).children.indexOf(words) + 1]!;
    expect([words.classList.contains('cut'), under.textContent, under.getAttribute('aria-expanded')]).toEqual([true, 'Show more', 'false']);
  });

  it('keeps the whole text in the page while it is shortened', async () => {
    const page = await open(chatServer([q(1, lines(30)), a(2, 'Noted.')]));

    expect(shown(page, 1)).toEqual(SHORTENED);
    expect(textOfMessage(page, 1).textContent).toBe(Array.from({ length: 30 }, (_, at) => `Point ${at + 1}`).join(''));
  });
});

describe('show more: opening and closing', () => {
  it('opens the text in place with Show more and shortens it again with Show less', async () => {
    const page = await open(chatServer([q(1, lines(13)), a(2, 'Noted.')]));
    const text = textOfMessage(page, 1);

    await page.click(buttonUnder(page, 1));
    expect(shown(page, 1)).toEqual(OPENED);

    await page.click(buttonUnder(page, 1));
    expect(shown(page, 1)).toEqual(SHORTENED);
    expect(textOfMessage(page, 1)).toBe(text);
  });

  it('takes a list left a few pixels short of its end the rest of the way after Show less, and only such a one', async () => {
    const page = await open(chatServer([q(1, lines(30)), a(2, 'Noted.')]));
    const msgs = Object.assign(list(page), { scrollHeight: 1000, clientHeight: 600 });
    // The reader stands at the end, and the message starts above the line below the header: closing it brings its top there.
    const closedAt = async (top: number): Promise<number> => {
      await page.click(buttonUnder(page, 1));
      msgs.scrollTop = 400;
      Object.assign(bubble(page, 1), { getBoundingClientRect: () => ({ top }) });
      await page.click(buttonUnder(page, 1));
      return msgs.scrollTop;
    };

    expect([await closedAt(54), await closedAt(-116)]).toEqual([400, 200]);
  });

  it('keeps an opened message open when news draws the list again', async () => {
    const server = chatServer([q(1, lines(13)), a(2, 'Noted.')]);
    const page = await open(server);
    await page.click(buttonUnder(page, 1));
    const before = bubble(page, 1);

    server.rows.push(a(3, 'One more thing.'));
    await pass(5000);

    expect(list(page).querySelectorAll('.ai[data-id]')).toHaveLength(2);
    expect(bubble(page, 1) === before).toBe(true);
    expect(shown(page, 1)).toEqual(OPENED);
  });

  it('keeps a message opened while it was being sent open under the server’s id', async () => {
    let answer: (reply: Reply) => void = () => undefined;
    const server = chatServer([q(1, 'Hello'), a(2, 'Hi.')]);
    server.send = () => new Promise<Reply>((done) => (answer = done));
    const page = await open(server);
    await sendText(page, lines(13));
    const sending = list(page).querySelectorAll('.me[data-id]').at(-1)!;
    await page.click(page.find('.fold', sending));

    answer(ok({ question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Noted.' } }));
    await flush();

    expect(shown(page, 20)).toEqual(OPENED);

    await page.click(buttonUnder(page, 20));
    server.rows.push(q(20, lines(13)), a(21, 'Noted.'), a(22, 'One more thing.'));
    await pass(5000);
    expect(page.find('.ai[data-id="22"]', list(page)).textContent).toContain('One more thing.');
    expect(shown(page, 20)).toEqual(SHORTENED);
  });

  it('keeps an opened message open when older messages load above it', async () => {
    const recent = [q(101, lines(13)), ...Array.from({ length: 49 }, (_, n) => a(102 + n, 'Short.'))];
    const server = chatServer(recent, [a(52, 'From before.')]);
    // A list taller than its screen reads older messages on a scroll to the top only, not by itself to fill the screen.
    const page = await openPage('index.html', { serve: server.serve, layout: (element) => (element.id === 'msgs' ? 2000 : layout(element)) });
    await page.click(buttonUnder(page, 101));
    expect(list(page).querySelector('.ai[data-id="52"]')).toBeNull();

    list(page).scrollTop = 0;
    fire(list(page), 'scroll');
    await flush();

    expect(list(page).querySelector('.ai[data-id="52"]')).not.toBeNull();
    expect(shown(page, 101)).toEqual(OPENED);
  });

  it('shortens an opened message again after a reload', async () => {
    const server = chatServer([q(1, lines(13)), a(2, 'Noted.')]);
    const storage = new Map<string, string>();
    const first = await openPage('index.html', { serve: server.serve, layout, storage });
    await first.click(buttonUnder(first, 1));

    const again = await openPage('index.html', { serve: server.serve, layout, storage });

    expect(shown(again, 1)).toEqual(SHORTENED);
  });
});
