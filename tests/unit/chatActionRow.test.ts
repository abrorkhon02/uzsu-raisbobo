import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement, type FakeNode, type FakeText } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// The row of actions under every message: it is there without a tap and stays, and what comes moves nothing above it.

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
/** Each row, by the message it stands under and on its side or not, with the buttons it offers. */
const rows = (page: Page) =>
  list(page)
    .querySelectorAll('.acts')
    .map((node) => {
      const before = node.previousElementSibling!;
      const message = before.matches('[data-id]') ? before : before.querySelector('[data-id]')!;
      return [message.getAttribute('data-id'), node.classList.contains('mine') ? 'own' : 'answer', node.querySelectorAll('button').map((button) => `${button.getAttribute('data-action')}${button.hasAttribute('disabled') ? ' (held)' : ''}`).join(', ')];
    });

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

describe('action rows', () => {
  it('stand under every answer and every own message without a tap, and not under a closed summary', async () => {
    const server = chatServer();
    server.rows = [
      HISTORY[0]!,
      { ...HISTORY[1], thread: 'button' },
      { id: 3, role: 'user', at: at(3), markdown: '', files: [{ kind: 'document', name: 'plan.pdf' }] },
      { id: 4, role: 'rais', at: at(4), markdown: 'This summary isn’t available to you.', summary: true, closed: true },
    ];

    const page = await open(server);

    expect(rows(page)).toEqual([
      ['1', 'own', 'copy, save-skill, delete'],
      ['2', 'answer', 'thread-start, copy, react, reply, more'],
      ['3', 'own', 'delete'],
    ]);
  });

  it('show nothing under a message on its way, which holds the place of its whole row until it is stored', async () => {
    const page = await open(chatServer());

    await ask(page, 'And travel?');

    const sent = list(page).querySelectorAll('.me').at(-1)!.getAttribute('data-id')!;
    expect(rows(page)).toEqual([
      ['1', 'own', 'copy, save-skill, delete'],
      ['2', 'answer', 'copy, react, reply, more'],
      [sent, 'own', 'copy (held), save-skill (held), delete (held)'],
    ]);
  });

  it('change nothing above the new answer when it arrives', async () => {
    const server = chatServer();
    const page = await open(server);
    await ask(page, 'And travel?');
    const before = above(page, 'And travel?');

    await answer(server, ok(ANSWERED));
    // React waits until the words of the answer have come in.
    await pass(2000);

    expect(rows(page).slice(2)).toEqual([
      ['20', 'own', 'copy, save-skill, delete'],
      ['21', 'answer', 'copy, react, reply, more'],
    ]);
    expect(before.classes).toEqual(['ts', 'me', 'acts', 'ai', 'acts']);
    expect(above(page, 'And travel?').nodes).toEqual(before.nodes);
  });

  it('leave a message that was not sent to Try again and Remove', async () => {
    const server = chatServer();
    const page = await open(server);
    await ask(page, 'And travel?');

    await answer(server, { status: 0, body: null });

    expect(rows(page).map(([id]) => id)).toEqual(['1', '2']);
    expect(list(page).querySelectorAll('.again button').map((node) => node.getAttribute('data-action'))).toEqual(['retry', 'unsent-remove']);
  });

  it('are all a message has to press: a tap on one selects nothing and it is no control', async () => {
    const page = await open(chatServer());
    const bubbles = () => list(page).querySelectorAll('.me, .ai');
    const before = list(page).children.map(drawn);

    for (const bubble of bubbles()) {
      fire(bubble, 'pointerdown');
      await page.click(bubble);
    }

    expect(bubbles().map((bubble) => [bubble.getAttribute('data-press'), bubble.getAttribute('data-action')])).toEqual([[null, null], [null, null]]);
    expect(list(page).children.map(drawn)).toEqual(before);
  });
});
