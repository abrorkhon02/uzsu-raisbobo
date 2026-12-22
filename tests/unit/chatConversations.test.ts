import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// The chat screen's menu and its separate chats: the real page over a server that holds several conversations.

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
  unread?: boolean;
  parent?: string;
}

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const DOWN: Reply = { status: 500, body: null };
const HISTORY = '/api/chat/history';
const SEND = '/api/chat/send';
const LIST = '/api/chat/conversations';

const row = (id: number, role: 'user' | 'rais', markdown: string): Row => ({ id, role, at: new Date(Date.UTC(2026, 2, 10, 9, 0, id)).toISOString(), markdown });
const chatOf = (id: string, title: string, at: string, more: Partial<Told> = {}): Told => ({ id, kind: 'chat', title, at, ...more });
const threadOf = (id: string, title: string, at: string, parent = 'main', more: Partial<Told> = {}): Told => ({ id, kind: 'thread', title, at, parent, ...more });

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

/** The server: the listed conversations and the rows of each, `main` among them, and what each call answers. */
function world(conversations: Told[] = [], rows: Record<string, Row[]> = {}) {
  const server = {
    conversations,
    rows: { main: [row(1, 'user', 'Who approves leave?'), row(2, 'rais', 'Your line manager approves it.')], ...rows } as Record<string, Row[]>,
    send: (_body: Record<string, unknown>): Reply | Promise<Reply> => DOWN,
    list: (): Reply | Promise<Reply> => ok({ conversations: server.conversations }),
    rename: (body: Record<string, unknown>): Reply => ok({ title: body.title }),
    remove: (): Reply | Promise<Reply> => ok(),
    restore: (): Reply => ok(),
    history: (body: Record<string, unknown>): Reply => {
      const id = (body.conversation as string | undefined) ?? 'main';
      const conversation = server.conversations.find((item) => item.id === id);
      return ok({ rows: server.rows[id] ?? [], mark: 'm', answering: false, ...(conversation === undefined ? {} : { conversation }) });
    },
  };
  const serve: NonNullable<OpenOptions['serve']> = {
    [HISTORY]: (body) => server.history(body),
    '/api/chat/changes': () => ok({ mark: 'm' }),
    [SEND]: (body) => server.send(body),
    [LIST]: () => server.list(),
    '/api/chat/rename': (body) => server.rename(body),
    '/api/chat/delete': () => server.remove(),
    '/api/chat/restore': () => server.restore(),
    '/api/chat/unload': () => ok({ state: 'unloaded' }),
    '/api/chat/targets': () => ok({ targets: [{ chatId: 7, title: 'Team' }] }),
  };
  return Object.assign(server, { serve });
}

/** What the server answers to a question it stored in conversation `conversation`. */
const stored = (id: number, answer: string, conversation?: Told): Reply =>
  ok({ question: { id, at: '2026-03-10T12:00:01.000Z' }, answer: { id: id + 1, at: '2026-03-10T12:00:02.000Z', markdown: answer }, ...(conversation === undefined ? {} : { conversation }) });

const open = (server: ReturnType<typeof world>, options: OpenOptions = {}): Promise<Page> => openPage('index.html', { serve: server.serve, ...options });

const drawer = (page: Page): FakeElement => page.byId('drawer');
const menuOpen = (page: Page): boolean => !drawer(page).hidden;
const openMenu = (page: Page) => page.click(page.byId('menubtn'));
const closeMenu = (page: Page) => page.click(page.byId('navscrim'));
const rowTitles = (page: Page): string[] => drawer(page).querySelectorAll('.rt').map((node) => node.textContent);
const headings = (page: Page): string[] => drawer(page).querySelectorAll('.dg').map((node) => node.textContent);
/** The control of the menu row titled `title`: the row itself, or its "Rename or delete" button. */
function inRow(page: Page, title: string, nav: 'open' | 'rowmenu' = 'open'): FakeElement {
  const found = drawer(page)
    .querySelectorAll('.trow')
    .find((node) => node.querySelector('.rt')?.textContent === title);
  if (found === undefined) throw new Error(`no row ${title}`);
  return found.querySelector(`[data-nav="${nav}"]`)!;
}
async function goTo(page: Page, title: string): Promise<void> {
  await openMenu(page);
  await page.click(inRow(page, title));
}
async function goToMain(page: Page): Promise<void> {
  await openMenu(page);
  await page.click(page.find('[data-nav="main"]', drawer(page)));
}
const newChat = (page: Page) => page.click(page.byId('newchat'));
const header = (page: Page): string => (page.byId('who').hidden ? page.byId('chattl').textContent : page.byId('who').textContent.trim());
const messages = (page: Page): string[] => page.byId('msgs').querySelectorAll('.me[data-id], .ai[data-id]').map((node) => node.textContent);
/** The questions on screen, a sent one included before the server has stored it. */
const asked = (page: Page): string[] => page.byId('msgs').querySelectorAll('.me').map((node) => node.querySelector('p')?.textContent ?? '');
const bodies = (page: Page, path: string) => page.requests.filter((request) => request.path === path).map((request) => request.body as Record<string, unknown>);
const field = (page: Page) => page.byId('text');
const menuName = (page: Page) => page.byId('menubtn').getAttribute('aria-label');
const newMarks = (page: Page): string[] =>
  drawer(page)
    .querySelectorAll('.trow')
    .filter((node) => node.querySelector('[aria-label="New reply"]') !== null)
    .map((node) => node.querySelector('.rt')!.textContent);
const toast = (page: Page): string | null => page.byId('toastw').querySelector('span')?.textContent ?? null;
const note = (page: Page): string | null => (page.byId('note').hidden ? null : page.byId('note').textContent);
async function ask(page: Page, value: string): Promise<void> {
  await page.type(field(page), value);
  await page.click(page.byId('go'));
}
/** Renames or deletes through the two actions of the menu row titled `title`. */
async function rowAction(page: Page, title: string, action: 'rename' | 'delete'): Promise<void> {
  await page.click(inRow(page, title, 'rowmenu'));
  await page.click(page.find(`[data-nav="${action}"]`, page.byId('navpop')));
}
/** The same through the title of the chat on screen. */
async function titleAction(page: Page, action: 'rename' | 'delete'): Promise<void> {
  await page.click(page.find('[data-nav="titlemenu"]', page.byId('chattl')));
  await page.click(page.find(`[data-nav="${action}"]`, page.byId('navpop')));
}

beforeEach(() => {
  vi.stubEnv('TZ', 'UTC');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the menu of chats', () => {
  it('lists chats and then threads under their headings, newest first, each with when it was last written to', async () => {
    const page = await open(
      world([
        threadOf('t1', 'Leave rules', '2026-03-10T08:00:00.000Z'),
        chatOf('c1', 'Spring fair', '2026-02-20T08:00:00.000Z'),
        chatOf('c2', 'Budget', '2026-03-10T09:30:00.000Z'),
        chatOf('c3', 'Venue', '2026-03-07T08:00:00.000Z'),
        chatOf('c4', 'Old charter', '2025-11-05T08:00:00.000Z'),
      ]),
    );
    await openMenu(page);

    expect(headings(page)).toEqual(['Chats', 'Threads']);
    expect(rowTitles(page)).toEqual(['Budget', 'Venue', 'Spring fair', 'Old charter', 'Leave rules']);
    expect(drawer(page).querySelectorAll('.rm2').map((node) => node.textContent)).toEqual(['9:30 AM', 'Sat', 'Feb 20', 'Nov 5, 2025', '8:00 AM']);
    expect(drawer(page).querySelector('.mainrow')!.textContent).toBe('RaisBobo');
  });

  it('leaves out the heading of a section with nothing in it', async () => {
    const page = await open(world([threadOf('t1', 'Leave rules', '2026-03-10T08:00:00.000Z')]));
    await openMenu(page);

    expect(headings(page)).toEqual(['Threads']);
  });

  it('shows the search from the ninth entry on', async () => {
    const entries = (count: number) => Array.from({ length: count }, (_, k) => chatOf(`c${k}`, `Chat ${k}`, '2026-03-10T08:00:00.000Z'));
    const eight = await open(world(entries(8)));
    await openMenu(eight);
    expect(drawer(eight).querySelector('input')).toBeNull();

    const nine = await open(world(entries(9)));
    await openMenu(nine);
    expect(drawer(nine).querySelector('input')!.getAttribute('aria-label')).toBe('Search chats and threads');
  });

  it('searches the titles of chats and threads under both headings, and says when nothing is found', async () => {
    const others = Array.from({ length: 7 }, (_, k) => chatOf(`c${k}`, `Chat ${k}`, '2026-03-10T08:00:00.000Z'));
    const page = await open(world([...others, chatOf('f', 'Fair budget', '2026-03-10T09:00:00.000Z'), threadOf('t', 'Fair stalls', '2026-03-10T08:30:00.000Z')]));
    await openMenu(page);

    await page.type(drawer(page).querySelector('input')!, 'fair');
    expect(headings(page)).toEqual(['Chats', 'Threads']);
    expect(rowTitles(page)).toEqual(['Fair budget', 'Fair stalls']);

    await page.type(drawer(page).querySelector('input')!, 'passport');
    expect(rowTitles(page)).toEqual([]);
    expect(drawer(page).querySelector('.dlist')!.textContent).toBe('Nothing found');

    await page.click(page.find('[aria-label="Clear search"]', drawer(page)));
    expect(rowTitles(page)).toHaveLength(9);
  });

  it('marks a chat with a new reply in its row and on the menu button until it is opened', async () => {
    const server = world([chatOf('c1', 'Budget', '2026-03-10T09:00:00.000Z', { unread: true }), chatOf('c2', 'Venue', '2026-03-10T08:00:00.000Z')]);
    const page = await open(server);

    expect(menuName(page)).toBe('Open history, new reply');
    await openMenu(page);
    expect(newMarks(page)).toEqual(['Budget']);

    await page.click(inRow(page, 'Budget'));
    server.conversations[0]!.unread = false;
    expect(menuName(page)).toBe('Open history');
    await openMenu(page);
    expect(newMarks(page)).toEqual([]);
  });

  it('gives the chat back to the keyboard when the menu closes', async () => {
    const page = await open(world());
    await openMenu(page);
    expect([page.byId('stage').inert, page.byId('composer').inert]).toEqual([true, true]);

    await closeMenu(page);

    expect(menuOpen(page)).toBe(false);
    expect([page.byId('stage').inert, page.byId('composer').inert]).toEqual([false, false]);
  });
});

describe('a new chat', () => {
  it('opens empty with suggestions and leaves no trace when nothing was said in it', async () => {
    const page = await open(world([chatOf('c1', 'Budget', '2026-03-10T09:00:00.000Z')]));

    await newChat(page);
    expect(header(page)).toBe('New chat');
    expect(page.byId('msgs').querySelectorAll('.sug')).toHaveLength(3);
    expect(messages(page)).toEqual([]);
    await openMenu(page);
    expect(rowTitles(page)).toEqual(['Budget']);

    await page.click(page.find('[data-nav="main"]', drawer(page)));
    await openMenu(page);
    expect(rowTitles(page)).toEqual(['Budget']);
    expect(page.requests.map((request) => request.path).filter((path) => path === SEND || path === HISTORY)).toEqual([HISTORY]);
  });

  it('is stored with its first message under the title the server gives, and the next question goes into it', async () => {
    const server = world();
    const chat = chatOf('n1', 'Plan for the fair', '2026-03-10T12:00:00.000Z');
    server.send = (body) => {
      server.conversations = [chat];
      return body.conversation === undefined ? stored(20, 'Start with the hall.', chat) : stored(22, 'Then the stalls.', chat);
    };
    const page = await open(server);
    await newChat(page);

    await ask(page, 'Help me plan the spring fair');
    expect(header(page)).toBe('Plan for the fair');
    await ask(page, 'And after that?');

    expect(bodies(page, SEND).map(({ new: fresh, conversation }) => ({ fresh, conversation }))).toEqual([
      { fresh: 'chat', conversation: undefined },
      { fresh: undefined, conversation: 'n1' },
    ]);
    await openMenu(page);
    expect(rowTitles(page)).toEqual(['Plan for the fair']);
  });

  it('goes by the first words of its question, cut at a word, until the server names it', async () => {
    const server = world();
    server.send = () => held().reply;
    const page = await open(server);
    await newChat(page);

    await ask(page, 'Which hall can we book for the spring fair in April?');

    expect(header(page)).toBe('Which hall can we book for the spring');
  });

  it('stays one chat when its first send is retried after the reply was lost', async () => {
    const server = world();
    const chat = chatOf('n1', 'Plan for the fair', '2026-03-10T12:00:00.000Z');
    server.send = () => {
      // The server stored the question; the answer never reached the page.
      server.conversations = [chat];
      return DOWN;
    };
    const page = await open(server);
    await newChat(page);
    await ask(page, 'Help me plan the spring fair');
    await openMenu(page);
    await closeMenu(page);

    server.send = () => stored(20, 'Start with the hall.', chat);
    await page.click(page.find('[data-action="retry"]', page.byId('msgs')));

    const [first, second] = bodies(page, SEND);
    expect([second!.new, second!.clientId]).toEqual(['chat', first!.clientId]);
    await openMenu(page);
    expect(rowTitles(page)).toEqual(['Plan for the fair']);
  });
});

describe('moving between chats', () => {
  const two = () =>
    world([chatOf('c1', 'Budget', '2026-03-10T09:00:00.000Z'), chatOf('c2', 'Venue', '2026-03-10T08:00:00.000Z')], {
      c1: [row(3, 'user', 'What is the budget?'), row(4, 'rais', 'It is 400 euros.')],
      c2: [row(5, 'user', 'Which hall?'), row(6, 'rais', 'The blue one.')],
    });

  it('shows each chat with the text that was typed in it', async () => {
    const page = await open(two());
    await page.type(field(page), 'for main');
    await goTo(page, 'Budget');
    expect([header(page), field(page).value]).toEqual(['Budget', '']);

    await page.type(field(page), 'for the budget');
    await goTo(page, 'Venue');
    expect([header(page), field(page).value]).toEqual(['Venue', '']);
    await goTo(page, 'Budget');
    expect(field(page).value).toBe('for the budget');
    await goToMain(page);
    expect([header(page), field(page).value]).toEqual(['Rais', 'for main']);
  });

  it('shows each chat with its own messages and at the place it was left', async () => {
    const page = await open(two(), { layout: (element) => (element.id === 'msgs' ? 2000 : undefined) });
    page.byId('msgs').clientHeight = 500;
    await goTo(page, 'Budget');
    page.byId('msgs').scrollTop = 300;
    fire(page.byId('msgs'), 'scroll');

    await goToMain(page);
    expect(messages(page)[0]).toContain('Who approves leave?');
    expect(page.byId('msgs').scrollTop).toBe(1500);
    await goTo(page, 'Budget');

    expect(messages(page)[0]).toContain('What is the budget?');
    expect(page.byId('msgs').scrollTop).toBe(300);
  });

  it('keeps a question under way with the chat it was asked in', async () => {
    const server = two();
    const send = held();
    server.send = () => send.reply;
    const page = await open(server);
    await goTo(page, 'Budget');
    await ask(page, 'Can we add stalls?');

    await goTo(page, 'Venue');
    expect(asked(page)).toEqual(['Which hall?']);
    expect(page.byId('msgs').querySelector('.think')).toBeNull();
    await goTo(page, 'Budget');

    expect(asked(page)).toEqual(['What is the budget?', 'Can we add stalls?']);
    expect(page.byId('msgs').querySelector('.think')).not.toBeNull();
    expect(bodies(page, SEND)[0]!.conversation).toBe('c1');
  });

  it('keeps the files chosen in one chat out of the others', async () => {
    class Upload {
      upload = {};
      open(): void {}
      setRequestHeader(): void {}
      send(): void {}
      abort(): void {}
    }
    const page = await open(two());
    vi.stubGlobal('XMLHttpRequest', Upload);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test/1');
    const chips = () => page.byId('tray').querySelectorAll('.file-n').map((node) => node.textContent);
    const shown = () => (page.byId('trayslot').classList.contains('on') ? chips() : []);
    await goTo(page, 'Budget');
    Object.assign(page.byId('pick-file'), { files: [{ name: 'budget.pdf', type: 'application/pdf', size: 1000 }] });
    fire(page.byId('pick-file'), 'change');
    await flush();
    expect(shown()).toEqual(['budget.pdf']);

    await goTo(page, 'Venue');
    expect(shown()).toEqual([]);
    await goTo(page, 'Budget');
    expect(shown()).toEqual(['budget.pdf']);
  });

  it('marks a chat new when its answer arrives while another is open', async () => {
    const server = two();
    const send = held();
    server.send = () => send.reply;
    const page = await open(server);
    await goTo(page, 'Budget');
    await ask(page, 'Can we add stalls?');
    await goTo(page, 'Venue');
    expect(menuName(page)).toBe('Open history');

    // The list cannot be read, so the mark is the page's own.
    server.list = () => DOWN;
    await send.finish(stored(20, 'Yes, twelve.'));

    expect(menuName(page)).toBe('Open history, new reply');
    expect(messages(page).join()).not.toContain('Yes, twelve.');
    await openMenu(page);
    expect(newMarks(page)).toEqual(['Budget']);
    await page.click(inRow(page, 'Budget'));
    expect(messages(page).at(-1)).toContain('Yes, twelve.');
    expect(menuName(page)).toBe('Open history');
  });

  it('gives the main chat no new mark, and shows its answer on return', async () => {
    const server = two();
    const send = held();
    server.send = () => send.reply;
    const page = await open(server);
    await ask(page, 'And holidays?');
    await goTo(page, 'Venue');

    await send.finish(stored(20, 'Thirty days.'));

    expect(menuName(page)).toBe('Open history');
    await goToMain(page);
    expect(messages(page).at(-1)).toContain('Thirty days.');
  });

  it('loads the chat on screen again when Try again is tapped there', async () => {
    const server = two();
    const history = server.history;
    let failures = 1;
    server.history = (body) => (body.conversation === 'c1' && failures-- > 0 ? DOWN : history(body));
    const page = await open(server);
    await goTo(page, 'Budget');

    await page.click(page.find('[data-action="reload"]', page.byId('msgs')));

    expect(header(page)).toBe('Budget');
    expect(messages(page).at(-1)).toContain('It is 400 euros.');
  });

  it('closes a chat the server no longer opens and shows the main chat', async () => {
    const server = two();
    const history = server.history;
    server.history = (body) => (body.conversation === 'c1' ? { status: 403, body: null } : history(body));
    const page = await open(server);
    // The list cannot be read again, so the row goes by the page's own doing.
    server.list = () => DOWN;

    await goTo(page, 'Budget');

    expect(header(page)).toBe('Rais');
    expect(messages(page).at(-1)).toContain('Your line manager approves it.');
    await openMenu(page);
    expect(rowTitles(page)).toEqual(['Venue']);
  });
});

describe('renaming', () => {
  const one = () => world([chatOf('c1', 'Budget', '2026-03-10T09:00:00.000Z')], { c1: [row(3, 'user', 'What is the budget?')] });

  it('gives a chat the name typed in its title, in the header and in the menu', async () => {
    const page = await open(one());
    await goTo(page, 'Budget');
    await titleAction(page, 'rename');

    const input = page.find('.rin', page.byId('chattl'));
    input.value = '  Fair   money ';
    await page.click(page.byId('renok'));

    expect(header(page)).toBe('Fair money');
    expect(bodies(page, '/api/chat/rename')).toEqual([{ initData: 'query_id=TEST', conversation: 'c1', title: 'Fair money' }]);
    await openMenu(page);
    expect(rowTitles(page)).toEqual(['Fair money']);
  });

  it('puts the old name back and says so when the server refuses the new one', async () => {
    const server = one();
    server.rename = () => DOWN;
    const page = await open(server);
    await openMenu(page);
    await rowAction(page, 'Budget', 'rename');

    drawer(page).querySelector('.rin')!.value = 'Fair money';
    await page.click(page.find('[data-nav="save"]', drawer(page)));

    expect(rowTitles(page)).toEqual(['Budget']);
    expect(note(page)).toBe('Couldn’t rename. Try again.');
  });
});

describe('deleting', () => {
  const family = () =>
    world(
      [chatOf('c1', 'Budget', '2026-03-10T09:00:00.000Z'), threadOf('t1', 'Stall fees', '2026-03-10T08:30:00.000Z', 'c1'), chatOf('c2', 'Venue', '2026-03-10T08:00:00.000Z')],
      { c1: [row(3, 'user', 'What is the budget?'), row(4, 'rais', 'It is 400 euros.')] },
    );

  it('takes a chat and its threads out of the menu at once, and Undo brings all of it back', async () => {
    const page = await open(family());
    await openMenu(page);

    await rowAction(page, 'Budget', 'delete');
    expect(rowTitles(page)).toEqual(['Venue']);
    expect(toast(page)).toBe('Chat and threads deleted');
    expect(bodies(page, '/api/chat/delete')).toEqual([{ initData: 'query_id=TEST', conversation: 'c1' }]);

    await page.click(page.find('[data-nav="undo"]', page.byId('toastw')));
    expect(rowTitles(page)).toEqual(['Budget', 'Venue', 'Stall fees']);
    expect(bodies(page, '/api/chat/restore')).toEqual([{ initData: 'query_id=TEST', conversation: 'c1' }]);
    expect(toast(page)).toBeNull();
  });

  it('closes the chat on screen when it is deleted, and Undo opens it again as it was left', async () => {
    const page = await open(family());
    await goTo(page, 'Budget');
    await page.type(field(page), 'half a question');

    await titleAction(page, 'delete');
    expect([header(page), field(page).value]).toEqual(['Rais', '']);

    await page.click(page.find('[data-nav="undo"]', page.byId('toastw')));
    expect([header(page), field(page).value]).toEqual(['Budget', 'half a question']);
    expect(messages(page).at(-1)).toContain('It is 400 euros.');
  });

  it('brings a chat back and says so when the server does not delete it', async () => {
    const server = family();
    server.remove = () => DOWN;
    const page = await open(server);
    await openMenu(page);

    await rowAction(page, 'Venue', 'delete');

    expect(rowTitles(page)).toEqual(['Budget', 'Venue', 'Stall fees']);
    expect(toast(page)).toBeNull();
    expect(note(page)).toBe('Couldn’t delete. Try again.');
  });
});

describe('the main chat beside the others', () => {
  it('asks the server for the main chat without naming a conversation, also after a visit to another', async () => {
    const server = world([chatOf('c1', 'Budget', '2026-03-10T09:00:00.000Z')]);
    server.send = () => stored(20, 'Noted.');
    const page = await open(server);
    await goTo(page, 'Budget');
    await goToMain(page);

    await ask(page, 'And holidays?');

    expect(bodies(page, HISTORY)[0]).toEqual({ initData: 'query_id=TEST' });
    expect(Object.keys(bodies(page, SEND)[0]!).sort()).toEqual(['clientId', 'initData', 'text']);
  });

  it('keeps the messages behind an open post sheet out of reach', async () => {
    const page = await open(world());
    await page.click(page.find('[data-action="more"]', page.byId('msgs')));
    await page.click(page.find('[data-action="post-open"]', page.byId('msgs')));

    expect(page.byId('layer').querySelector('.sheet')).not.toBeNull();
    expect([page.byId('stage').inert, page.byId('composer').inert]).toEqual([true, true]);
  });
});

describe('what the browser keeps', () => {
  it('writes no title or message of a conversation into its storage', async () => {
    const server = world([chatOf('c1', 'Budget', '2026-03-10T09:00:00.000Z')], { c1: [row(3, 'user', 'What is the budget?')] });
    server.send = () => stored(20, 'Noted.', chatOf('c1', 'Budget', '2026-03-10T12:00:00.000Z'));
    const storage = new Map<string, string>();
    const local = vi.fn();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: local, removeItem: () => {} });
    const page = await open(server, { storage });

    await goTo(page, 'Budget');
    await ask(page, 'And the fees?');
    await page.type(field(page), 'typed and not sent');
    await goToMain(page);

    expect([...storage.values()]).toEqual([]);
    expect(local).not.toHaveBeenCalled();
  });

  it('brings a message kept for the details form back to the chat it was typed in', async () => {
    const server = world([chatOf('c1', 'Budget', '2026-03-10T09:00:00.000Z')], { c1: [row(3, 'user', 'What is the budget?')] });
    server.send = () => ({ status: 409, body: { state: 'details' } });
    const storage = new Map<string, string>();
    const before = await open(server, { storage });
    await goTo(before, 'Budget');
    await ask(before, 'And the fees?');
    expect(before.navigations).toEqual(['/app/details#tgWebAppData=TEST']);
    expect(JSON.parse([...storage.values()][0]!)).toEqual({ text: 'And the fees?', reply: null, pageId: null, conversation: 'c1' });

    const after = await open(server, { storage });

    expect([header(after), field(after).value]).toEqual(['Budget', 'And the fees?']);
    expect([...storage.values()]).toEqual([]);
  });
});
