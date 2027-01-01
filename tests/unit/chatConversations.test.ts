import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { FakeElement, fire } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply, formOpen } from '../helpers/miniApp';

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
  startedBy?: string;
  parent?: string;
}

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const DOWN: Reply = { status: 500, body: null };
const HISTORY = '/api/chat/history';
const SEND = '/api/chat/send';
const LIST = '/api/chat/conversations';

const row = (id: number, role: 'user' | 'rais', markdown: string): Row => ({ id, role, at: new Date(Date.UTC(2026, 2, 10, 9, 0, id)).toISOString(), markdown });
const chatOf = (id: string, title: string, at: string, more: Partial<Told> = {}): Told => ({ id, kind: 'chat', title, at, ...more });
const threadOf = (id: string, title: string, at: string, parent?: string, more: Partial<Told> = {}): Told => ({ id, kind: 'thread', title, at, ...(parent === undefined ? {} : { parent }), ...more });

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
    expect(drawer(page).querySelectorAll('.trow').map((node) => node.querySelector('.rm2')!.textContent)).toEqual(['9:30 AM', 'Sat', 'Feb 20', 'Nov 5, 2025', '8:00 AM']);
  });

  const mainRow = (page: Page): FakeElement => drawer(page).querySelector('.mainrow')!;
  const mainTime = (page: Page): string => mainRow(page).querySelector('.rm2')!.textContent;

  it('offers the main chat by name, as the one of Telegram, with the time of its last message', async () => {
    const page = await open(world());
    await openMenu(page);

    expect([mainRow(page).querySelector('.mt')!.textContent, mainRow(page).querySelector('.ms')!.textContent, mainTime(page)]).toEqual(['Main chat', 'Same as in Telegram', '9:00 AM']);
    expect(mainRow(page).getAttribute('aria-label')).toBe('Main chat with RaisBobo');
  });

  it('marks the main chat with a dot and in its name for a reply that came while another chat was open', async () => {
    const reply = held();
    const server = world([chatOf('c1', 'Budget', '2026-03-10T09:30:00.000Z')]);
    server.send = () => reply.reply;
    const page = await open(server);
    await ask(page, 'And on Friday?');
    await goTo(page, 'Budget');
    await reply.finish(stored(3, 'Fridays too.'));
    await openMenu(page);
    const marks = () => [mainRow(page).querySelectorAll('[aria-label="New reply"]').length, mainRow(page).getAttribute('aria-label')];

    expect(marks()).toEqual([1, 'Main chat with RaisBobo, new reply']);

    await page.click(mainRow(page));
    await openMenu(page);
    expect(marks()).toEqual([0, 'Main chat with RaisBobo']);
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
    // The second read is of the main chat, on the way back to it; the new chat asks for nothing.
    expect(page.requests.map((request) => request.path).filter((path) => path === SEND || path === HISTORY)).toEqual([HISTORY, HISTORY]);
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

  it('has Copy and Delete under its first message as soon as the server holds it, and deletes it there', async () => {
    const server = world();
    server.send = () => held().reply;
    const chat = chatOf('n1', 'Plan for the fair', '2026-03-10T12:00:00.000Z');
    let asked = '';
    server.serve[SEND] = (body) => {
      asked = body.clientId as string;
      return server.send(body);
    };
    server.serve['/api/chat/changes'] = (body) => ok({ mark: 'm2', answering: true, ...(body.clientId === undefined ? {} : { conversation: chat }) });
    server.history = () => ok({ rows: [{ ...row(20, 'user', 'Plan the fair'), clientId: asked }], mark: 'm2', answering: true, conversation: chat });
    const page = await open(server);
    await newChat(page);
    await ask(page, 'Plan the fair');
    const disabled = () => page.byId('msgs').querySelectorAll('.acts.mine button').map((button) => button.getAttribute('disabled') !== null);
    const before = disabled();

    await vi.advanceTimersByTimeAsync(10_000);
    await flush();
    const after = disabled();
    await page.click(page.find('[data-action="delete"]'));
    // Longer than Undo is offered.
    await vi.advanceTimersByTimeAsync(20_000);
    await flush();

    expect([before.every(Boolean), after.some(Boolean), bodies(page, '/api/chat/remove').map(({ conversation, message }) => [conversation, message])]).toEqual([true, false, [['n1', 20]]]);
  });

  it('keeps the typed text through a look at another chat, without a row in the menu', async () => {
    const page = await open(world([chatOf('c1', 'Budget', '2026-03-10T09:00:00.000Z')]));
    await newChat(page);
    await page.type(field(page), 'Who books the hall');

    await openMenu(page);
    await page.click(inRow(page, 'Budget'));
    const elsewhere = field(page).value;
    await openMenu(page);
    const rows = rowTitles(page);
    await closeMenu(page);
    await newChat(page);

    expect([elsewhere, rows, header(page), field(page).value]).toEqual(['', ['Budget'], 'New chat', 'Who books the hall']);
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
    expect(page.byId('announce').textContent).toBe('Couldn’t delete. Try again.');
  });

  it('reads the list again after a failed delete, so a chat the server did delete goes', async () => {
    const server = family();
    server.remove = () => {
      server.conversations = server.conversations.filter((item) => item.id !== 'c2');
      return DOWN;
    };
    const page = await open(server);
    await openMenu(page);

    await rowAction(page, 'Venue', 'delete');
    await flush();

    expect([rowTitles(page), note(page)]).toEqual([['Budget', 'Stall fees'], 'Couldn’t delete. Try again.']);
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

describe('pulling the post sheet down', () => {
  const sheet = (page: Page) => page.byId('layer').querySelector('.sheet');
  /** The open sheet, 600 px high. */
  async function opened(server = world(), options = {}) {
    const height = vi.spyOn(FakeElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: FakeElement) {
      return this.classList.contains('sheet') ? 600 : 0;
    });
    onTestFinished(() => height.mockRestore());
    const page = await open(server, options);
    await page.click(page.find('[data-action="more"]', page.byId('msgs')));
    await page.click(page.find('[data-action="post-open"]', page.byId('msgs')));
    return page;
  }
  const finger = async (page: Page, type: string, y: number, at: number, { x = 200, on = '.sh-h' } = {}) => {
    fire(sheet(page)!.querySelector(on)!, type, { pointerType: 'touch', clientX: x, clientY: y, timeStamp: at });
    await flush();
  };
  const leaving = (page: Page) => sheet(page)!.classList.contains('leaving');

  it('follows the finger from the handle and closes when let go past a third', async () => {
    const page = await opened();
    await finger(page, 'pointerdown', 100, 0, { on: '.grab' });
    await finger(page, 'pointermove', 301, 400, { on: '.grab' });
    expect(sheet(page)!.style.transform).toBe('translateY(201px)');

    await finger(page, 'pointerup', 301, 900, { on: '.grab' });

    expect(leaving(page)).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(sheet(page)).toBeNull();
  });

  it('goes back up when let go at a third', async () => {
    const page = await opened();
    await finger(page, 'pointerdown', 100, 0);
    await finger(page, 'pointermove', 300, 400);
    await finger(page, 'pointerup', 300, 900);

    expect([leaving(page), sheet(page)!.style.transform]).toEqual([false, '']);
  });

  it('closes on a quick flick short of a third', async () => {
    const page = await opened();
    await finger(page, 'pointerdown', 100, 0);
    await finger(page, 'pointermove', 140, 40);
    await finger(page, 'pointerup', 140, 50);

    expect(leaving(page)).toBe(true);
  });

  it('takes the downward finger from Telegram only while the sheet is open', async () => {
    const page = await open(world());
    const told: string[] = [];
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { disableVerticalSwipes: () => told.push('off'), enableVerticalSwipes: () => told.push('on') });
    await page.click(page.find('[data-action="more"]', page.byId('msgs')));
    await page.click(page.find('[data-action="post-open"]', page.byId('msgs')));
    expect(told).toEqual(['off']);

    await press(page, 'Escape');
    expect(told).toEqual(['off', 'on']);

    // Opened again while it is still closing.
    await page.click(page.find('[data-action="more"]', page.byId('msgs')));
    await page.click(page.find('[data-action="post-open"]', page.byId('msgs')));
    expect(told).toEqual(['off', 'on', 'off']);
  });

  it('leaves a drag over the list to its scroll', async () => {
    const page = await opened(world(), { serve: { ...world().serve, '/api/chat/targets': () => ok([{ chatId: 7, title: 'Team' }]) } });
    await finger(page, 'pointerdown', 300, 0, { on: '.rg' });
    await finger(page, 'pointermove', 600, 400, { on: '.rg' });
    expect(sheet(page)!.style.transform).toBe('');
    await finger(page, 'pointerup', 600, 900, { on: '.rg' });

    expect(leaving(page)).toBe(false);
  });

  it.each([
    ['aside', [[160, 200], [170, 100], [500, 100]]],
    ['back up', [[400, 200], [391, 200], [391, 200]]],
  ])('lets go of a finger that turns %s', async (_way, moves) => {
    const page = await opened();
    await finger(page, 'pointerdown', 100, 0);
    let at = 0;
    for (const [y, x] of moves) await finger(page, 'pointermove', y!, (at += 100), { x: x! });
    const [y, x] = moves.at(-1)!;
    await finger(page, 'pointerup', y!, 900, { x: x! });

    expect([leaving(page), sheet(page)!.style.transform]).toEqual([false, '']);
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
    expect([...storage]).toEqual([['rais.open', '{"conversation":"c1"}']]);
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
    expect([before.navigations, formOpen(before)]).toEqual([[], true]);
    expect(JSON.parse(storage.get('rais.draft')!)).toEqual({ text: 'And the fees?', reply: null, pageId: null, conversation: 'c1' });

    const after = await open(server, { storage });

    expect([header(after), field(after).value]).toEqual(['Budget', 'And the fees?']);
    expect([...storage]).toEqual([['rais.open', '{"conversation":"c1"}']]);
  });
});

interface Move {
  node: FakeElement;
  frames: Array<Record<string, unknown>>;
  options: { duration: number; easing: string };
  state: 'running' | 'finished' | 'cancelled';
  finish(): Promise<void>;
}

/** Gives the fake elements animations that run until a test finishes them, and lists them in the order they start. */
function animations(): Move[] {
  const moves: Move[] = [];
  const ends = new Map<Move, () => void>();
  Object.assign(FakeElement.prototype, {
    animate(this: FakeElement, frames: Move['frames'], options: Move['options']) {
      let done!: () => void;
      let abort!: () => void;
      const finished = new Promise<void>((resolve, reject) => {
        done = resolve;
        abort = () => reject(new Error('cancelled'));
      });
      finished.catch(() => {});
      const move: Move = {
        node: this,
        frames,
        options,
        state: 'running',
        async finish() {
          move.state = 'finished';
          done();
          await flush();
        },
      };
      ends.set(move, () => {
        if (move.state === 'cancelled') return;
        move.state = 'cancelled';
        abort();
      });
      moves.push(move);
      return { finished, cancel: ends.get(move)! };
    },
    getAnimations(this: FakeElement) {
      return moves.filter((move) => move.node === this && move.state !== 'cancelled').map((move) => ({ cancel: ends.get(move)! }));
    },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(FakeElement.prototype, 'animate');
    Reflect.deleteProperty(FakeElement.prototype, 'getAnimations');
  });
  return moves;
}

/** A click as the keyboard makes it: no pointer position. */
async function enter(element: FakeElement): Promise<void> {
  fire(element, 'click', { detail: 0 });
  await flush();
}
async function press(page: Page, key: string): Promise<void> {
  fire(page.doc.activeElement, 'keydown', { key });
  await flush();
}
const focused = (page: Page): string => {
  const at = page.doc.activeElement;
  return at === page.doc.body ? 'body' : at.id || at.dataset.nav || at.className;
};
const popover = (page: Page): boolean => page.byId('navpop').querySelectorAll('.moremenu').some((menu) => !menu.inert);
const toastNodes = (page: Page): FakeElement[] => page.byId('toastw').children;
const budget = () => world([chatOf('c1', 'Budget', '2026-03-10T09:00:00.000Z'), chatOf('c2', 'Venue', '2026-03-10T08:00:00.000Z')], { c1: [row(3, 'user', 'What is the budget?'), row(4, 'rais', 'It is 400 euros.')] });

describe('the drawer in motion', () => {
  it('is not hidden early by a close that a reopening cut short', async () => {
    const moves = animations();
    const page = await open(budget());
    await openMenu(page);
    await closeMenu(page);
    // Open and closed again before the first close has been told that it was cancelled.
    fire(page.byId('menubtn'), 'click');
    fire(page.byId('navscrim'), 'click');
    await flush();

    expect(menuOpen(page)).toBe(true);
    for (const move of moves) if (move.state === 'running') await move.finish();
    expect(menuOpen(page)).toBe(false);
  });

  it('takes no tap and no focus while it closes, and does again once it is opened anew', async () => {
    animations();
    const page = await open(budget());
    await openMenu(page);
    await closeMenu(page);
    expect([drawer(page).hidden, drawer(page).inert, page.byId('navscrim').inert]).toEqual([false, true, true]);

    fire(page.byId('menubtn'), 'click');
    expect([drawer(page).inert, page.byId('navscrim').inert]).toEqual([false, false]);
    await flush();
  });
});

describe('a reload of a separate chat', () => {
  it('leaves the header without a name after a reload until the server gives it', async () => {
    const server = world([chatOf('c1', 'Budget', '2026-03-10T10:00:00.000Z')], { c1: [row(5, 'user', 'How much is left?')] });
    const history = held();
    const page = await open(server, { storage: new Map([['rais.open', '{"conversation":"c1"}']]), serve: { ...server.serve, [HISTORY]: () => history.reply, [LIST]: () => DOWN } });
    expect(header(page)).toBe('');

    await history.finish(server.history({ conversation: 'c1' }));
    expect(header(page)).toBe('Budget');
  });
});

describe('swiping the menu away', () => {
  const finger = async (page: Page, type: string, x: number, at: number, y = 400, on: FakeElement = inRow(page, 'Budget')) => {
    fire(on, type, { pointerType: 'touch', clientX: x, clientY: y, timeStamp: at });
    await flush();
  };
  async function opened() {
    const page = await open(budget());
    await openMenu(page);
    return page;
  }

  it('follows the finger to the left and closes when let go past a third', async () => {
    const page = await opened();
    await finger(page, 'pointerdown', 260, 0);
    await finger(page, 'pointermove', 200, 300);
    await finger(page, 'pointermove', 155, 600);
    expect(drawer(page).style.transform).toBe('translateX(-105px)');

    await finger(page, 'pointerup', 155, 900);

    expect(menuOpen(page)).toBe(false);
    expect(drawer(page).style.transform).toBe('');
  });

  it('returns when let go short of a third, and the click that follows does nothing', async () => {
    const page = await opened();
    await finger(page, 'pointerdown', 260, 0);
    await finger(page, 'pointermove', 156, 300);
    await finger(page, 'pointerup', 156, 900);
    fire(page.byId('navscrim'), 'click', { detail: 1 });
    await flush();

    expect(menuOpen(page)).toBe(true);
    expect(drawer(page).style.transform).toBe('');
  });

  it('closes on a quick flick short of a third', async () => {
    const page = await opened();
    await finger(page, 'pointerdown', 260, 0);
    await finger(page, 'pointermove', 220, 40);
    await finger(page, 'pointerup', 220, 50);

    expect(menuOpen(page)).toBe(false);
  });

  it('leaves an upward drag to the list', async () => {
    const page = await opened();
    await finger(page, 'pointerdown', 260, 0);
    await finger(page, 'pointermove', 230, 20, 300);
    await finger(page, 'pointermove', 100, 40, 200);
    await finger(page, 'pointerup', 100, 50, 200);

    expect(menuOpen(page)).toBe(true);
    expect(drawer(page).style.transform).toBe('');
  });
});

describe('the menu of the title', () => {
  it('hangs from the middle of the title', async () => {
    const page = await open(budget());
    await goTo(page, 'Budget');
    const rect = vi.spyOn(FakeElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: FakeElement) {
      return this.dataset.nav === 'titlemenu' ? { left: 150, right: 250, top: 10, bottom: 50, width: 100, height: 40 } : { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
    });
    onTestFinished(() => rect.mockRestore());
    await page.click(page.find('[data-nav="titlemenu"]', page.byId('chattl')));

    const menu = page.byId('navpop').querySelector('.moremenu')!;
    expect([menu.style.left, menu.style.top]).toEqual(['200px', '56px']);
  });
});

describe('pulling the menu in from the edge', () => {
  const finger = (page: Page, type: string, x: number, at: number, y = 400) => fire(page.byId('msgs'), type, { pointerType: 'touch', clientX: x, clientY: y, timeStamp: at });
  /** A slow pull from `start` over `by` px, held still before it is let go. */
  const pull = async (page: Page, by: number, start = 10) => {
    finger(page, 'pointerdown', start, 0);
    finger(page, 'pointermove', start + 20, 200);
    finger(page, 'pointermove', start + by, 400);
    finger(page, 'pointerup', start + by, 900);
    await flush();
  };

  it('brings the menu along with the finger and opens it when let go past a third', async () => {
    const page = await open(budget());
    finger(page, 'pointerdown', 10, 0);
    finger(page, 'pointermove', 130, 300);
    expect([drawer(page).hidden, drawer(page).style.transform]).toEqual([false, 'translateX(-192px)']);
    expect(page.byId('menubtn').getAttribute('aria-expanded')).toBe('false');

    finger(page, 'pointerup', 130, 900);
    await flush();

    expect(menuOpen(page)).toBe(true);
    expect([drawer(page).style.transform, page.byId('menubtn').getAttribute('aria-expanded'), focused(page)]).toEqual(['', 'true', 'main']);
  });

  it('hides it again when let go short of a third, the focus staying in the field', async () => {
    const page = await open(budget());
    page.byId('text').focus();
    await pull(page, 100);

    expect([drawer(page).hidden, page.byId('navscrim').hidden, focused(page)]).toEqual([true, true, 'text']);
  });

  it('takes a finger that starts 24 px from the edge and not one at 25', async () => {
    const page = await open(budget());
    await pull(page, 200, 25);
    expect(menuOpen(page)).toBe(false);

    await pull(page, 200, 24);
    expect(menuOpen(page)).toBe(true);
  });

  it('leaves a drag down the edge to the list', async () => {
    const page = await open(budget());
    finger(page, 'pointerdown', 10, 0);
    finger(page, 'pointermove', 20, 40, 440);
    finger(page, 'pointermove', 200, 80, 460);
    finger(page, 'pointerup', 200, 90, 460);
    await flush();

    expect(drawer(page).hidden).toBe(true);
  });

  const inThread = async () => {
    const page = await open(world([threadOf('t1', 'Friday', '2026-03-10T09:00:00.000Z')], { t1: [row(3, 'user', 'Is it free on Friday?')] }));
    await goTo(page, 'Friday');
    return page;
  };
  const underSheet = async () => {
    const page = await open(budget());
    await page.click(page.find('[data-action="more"]', page.byId('msgs')));
    await page.click(page.find('[data-action="post-open"]', page.byId('msgs')));
    return page;
  };
  const selecting = async () => {
    const page = await open(budget());
    Object.assign(page.doc, { getSelection: () => ({ isCollapsed: false, rangeCount: 0 }) });
    return page;
  };

  it.each([
    ['in a thread', inThread],
    ['over an open post sheet', underSheet],
    ['while the page is zoomed in', () => open(budget(), { viewport: { height: 752, scale: 2 } })],
    ['while text is selected', selecting],
  ])('does not open it %s', async (_where, place) => {
    const page = await place();
    await pull(page, 200);

    expect(menuOpen(page)).toBe(false);
  });
});

describe('the Undo toast', () => {
  async function deleted(server = budget()) {
    const page = await open(server);
    await goTo(page, 'Budget');
    await titleAction(page, 'delete');
    return page;
  }

  const shownToast = (page: Page) => toastNodes(page).filter((node) => !node.classList.contains('leaving'));

  it.each([
    ['the pointer', 'pointerenter', 'pointerleave'],
    ['the focus', 'focusin', 'focusout'],
  ])('stops its time while %s is on it, and runs out the rest after', async (_what, on, off) => {
    const page = await deleted();
    const [node] = toastNodes(page);
    await vi.advanceTimersByTimeAsync(4000);

    fire(node!, on);
    await vi.advanceTimersByTimeAsync(60_000);
    const held = shownToast(page).length;
    fire(node!, off, { relatedTarget: null });
    await vi.advanceTimersByTimeAsync(1900);
    const before = shownToast(page).length;
    await vi.advanceTimersByTimeAsync(200);

    expect([held, before, shownToast(page).length]).toEqual([1, 1, 0]);
  });

  it('keeps its box for the next offer, which names and brings back the later one only', async () => {
    const page = await open(world([chatOf('c1', 'Budget', '2026-03-10T10:00:00.000Z'), threadOf('t1', 'Friday', '2026-03-10T09:00:00.000Z')]));
    await openMenu(page);
    await rowAction(page, 'Budget', 'delete');
    const [first] = toastNodes(page);
    await rowAction(page, 'Friday', 'delete');
    expect([toastNodes(page), toast(page)]).toEqual([[first], 'Thread deleted']);

    await page.click(page.find('.undo', first));
    expect(rowTitles(page)).toEqual(['Friday']);
  });

  it('stays stopped while the focus moves between its own buttons', async () => {
    const page = await deleted();
    const [node] = toastNodes(page);

    fire(node!, 'focusin');
    fire(page.find('.undo', node), 'focusout', { relatedTarget: page.find('[data-nav="dismiss"]', node) });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(shownToast(page)).toHaveLength(1);
  });

  it('says what was deleted through the live region the page starts with', async () => {
    const page = await deleted();

    expect([page.byId('announce').textContent, toastNodes(page)[0]!.getAttribute('role')]).toEqual(['Chat deleted', null]);
  });

  it('leaves a screen reader with the failed undo, not with the toast that came back', async () => {
    const server = budget();
    server.remove = () => {
      server.conversations = server.conversations.filter((item) => item.id !== 'c1');
      return ok();
    };
    server.restore = () => DOWN;
    const page = await deleted(server);

    await page.click(page.find('.undo', toastNodes(page)[0]));

    expect([toast(page), page.byId('announce').textContent]).toEqual(['Chat deleted', 'That did not work. Try again.']);
  });

  it('hands the focus back to where it was, else to the message field, when the keyboard dismisses it', async () => {
    const page = await deleted();
    const dismiss = () => page.find('[data-nav="dismiss"]', page.byId('toastw'));
    dismiss().focus();
    fire(dismiss(), 'focusin', { relatedTarget: page.byId('newchat') });
    await enter(dismiss());
    expect(focused(page)).toBe('newchat');

    const again = await deleted();
    const second = again.find('[data-nav="dismiss"]', again.byId('toastw'));
    second.focus();
    await enter(second);
    expect(focused(again)).toBe('text');
  });
});

describe('the focus', () => {
  it.each([
    ['Escape', (page: Page) => press(page, 'Escape')],
    ['Tab', (page: Page) => press(page, 'Tab')],
    ['Telegram Back', (page: Page) => page.back()],
  ])('returns to the button of a row when %s closes its popover', async (_name, dismiss) => {
    const page = await open(budget());
    await openMenu(page);
    await page.click(inRow(page, 'Budget', 'rowmenu'));

    await dismiss(page);

    expect(popover(page)).toBe(false);
    expect(page.doc.activeElement).toBe(inRow(page, 'Budget', 'rowmenu'));
  });

  it('returns to the title when Escape closes its popover', async () => {
    const page = await open(budget());
    await goTo(page, 'Budget');
    await page.click(page.find('[data-nav="titlemenu"]', page.byId('chattl')));

    await press(page, 'Escape');

    expect(page.doc.activeElement).toBe(page.find('[data-nav="titlemenu"]', page.byId('chattl')));
  });

  it.each(['Budget', 'RaisBobo'])('goes to the message field when the keyboard chooses %s in the menu', async (name) => {
    const page = await open(budget());
    await openMenu(page);

    await enter(name === 'RaisBobo' ? page.find('[data-nav="main"]', drawer(page)) : inRow(page, name));

    expect(focused(page)).toBe('text');
  });

  it('goes to the message field once a chat read for the first time is there', async () => {
    const server = budget();
    const history = server.history;
    const read = held();
    server.serve[HISTORY] = (body) => (body.conversation === 'c1' ? read.reply : history(body));
    const page = await open(server);
    await openMenu(page);
    await enter(inRow(page, 'Budget'));
    expect(page.byId('text').disabled).toBe(true);

    await read.finish(history({ conversation: 'c1' }));

    expect(focused(page)).toBe('text');
  });
});

describe('a tap beside a popover', () => {
  it('closes only the popover when it lands on the scrim', async () => {
    const page = await open(budget());
    await openMenu(page);
    await page.click(inRow(page, 'Budget', 'rowmenu'));

    await closeMenu(page);

    expect([popover(page), menuOpen(page)]).toEqual([false, true]);
  });

  it('closes the popover when it lands on a bubble', async () => {
    const page = await open(budget());
    await goTo(page, 'Budget');
    const bubble = () => page.find('.me[data-id="3"]', page.byId('msgs'));
    await page.click(page.find('[data-nav="titlemenu"]', page.byId('chattl')));

    await page.click(bubble());

    expect(popover(page)).toBe(false);
  });
});

/** Stands in for the ResizeObserver: `resize` tells every observer of `element` that its size changed. */
function resizing() {
  const observed: Array<{ element: unknown; run: () => void }> = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly run: () => void) {}
      observe(element: unknown) {
        observed.push({ element, run: this.run });
      }
      unobserve() {}
      disconnect() {}
    },
  );
  return (element: FakeElement) => observed.filter((item) => item.element === element).forEach((item) => item.run());
}

describe('renaming in a short window', () => {
  it('scrolls the name field of a row back into view', async () => {
    const resize = resizing();
    const page = await open(budget());
    await openMenu(page);
    await rowAction(page, 'Budget', 'rename');
    const list = page.find('.dlist', drawer(page));
    const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top });
    Object.assign(list, { scrollHeight: 800, clientHeight: 218 });
    list.getBoundingClientRect = () => box(112, 330);
    // The field starts under the list's lower edge and moves as the list scrolls.
    const field = page.find('.ren', list);
    field.getBoundingClientRect = () => box(418 - list.scrollTop, 454 - list.scrollTop);

    resize(drawer(page));

    expect(field.getBoundingClientRect().top).toBeGreaterThanOrEqual(112);
    expect(field.getBoundingClientRect().bottom).toBeLessThanOrEqual(330);
  });
});

describe('a server too busy to answer', () => {
  it('keeps what a chat shows and reads it again', async () => {
    const server = budget();
    let mark = 'm';
    server.serve['/api/chat/changes'] = () => ok({ mark });
    const history = server.history;
    let busy = false;
    server.history = (body) => (busy ? { status: 503, body: { state: 'busy' } } : history(body));
    const page = await open(server);
    await goTo(page, 'Budget');
    busy = true;
    mark = 'n';
    server.rows.c1!.push(row(5, 'user', 'And the fees?'), row(6, 'rais', 'Ten euros.'));

    await vi.advanceTimersByTimeAsync(4000);
    expect(asked(page)).toEqual(['What is the budget?']);

    busy = false;
    await vi.advanceTimersByTimeAsync(8000);
    expect(asked(page)).toEqual(['What is the budget?', 'And the fees?']);
  });

  it('keeps a refused question to be tried again', async () => {
    const server = budget();
    server.send = () => ({ status: 503, body: { state: 'busy' } });
    const page = await open(server);
    await goTo(page, 'Budget');

    await ask(page, 'And the fees?');

    expect(asked(page)).toEqual(['What is the budget?', 'And the fees?']);
    server.send = () => stored(20, 'Ten euros.');
    await page.click(page.find('[data-action="retry"]', page.byId('msgs')));
    expect(bodies(page, SEND).map((body) => body.text)).toEqual(['And the fees?', 'And the fees?']);
    expect(messages(page).at(-1)).toContain('Ten euros.');
  });
});

/** The stored chats Budget and Venue on a server that refuses a deleted one until its restore is answered. */
function deletable() {
  const server = world([chatOf('c1', 'Budget', '2026-03-10T09:00:00.000Z'), chatOf('c2', 'Venue', '2026-03-10T08:00:00.000Z')], {
    c1: [row(3, 'user', 'What is the budget?'), row(4, 'rais', 'It is 400 euros.')],
    c2: [row(5, 'user', 'Which hall?'), row(6, 'rais', 'The blue one.')],
  });
  const gone = new Set<string>();
  const refused: Reply = { status: 403, body: { state: 'not_available' } };
  const history = server.history;
  server.history = (body) => (gone.has(body.conversation as string) ? refused : history(body));
  server.list = () => ok({ conversations: server.conversations.filter((item) => !gone.has(item.id)) });
  server.serve['/api/chat/changes'] = (body) => (gone.has(body.conversation as string) ? refused : ok({ mark: 'm' }));
  server.serve['/api/chat/delete'] = (body) => {
    gone.add(body.conversation as string);
    return ok();
  };
  let waiting: { id: string; answer: ReturnType<typeof held> } | null = null;
  server.serve['/api/chat/restore'] = (body) => {
    waiting = { id: body.conversation as string, answer: held() };
    return waiting.answer.reply;
  };
  /** Answers the restore under way. */
  const restored = async (reply: Reply = ok()): Promise<void> => {
    if (reply.status === 200) gone.delete(waiting!.id);
    await waiting!.answer.finish(reply);
  };
  return Object.assign(server, { restored, refused });
}

const undoDelete = (page: Page) => page.click(page.find('[data-nav="undo"]', page.byId('toastw')));
const retries = (page: Page) => page.byId('msgs').querySelectorAll('[data-action="retry"]').length;

describe('Undo of a deleted chat', () => {
  it('brings the reader back into the chat that was open once the server has restored it', async () => {
    const server = deletable();
    const page = await open(server);
    await goTo(page, 'Budget');
    await titleAction(page, 'delete');

    await undoDelete(page);
    expect(header(page)).toBe('Rais');
    await server.restored();

    expect(header(page)).toBe('Budget');
    expect(asked(page)).toEqual(['What is the budget?']);
    expect(field(page).disabled).toBe(false);
  });

  it('keeps a question refused while its chat was deleted, to be sent again', async () => {
    const server = deletable();
    const running = held();
    server.send = () => running.reply;
    const page = await open(server);
    await goTo(page, 'Budget');
    await ask(page, 'And the fees?');
    await titleAction(page, 'delete');

    await running.finish(server.refused);
    await undoDelete(page);
    await server.restored();

    expect([header(page), asked(page), retries(page)]).toEqual(['Budget', ['What is the budget?', 'And the fees?'], 1]);
    server.send = () => stored(20, 'Ten euros.');
    await page.click(page.find('[data-action="retry"]', page.byId('msgs')));
    expect(messages(page).at(-1)).toContain('Ten euros.');
  });

  it('keeps a chat in the menu when the list is read while its restore is under way', async () => {
    const server = deletable();
    const page = await open(server);
    await openMenu(page);
    await rowAction(page, 'Venue', 'delete');
    await closeMenu(page);
    await undoDelete(page);

    await openMenu(page);

    expect(rowTitles(page)).toEqual(['Budget', 'Venue']);
  });

  it('reads a chat opened before its restore was answered once it is restored', async () => {
    const server = deletable();
    const page = await open(server);
    await openMenu(page);
    await rowAction(page, 'Venue', 'delete');
    await closeMenu(page);
    await undoDelete(page);

    await goTo(page, 'Venue');
    await server.restored();

    expect([header(page), asked(page), field(page).disabled]).toEqual(['Venue', ['Which hall?'], false]);
  });

  it('leaves a chat that could not be restored, also when the reader opened it meanwhile', async () => {
    const server = deletable();
    const page = await open(server);
    await openMenu(page);
    await rowAction(page, 'Venue', 'delete');
    await closeMenu(page);
    await undoDelete(page);
    await goTo(page, 'Venue');

    await server.restored(DOWN);

    expect([header(page), toast(page)]).toEqual(['Rais', 'Chat deleted']);
  });

  it('does not open a chat that was deleted again before its restore was answered', async () => {
    const server = deletable();
    const page = await open(server);
    await goTo(page, 'Budget');
    await titleAction(page, 'delete');
    await undoDelete(page);
    await openMenu(page);
    await rowAction(page, 'Budget', 'delete');
    await closeMenu(page);

    await server.restored();

    expect(header(page)).toBe('Rais');
  });
});

describe('Undo of a delete whose reply is lost', () => {
  const forbidden: Reply = { status: 403, body: { state: 'not_available' } };
  /** Deletes Venue and takes it back before the lost reply is known; `landed` says whether the server deleted it. */
  async function takenBack(server: ReturnType<typeof deletable>, landed: boolean) {
    const reply = held();
    const remove = server.serve['/api/chat/delete']!;
    server.serve['/api/chat/delete'] = (body) => {
      if (landed) void remove(body);
      return reply.reply;
    };
    const page = await open(server);
    await openMenu(page);
    await rowAction(page, 'Venue', 'delete');
    await undoDelete(page);
    return { page, lose: () => reply.finish({ status: 502, body: null }) };
  }

  it('asks for the restore all the same, and the chat stays in the menu', async () => {
    const server = deletable();
    const { page, lose } = await takenBack(server, true);

    await lose();
    expect(bodies(page, '/api/chat/restore')).toEqual([{ initData: 'query_id=TEST', conversation: 'c2' }]);
    await server.restored();
    await closeMenu(page);
    await openMenu(page);

    expect([rowTitles(page), toast(page)]).toEqual([['Budget', 'Venue'], null]);
  });

  it.each([
    ['is refused', forbidden, false],
    ['and the list are not answered', DOWN, true],
  ])('keeps a chat the server never deleted when the restore %s', async (_how, reply, listDown) => {
    const server = deletable();
    const { page, lose } = await takenBack(server, false);

    await lose();
    if (listDown) server.list = () => DOWN;
    await server.restored(reply);

    expect([rowTitles(page), toast(page)]).toEqual([['Budget', 'Venue'], null]);
  });

  it('takes the chat out again when the restore is refused and the list no longer has it', async () => {
    const server = deletable();
    const { page, lose } = await takenBack(server, true);

    await lose();
    await server.restored(forbidden);

    expect([rowTitles(page), toast(page), note(page)]).toEqual([['Budget'], 'Chat deleted', 'That did not work. Try again.']);
  });
});

describe('a new chat whose first question is being answered', () => {
  const forbidden: Reply = { status: 403, body: { state: 'not_available' } };
  /** A server that lists a new chat from its first question on, and answers when the test does; a chat it does not list is refused. */
  function thinking() {
    const server = world();
    const running = new Map<string, ReturnType<typeof held>>();
    server.send = (body) => {
      const id = `n${running.size + 1}`;
      server.conversations = [chatOf(id, `Titled ${String(body.text)}`, `2026-03-10T12:0${running.size}:00.000Z`, { startedBy: body.clientId as string }), ...server.conversations];
      const reply = held();
      running.set(id, reply);
      return reply.reply;
    };
    const stands = (body: Record<string, unknown>): boolean => body.conversation === undefined || server.conversations.some((item) => item.id === body.conversation);
    const { [HISTORY]: history, '/api/chat/changes': changes } = server.serve;
    server.serve[HISTORY] = (body) => (stands(body) ? history!(body) : forbidden);
    server.serve['/api/chat/changes'] = (body) => (stands(body) ? changes!(body) : forbidden);
    return Object.assign(server, {
      finish: (id: string, reply: Reply) => running.get(id)!.finish(reply),
      /** The turn came to nothing, which leaves no chat. */
      drop: () => void (server.conversations = []),
      /** The next question is answered at once, in this chat. */
      answers(id: string) {
        const chat = chatOf(id, 'Titled Hall', '2026-03-10T12:00:00.000Z');
        server.send = () => {
          server.conversations = [chat];
          return stored(20, 'The blue one.', chat);
        };
      },
    });
  }
  const startsWith = async (page: Page, words: string): Promise<void> => {
    await newChat(page);
    await ask(page, words);
  };
  const readList = async (page: Page): Promise<string[]> => {
    await openMenu(page);
    await flush();
    const titles = rowTitles(page);
    await closeMenu(page);
    return titles;
  };

  it('has one row when the list names it before the reply arrives', async () => {
    const server = thinking();
    const page = await open(server);
    await startsWith(page, 'Hall');

    expect(await readList(page)).toEqual(['Titled Hall']);
    expect(asked(page)).toEqual(['Hall']);

    await server.finish('n1', stored(20, 'The blue one.', chatOf('n1', 'Titled Hall', '2026-03-10T12:00:00.000Z')));
    expect(await readList(page)).toEqual(['Titled Hall']);
    expect(messages(page).at(-1)).toContain('The blue one.');
  });

  it('keeps its own question when two are answered at once', async () => {
    const server = thinking();
    const page = await open(server);
    await startsWith(page, 'Hall');
    await startsWith(page, 'Lunch');

    expect(await readList(page)).toEqual(['Titled Lunch', 'Titled Hall']);
    await goTo(page, 'Titled Hall');
    const hall = asked(page);
    await goTo(page, 'Titled Lunch');

    expect([hall, asked(page)]).toEqual([['Hall'], ['Lunch']]);
  });

  it('stays one chat when the listed one is gone with its failed question, and Retry starts it again', async () => {
    const server = thinking();
    const page = await open(server);
    await startsWith(page, 'Hall');
    await readList(page);

    server.drop();
    await server.finish('n1', DOWN);
    await flush();
    expect([asked(page), retries(page), await readList(page)]).toEqual([['Hall'], 1, ['Titled Hall']]);

    // The server has no such chat, so the page no longer asks about it.
    const before = page.requests.length;
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(page.requests.slice(before).filter((request) => (request.body as Record<string, unknown> | undefined)?.conversation === 'n1')).toEqual([]);
    expect([asked(page), retries(page)]).toEqual([['Hall'], 1]);

    server.answers('n1');
    await page.click(page.find('[data-action="retry"]', page.byId('msgs')));

    const [first, second] = bodies(page, SEND);
    expect([second!.new, second!.conversation, second!.clientId === first!.clientId]).toEqual(['chat', undefined, true]);
    expect([messages(page).at(-1)!.includes('The blue one.'), retries(page)]).toEqual([true, 0]);
  });

  it('stays with its Try again when the list named it once after the reply was lost and no longer does', async () => {
    const server = thinking();
    const page = await open(server);
    await startsWith(page, 'Hall');
    const named = server.conversations;
    server.drop();
    await server.finish('n1', DOWN);
    await goToMain(page);
    server.conversations = named;
    server.rows.n1 = [];
    const during = await readList(page);

    server.drop();
    const after = await readList(page);
    await goTo(page, 'Titled Hall');
    await vi.advanceTimersByTimeAsync(8000);
    await flush();

    expect([during, after]).toEqual([['Titled Hall'], ['Titled Hall']]);
    expect([asked(page), retries(page)]).toEqual([['Hall'], 1]);
  });

  it('is found in the list again after its reply was lost, though the server no longer says who started it', async () => {
    const server = thinking();
    const page = await open(server);
    await startsWith(page, 'Hall');
    await readList(page);

    delete server.conversations[0]!.startedBy;
    await server.finish('n1', { status: 0, body: null });
    await flush();

    expect(await readList(page)).toEqual(['Titled Hall']);
  });

  it.each([
    ['has ended', true],
    ['is about to end', false],
  ])('keeps its question after a delete and an Undo when the turn %s without a chat to restore', async (_name, ended) => {
    const server = thinking();
    const page = await open(server);
    await startsWith(page, 'Hall');
    await readList(page);
    await titleAction(page, 'delete');
    server.drop();
    server.restore = () => forbidden;
    const refuse = () => server.finish('n1', forbidden);

    if (ended) await refuse();
    await page.click(page.find('[data-nav="undo"]', page.byId('toastw')));
    if (!ended) await refuse();
    await flush();

    expect([asked(page), retries(page), await readList(page)]).toEqual([['Hall'], 1, ['Titled Hall']]);
    server.answers('n2');
    await page.click(page.find('[data-action="retry"]', page.byId('msgs')));

    const [first, second] = bodies(page, SEND);
    // The server refuses every repeat of the send whose chat was deleted.
    expect([second!.new, second!.text, second!.clientId === first!.clientId]).toEqual(['chat', 'Hall', false]);
    expect(messages(page).at(-1)).toContain('The blue one.');
  });
});

describe('a new chat whose first reply is lost', () => {
  const fair = chatOf('n1', 'Plan for the fair', '2026-03-10T12:00:00.000Z');
  const venue = chatOf('c2', 'Venue', '2026-03-10T12:05:00.000Z', { unread: true });

  /** A server that stores the first question and its answer, and marks a chat seen when its newest rows are read. */
  function lossy(others: Told[] = []) {
    const server = world([...others], { c2: [row(5, 'user', 'Which hall?'), row(6, 'rais', 'The blue one.')] });
    const history = server.history;
    server.history = (body) => {
      const conversation = server.conversations.find((item) => item.id === body.conversation);
      if (conversation !== undefined && body.before === undefined) conversation.unread = false;
      return history(body);
    };
    const running = held();
    server.send = () => running.reply;
    /** The question is stored with its answer, and the reply to the page is lost. */
    const lose = async (page: Page, list?: () => Reply | Promise<Reply>): Promise<void> => {
      const { clientId } = bodies(page, SEND)[0]!;
      server.rows.n1 = [row(20, 'user', 'Help me plan the fair'), row(21, 'rais', 'Start with the hall.')].map((item) => ({ ...item, clientId }));
      server.conversations = [...server.conversations, { ...fair, unread: true }];
      if (list !== undefined) server.list = list;
      await running.finish(DOWN);
    };
    return Object.assign(server, { lose, running });
  }
  const start = async (page: Page) => {
    await newChat(page);
    await ask(page, 'Help me plan the fair');
  };
  const listed = async (page: Page): Promise<string[]> => {
    await openMenu(page);
    // The look through the newest chats takes a few calls of its own.
    await flush();
    return rowTitles(page);
  };

  it('shows the answer in one chat of one row', async () => {
    const server = lossy();
    const page = await open(server);
    await start(page);

    await server.lose(page);
    // The look through the newest chats takes a few calls of its own.
    await flush();

    expect([header(page), asked(page), retries(page)]).toEqual(['Plan for the fair', ['Help me plan the fair'], 0]);
    expect(messages(page).at(-1)).toContain('Start with the hall.');
    expect(await listed(page)).toEqual(['Plan for the fair']);
  });

  it('is marked as answered, and listed once, when the reader is elsewhere as the reply is lost', async () => {
    const server = lossy();
    const page = await open(server);
    await start(page);
    await goToMain(page);

    await server.lose(page);
    await flush();

    expect(menuName(page)).toBe('Open history, new reply');
    expect(await listed(page)).toEqual(['Plan for the fair']);
  });

  it('is looked for again when the menu is opened, after a list that could not be read', async () => {
    const server = lossy();
    const page = await open(server);
    await start(page);
    await goToMain(page);
    const list = server.list;
    await server.lose(page, () => DOWN);
    server.list = list;

    expect(await listed(page)).toEqual(['Plan for the fair']);
  });

  it('leaves the other chats it looked through marked as new', async () => {
    const server = lossy([{ ...venue }]);
    const page = await open(server);
    await start(page);

    await server.lose(page);
    await openMenu(page);

    expect([header(page), newMarks(page)]).toEqual(['Plan for the fair', ['Venue']]);
  });

  it('reads a chat that does not hold the question once, however long it waits', async () => {
    const server = lossy([{ ...venue }]);
    const page = await open(server);
    await start(page);

    // Nothing was stored.
    await server.running.finish(DOWN);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(bodies(page, HISTORY).filter((body) => body.conversation === 'c2')).toHaveLength(1);
    expect(retries(page)).toBe(1);
  });

  /** The page after the first question was lost, while the look for its chat waits for the list. */
  const sought = async (store: boolean) => {
    const server = lossy();
    const page = await open(server, { finePointer: true });
    await start(page);
    const list = server.list;
    const reading = held();
    if (store) await server.lose(page, () => reading.reply);
    else {
      server.list = () => reading.reply;
      await server.running.finish(DOWN);
    }
    server.send = () => stored(30, 'Noted.', store ? fair : chatOf('n2', 'Parking', '2026-03-10T12:10:00.000Z'));
    const ends = async (reply?: Reply) => {
      server.list = list;
      await reading.finish(reply ?? (await list()));
      await flush();
    };
    return { server, page, ends };
  };
  const sendOn = (page: Page) => page.byId('go').classList.contains('on');
  /** The sends after the first: the words, and the chat they name. */
  const later = (page: Page) => bodies(page, SEND).slice(1).map((body) => [body.text, body.conversation ?? body.new]);

  it('holds a second question in the field while that chat is looked for, and sends it there once it is found', async () => {
    const { page, ends } = await sought(true);

    await ask(page, 'And parking?');
    fire(field(page), 'keydown', { key: 'Enter' });
    await flush();
    const during = [sendOn(page), field(page).value, later(page)];
    await ends();
    const free = sendOn(page);
    fire(field(page), 'keydown', { key: 'Enter' });
    await flush();

    expect(during).toEqual([false, 'And parking?', []]);
    expect([free, later(page), field(page).value]).toEqual([true, [['And parking?', 'n1']], '']);
  });

  it('lets a second question go once no chat was found', async () => {
    const { page, ends } = await sought(false);
    await page.type(field(page), 'And parking?');
    const during = sendOn(page);

    await ends();
    const free = sendOn(page);
    await page.click(page.byId('go'));

    expect([during, free, later(page)]).toEqual([false, true, [['And parking?', 'chat']]]);
  });

  it('goes on holding a second question after a list the server was too busy for, until the next check', async () => {
    const { page, ends } = await sought(true);
    await page.type(field(page), 'And parking?');

    await ends({ status: 503, body: { state: 'busy' } });
    const busy = sendOn(page);
    await vi.advanceTimersByTimeAsync(4000);
    await flush();
    const free = sendOn(page);
    await page.click(page.byId('go'));

    expect([busy, free, later(page)]).toEqual([false, true, [['And parking?', 'n1']]]);
  });

  it('can be tried again under its own id while its chat is looked for', async () => {
    const { page } = await sought(false);

    await page.click(page.find('[data-action="retry"]', page.byId('msgs')));

    const [first, second] = bodies(page, SEND);
    expect([second!.text, second!.new, second!.clientId === first!.clientId]).toEqual(['Help me plan the fair', 'chat', true]);
  });

  /** Try again on the card of a question whose answer broke: whether it takes a tap, null with no card. */
  const cardTakes = (page: Page): boolean | null => {
    const button = page.byId('msgs').querySelector('.kard.err button');
    return button === null ? null : !button.disabled;
  };

  it('has its error card give way to the stored question once its chat is found', async () => {
    const { page, ends } = await sought(true);
    const during = cardTakes(page);

    await ends();

    expect([during, cardTakes(page), page.byId('msgs').querySelectorAll('.me').length]).toEqual([true, null, 1]);
  });

  it('asks the server for no list after a question it refused', async () => {
    const server = lossy();
    const page = await open(server);
    await start(page);
    const before = bodies(page, LIST).length;

    await server.running.finish({ status: 429, body: { state: 'limited' } });
    await vi.advanceTimersByTimeAsync(8000);

    expect(bodies(page, LIST)).toHaveLength(before);
  });
});

/**
 * A window of this size. The harness's `matchMedia` knows pointers and motion only, so what asks for a width or a height
 * is answered here, and a change of size is told to who listens.
 */
function windowOf(width: number, height: number) {
  const size: Record<string, number> = { width, height };
  const heard: Array<() => void> = [];
  const stub = vi.stubGlobal.bind(vi);
  const spy = vi.spyOn(vi, 'stubGlobal').mockImplementation((name, value) => {
    if (name !== 'matchMedia') return stub(name, value);
    const rest = value as (query: string) => object;
    return stub(name, (query: string) => {
      const limits = [...query.matchAll(/min-(width|height): (\d+)px/g)];
      if (limits.length === 0) return rest(query);
      return {
        get matches() {
          return limits.every(([, side, least]) => size[side!]! >= Number(least));
        },
        addEventListener: (_type: string, listener: () => void) => heard.push(listener),
      };
    });
  });
  onTestFinished(() => spy.mockRestore());
  return {
    async resize(toWidth: number, toHeight: number): Promise<void> {
      Object.assign(size, { width: toWidth, height: toHeight });
      for (const listener of heard) listener();
      await flush();
    },
  };
}

describe('the menu beside the chat on a wide window', () => {
  const budget = () => world([chatOf('c1', 'Budget', '2026-03-10T09:30:00.000Z')], { c1: [row(3, 'user', 'What is left?'), row(4, 'rais', 'Two hundred euros.')] });
  const toggle = (page: Page) => [page.byId('menubtn').getAttribute('aria-label'), page.byId('menubtn').getAttribute('aria-expanded')];
  /** The parts of the page as Tab meets them. */
  const order = (page: Page) => page.byId('root').children.map((node) => node.id).filter((id) => ['menubtn', 'newchat', 'drawer', 'pane'].includes(id));

  it('stands open from the start, with nothing on the page inert', async () => {
    windowOf(872, 600);
    const page = await open(budget());

    expect([menuOpen(page), rowTitles(page)]).toEqual([true, ['Budget']]);
    expect(toggle(page)).toEqual(['Hide menu', 'true']);
    expect(page.byId('navscrim').hidden).toBe(true);
    expect(['stage', 'composer', 'drawer'].map((id) => Boolean(page.byId(id).inert))).toEqual([false, false, false]);
    expect(order(page)).toEqual(['menubtn', 'newchat', 'drawer', 'pane']);
  });

  it('stays open when a chat is chosen, and marks its row', async () => {
    windowOf(1440, 900);
    const page = await open(budget());

    await page.click(inRow(page, 'Budget'));

    expect(page.byId('msgs').textContent).toContain('Two hundred euros.');
    expect(menuOpen(page)).toBe(true);
    expect(inRow(page, 'Budget').getAttribute('aria-current')).toBe('page');
  });

  it('stays hidden after a reload once its button hid it', async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
    windowOf(1440, 900);
    const first = await open(budget());

    await first.click(first.byId('menubtn'));
    expect([menuOpen(first), ...toggle(first), kept.get('rais.menu')]).toEqual([false, 'Show menu', 'false', 'closed']);

    const second = await open(budget());
    expect([menuOpen(second), ...toggle(second)]).toEqual([false, 'Show menu', 'false']);
  });

  it('keeps the pop-up of selected words inside the chat, clear of the menu', async () => {
    windowOf(872, 600);
    const page = await open(budget());
    await page.click(inRow(page, 'Budget'));
    page.byId('msgs').getBoundingClientRect = () => ({ top: 0, bottom: 600, left: 312, right: 872, width: 560, height: 600 });
    const node = page.byId('msgs').querySelector('.ai[data-id="4"] p')!.childNodes[0]!;
    const select = async (words: string, right: number) => {
      const range = { startContainer: node, endContainer: node, cloneRange: () => range, getBoundingClientRect: () => ({ top: 100, bottom: 120, left: right - 6, right }) };
      Object.assign(page.doc, { getSelection: () => ({ rangeCount: 1, isCollapsed: false, toString: () => words, getRangeAt: () => range }) });
      fire(page.doc.body, 'selectionchange');
      await flush();
      return page.byId('msgs').querySelector('.qpop')!.style.left;
    };

    expect([await select('Two', 318), await select('euros', 2000)]).toEqual(['320px', '864px']);
  });

  it('closes when the window passes under 872 px of width or 600 px of height, and what is written stays', async () => {
    const screen = windowOf(872, 600);
    const page = await open(budget());
    page.byId('text').value = 'Half a question';

    await screen.resize(871, 600);
    expect([menuOpen(page), ...toggle(page)]).toEqual([false, 'Open history', 'false']);
    expect(page.byId('text').value).toBe('Half a question');
    expect(order(page)).toEqual(['pane', 'drawer']);

    await screen.resize(872, 600);
    expect(menuOpen(page)).toBe(true);

    await screen.resize(872, 599);
    expect([menuOpen(page), page.byId('navscrim').hidden]).toEqual([false, true]);
  });
});
