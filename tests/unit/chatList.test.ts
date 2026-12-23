import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { FakeElement, fire } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// The message list keeps its nodes from draw to draw and moves the rows in view. The real page runs over a small layout:
// a message is 100 px high, the view 300 px, and a row that is moved down stretches the list as it does in a browser.

interface Row {
  id: number;
  role: 'user' | 'rais';
  at: string;
  markdown: string;
  whole?: string;
  thread?: 'button' | 'offer';
  card?: true;
}

const at = (second: number): string => new Date(Date.UTC(2026, 2, 10, 9, 0, second)).toISOString();
const q = (id: number, markdown: string): Row => ({ id, role: 'user', at: at(id), markdown });
const a = (id: number, markdown: string): Row => ({ id, role: 'rais', at: at(id), markdown });
const ok = (body: unknown = {}): Reply => ({ status: 200, body });

const VIEW = 300;
const HEIGHTS: Record<string, number> = { turn: 100, me: 100, ai: 100, mrow: 100, mw: 100, broke: 200, ans: 60, acts: 40, ts: 20 };
const isList = (node: FakeElement | null): boolean => node?.id === 'msgs';
/** The row under an answer: with the actions it is one line of 40; the button into a thread alone is 34, and nothing while it is hidden. */
const buttonOf = (node: FakeElement): number => (node.className === 'foot acts' ? 40 : node.className === 'foot' && node.querySelector('button.open')?.hidden === false ? 34 : 0);
/** Each open part of a card adds 60 to it. */
const partsOf = (node: FakeElement): number => (node.className.split(' ')[0] === 'turn' ? node.querySelectorAll('.stw, .whyt, .rows').filter((part) => !part.hidden).length * 60 : 0);
/** An answer that says so is 400 px high, more than the view. */
const LONG = 'A long answer.';
const heightOf = (node: FakeElement): number => (HEIGHTS[node.className.split(' ')[0] ?? ''] ?? 0) + buttonOf(node) + partsOf(node) + (node.className.split(' ')[0] === 'ai' && node.textContent.includes(LONG) ? 300 : 0);
const topOf = (node: FakeElement): number => {
  const siblings = node.parentElement?.children ?? [];
  return siblings.slice(0, siblings.indexOf(node)).reduce((sum, one) => sum + heightOf(one), 0);
};

interface Move {
  node: FakeElement;
  frames: Array<Record<string, unknown>>;
  timing: { duration: number; delay?: number };
  running: boolean;
  /** How far it is: 0 while it waits for its start, 0.5 in the middle. */
  at: number;
  run: { onfinish: (() => void) | null; oncancel: (() => void) | null };
}
/** Every animation a script has started since the page opened. */
let moves: Move[] = [];
const slides = () => moves.filter(({ frames }) => frames.some((frame) => 'transform' in frame));
const startOf = ({ frames }: Move): number => Number(/translateY\((-?[\d.]+)px\)/.exec(String(frames[0]?.transform))?.[1] ?? 0);

function layout(node: FakeElement): number | undefined {
  // The words of a message are as high as their lines, 20 px each, as the page's line height.
  if (node.tagName === 'P') return (node.querySelectorAll('br').length + node.textContent.split('\n').length) * 20;
  if (!isList(node)) return isList(node.parentElement) ? heightOf(node) : undefined;
  const low = slides()
    .filter((move) => move.running && move.node.parentElement === node && move.node.style.getPropertyValue('transform') !== 'none')
    .map((move) => topOf(move.node) + heightOf(move.node) + startOf(move));
  return Math.max(node.children.reduce((sum, one) => sum + heightOf(one), 0), ...low);
}

const ADDED = ['offsetTop', 'offsetLeft', 'animate', 'getBoundingClientRect'] as const;
const kept = new Map(ADDED.map((name) => [name, Object.getOwnPropertyDescriptor(FakeElement.prototype, name)]));

function addLayout(): void {
  const rect = function (this: FakeElement) {
    const row = isList(this.parentElement) ? this : this.parentElement;
    const list = row?.parentElement ?? null;
    if (row === null || list === null || !isList(list)) return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
    const top = topOf(row) - list.scrollTop;
    return { top, left: 0, right: 0, bottom: top + heightOf(row), width: 0, height: heightOf(row) };
  };
  const animate = function (this: FakeElement, frames: Move['frames'], timing: Move['timing']) {
    const run = { effect: { getComputedTiming: () => ({ progress: move.at }) }, onfinish: null, oncancel: null, finished: Promise.resolve(), cancel: () => {
      if (!move.running) return;
      move.running = false;
      run.oncancel?.();
    } } as Move['run'] & { cancel(): void };
    const move: Move = { node: this, frames, timing, running: true, at: 0, run };
    moves.push(move);
    return run;
  };
  Object.defineProperties(FakeElement.prototype, {
    offsetTop: { configurable: true, get: function (this: FakeElement) { return topOf(this); } },
    offsetLeft: { configurable: true, value: 0 },
    animate: { configurable: true, value: animate },
    getBoundingClientRect: { configurable: true, value: rect },
  });
}

/** The page over a server whose rows a test may change, with the list at its end. */
async function open(rows: Row[], { reduced = false, other = [] as Row[], cards = [] as object[] } = {}) {
  const server = { rows, cards, conversations: [SEPARATE] as object[], work: undefined as object | undefined, send: (_body: Record<string, unknown>): Reply | Promise<Reply> => new Promise(() => undefined) };
  const page = await openPage('index.html', {
    layout,
    serve: {
      '/api/chat/changes': () => ok({ mark: JSON.stringify(server.rows), ...(server.work === undefined ? {} : { answering: true, work: server.work }), cards: server.cards }),
      '/api/chat/history': (body) => {
        if (body.conversation === 'c1') return ok({ rows: other, mark: 'c1', conversation: SEPARATE });
        return ok({ rows: body.before === undefined ? server.rows : [], mark: JSON.stringify(server.rows), cards: server.cards });
      },
      '/api/chat/conversations': () => ok({ conversations: server.conversations }),
      '/api/chat/send': (body) => server.send(body),
      '/api/chat/confirm': (body) => ok({ cards: [{ id: body.own ?? (body.cards as string[])[0], state: 'done' }] }),
      '/api/chat/react': (body) => ok({ reaction: body.emoji }),
    },
  });
  if (reduced) vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }));
  const msgs = page.byId('msgs');
  msgs.clientHeight = VIEW;
  scrollTo(page, 100_000);
  moves = [];
  return { page, server, msgs };
}
const SEPARATE = { id: 'c1', kind: 'chat', title: 'Budget', at: '2026-03-10T09:30:00.000Z' };

function scrollTo(page: Page, top: number): void {
  page.byId('msgs').scrollTop = top;
  fire(page.byId('msgs'), 'scroll');
}
/** Lets the page's next check for news run. */
const news = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(4000);
  await flush();
};
const send = async (page: Page, value: string): Promise<void> => {
  await page.type(page.byId('text'), value);
  await page.click(page.byId('go'));
};
/** Brings everything on its way to its place, and forgets it. */
const arrive = (): void => {
  for (const move of moves.splice(0)) {
    if (move.running) move.run.onfinish?.();
    move.running = false;
  }
};
const arriveOne = (move: Move): void => {
  move.running = false;
  move.run.onfinish?.();
};
/** The question was not taken. */
const DOWN: Reply = { status: 503, body: null };
const answered = (id: number, markdown: string): Reply => ok({ question: { id, at: at(id) }, answer: { id: id + 1, at: at(id + 1), markdown } });
/** The bubble of a question sent here, by its words. */
const asked = (page: Page, words: string): FakeElement => page.byId('msgs').querySelectorAll('.me').find((node) => node.querySelector('p')?.textContent === words)!;
const tryAgain = (page: Page): FakeElement[] => page.byId('msgs').querySelectorAll('[data-action="retry"]');
const bubble = (page: Page, id: number): FakeElement => page.find(`.me[data-id="${id}"], .ai[data-id="${id}"]`, page.byId('msgs'));
const texts = (page: Page): string[] => page.byId('msgs').querySelectorAll('.me, .ai, .think').map((node) => node.querySelector('p')?.textContent ?? '');

const FOUR = [q(1, 'One?'), a(2, 'First.'), q(3, 'Two?'), a(4, 'Second.')];
const EIGHT = [...FOUR, q(5, 'Three?'), a(6, 'Third.'), q(7, 'Four?'), a(8, 'Fourth.')];

beforeEach(() => {
  vi.stubEnv('TZ', 'UTC');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T09:01:00.000Z'));
  moves = [];
  addLayout();
});

afterEach(() => {
  for (const [name, descriptor] of kept) {
    if (descriptor === undefined) Reflect.deleteProperty(FakeElement.prototype, name);
    else Object.defineProperty(FakeElement.prototype, name, descriptor);
  }
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the message list: its nodes', () => {
  it('leaves the focus on a link in an answer when news arrives', async () => {
    const rows = [q(1, 'One?'), a(2, 'See [the rules](https://example.org/rules).'), q(3, 'Two?'), a(4, 'Second.')];
    const { page, server, msgs } = await open(rows);
    page.find('a', bubble(page, 2)).focus();

    server.rows = [...rows, q(5, 'Three?')];
    await news();

    expect(texts(page)).toHaveLength(5);
    expect(page.doc.activeElement.textContent).toBe('the rules');
    expect(msgs.contains(page.doc.activeElement)).toBe(true);
  });

  it('keeps the node of a question whose reply was lost when news brings its id and answer', async () => {
    const { page, server } = await open(FOUR);
    let clientId: unknown;
    server.send = (body) => {
      clientId = body.clientId;
      return DOWN;
    };
    await send(page, 'Three?');
    const unsent = asked(page, 'Three?');

    server.rows = [...FOUR, { ...q(20, 'Three?'), clientId } as Row, { ...a(21, 'Third.'), clientId } as Row];
    await news();

    expect(texts(page)).toEqual(['One?', 'First.', 'Two?', 'Second.', 'Three?', 'Third.']);
    expect(tryAgain(page)).toHaveLength(0);
    expect(bubble(page, 20) === unsent).toBe(true);
  });

  it('writes a changed text into the row that is there', async () => {
    const { page, server } = await open(FOUR);
    const row = bubble(page, 2);

    server.rows = FOUR.map((one) => (one.id === 2 ? a(2, 'First, corrected.') : one));
    await news();

    expect(texts(page)).toEqual(['One?', 'First, corrected.', 'Two?', 'Second.']);
    expect(bubble(page, 2) === row).toBe(true);
  });

  it('shows a live answer once when its source numbers come after its words', async () => {
    const { page, server } = await open(FOUR);
    const words = '**Annual leave** is 28 days. Ask *your lead* first.';
    server.send = () => answered(20, words);
    await send(page, 'Leave?');
    expect(bubble(page, 21).querySelectorAll('.w').length).toBe(9);

    const sources = ['Leave policy', 'Handbook'].map((title, k) => ({ title, url: `https://example.org/${k}` }));
    server.rows = [...FOUR, q(20, 'Leave?'), { ...a(21, words), sources, marks: [{ at: 16, n: 1 }, { at: 51, n: 2 }] } as Row];
    await news();

    expect(bubble(page, 21).querySelectorAll('.cite')).toHaveLength(2);
    expect(texts(page).at(-1)).toBe('Annual leave is 28 days. Ask your lead first.');
  });
});

describe('the message list: its movement', () => {
  it('is at its end from a send on, also when it was still scrolling there', async () => {
    const { page, msgs } = await open(EIGHT);
    scrollTo(page, 0);
    await page.type(page.byId('text'), 'Five?');
    await page.click(page.find('.latest'));
    await vi.advanceTimersByTimeAsync(32);
    expect(msgs.scrollTop).toBeLessThan(560);

    await page.click(page.byId('go'));
    const places = [msgs.scrollTop];
    for (const ms of [16, 400]) {
      await vi.advanceTimersByTimeAsync(ms);
      places.push(msgs.scrollTop);
    }

    expect(places).toEqual([720, 720, 720]);
  });

  it('brings an answer in above a question that was not sent', async () => {
    const { page, server } = await open(EIGHT);
    server.send = () => DOWN;
    await send(page, 'Five?');
    await send(page, 'Six?');
    let answer: (reply: Reply) => void = () => undefined;
    server.send = () => new Promise((resolve) => (answer = resolve));
    await page.click(tryAgain(page)[0]!);

    answer(answered(20, 'Fifth.'));
    await flush();

    expect(texts(page).slice(-3)).toEqual(['Five?', 'Fifth.', 'Six?']);
    expect(bubble(page, 21).classList.contains('enter')).toBe(true);
  });

  it('moves no row under reduced motion', async () => {
    const { page } = await open(EIGHT, { reduced: true });

    await send(page, 'Five?');

    expect(texts(page).slice(-2, -1)).toEqual(['Five?']);
    expect(slides().map(startOf)).toEqual([]);
  });
});

describe('the message list: what comes and goes', () => {
  /** The nodes in `root` that are only seen going: whether each is out of reach and what in it still answers to a tap. */
  const going = (root: FakeElement, selector: string) =>
    root
      .querySelectorAll(selector)
      .filter((node) => node.inert)
      .map((node) => ({ hidden: node.getAttribute('aria-hidden'), actions: [node, ...node.querySelectorAll('[data-action]')].filter((one) => one.getAttribute('data-action') !== null).length }));
  /** Uses an action of the newest answer. */
  const act = (page: Page, action: string): Promise<void> => page.click(page.byId('msgs').querySelectorAll(`[data-action="${action}"]`).at(-1)!);
  async function select(page: Page, id: number, words: string): Promise<void> {
    const node = bubble(page, id).querySelector('p')!.childNodes[0]!;
    const range = { startContainer: node, endContainer: node, cloneRange: () => range, getBoundingClientRect: () => ({ top: 100, bottom: 120, left: 0, right: 80 }) };
    Object.assign(page.doc, { getSelection: () => ({ rangeCount: 1, isCollapsed: words === '', toString: () => words, getRangeAt: () => range, removeAllRanges: () => undefined }) });
    fire(page.doc.body, 'selectionchange');
    await flush();
  }

  const retry = async ({ page, server }: Awaited<ReturnType<typeof open>>) => {
    server.send = () => DOWN;
    await send(page, 'Five?');
    arrive();
    server.send = () => new Promise(() => undefined);
    await page.click(tryAgain(page)[0]!);
  };
  const more = async ({ page }: Awaited<ReturnType<typeof open>>) => {
    await act(page, 'more');
    fire(page.doc.body, 'keydown', { key: 'Escape' });
    await flush();
  };
  const toolbar = async ({ page }: Awaited<ReturnType<typeof open>>) => {
    await page.click(bubble(page, 2));
    await page.click(bubble(page, 2));
  };
  const quote = async ({ page }: Awaited<ReturnType<typeof open>>) => {
    await select(page, 8, 'Fourth.');
    await select(page, 8, '');
  };

  it.each([
    ['Try again once it is pressed', '.retry', retry],
    ['the More menu closed by Escape', '.moremenu', more],
    ['the toolbar of an older message', '.pick', toolbar],
    ['Quote and Reply of an ended selection', '.qpop', quote],
  ])('leaves %s out of reach while it fades', async (_what, selector, close) => {
    const chat = await open(EIGHT);

    await close(chat);

    expect(going(chat.page.byId('stage'), selector)).toEqual([{ hidden: 'true', actions: 0 }]);
  });
});

describe('the button into a thread under an answer', () => {
  const offered = (id: number, markdown: string): Row => ({ ...a(id, markdown), thread: 'offer' });
  const OFFERED = [q(1, 'One?'), offered(2, 'First.'), ...EIGHT.slice(2)];
  const THREAD = { id: 't1', kind: 'thread', title: 'Keys', at: '2026-03-10T09:30:00.000Z', messageId: 2, messages: 2 };
  /** Gives the line under an answer that has a thread its height. */
  const lined = () => {
    HEIGHTS.tline = 40;
    onTestFinished(() => void delete HEIGHTS.tline);
  };

  it('gives way to the line of its thread, and leaves a reader above it in place', async () => {
    lined();
    const { page, server, msgs } = await open(OFFERED);
    scrollTo(page, 50);

    server.conversations = [THREAD];
    await page.telegram('activated');

    expect([page.find('[data-action="thread-start"][data-id="2"]', msgs).hidden, msgs.querySelectorAll('.tline').length]).toEqual([true, 1]);
    expect(msgs.scrollTop).toBe(50);
  });

  it('hands the keyboard to the line of its thread', async () => {
    const { page, server } = await open(OFFERED);
    page.find('[data-action="thread-start"][data-id="2"]', page.byId('msgs')).focus();

    server.conversations = [THREAD];
    await page.telegram('activated');

    expect(page.doc.activeElement.getAttribute('aria-label')).toBe('Thread, 2 messages');
  });

  it('leaves a reader below it at the message in view when the line of its thread comes', async () => {
    lined();
    const { page, server, msgs } = await open(OFFERED);
    // The third message starts at 254, under the time, two messages and the button.
    scrollTo(page, 300);

    server.conversations = [THREAD];
    await page.telegram('activated');

    expect(msgs.querySelectorAll('.tline').length).toBe(1);
    expect(msgs.scrollTop).toBe(306);
    expect(slides()).toEqual([]);
  });
});

describe('a card between the messages', () => {
  const step = (id: number, state = 'done') => ({ id: String(id), text: `Step ${id}`, state });
  const plan = (page: Page): FakeElement => page.find('.phead', page.byId('msgs'));

  it('leaves a reader further up at the message in view when a line becomes a plan', async () => {
    const { page, server, msgs } = await open(EIGHT);
    server.work = { verb: 'Reading', startedAt: '2026-03-10T09:01:00.000Z' };
    await send(page, 'Five?');
    await news();
    arrive();
    scrollTo(page, 100);

    server.work = { verb: 'Reading', startedAt: '2026-03-10T09:01:00.000Z', steps: [step(1, 'running'), step(2, 'waiting')] };
    await news();

    expect([plan(page).getAttribute('aria-expanded'), msgs.scrollTop, slides().filter(({ node }) => node.matches('.me, .ai'))]).toEqual(['true', 100, []]);
  });

  /** Four actions of the last answer, one card each. */
  const ACTIONS = [9, 10, 11, 12].map((id) => ({ id: `c${id}`, messageId: id, kind: 'create_issue', title: `Create ${id}`, lines: ['Operations'], state: 'waiting', doAll: true }));
  const ASKED = [...FOUR, ...ACTIONS.map(({ messageId }): Row => ({ ...a(messageId, 'A card'), card: true }))];
  const STEPS = ['Hall', 'Posters', 'Call'].map((title) => ({ what: 'New task in Linear', title, facts: [] }));
  const BATCH = { id: 'B', messageId: 9, kind: 'linear_batch', title: '3 tasks in Linear', lines: [], items: STEPS, state: 'waiting', doAll: true };

  it.each([
    ['is not shown while a control of a card lies under it', { top: 620, bottom: 664, left: 330, right: 374 }, false],
    ['is shown once the controls of the card end above it', { top: 535, bottom: 579, left: 330, right: 374 }, true],
    ['is shown beside a control of a card that ends left of it', { top: 620, bottom: 664, left: 40, right: 329 }, true],
  ])('the jump button %s', async (_name, control, shown) => {
    const { page, msgs } = await open([...EIGHT, { ...a(9, 'A card'), card: true }], { cards: [BATCH] });
    const at = (node: FakeElement, box: { top: number; bottom: number; left: number; right: number }) => Object.assign(node, { getBoundingClientRect: () => ({ ...box, width: box.right - box.left, height: box.bottom - box.top }) });
    at(page.find('.latest'), { top: 600, bottom: 644, left: 330, right: 374 });
    at(page.find('.kard [aria-label="Leave out: Hall"]', msgs), control);

    scrollTo(page, 0);

    expect(page.find('.latest').classList.contains('on')).toBe(shown);
  });

  it('leaves the chat on screen where it is when a card answered in another chat gives way', async () => {
    const { page, msgs } = await open(ASKED.slice(0, 5), { cards: ACTIONS.slice(0, 1), other: EIGHT.map((row) => ({ ...row, id: row.id + 50 })) });
    await page.click(page.find('.kard .yes', msgs));
    await page.click(page.byId('menubtn'));
    await page.click(page.byId('drawer').querySelectorAll('.trow').find((node) => node.textContent.includes('Budget'))!.querySelector('[data-nav="open"]')!);
    // Near the end, but not at it.
    scrollTo(page, msgs.scrollHeight - VIEW - 50);
    const top = msgs.scrollTop;

    await vi.advanceTimersByTimeAsync(1000);

    expect([bubble(page, 58).textContent.includes('Fourth.'), msgs.scrollTop]).toEqual([true, top]);
  });
});

describe('a message that waits while Rais answers', () => {
  /** The time, four messages, the question and the dots under it make a list of 620 px. */
  const ROW = 52;
  const LINE = 20;
  /** The chat with a first question under way, its list at the end. Above the one line of the field the composer takes its room from the list. */
  async function asking({ reduced = false, rows = FOUR, other = [] as Row[], earlier = [] as string[], thread = false } = {}) {
    const opened = await open(rows, { reduced, other });
    const { page, server, msgs } = opened;
    const field = page.byId('text');
    field.measure = () => field.value.split('\n').length * LINE;
    const high = () => (Number.parseFloat(field.style.height) || LINE) - LINE + (page.byId('waiting').children.length > 0 ? ROW : 0);
    Object.defineProperty(msgs, 'clientHeight', { configurable: true, get: () => VIEW - high() });
    const sent: unknown[] = [];
    const replies: Array<(reply: Reply) => void> = [];
    server.send = (body) => {
      sent.push(body.text);
      return new Promise((resolve) => replies.push(resolve));
    };
    const reply = async (at: number, given: Reply): Promise<void> => {
      replies[at]!(given);
      await flush();
    };
    if (thread) await act(opened.page, 'thread-start');
    for (const [at, words] of earlier.entries()) {
      await send(page, words);
      await reply(at, DOWN);
    }
    await send(page, 'Three?');
    arrive();
    return { ...opened, field, sent, reply };
  }
  // A row on its way out still stands in the slot, out of reach.
  const waits = (page: Page): string | null => page.byId('waiting').children.find((node) => !node.inert)?.querySelector('.wt')?.textContent ?? null;
  const act = (page: Page, action: string) => page.click(page.find(`[data-action="${action}"]`));
  const later = async (ms: number): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms);
    await flush();
  };
  const hide = async (page: Page): Promise<void> => {
    Object.assign(page.doc, { visibilityState: 'hidden' });
    fire(page.doc.body, 'visibilitychange');
    await flush();
  };
  const visit = async (page: Page, title: string | null): Promise<void> => {
    await page.click(page.byId('menubtn'));
    const drawer = page.byId('drawer');
    const row = drawer.querySelectorAll('.trow').find((node) => node.querySelector('.rt')?.textContent === title);
    await page.click(title === null ? page.find('[data-nav="main"]', drawer) : page.find('[data-nav="open"]', row));
  };

  it('goes at once under reduced motion', async () => {
    const { page, sent, reply } = await asking({ reduced: true });
    await send(page, 'By date');

    await reply(0, answered(20, LONG));

    expect(sent).toEqual(['Three?', 'By date']);
  });

  it('goes at once when the page is hidden during the walk', async () => {
    const { page, sent, reply } = await asking();
    await send(page, 'By date');
    await reply(0, answered(20, LONG));

    await hide(page);

    expect(sent).toEqual(['Three?', 'By date']);
  });

  it('goes when the reader takes the list during the walk, and leaves the list to them', async () => {
    const { page, msgs, sent, reply } = await asking();
    await send(page, 'By date');
    await reply(0, answered(20, LONG));
    scrollTo(page, 100);
    await flush();

    expect([sent, msgs.scrollTop]).toEqual([['Three?', 'By date'], 100]);
  });

  it('is held when a question tried again during the walk fails', async () => {
    const { page, sent, reply } = await asking({ earlier: ['Rooms?'] });
    await send(page, 'By date');
    await reply(1, answered(20, LONG));

    await page.click(tryAgain(page)[0]!);
    await reply(2, DOWN);
    await later(2000);

    expect(sent).toEqual(['Rooms?', 'Three?', 'Rooms?']);
    expect(page.find('.wi', page.byId('waiting')).getAttribute('aria-label')).toBe('Not sent');
  });

  // In the three lists below the long answer starts 520 px down, so 436 leaves it just under the header.
  /** A question under way with one waiting behind it, then the long answer, walked and settled. */
  async function keeping(options: Parameters<typeof asking>[0] = {}) {
    const opened = await asking(options);
    await send(opened.page, 'By date');
    await opened.reply(0, answered(20, LONG));
    await later(600);
    arrive();
    return opened;
  }

  it('keeps the start of a long answer under the header when the message goes by itself', async () => {
    const { msgs, sent } = await keeping();

    expect([sent, msgs.scrollTop, msgs.classList.contains('up')]).toEqual([['Three?', 'By date'], 436, true]);
  });

  it('moves down after a short answer only until that answer starts under the header', async () => {
    const { page, msgs, sent, reply } = await asking({ reduced: true });
    await send(page, 'By date');

    await reply(0, answered(20, 'Yes.'));

    // The end is 84 px further down.
    expect([sent, msgs.scrollTop, msgs.scrollHeight - msgs.clientHeight]).toEqual([['Three?', 'By date'], 436, 520]);
    // Less than a screen, yet the message that went lies there.
    expect(page.find('.latest').classList.contains('on')).toBe(true);
  });

  const HALL = { id: 'HALL', messageId: 22, kind: 'create_issue', title: 'Create HALL', lines: [], state: 'waiting', doAll: true };
  const carded = (words: string): Row[] => [...FOUR, q(20, 'Three?'), a(21, words), { ...a(22, 'Card 22'), card: true }];

  /** The card of the answer in the middle of its fade, with everything else in its place and a message waiting for it. */
  async function halfway() {
    const chat = await asking();
    await send(chat.page, 'By date');
    Object.assign(chat.server, { rows: carded('Yes.'), cards: [HALL] });
    await chat.reply(0, answered(20, 'Yes.'));
    await later(1500);
    const fade = moves.find(({ node, frames }) => node.classList.contains('deckrow') && 'visibility' in frames[0]!)!;
    moves.filter((other) => other !== fade && other.running).forEach(arriveOne);
    fade.at = 0.5;
    return { ...chat, fade };
  }

  it('goes when a card has come in that the list was drawn again around', async () => {
    const { server, sent, fade } = await halfway();
    server.rows = [q(1, 'One, changed?'), ...carded('Yes.').slice(1)];
    await news();
    const before = [[...sent], fade.running];

    arriveOne(fade);
    await flush();

    expect([before, sent]).toEqual([[['Three?'], true], ['Three?', 'By date']]);
  });

  it('goes when the way in of the card is cancelled', async () => {
    const { sent, fade } = await halfway();
    const before = [...sent];

    (fade.run as unknown as { cancel(): void }).cancel();
    await flush();

    expect([before, sent]).toEqual([['Three?'], ['Three?', 'By date']]);
  });

  it('takes a message the reader sends after it to the end', async () => {
    const { page, msgs, reply } = await keeping({ reduced: true });
    // The message that went gets no answer, so nothing but the next send leaves the start of the first one.
    await reply(1, DOWN);
    const kept = msgs.scrollTop;

    await send(page, 'Thanks');

    expect([kept, msgs.scrollTop]).toEqual([436, msgs.scrollHeight - msgs.clientHeight]);
  });

  it('goes to the end by the button to the end', async () => {
    const { page, msgs } = await keeping({ reduced: true });

    await page.click(page.find('[data-action="jump"]'));

    expect([msgs.scrollTop, msgs.scrollHeight - msgs.clientHeight]).toEqual([820, 820]);
  });

  it.each([['the x', 'waiting-remove'], ['the pencil', 'waiting-edit']])('goes on to the end of the answer when the message is taken back by %s on the way', async (_name, action) => {
    const { page, msgs, sent, reply } = await asking();
    await send(page, 'By date');
    await reply(0, answered(20, LONG));
    await act(page, action);
    await later(600);
    arrive();

    expect([sent, msgs.scrollTop]).toEqual([['Three?'], msgs.scrollHeight - msgs.clientHeight]);
  });

  it('follows the next answer again once the reader has moved the list', async () => {
    const { page, msgs, reply } = await keeping({ reduced: true });
    fire(msgs, 'wheel', { deltaY: 10 });
    scrollTo(page, msgs.scrollHeight - msgs.clientHeight - 40);

    await reply(1, answered(22, 'Done.'));

    expect(msgs.scrollTop).toBe(msgs.scrollHeight - msgs.clientHeight);
  });

  it('takes a removed row out of reach while it goes', async () => {
    const { page } = await asking();
    await send(page, 'By date');
    arrive();

    await act(page, 'waiting-remove');

    const going = page.byId('waiting');
    expect([going.children.map((node) => node.inert), going.querySelectorAll('[data-action]').length]).toEqual([[true], 0]);
  });

  it('keeps the row that Undo brought back while it was still going', async () => {
    const { page } = await asking();
    await send(page, 'By date');
    arrive();
    await act(page, 'waiting-remove');
    await page.click(page.find('.undo', page.byId('toastw')));

    arrive();

    expect(waits(page)).toBe('By date');
  });

  it('says once that the message waits, not again for a joined line', async () => {
    const { page } = await asking();

    await send(page, 'By date');
    const first = page.byId('announce').textContent;
    page.byId('announce').textContent = '';
    await send(page, 'UK only');

    expect([first, page.byId('announce').textContent]).toEqual(['Next message waiting', '']);
  });

  it('says that the message was not sent, after what else is told with it', async () => {
    const { page, reply } = await asking();
    await send(page, 'By date');

    await reply(0, DOWN);

    expect(page.byId('announce').textContent).toBe('Couldn’t send. Try again. Next message not sent');
  });

  /** Where the reader is: a control by its name, the field by its id. */
  const at_ = (page: Page) => page.doc.activeElement.getAttribute('data-action') ?? page.doc.activeElement.id ?? page.doc.activeElement.className;

  it('leaves the reader in the field with the cursor at the end after the pencil', async () => {
    const { page, field } = await asking();
    const cursor: number[] = [];
    Object.assign(field, { setSelectionRange: (start: number, end: number) => cursor.push(start, end) });
    await send(page, 'By date');

    await act(page, 'waiting-edit');

    expect([page.doc.activeElement === field, cursor]).toEqual([true, [7, 7]]);
  });

  it('leaves the reader in the field after the x', async () => {
    const { page, field } = await asking();
    await send(page, 'By date');

    await act(page, 'waiting-remove');

    expect(page.doc.activeElement === field).toBe(true);
  });

  it.each([
    ['the x', false, '[data-action="waiting-remove"]'],
    ['Undo', true, '.undo'],
  ])('does not take the focus as a pointer presses %s', async (_what, removed, selector) => {
    const { page } = await asking();
    await send(page, 'By date');
    if (removed) await act(page, 'waiting-remove');

    let kept = false;
    fire(page.find(selector), 'mousedown', { preventDefault: () => (kept = true) });

    expect(kept).toBe(true);
  });

  it('takes a reader by keyboard to Undo after the x, and from there to the x of the row that is back', async () => {
    const { page } = await asking();
    Object.assign(page.doc, { querySelector: (selector: string) => page.byId('composer').querySelector(selector) });
    await send(page, 'By date');

    fire(page.find('[data-action="waiting-remove"]'), 'click', { detail: 0 });
    await flush();
    const offered = page.doc.activeElement.className;
    fire(page.find('.undo', page.byId('toastw')), 'click', { detail: 0 });
    await flush();

    expect([offered, at_(page)]).toEqual(['undo', 'waiting-remove']);
  });

  it('keeps the reader on its pencil when the row is drawn again', async () => {
    const { page, reply } = await asking();
    await send(page, 'By date');
    arrive();
    page.find('[data-action="waiting-edit"]').focus();

    await reply(0, DOWN);

    expect([at_(page), page.find('.wi', page.byId('waiting')).getAttribute('aria-label'), page.byId('waiting').contains(page.doc.activeElement)]).toEqual(['waiting-edit', 'Not sent', true]);
  });

  it('goes in its own chat when the reader leaves during the walk', async () => {
    const { page, sent, reply } = await asking({ other: EIGHT });
    await send(page, 'By date');
    await reply(0, answered(20, LONG));

    await visit(page, 'Budget');

    expect([sent, waits(page), texts(page).at(-1)]).toEqual([['Three?', 'By date'], null, 'Fourth.']);
  });
});
