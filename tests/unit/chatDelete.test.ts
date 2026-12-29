import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, pressDown, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// Deleting a message: the real page takes it off at once, offers Undo, and asks the server only once that offer ends.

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
  parent?: string;
  messageId?: number;
  messages?: number;
}

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const REMOVE = '/api/chat/remove';
const SEND = '/api/chat/send';
const HISTORY = '/api/chat/history';

const row = (id: number, role: 'user' | 'rais', markdown: string): Row => ({ id, role, at: new Date(Date.UTC(2026, 2, 10, 9, 0, id)).toISOString(), markdown });

const Q1 = 'Who approves leave?';
const A1 = 'Your line manager approves it.';
const Q2 = 'And sick days?';
const A2 = 'Tell HR the same day.';

/** A reply a test gives when it wants to. */
function held() {
  let finish!: (reply: Reply) => void;
  const reply = new Promise<Reply>((resolve) => {
    finish = resolve;
  });
  return {
    reply,
    async finish(value: Reply): Promise<void> {
      finish(value);
      await flush();
    },
  };
}

/** The server: the listed conversations, the rows of each, and what a delete and a send answer. */
function world(conversations: Told[] = [], rows: Record<string, Row[]> = {}) {
  const server = {
    conversations,
    rows: { main: [row(1, 'user', Q1), row(2, 'rais', A1), row(3, 'user', Q2), row(4, 'rais', A2)], ...rows } as Record<string, Row[]>,
    mark: 'm',
    removed: (_message: number): Reply | Promise<Reply> => ok({ removed: [] }),
    history: (body: Record<string, unknown>): Reply => {
      const id = (body.conversation as string | undefined) ?? 'main';
      const conversation = server.conversations.find((item) => item.id === id);
      return ok({ rows: server.rows[id] ?? [], mark: server.mark, answering: false, ...(conversation === undefined ? {} : { conversation }) });
    },
  };
  const serve: Record<string, (body: Record<string, unknown>) => Reply | Promise<Reply>> = {
    [HISTORY]: (body) => server.history(body),
    '/api/chat/changes': () => ok({ mark: server.mark }),
    '/api/chat/conversations': () => ok({ conversations: server.conversations }),
    [SEND]: () => ({ status: 500, body: null }),
    [REMOVE]: (body) => server.removed(body.message as number),
  };
  return Object.assign(server, { serve });
}

/** localStorage, which outlasts the page. */
const lasting = new Map<string, string>();
/** What the page listens to on its window, such as `pagehide`. */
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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const open = (server: ReturnType<typeof world>, finePointer = false): Promise<Page> => openPage('index.html', { serve: server.serve, finePointer });

const msgs = (page: Page): FakeElement => page.byId('msgs');
/** The text of each message on screen, in order. */
const shown = (page: Page): string[] =>
  msgs(page)
    .querySelectorAll('.me[data-id], .ai[data-id]')
    .map((node) => node.querySelector('p')?.textContent ?? '');
const toastBox = (page: Page): FakeElement | null => page.byId('toastw').querySelector('.toast');
const toast = (page: Page): string | null => toastBox(page)?.querySelector('span')?.textContent ?? null;
const note = (page: Page): string | null => (page.byId('note').hidden ? null : page.byId('note').textContent);
const bodies = (page: Page, path: string) => page.requests.filter((request) => request.path === path).map((request) => request.body as Record<string, unknown>);
/** The messages the page asked the server to delete. */
const asked = (page: Page): unknown[] => bodies(page, REMOVE).map((body) => body.message);
const paths = (page: Page): string[] => page.requests.map((request) => request.path).filter((path) => path === REMOVE || path === SEND);
const undo = (page: Page) => page.click(page.find('[data-nav="undo"]', toastBox(page)!));
const wait = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

/** Presses Delete on a message: in its action row or under More. */
async function remove(page: Page, id: number | string, detail = 1): Promise<void> {
  const control = () => msgs(page).querySelector(`[data-action="delete"][data-id="${id}"]`);
  if (control() === null) await page.click(page.find(`[data-action="more"][data-id="${id}"]`, msgs(page)));
  fire(control()!, 'click', { detail });
  await flush();
}

describe('deleting a message', () => {
  it('takes a question and its answer off at once, and Undo restores all of it and asks the server nothing', async () => {
    const page = await open(world());
    await page.click(page.find('[data-action="reply"][data-id="2"]', msgs(page)));
    expect(page.byId('reply').querySelector('.rb-t')?.textContent).toBe(A1);

    await remove(page, 1);

    expect(shown(page)).toEqual([Q2, A2]);
    expect(toast(page)).toBe('Message deleted');
    expect(page.byId('reply').querySelector('.rb-t')).toBeNull();

    await undo(page);
    await wait(10_000);

    expect(shown(page)).toEqual([Q1, A1, Q2, A2]);
    expect(page.byId('reply').querySelector('.rb-t')?.textContent).toBe(A1);
    expect(toast(page)).toBeNull();
    expect(asked(page)).toEqual([]);
    expect([...lasting]).toEqual([]);
  });

  it('asks the server after six seconds, and the messages stay gone', async () => {
    const server = world();
    server.removed = () => ok({ removed: [1, 2] });
    const page = await open(server);
    await remove(page, 1);

    await wait(5999);
    expect(asked(page)).toEqual([]);
    expect(toast(page)).toBe('Message deleted');

    await wait(1);
    expect(asked(page)).toEqual([1]);
    expect(toast(page)).toBeNull();
    expect(shown(page)).toEqual([Q2, A2]);
    expect([...lasting]).toEqual([]);
  });

  it('brings nothing back with a read of the history while Undo is offered', async () => {
    const server = world();
    const page = await open(server);
    await remove(page, 1);

    server.rows.main = [...server.rows.main!, row(5, 'user', 'Asked on another phone')];
    server.mark = 'n';
    await wait(3000);
    await page.telegram('activated');

    expect(shown(page)).toEqual([Q2, A2, 'Asked on another phone']);
    expect(toast(page)).toBe('Message deleted');
  });

  it('asks the server to delete before a question goes out, and sends it only after the answer', async () => {
    const server = world();
    const answer = held();
    server.removed = () => answer.reply;
    const page = await open(server);
    await remove(page, 1);

    await page.type(page.byId('text'), 'Next one');
    await page.click(page.byId('go'));

    expect(paths(page)).toEqual([REMOVE]);
    expect(toast(page)).toBeNull();
    await answer.finish(ok({ removed: [1, 2] }));
    expect(paths(page)).toEqual([REMOVE, SEND]);
  });

  it('asks the server as soon as the reader leaves the conversation', async () => {
    const page = await open(world());
    await remove(page, 1);

    await page.click(page.byId('newchat'));

    expect(asked(page)).toEqual([1]);
    expect(toast(page)).toBeNull();
  });

  it.each(['pagehide', 'visibilitychange'])('asks the server at %s with a call that outlives the page', async (event) => {
    const page = await open(world());
    const inner = globalThis.fetch;
    const kept: Array<boolean | undefined> = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (url === REMOVE) kept.push(init.keepalive);
      return inner(url, init);
    });
    await remove(page, 1);

    if (event === 'pagehide') for (const listener of windowListeners.get('pagehide') ?? []) listener();
    else {
      Object.assign(page.doc, { visibilityState: 'hidden' });
      fire(page.doc.body, 'visibilitychange');
    }
    await flush();

    expect(asked(page)).toEqual([1]);
    expect(kept).toEqual([true]);
  });

  it('brings the messages back with a line when the server refuses', async () => {
    const server = world();
    server.removed = () => ({ status: 403, body: null });
    const page = await open(server);
    await remove(page, 1);

    await wait(6000);

    expect(shown(page)).toEqual([Q1, A1, Q2, A2]);
    expect(note(page)).toBe('Couldn’t delete. Try again.');
    expect(page.byId('announce').textContent).toBe('Couldn’t delete. Try again.');
  });

  it('asks for the first delete when a second one is made, which Undo still takes back', async () => {
    const server = world();
    server.removed = () => ok({ removed: [1, 2] });
    const page = await open(server);
    await remove(page, 1);

    await remove(page, 3);

    expect(asked(page)).toEqual([1]);
    expect(shown(page)).toEqual([]);
    await undo(page);
    await wait(10_000);
    expect(shown(page)).toEqual([Q2, A2]);
    expect(asked(page)).toEqual([1]);
  });

  it.each([
    [1, 'Message and thread deleted'],
    [2, 'Answer and thread deleted'],
  ])('takes the thread under message %i out of the menu, and Undo returns it', async (id, words) => {
    const thread: Told = { id: 't1', kind: 'thread', title: 'Leave thread', at: '2026-03-10T11:00:00.000Z', parent: 'main', messageId: 2, messages: 2 };
    const page = await open(world([thread]));
    const titles = () => page.byId('drawer').querySelectorAll('.rt').map((node) => node.textContent);
    await page.click(page.byId('menubtn'));
    expect(titles()).toContain('Leave thread');
    await page.click(page.byId('navscrim'));
    expect(msgs(page).querySelectorAll('.tline')).toHaveLength(1);

    await remove(page, id);

    expect(toast(page)).toBe(words);
    expect(msgs(page).querySelectorAll('.tline')).toHaveLength(0);
    await page.click(page.byId('menubtn'));
    expect(titles()).not.toContain('Leave thread');

    await undo(page);
    expect(titles()).toContain('Leave thread');
    await page.click(page.byId('navscrim'));
    expect(msgs(page).querySelectorAll('.tline')).toHaveLength(1);
  });

  it.each([
    ['the main chat', 'main', '{"message":1}', { message: 1 }],
    ['a chat of its own', 'c1', '{"message":1,"conversation":"c1"}', { message: 1, conversation: 'c1' }],
  ])('keeps only the ids of a delete in %s, and asks for it at the next opening before reading the chat', async (_where, id, record, call) => {
    const chats: Told[] = id === 'main' ? [] : [{ id, kind: 'chat', title: 'Budget', at: '2026-03-10T11:00:00.000Z' }];
    const server = world(chats, id === 'main' ? {} : { [id]: [row(1, 'user', Q1), row(2, 'rais', A1)] });
    const first = await open(server);
    if (id !== 'main') {
      await first.click(first.byId('menubtn'));
      await first.click(first.find('[data-nav="open"]', first.find('.trow', first.byId('drawer'))));
    }
    await remove(first, 1);
    expect([...lasting.values()]).toEqual([record]);

    const answer = held();
    server.removed = () => answer.reply;
    const next = await open(server);

    expect(next.requests[0]).toEqual({ path: REMOVE, body: { initData: 'query_id=TEST', ...call } });
    expect(bodies(next, HISTORY)).toEqual([]);
    await answer.finish(ok({ removed: [1, 2] }));
    expect(bodies(next, HISTORY)).toHaveLength(1);
    expect([...lasting]).toEqual([]);
  });

  it.each<[string, Reply]>([
    ['its answer', ok({ question: { id: 5, at: '2026-03-10T12:00:00.000Z' }, answer: { id: 6, at: '2026-03-10T12:00:00.000Z', markdown: 'The late answer.' } })],
    ['a refusal', { status: 500, body: null }],
    ['the line about the limit', ok({ notice: 'limit' })],
  ])('keeps a question deleted while it was answered gone when %s arrives, and leaves the next one running', async (_what, late) => {
    const server = world();
    const turns = [held(), held()];
    let sends = 0;
    server.serve[SEND] = () => turns[sends++]!.reply;
    server.removed = () => {
      server.rows.main = server.rows.main!.filter((item) => item.id !== 5);
      return ok({ removed: [5] });
    };
    const page = await open(server);
    const send = async (words: string) => {
      await page.type(page.byId('text'), words);
      await page.click(page.byId('go'));
    };
    await send('First one');
    // A check reads the question as stored, so it can be deleted while its answer is on the way.
    server.rows.main = [...server.rows.main!, { ...row(5, 'user', 'First one'), clientId: bodies(page, SEND)[0]!.clientId } as Row];
    server.mark = 'n';
    await page.telegram('activated');
    await send('Second one');

    const bubble = msgs(page)
      .querySelectorAll('.me[data-id]')
      .find((node) => node.querySelector('p')?.textContent === 'First one')!;
    await remove(page, bubble.getAttribute('data-id')!);
    await wait(6000);
    await turns[0]!.finish(late);

    expect(shown(page)).toEqual([Q1, A1, Q2, A2, 'Second one']);
    // The next question is still being answered, and nothing is said to have failed.
    expect(msgs(page).querySelectorAll('.think')).toHaveLength(1);
    expect(msgs(page).textContent).not.toContain('Try again');
    expect(page.byId('text').value).toBe('');

    await turns[1]!.finish(ok({ question: { id: 7, at: '2026-03-10T12:00:10.000Z' }, answer: { id: 8, at: '2026-03-10T12:00:10.000Z', markdown: 'The second answer.' } }));
    expect(shown(page)).toEqual([Q1, A1, Q2, A2, 'Second one', 'The second answer.']);
  });

  it('deletes an answer alone and leaves its question', async () => {
    const server = world();
    server.removed = () => ok({ removed: [4] });
    const page = await open(server);

    await remove(page, 4);

    expect(toast(page)).toBe('Answer deleted');
    expect(shown(page)).toEqual([Q1, A1, Q2]);
    await wait(6000);
    expect(asked(page)).toEqual([4]);
    expect(shown(page)).toEqual([Q1, A1, Q2]);
  });

  it.each<[string, boolean, string]>([
    ['the field on a computer', true, 'text'],
    ['the chat on a phone, which calls up no keyboard', false, 'msgs'],
  ])('rests the focus in %s after a press on Delete, and again when the Undo line is closed', async (_where, finePointer, rest) => {
    const page = await open(world(), finePointer);
    const focused = () => page.doc.activeElement.id;
    const control = page.find('[data-action="delete"][data-id="1"]', msgs(page));

    pressDown(control);
    fire(control, 'click', { detail: 1 });
    await flush();
    const afterDelete = focused();
    const close = page.find('[data-nav="dismiss"]', toastBox(page)!);
    pressDown(close);
    await page.click(close);

    expect([afterDelete, focused()]).toEqual([rest, rest]);

    // Closed by keyboard or screen reader it rests in the same place.
    await remove(page, 3, 0);
    const again = page.find('[data-nav="dismiss"]', toastBox(page)!);
    again.focus();
    fire(again, 'click', { detail: 0 });
    await flush();
    expect(focused()).toBe(rest);
  });

  it('moves the focus to Undo after a delete by keyboard, and leaves it alone after a tap', async () => {
    const page = await open(world());

    /** What the focused control is called: the arrow of the toast carries its name, not words. */
    const focused = () => (page.doc.activeElement as FakeElement | null)?.getAttribute('aria-label');
    await remove(page, 1, 1);
    expect(focused()).not.toBe('Undo');
    await undo(page);

    await remove(page, 1, 0);
    expect(focused()).toBe('Undo');
  });
});
