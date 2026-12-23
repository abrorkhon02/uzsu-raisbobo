import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChat, view, type ChatApi, type ViewNode } from '../../site/chat/assets/chat.js';
import { type FakeElement, type FakeNode, type FakeText } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// The action row under the last answer: it goes as a question is sent, so that the answer to come moves nothing above it.

const at = (second: number): string => new Date(Date.UTC(2026, 2, 10, 9, 0, second)).toISOString();
const HISTORY = [
  { id: 1, role: 'user', at: at(1), markdown: 'Who approves leave?' },
  { id: 2, role: 'rais', at: at(2), markdown: 'Your line manager.' },
];
const ANSWERED = { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Noted.' } };

const ok = (body: unknown): Reply => ({ status: 200, body });

/** The server's side of the chat; `send` is answered when the test says so. */
function chatServer() {
  const server = {
    rows: [...HISTORY] as Array<Record<string, unknown>>,
    answering: false,
    answer: (_reply: Reply): void => undefined,
  };
  const state = () => ({ mark: `${server.rows.length}:${server.answering}`, ...(server.answering ? { answering: true } : {}) });
  const serve = {
    '/api/chat/changes': () => ok(state()),
    '/api/chat/history': () => ok({ ...state(), rows: server.rows }),
    '/api/chat/send': () => new Promise<Reply>((done) => (server.answer = done)),
    '/api/chat/react': () => ok({}),
  };
  return Object.assign(server, { serve });
}

type Server = ReturnType<typeof chatServer>;

const open = (server: Server): Promise<Page> => openPage('index.html', { serve: server.serve });

const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

const list = (page: Page): FakeElement => page.byId('msgs');
/** The ids of the answers that have the action row under them. */
const rowUnder = (page: Page) => list(page).querySelectorAll('.acts').map((node) => node.previousElementSibling?.getAttribute('data-id'));

/** A node as it is drawn: its tag, every attribute and what it holds. */
const drawn = (node: FakeNode): string => {
  if (node.nodeType === 3) return (node as FakeText).data;
  const element = node as FakeElement;
  const attrs = [...element.attrs].map(([name, value]) => `${name}="${value}"`).join(' ');
  return `<${element.tagName} ${attrs}>${element.childNodes.map(drawn).join('')}</${element.tagName}>`;
};

/** Everything the list holds above the question that reads `words`. */
function above(page: Page, words: string): { nodes: string[]; classes: string[] } {
  const all = list(page).children;
  const to = all.findIndex((node) => node.textContent.includes(words));
  return { nodes: all.slice(0, to).map(drawn), classes: all.slice(0, to).map((node) => node.className.split(' ')[0]!) };
}

async function ask(page: Page, value: string): Promise<void> {
  await page.type(page.byId('text'), value);
  await page.click(page.byId('go'));
}

const answer = async (server: Server, reply: Reply): Promise<void> => {
  server.answer(reply);
  await flush();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('action row: a question sent from the chat', () => {
  it('takes the actions off the last answer as the question is sent, and leaves its thread button where it was', async () => {
    const server = chatServer();
    server.rows = [HISTORY[0]!, { ...HISTORY[1], thread: 'button' }];
    const page = await open(server);
    const under = () => page.find('.ai[data-id="2"]', list(page)).nextElementSibling!;
    const buttons = () => under().querySelectorAll('button').map((node) => node.getAttribute('data-action'));
    const way = page.find('[data-action="thread-start"]', list(page));
    expect(rowUnder(page)).toEqual(['2']);
    expect(buttons()).toEqual(['thread-start', 'copy', 'react', 'reply', 'more']);

    await ask(page, 'And travel?');

    expect(rowUnder(page)).toEqual([]);
    expect(buttons()).toEqual(['thread-start']);
    expect(under().querySelector('button')).toBe(way);
  });

  it('changes nothing above the new answer when it arrives', async () => {
    const server = chatServer();
    const page = await open(server);
    await ask(page, 'And travel?');
    const before = above(page, 'And travel?');

    await answer(server, ok(ANSWERED));

    expect(rowUnder(page)).toEqual(['21']);
    expect(before.classes).toEqual(['ts', 'me', 'ai']);
    expect(above(page, 'And travel?').nodes).toEqual(before.nodes);
  });

  it('offers the actions of the answer that lost its row on a tap', async () => {
    const page = await open(chatServer());
    await ask(page, 'And travel?');

    await page.click(page.find('.ai[data-id="2"]', list(page)));

    expect(page.find('.pick', page.find('.ai[data-id="2"]', list(page))).className).toBe('pick on');
  });

  it('puts the row back under the last answer when the send fails', async () => {
    const server = chatServer();
    const page = await open(server);
    await ask(page, 'And travel?');

    await answer(server, { status: 500, body: null });

    expect(list(page).querySelector('[data-action="retry"]')).not.toBeNull();
    expect(rowUnder(page)).toEqual(['2']);
  });

  it('puts the row back when a refused question leaves the chat', async () => {
    const server = chatServer();
    const page = await open(server);
    await ask(page, 'And travel?');

    await answer(server, ok({ notice: 'limit' }));

    expect(rowUnder(page)).toEqual(['2']);
    expect(list(page).querySelectorAll('.me[data-id]').map((node) => node.textContent)).toEqual(['Who approves leave?']);
  });

  it('keeps the row off when the question gets a reaction and no answer', async () => {
    const server = chatServer();
    const page = await open(server);
    await ask(page, 'Thanks');

    await answer(server, ok({ question: { id: 20, at: '2026-03-10T10:00:01.000Z', reaction: '👍' } }));

    expect(list(page).querySelectorAll('.rx').map((node) => node.getAttribute('aria-label'))).toEqual(['Rais reacted with thumbs up']);
    expect(rowUnder(page)).toEqual([]);
  });

  it('takes the row off while the files of the question still go up', async () => {
    const never = () => new Promise<never>(() => undefined);
    const api: ChatApi = {
      history: () => Promise.resolve(ok({ rows: HISTORY })),
      changes: never,
      news: never,
      send: never,
      targets: never,
      post: never,
      react: never,
      unload: never,
      upload: () => ({ done: never(), abort: () => undefined }),
      voice: never,
      sendVoice: never,
    };
    const chat = createChat({ api, newId: () => 'client-id-0001', now: () => new Date('2026-03-10T10:00:00.000Z') });
    await chat.load();
    chat.addFiles([{ name: 'budget.pdf', type: 'application/pdf', size: 1000 } as unknown as Blob]);

    void chat.send('Here it is');
    await flush();

    const nodes: ViewNode[] = view(chat.state, { now: '2026-03-10T10:00:00.000Z', locale: 'en-US', timeZone: 'UTC' }).msgs.nodes;
    const classes = nodes.map((node) => (typeof node === 'string' ? '' : node.attrs?.class));
    expect(chat.state.pending?.uploading).toBe(true);
    expect(classes).not.toContain('acts');
  });
});

describe('action row: a question asked elsewhere', () => {
  it('goes while the question waits for its answer, which then changes nothing above itself', async () => {
    const server = chatServer();
    const page = await open(server);

    server.rows.push({ id: 20, role: 'user', at: at(20), markdown: 'And travel?' });
    server.answering = true;
    await pass(5000);
    expect(rowUnder(page)).toEqual([]);
    const before = above(page, 'And travel?');

    server.rows.push({ id: 21, role: 'rais', at: at(21), markdown: 'Noted.' });
    server.answering = false;
    await pass(5000);

    expect(rowUnder(page)).toEqual(['21']);
    expect(before.classes).toEqual(['ts', 'me', 'ai']);
    expect(above(page, 'And travel?').nodes).toEqual(before.nodes);
  });

  it('stays when the stored chat ends in a question nobody waits for', async () => {
    const server = chatServer();
    server.rows.push({ id: 3, role: 'user', at: at(3), markdown: 'Thanks' });

    const page = await open(server);

    expect(rowUnder(page)).toEqual(['2']);
  });
});
