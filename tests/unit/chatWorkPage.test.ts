import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// The card of an answer being made, on the real page over a server that answers when the test says so. The clock is
// faked, so the page's checks run when a test lets time pass.

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const CHANGES = '/api/chat/changes';
const SEND = '/api/chat/send';
const TRIP = 'trip';

const row = (id: number, role: 'user' | 'rais', markdown: string): { id: number; role: 'user' | 'rais'; at: string; markdown: string; clientId?: string } => ({ id, role, at: new Date(Date.UTC(2026, 2, 10, 9, 0, id)).toISOString(), markdown });
const stepsNamed = (...texts: string[]) => texts.map((text, at) => ({ id: String(at + 1), text, state: at === 0 ? 'running' : 'waiting' }));
const workOf = (verb: string, ...texts: string[]) => ({ verb, startedAt: '2026-03-10T10:00:00.000Z', ...(texts.length === 0 ? {} : { steps: stepsNamed(...texts) }) });

/** A reply a test gives when it wants to. */
function held() {
  let finish!: (reply: Reply) => void;
  const reply = new Promise<Reply>((resolve) => (finish = resolve));
  return {
    reply,
    async finish(value: Reply): Promise<void> {
      finish(value);
      await flush();
    },
  };
}

const answer = (id: number, markdown: string): Reply => ok({ question: { id, at: '2026-03-10T10:00:01.000Z' }, answer: { id: id + 1, at: '2026-03-10T10:00:02.000Z', markdown } });

function world() {
  const server = {
    rows: { main: [row(1, 'user', 'Who approves leave?'), row(2, 'rais', 'Your line manager.')], [TRIP]: [row(5, 'user', 'When do we sail?'), row(6, 'rais', 'On Friday.')] } as Record<string, ReturnType<typeof row>[]>,
    mark: 'm1',
    /** The work a check shows, by conversation; a chat without an id goes by the client id of its send. */
    work: {} as Record<string, unknown>,
    /** Set to answer every check with this. */
    check: null as Reply | null,
    /** The reply of each send, by conversation. */
    sends: {} as Record<string, ReturnType<typeof held>>,
    /** When each check was made, after the page opened. */
    checks: [] as number[],
    /** The body of each check, without the sign-in. */
    asked: [] as Record<string, unknown>[],
    opened: Date.now(),
  };
  const of = (body: Record<string, unknown>): string => (body.conversation as string | undefined) ?? (body.new === undefined ? 'main' : 'new');
  const shown = (key: string) => (server.work[key] === undefined ? {} : { answering: true, work: server.work[key] });
  const serve = {
    [CHANGES]: (body: Record<string, unknown>): Reply => {
      server.checks.push(Date.now() - server.opened);
      const { initData: _signIn, ...rest } = body;
      server.asked.push(rest);
      if (server.check !== null) return server.check;
      const key = body.clientId === undefined ? of(body) : 'new';
      return ok({ mark: server.mark, ...shown(key) });
    },
    '/api/chat/history': (body: Record<string, unknown>): Reply => {
      const id = of(body);
      // The first page of a read tells of the work as a check does.
      return ok({ rows: server.rows[id] ?? [], mark: server.mark, ...shown(id), ...(id === TRIP ? { conversation: { id: TRIP, kind: 'chat', title: 'Harbour trip', at: '2026-03-10T09:00:00.000Z' } } : {}) });
    },
    [SEND]: (body: Record<string, unknown>): Promise<Reply> => {
      const send = held();
      server.sends[of(body)] = send;
      return send.reply;
    },
    '/api/chat/conversations': (): Reply => ok({ conversations: [{ id: TRIP, kind: 'chat', title: 'Harbour trip', at: '2026-03-10T09:00:00.000Z' }] }),
    '/api/chat/unload': (): Reply => ok({ state: 'unloaded' }),
  };
  return Object.assign(server, { serve });
}

type World = ReturnType<typeof world>;

const open = (server: World): Promise<Page> => openPage('index.html', { serve: server.serve });

const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

async function ask(page: Page, value: string): Promise<void> {
  await page.type(page.byId('text'), value);
  await page.click(page.byId('go'));
}

const card = (page: Page): FakeElement | null => page.byId('msgs').querySelector('.turn');
const verb = (page: Page): string | undefined => card(page)?.querySelector('.v')?.textContent;
const listed = (page: Page): string[] => card(page)?.querySelectorAll('.st').map((node) => node.textContent) ?? [];
const head = (page: Page): FakeElement => page.find('.phead', page.byId('msgs'));

async function goTo(page: Page, title: 'Harbour trip' | 'main'): Promise<void> {
  await page.click(page.byId('menubtn'));
  const drawer = page.byId('drawer');
  if (title === 'main') return page.click(page.find('[data-nav="main"]', drawer));
  const found = drawer.querySelectorAll('.trow').find((node) => node.querySelector('.rt')?.textContent === title);
  await page.click(found!.querySelector('[data-nav="open"]')!);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the card of an answer being made', () => {
  it('has the page check every second and a half while the answer is made, and every four seconds after it', async () => {
    const server = world();
    const page = await open(server);
    server.work.main = workOf('Thinking it over');

    await ask(page, 'What is left?');
    await pass(4500);
    expect(server.checks).toEqual([1500, 3000, 4500]);

    delete server.work.main;
    await server.sends.main!.finish(answer(20, 'Two things.'));
    await pass(9500);

    // The answer is followed at once by one check, which reads its cards; the ones after it are four seconds apart.
    expect(server.checks).toEqual([1500, 3000, 4500, 4500, 8500, 12_500]);
  });

  it('asks about a chat that has no id yet by the client id of its send, and shows the work of that', async () => {
    const server = world();
    const page = await open(server);
    await page.click(page.byId('newchat'));
    server.work.new = workOf('Looking it up', 'Read the calendar', 'Look up the team', 'Read the tasks');

    await ask(page, 'Plan the regatta');
    await pass(1500);

    const sent = page.requests.find((request) => request.path === SEND)!.body as { clientId: string };
    expect(server.asked).toEqual([{ clientId: sent.clientId }]);
    expect([verb(page), listed(page)]).toEqual(['Looking it up', ['Read the calendar', 'Look up the team', 'Read the tasks']]);
  });

  it.each([
    ['its send fails', (server: World) => server.sends.main!.finish({ status: 500, body: null })],
    ['the server is too busy for its send', (server: World) => server.sends.main!.finish({ status: 503, body: { state: 'busy' } })],
    [
      'a check says the chat was removed',
      (server: World) => {
        server.check = { status: 410, body: { state: 'removed' } };
        return pass(1500);
      },
    ],
  ])('leaves when %s', async (_name, end) => {
    const server = world();
    const page = await open(server);
    server.work.main = workOf('Thinking it over', 'Read the calendar', 'Look up the team', 'Read the tasks');
    await ask(page, 'What is left?');
    await pass(1500);
    expect(listed(page)).toHaveLength(3);

    await end(server);

    expect(page.byId('msgs').querySelectorAll('.think').length).toBe(0);
    expect(page.byId('root').classList.contains('thinking')).toBe(false);
  });

  it('is the one of the conversation on screen, as it was left, after a switch and back', async () => {
    const server = world();
    const page = await open(server);
    server.work.main = workOf('Reading the notes', 'Read the calendar', 'Look up the team', 'Read the tasks');
    server.work[TRIP] = workOf('Checking the harbour', 'Read the tides', 'Look up the boats', 'Read the crew list');
    await ask(page, 'What is left?');
    await pass(1500);
    await page.click(head(page));
    expect(head(page).getAttribute('aria-expanded')).toBe('false');

    await goTo(page, 'Harbour trip');
    await ask(page, 'And the boats?');
    await pass(1500);
    expect([verb(page), listed(page), head(page).getAttribute('aria-expanded')]).toEqual(['Checking the harbour', ['Read the tides', 'Look up the boats', 'Read the crew list'], 'true']);

    await goTo(page, 'main');

    expect([verb(page), listed(page), head(page).getAttribute('aria-expanded')]).toEqual(['Reading the notes', ['Read the calendar', 'Look up the team', 'Read the tasks'], 'false']);
    expect(page.byId('msgs').querySelectorAll('.turn')).toHaveLength(1);
  });

  it('keeps the focus on it when the list around it is drawn again', async () => {
    const server = world();
    const page = await open(server);
    const msgs = page.byId('msgs');
    // As a browser does, a list that is taken apart loses the focus that was inside it, even for nodes that come back.
    let drawn = 0;
    const replace = msgs.replaceChildren.bind(msgs);
    msgs.replaceChildren = (...nodes) => {
      drawn += 1;
      if (msgs.contains(page.doc.activeElement)) page.doc.activeElement = page.doc.body;
      replace(...nodes);
    };
    server.work.main = workOf('Reading the notes', 'Read the calendar', 'Look up the team', 'Read the tasks');
    await ask(page, 'What is left?');
    await pass(1500);
    const button = head(page);
    button.focus();
    const before = drawn;

    server.rows.main = [row(1, 'user', 'Who approves leave?'), row(2, 'rais', 'Your line manager, or the deputy.')];
    server.mark = 'm2';
    await pass(1500);

    expect(msgs.textContent).toContain('or the deputy');
    // The list keeps its rows, so nothing is taken apart.
    expect(drawn - before).toBe(0);
    // Compared as booleans: a failed comparison of two nodes of the fake DOM cannot be printed.
    expect([head(page) === button, page.doc.activeElement === button]).toEqual([true, true]);
  });

  it('stays the same card as it folds over the answer, also when the list is drawn again', async () => {
    const server = world();
    const page = await open(server);
    server.work.main = workOf('Reading the notes', 'Read the calendar', 'Look up the team', 'Read the tasks');
    await ask(page, 'What is left?');
    await pass(1500);
    const made = card(page);

    delete server.work.main;
    server.mark = 'm2';
    const step = (id: string, text: string) => ({ id, text, state: 'done' });
    await server.sends.main!.finish(ok({ question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Two tasks.' }, steps: [step('1', 'Read the calendar'), step('2', 'Look up the team'), step('3', 'Read the tasks')] }));
    server.rows.main = [row(1, 'user', 'Who approves leave?'), row(2, 'rais', 'Your line manager, or the deputy.'), row(20, 'user', 'What is left?'), row(21, 'rais', 'Two tasks.')];
    server.mark = 'm3';
    await pass(5000);

    const msgs = page.byId('msgs');
    expect(msgs.textContent).toContain('or the deputy');
    expect(msgs.querySelectorAll('.turn').map((node) => [node === made, node.querySelector('.sum')?.textContent, node.nextElementSibling?.getAttribute('data-id')])).toEqual([[true, '3 steps', '21']]);
  });

  it('puts the cards of an answer shown in part under its button', async () => {
    const server = world();
    server.rows.main = [row(1, 'user', 'Plan the week'), Object.assign(row(2, 'rais', 'Create a task'), { card: true }), Object.assign(row(3, 'rais', 'The short of it.'), { pageId: 'p'.repeat(22), thread: 'button' })];
    const base = server.serve['/api/chat/history'];
    server.serve['/api/chat/history'] = (body) => {
      const read = base(body);
      return { ...read, body: { ...(read.body as object), cards: [{ id: 'c1', messageId: 2, kind: 'create_issue', title: 'Create a task', lines: ['Book the hall'], state: 'waiting', doAll: true }] } };
    };

    const page = await open(server);

    const order = page.byId('msgs').querySelectorAll('.ai, .open, .kard').map((node) => node.className.split(' ')[0]);
    expect(order).toEqual(['ai', 'open', 'kard']);
  });
});

/** What a screen reader hears of the mark on each message of the person, '' for a time alone. */
const marks = (page: Page): string[] => page.byId('msgs').querySelectorAll('.rcpt').map((node) => node.getAttribute('aria-label')!.split(', ')[1] ?? '');

describe('the check marks on a message of the person', () => {
  /** The server has stored the question of the page that is under way. */
  const store = (server: ReturnType<typeof world>, page: Page): void => {
    const { clientId } = page.requests.find((request) => request.path === SEND)!.body as { clientId: string };
    server.rows.main = [...(server.rows.main ?? []), { ...row(60, 'user', 'What is left?'), clientId }];
    server.check = ok({ mark: 'm-stored', answering: true });
  };

  it('has none on its way, also while an earlier turn of the chat is at work, one once the server has it and two once Rais is at work on it', async () => {
    const server = world();
    const page = await open(server);
    const seen: string[][] = [];

    server.work.main = workOf('Answering in Telegram');
    await ask(page, 'What is left?');
    await pass(1500);
    expect(card(page)!.textContent).toContain('Answering in Telegram');
    seen.push(marks(page));
    delete server.work.main;
    store(server, page);
    await pass(1500);
    seen.push(marks(page));
    server.check = null;
    server.work.main = workOf('Thinking it over');
    await pass(1500);
    seen.push(marks(page));

    expect(seen).toEqual([['read', ''], ['read', 'sent'], ['read', 'read']]);
  });

  it('keeps two when the send breaks after Rais had started on it', async () => {
    const server = world();
    const page = await open(server);
    await ask(page, 'What is left?');
    store(server, page);
    await pass(1500);
    server.check = null;
    server.work.main = workOf('Thinking it over');
    await pass(1500);

    delete server.work.main;
    await server.sends.main!.finish({ status: 500, body: null });

    expect(marks(page)).toEqual(['read', 'read']);
  });

  it('keeps two when work shows up only after the message stood there as read', async () => {
    const server = world();
    server.rows.main = [row(1, 'user', 'Who approves leave?')];
    const page = await open(server);
    expect(marks(page)).toEqual(['read']);

    server.check = ok({ mark: 'm1', answering: true });
    await pass(4000);

    expect([card(page) !== null, marks(page)]).toEqual([true, ['read']]);
  });

  it('gives a message that was not sent neither a time nor a mark', async () => {
    const server = world();
    const page = await open(server);
    await ask(page, 'What is left?');

    await server.sends.main!.finish({ status: 503, body: { state: 'busy' } });

    const unsent = page.find('.mw .me', page.byId('msgs'));
    expect([unsent.textContent, unsent.querySelector('.rcpt') !== null, marks(page)]).toEqual(['What is left?', false, ['read']]);
  });
});

describe('his face at the top of the chat', () => {
  const header = (page: Page): FakeElement => page.byId('chathdr');
  const stands = (page: Page): string => (header(page).classList.contains('big') ? 'large' : 'folded');
  const picture = (page: Page): string => (page.byId('face').classList.contains('look') ? 'look' : 'rest');

  /** Puts the list this far from its top, as a finger would. */
  async function scrollTo(page: Page, top: number): Promise<void> {
    const msgs = page.byId('msgs');
    Object.assign(msgs, { scrollHeight: 2000, clientHeight: 600 });
    msgs.scrollTop = top;
    fire(msgs, 'scroll');
    await flush();
  }

  it('is folded while messages run under it or the keyboard is up, and large at the top of the chat and while he works', async () => {
    const server = world();
    const page = await open(server);
    const seen: string[] = [];

    for (const top of [0, 24, 25, 9, 8]) {
      await scrollTo(page, top);
      seen.push(`${top} ${stands(page)}`);
    }
    await scrollTo(page, 300);
    server.work.main = workOf('Thinking it over');
    await ask(page, 'What is left?');
    await scrollTo(page, 300);
    seen.push(`working ${stands(page)}`);
    // The keyboard takes its share of the window while the field is in use.
    page.byId('text').focus();
    Object.assign(page.doc.documentElement, { clientHeight: 416 });
    fire(page.byId('text'), 'focusin');
    await flush();
    seen.push(`keyboard ${stands(page)}`);

    expect(seen).toEqual(['0 large', '24 large', '25 folded', '9 folded', '8 large', 'working large', 'keyboard folded']);
  });

  it('stands over the name of a chat of its own only while he works, and in a chat nothing was said in', async () => {
    const server = world();
    const page = await open(server);
    const there = (): boolean => header(page).classList.contains('faced');

    await goTo(page, 'Harbour trip');
    const seen = [there()];
    await ask(page, 'And the boats?');
    seen.push(there());
    await server.sends[TRIP]!.finish(answer(20, 'Two boats.'));
    seen.push(there());
    await page.click(page.byId('newchat'));
    seen.push(there());

    expect(seen).toEqual([false, true, false, true]);
  });

  it('shows him looking while a tool runs, and each picture for at least 1.2 seconds', async () => {
    const server = world();
    const page = await open(server);
    server.work.main = { ...workOf('Looking it up'), tool: true };
    await ask(page, 'What is left?');
    expect(picture(page)).toBe('rest');

    await pass(1500);
    expect(picture(page)).toBe('look');

    // The check at 3000 ms brings news that the tool has ended, 1500 ms after the glass came up: it goes at once.
    server.work.main = workOf('Putting it together');
    await pass(1500);
    expect(picture(page)).toBe('rest');

    // A tool again at 4500 ms, and the answer 200 ms after the glass came up: it stays its 1.2 seconds.
    server.work.main = { ...workOf('Looking again'), tool: true };
    await pass(1500);
    await pass(200);
    delete server.work.main;
    await server.sends.main!.finish(answer(20, 'Two tasks.'));
    await pass(999);
    expect(picture(page)).toBe('look');
    await pass(1);
    expect(picture(page)).toBe('rest');
  });

  it('shows him at rest again once the server is out of reach', async () => {
    const server = world();
    const page = await open(server);
    server.work.main = { ...workOf('Looking it up'), tool: true };
    await ask(page, 'What is left?');
    await pass(1500);
    expect(picture(page)).toBe('look');

    server.check = { status: 0, body: null };
    await pass(1500);

    expect([picture(page), verb(page)]).toEqual(['rest', 'Looking it up']);
  });
});
