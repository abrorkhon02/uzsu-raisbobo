import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { submitFollowUp } from '../../site/answer-page/page.js';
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
/** An answer is higher by the button into a thread while that shows. */
const buttonOf = (node: FakeElement): number => (node.className.split(' ')[0] === 'ai' && node.querySelector('button.open')?.hidden === false ? 34 : 0);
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
  // The composer stands on its foot and is higher by the reply bar and its gap.
  if (node.className.split(' ').includes('replybar')) return 48;
  // The picker has one row of 36 px, or three with 8 px between them, in 6 px of padding.
  if (node.className.split(' ').includes('rxp')) return node.querySelector('.xtra') === null ? 48 : 136;
  if (node.id === 'composer') return node.querySelectorAll('.replybar').some((bar) => !bar.inert) ? 116 : 60;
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
/** The question was not taken; a 500 would show the card of an answer that broke instead. */
const DOWN: Reply = { status: 503, body: null };
const BROKE: Reply = { status: 500, body: null };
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
  it('keeps the nodes of the rows that did not change when news arrives', async () => {
    const { page, server } = await open(FOUR);
    const before = [1, 2, 3].map((id) => bubble(page, id));

    server.rows = [...FOUR, q(5, 'Three?')];
    await news();

    expect(texts(page)).toEqual(['One?', 'First.', 'Two?', 'Second.', 'Three?']);
    expect([1, 2, 3].map((id, k) => bubble(page, id) === before[k])).toEqual([true, true, true]);
  });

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

  it('keeps the node of a sent question when the server gives it an id', async () => {
    const { page, server, msgs } = await open(FOUR);
    let answer: (reply: Reply) => void = () => undefined;
    server.send = () => new Promise((resolve) => (answer = resolve));
    await send(page, 'Three?');
    const sent = msgs.querySelectorAll('.me').at(-1);

    answer(ok({ question: { id: 20, at: at(20) }, answer: { id: 21, at: at(21), markdown: 'Third.' } }));
    await flush();

    expect(sent?.querySelector('p')?.textContent).toBe('Three?');
    expect(bubble(page, 20) === sent).toBe(true);
  });

  it('keeps the node of a question that was not sent when it is tried again and gets its id', async () => {
    const { page, server } = await open(FOUR);
    server.send = () => DOWN;
    await send(page, 'Three?');
    const unsent = asked(page, 'Three?');
    expect(tryAgain(page)).toHaveLength(1);

    let answer: (reply: Reply) => void = () => undefined;
    server.send = () => new Promise((resolve) => (answer = resolve));
    await page.click(tryAgain(page)[0]!);
    const again = asked(page, 'Three?');
    answer(answered(20, 'Third.'));
    await flush();

    expect(texts(page)).toEqual(['One?', 'First.', 'Two?', 'Second.', 'Three?', 'Third.']);
    expect([again === unsent, bubble(page, 20) === unsent]).toEqual([true, true]);
  });

  it('keeps the node of a question whose answer broke when it is tried again, breaks again and gets its id', async () => {
    const { page, server, msgs } = await open(FOUR);
    server.send = () => BROKE;
    await send(page, 'Three?');
    const broken = asked(page, 'Three?');
    const cards = () => msgs.querySelectorAll('.kard.err').length;
    const seen = [cards()];

    await page.click(tryAgain(page)[0]!);
    seen.push(cards());
    const again = asked(page, 'Three?');
    server.send = () => answered(20, 'Third.');
    await page.click(tryAgain(page)[0]!);

    expect([...seen, cards()]).toEqual([1, 1, 0]);
    expect(texts(page)).toEqual(['One?', 'First.', 'Two?', 'Second.', 'Three?', 'Third.']);
    expect([again === broken, bubble(page, 20) === broken]).toEqual([true, true]);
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

  it('takes the attributes off a row that no longer has them', async () => {
    const { page, server } = await open(FOUR);
    const row = bubble(page, 2);
    expect(row.getAttribute('data-action')).toBe('select');

    // The newest answer has its actions under it and opens none on a tap.
    server.rows = FOUR.slice(0, 2);
    await news();

    expect(bubble(page, 2) === row).toBe(true);
    expect(row.getAttribute('data-action')).toBeNull();
  });

  it('takes a removed row out and keeps the others', async () => {
    const { page, server } = await open(FOUR);
    const last = bubble(page, 4);

    server.rows = FOUR.filter(({ id }) => id !== 2);
    await news();

    expect(texts(page)).toEqual(['One?', 'Two?', 'Second.']);
    expect(bubble(page, 4) === last).toBe(true);
  });

  it('follows a new order of the rows with the same nodes', async () => {
    const { page, server } = await open(EIGHT);
    const moved = bubble(page, 2);

    server.rows = [1, 3, 4, 2, 5, 6, 7, 8].map((id) => EIGHT[id - 1] as Row);
    await news();

    expect(texts(page)).toEqual(['One?', 'Two?', 'Second.', 'First.', 'Three?', 'Third.', 'Four?', 'Fourth.']);
    expect(bubble(page, 2) === moved).toBe(true);
  });

  it('shows only the rows of the conversation it was switched to, on nodes of its own', async () => {
    const { page } = await open(FOUR, { other: [q(1, 'How much is left?'), a(2, 'Forty euros.')] });
    await page.click(page.byId('menubtn'));
    await page.click(page.find('[data-nav="open"]', page.byId('drawer')));
    expect(texts(page)).toEqual(['How much is left?', 'Forty euros.']);
    const other = bubble(page, 1);

    // The main chat is read already, so it is drawn at once over what the other one had, under the same ids.
    await page.click(page.byId('menubtn'));
    await page.click(page.find('[data-nav="main"]', page.byId('drawer')));

    expect(texts(page)).toEqual(['One?', 'First.', 'Two?', 'Second.']);
    expect(bubble(page, 1) === other).toBe(false);
  });
});

describe('the message list: its movement', () => {
  it('brings the rows in view up from where they were when a question is sent', async () => {
    const { page } = await open(EIGHT);
    // The question and the thinking bubble take 200 px, and the 40 px of actions under the answer go.
    await send(page, 'Five?');

    expect(slides().filter(({ node }) => node === bubble(page, 8)).map(startOf)).toEqual([160]);
  });

  it('keeps the arrow beside a sent question away while the rows are on their way', async () => {
    const { page, msgs } = await open(EIGHT);
    page.byId('pill').getBoundingClientRect = () => ({ top: 380, left: 0, right: 0, bottom: 440, width: 0, height: 60 });
    await send(page, 'Five?');
    // The rows are 1020 px high; the question, on its way from the field, reaches 140 px below them.
    expect(msgs.scrollHeight).toBe(1160);

    fire(msgs, 'scroll');

    expect(msgs.classList.contains('up')).toBe(false);
  });

  it('keeps the arrow away while the list goes to its end', async () => {
    const { page, msgs } = await open(EIGHT);
    scrollTo(page, 0);
    expect(msgs.classList.contains('up')).toBe(true);

    await page.click(page.find('.latest'));
    await vi.advanceTimersByTimeAsync(32);
    fire(msgs, 'scroll');

    expect(msgs.scrollTop).toBeLessThan(560);
    expect(msgs.classList.contains('up')).toBe(false);
  });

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

  /** A question that was not sent, with one asked and answered after it. */
  const unsentAbove = async (options = {}) => {
    const opened = await open(EIGHT, options);
    opened.server.send = () => DOWN;
    await send(opened.page, 'Five?');
    opened.server.send = () => answered(20, 'Sixth.');
    await send(opened.page, 'Six?');
    opened.server.send = () => new Promise(() => undefined);
    scrollTo(opened.page, 100_000);
    arrive();
    return opened;
  };

  it('brings a question that is tried again down to its new place from where it stood', async () => {
    const { page, msgs } = await unsentAbove();
    // Its top is 40 px above the view, under 820 px of rows in a list of 1160.
    expect([texts(page).slice(-3), msgs.scrollTop]).toEqual([['Five?', 'Six?', 'Sixth.'], 860]);

    await page.click(tryAgain(page)[0]!);

    // It ends 100 px below the top of the view, over the thinking bubble.
    expect([texts(page).slice(-4, -1), msgs.scrollTop]).toEqual([['Six?', 'Sixth.', 'Five?'], 920]);
    const row = asked(page, 'Five?').parentElement;
    expect(slides().filter(({ node }) => node === row).map(startOf)).toEqual([-140]);
  });

  it('puts a question that is tried again in its new place at once under reduced motion', async () => {
    const { page } = await unsentAbove({ reduced: true });

    await page.click(tryAgain(page)[0]!);

    expect(texts(page).slice(-4, -1)).toEqual(['Six?', 'Sixth.', 'Five?']);
    expect(slides().map(startOf)).toEqual([]);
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

  it('brings a question from an answer page to its place from where it waited, not from the field', async () => {
    const PAGE = 'p'.repeat(22);
    const storage = new Map<string, string>();
    submitFollowUp({ setItem: (key: string, value: string) => void storage.set(key, value) }, PAGE, 'Until when?', '', () => {});
    let read: (reply: Reply) => void = () => undefined;
    const page = await openPage('index.html', {
      layout,
      storage,
      serve: {
        '/api/chat/changes': () => ok({ mark: 'm' }),
        '/api/chat/history': (body) => (body.conversation === 't1' ? new Promise<Reply>((resolve) => (read = resolve)) : ok({ rows: [q(1, 'The hall?'), { ...a(2, 'Booked.'), pageId: PAGE }], mark: 'm' })),
        '/api/chat/conversations': () => ok({ conversations: [{ id: 't1', kind: 'thread', title: 'Hall', at: at(4), parent: 'main', pageId: PAGE, messageId: 2, messages: 2 }] }),
        [`/api/answers/${PAGE}`]: () => ok({ question: 'The hall?', createdAt: at(2), removeAt: at(50), markdown: 'Booked.' }),
        '/api/chat/send': () => new Promise(() => undefined),
      },
    });
    page.byId('msgs').clientHeight = VIEW;
    // Under the 60 px of the answer, while the messages are read.
    expect(topOf(asked(page, 'Until when?'))).toBe(60);
    moves = [];

    read(ok({ rows: [q(21, 'Is it free?'), a(22, 'Yes.')], mark: 't' }));
    await flush();

    // It ends 100 px below the top of the view, over the thinking bubble.
    expect(texts(page).slice(0, -1)).toEqual(['Is it free?', 'Yes.', 'Until when?']);
    const row = asked(page, 'Until when?').parentElement;
    expect(slides().filter(({ node }) => node === row).map(startOf)).toEqual([-40]);
  });

  it('glides from the top of a long answer down to the first question asked under it', async () => {
    const PAGE = 'p'.repeat(22);
    HEIGHTS.ans = 1000;
    onTestFinished(() => void (HEIGHTS.ans = 60));
    const page = await openPage('index.html', {
      layout,
      serve: {
        '/api/chat/changes': () => ok({ mark: 'm' }),
        '/api/chat/history': () => ok({ rows: [q(1, 'The hall?'), { ...a(2, 'Booked.'), pageId: PAGE, thread: 'button' }], mark: 'm' }),
        '/api/chat/conversations': () => ok({ conversations: [] }),
        [`/api/answers/${PAGE}`]: () => ok({ question: 'The hall?', createdAt: at(2), removeAt: at(50), markdown: 'Booked.' }),
        '/api/chat/send': () => new Promise(() => undefined),
      },
    });
    page.byId('msgs').clientHeight = VIEW;
    await page.click(page.find('.open', page.byId('msgs')));
    moves = [];

    await send(page, 'Until when?');

    // The question, its time and the thinking bubble add 220 px under the 1000 of the answer, in a view of 300.
    const answer = page.find('.ans', page.byId('msgs'));
    expect(page.byId('msgs').scrollTop).toBe(920);
    const row = asked(page, 'Until when?').parentElement;
    const cameBy = (one: unknown) => slides().filter(({ node }) => node === one).map((move) => [startOf(move), move.timing.duration]);
    expect([cameBy(answer), cameBy(page.find('.ts', page.byId('msgs'))), cameBy(row)]).toEqual([[[920, 320]], [[920, 320]], [[920, 320]]]);
  });

  it('moves no row under reduced motion', async () => {
    const { page } = await open(EIGHT, { reduced: true });

    await send(page, 'Five?');

    expect(texts(page).slice(-2, -1)).toEqual(['Five?']);
    expect(slides().map(startOf)).toEqual([]);
  });

  it('moves nothing when news arrives while the reader is further up', async () => {
    const { page, server, msgs } = await open(EIGHT);
    scrollTo(page, 120);

    server.rows = EIGHT.filter(({ id }) => id !== 3);
    await news();

    expect(texts(page)).toEqual(['One?', 'First.', 'Second.', 'Three?', 'Third.', 'Four?', 'Fourth.']);
    expect(msgs.scrollTop).toBe(120);
    expect(slides().map(startOf)).toEqual([]);
  });
});

describe('the message list: a delete that is taken back', () => {
  /** Deletes a message, lets the list stand, and takes the delete back. */
  async function deleteAndUndo(page: Page, id: number): Promise<void> {
    const control = () => page.byId('msgs').querySelector(`[data-action="delete"][data-id="${id}"]`);
    if (control() === null) await page.click(page.byId('msgs').querySelector(`[data-action="more"][data-id="${id}"]`) ?? page.find(`[data-action="select"][data-id="${id}"]`, page.byId('msgs')));
    await page.click(control()!);
    expect(page.byId('msgs').querySelector(`.me[data-id="${id}"], .ai[data-id="${id}"]`) === null).toBe(true);
    arrive();
    moves = [];
    await page.click(page.find('[data-nav="undo"]', page.byId('toastw')));
  }
  /** The fades of a row: from and to which opacity, after how long and for how long. */
  const fadesOf = (row: FakeElement) =>
    moves.filter(({ node, frames }) => node === row && frames.every((frame) => 'opacity' in frame)).map(({ frames, timing }) => [frames[0]!.opacity, frames.at(-1)!.opacity, (timing as { delay?: number }).delay ?? 0, timing.duration]);

  it.each([
    ['an answer in the middle', 6, 100_000],
    ['the last answer', 8, 100_000],
    ['a question in the middle', 5, 200],
    ['the first question', 1, 0],
  ])('fades %s in once the others have made room', async (_what, id, top) => {
    const { page } = await open(EIGHT);
    scrollTo(page, top);

    await deleteAndUndo(page, id);

    expect(slides().length).toBeGreaterThan(0);
    const back = bubble(page, id);
    // The newest question stands in a row with its arrow.
    expect(fadesOf(isList(back.parentElement) ? back : back.parentElement!)).toEqual([[0, 1, 120, 160]]);
  });

  it('only fades it in under reduced motion, at once', async () => {
    const { page } = await open(EIGHT, { reduced: true });

    await deleteAndUndo(page, 6);

    expect([slides().length, fadesOf(bubble(page, 6))]).toEqual([0, [[0, 1, 0, 120]]]);
  });

  it('does not fade rows in that were only further down', async () => {
    const { page } = await open([...EIGHT, ...EIGHT.map((row) => ({ ...row, id: row.id + 8, at: at(row.id + 8) }))]);
    scrollTo(page, 0);

    await send(page, 'Five?');

    expect(bubble(page, 16).getBoundingClientRect().top).toBe(0);
    expect(fadesOf(bubble(page, 16))).toEqual([]);
  });
});

describe('the message list: what is open on a row', () => {
  it('does not bring an open toolbar in again with news', async () => {
    const { page, server } = await open(FOUR);
    await page.click(bubble(page, 2));
    const toolbar = () => page.find('.pick', bubble(page, 2));
    expect([toolbar().classList.contains('on'), toolbar().classList.contains('still')]).toEqual([true, false]);

    server.rows = [...FOUR, q(5, 'Three?')];
    await news();

    expect([toolbar().classList.contains('on'), toolbar().classList.contains('still')]).toEqual([true, true]);
  });

  it('brings the toolbar in on the next tap after that', async () => {
    const { page, server } = await open(FOUR);
    await page.click(bubble(page, 2));
    server.rows = [...FOUR, q(5, 'Three?')];
    await news();

    await page.click(bubble(page, 2));
    await page.click(bubble(page, 2));

    const toolbar = page.find('.pick', bubble(page, 2));
    expect([toolbar.classList.contains('on'), toolbar.classList.contains('still')]).toEqual([true, false]);
  });
});

describe('the message list: what comes and goes', () => {
  /** How the nodes that `selector` names were moved, by the first and last frame. */
  const movesOf = (selector: string) => moves.filter(({ node }) => node.matches(selector)).map(({ frames }) => [frames[0], frames.at(-1)]);
  /** The nodes in `root` that are only seen going: whether each is out of reach and what in it still answers to a tap. */
  const going = (root: FakeElement, selector: string) =>
    root
      .querySelectorAll(selector)
      .filter((node) => node.inert)
      .map((node) => ({ hidden: node.getAttribute('aria-hidden'), actions: [node, ...node.querySelectorAll('[data-action]')].filter((one) => one.getAttribute('data-action') !== null).length }));
  const GOING = [{ hidden: 'true', actions: 0 }];
  /** Uses an action of the newest answer. */
  const act = (page: Page, action: string): Promise<void> => page.click(page.byId('msgs').querySelectorAll(`[data-action="${action}"]`).at(-1)!);
  const stage = (page: Page): FakeElement => page.byId('stage');
  const composer = (page: Page): FakeElement => page.byId('composer');
  const escape = async (page: Page): Promise<void> => {
    fire(page.doc.body, 'keydown', { key: 'Escape' });
    await flush();
  };
  async function select(page: Page, id: number, words: string): Promise<void> {
    const node = bubble(page, id).querySelector('p')!.childNodes[0]!;
    const range = { startContainer: node, endContainer: node, cloneRange: () => range, getBoundingClientRect: () => ({ top: 100, bottom: 120, left: 0, right: 80 }) };
    Object.assign(page.doc, { getSelection: () => ({ rangeCount: 1, isCollapsed: words === '', toString: () => words, getRangeAt: () => range, removeAllRanges: () => undefined }) });
    fire(page.doc.body, 'selectionchange');
    await flush();
  }

  it('grows Try again and its mark in when sending fails', async () => {
    const { page, server } = await open(EIGHT);
    server.send = () => DOWN;

    await send(page, 'Five?');

    const grown = [[{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'scale(1)' }]];
    expect([movesOf('.retry'), movesOf('.fi')]).toEqual([grown, grown]);
  });

  it('only fades Try again in under reduced motion', async () => {
    const { page, server } = await open(EIGHT, { reduced: true });
    server.send = () => DOWN;

    await send(page, 'Five?');

    expect(movesOf('.retry')).toEqual([[{ opacity: 0 }, { opacity: 1 }]]);
  });

  it('lets Try again fade out of reach once it is pressed', async () => {
    const { page, server } = await open(EIGHT);
    server.send = () => DOWN;
    await send(page, 'Five?');
    arrive();
    server.send = () => new Promise(() => undefined);

    await page.click(tryAgain(page)[0]!);

    expect(going(stage(page), '.retry')).toEqual(GOING);
    arrive();
    expect(stage(page).querySelectorAll('.retry')).toEqual([]);
  });

  it('lets the reply bar fade where it was when it is cancelled', async () => {
    const { page } = await open(EIGHT);
    await act(page, 'reply');

    await page.click(page.find('[data-action="cancel-reply"]', composer(page)));

    expect(page.byId('reply').children).toEqual([]);
    expect(going(composer(page), '.replybar')).toEqual(GOING);
    expect(composer(page).querySelectorAll('.replybar').map((bar) => bar.style.getPropertyValue('bottom') || bar.style.bottom)).toEqual(['68px']);
    arrive();
    expect(composer(page).querySelectorAll('.replybar')).toEqual([]);
  });

  it('opens a new reply bar while the last one is still going', async () => {
    const { page } = await open(EIGHT);
    await act(page, 'reply');
    await page.click(page.find('[data-action="cancel-reply"]', composer(page)));

    await act(page, 'reply');

    expect(page.byId('reply').querySelectorAll('.replybar').map((bar) => bar.inert)).toEqual([false]);
  });

  it('lets the More menu fade when Escape closes it', async () => {
    const { page, msgs } = await open(EIGHT);
    await act(page, 'more');

    await escape(page);

    expect(going(msgs, '.moremenu')).toEqual(GOING);
    arrive();
    expect(msgs.querySelectorAll('.moremenu')).toEqual([]);
  });

  it('lets the toolbar of an older message fade when a second tap closes it', async () => {
    const { page } = await open(EIGHT);
    await page.click(bubble(page, 2));

    await page.click(bubble(page, 2));

    expect(going(bubble(page, 2), '.pick')).toEqual(GOING);
  });

  it('lets Quote and Reply fade when the selection ends', async () => {
    const { page } = await open(EIGHT);
    await select(page, 8, 'Fourth.');

    await select(page, 8, '');

    expect(going(bubble(page, 8), '.qpop')).toEqual(GOING);
  });

  it('leaves no trail of Quote and Reply while a selection grows', async () => {
    const { page } = await open(EIGHT);
    await select(page, 8, 'Four');

    await select(page, 8, 'Fourth.');

    expect(bubble(page, 8).querySelectorAll('.qpop').map((pop) => pop.inert)).toEqual([false]);
  });

  it('lets a removed reaction shrink away', async () => {
    const { page } = await open(EIGHT);
    await act(page, 'react');
    await page.click(page.find('.emo-b', page.byId('msgs')));
    arrive();

    await page.click(page.find('button.rx', page.byId('msgs')));

    expect(going(stage(page), '.rxs')).toEqual(GOING);
    expect(stage(page).querySelectorAll('.rx').map((chip) => chip.classList.contains('pop'))).toEqual([false]);
    expect(movesOf('.rx')).toEqual([[{ transform: 'scale(1)' }, { transform: 'scale(.82)' }]]);
  });

  it('takes the More menu off the actions that fade with a deleted answer', async () => {
    const { page } = await open(EIGHT);
    await act(page, 'more');

    await act(page, 'delete');

    expect(going(stage(page), '.acts')).toEqual(GOING);
    expect(stage(page).querySelectorAll('.moremenu')).toEqual([]);
  });

  it('grows the picker to its further reactions in 160 ms', async () => {
    const { page } = await open(EIGHT);
    await act(page, 'react');
    arrive();

    await page.click(page.find('.plus', page.byId('msgs')));

    const grown = moves.filter(({ node }) => node.matches('.rxp'));
    expect(grown.map(({ frames, timing }) => [frames.map(({ height }) => height), timing.duration])).toEqual([[['48px', '136px'], 160]]);
  });

  it('has the picker at its full height at once under reduced motion', async () => {
    const { page } = await open(EIGHT, { reduced: true });
    await act(page, 'react');
    arrive();

    await page.click(page.find('.plus', page.byId('msgs')));

    expect(page.byId('msgs').querySelectorAll('.xtra')).not.toEqual([]);
    expect(moves.filter(({ node }) => node.matches('.rxp'))).toEqual([]);
  });

  it('fades the further reactions in', async () => {
    const { page } = await open(EIGHT);
    await act(page, 'react');

    await page.click(page.find('.plus', page.byId('msgs')));

    expect(movesOf('.xtra')[0]).toEqual([{ opacity: 0 }, { opacity: 1 }]);
  });

  it('fades the first lines in when a message is closed from further down', async () => {
    const long = Array.from({ length: 30 }, (_, line) => `Point ${line + 1}`).join('\n');
    const { page } = await open([q(1, long), ...EIGHT.slice(1)]);
    await page.click(page.find('.fold', bubble(page, 1)));
    arrive();
    scrollTo(page, 50);

    await page.click(page.find('.fold', bubble(page, 1)));

    expect(movesOf('P, p')).toEqual([[{ opacity: 0 }, { opacity: 1 }]]);
  });

  it('takes the More menu along into no thread slide', async () => {
    const { page } = await open(EIGHT);
    await act(page, 'more');

    await act(page, 'thread-start');

    const slid = moves.filter(({ node }) => node.matches('.tghost'));
    expect(slid.map(({ node }) => node.querySelectorAll('.moremenu').length)).toEqual([0]);
  });

  it('brings short news up with the list as one', async () => {
    const { page, server, msgs } = await open(EIGHT);
    const end = msgs.scrollTop;
    server.rows = [...EIGHT, a(9, 'The hall is closed.')];

    await news();

    expect(msgs.scrollTop - end).toBe(100);
    const start = (id: number) => moves.filter(({ node }) => node === bubble(page, id)).map(startOf).find((y) => y !== 0);
    expect([start(8), start(9)]).toEqual([100, 100]);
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
  const cameBy = (page: Page, id: number) => slides().filter(({ node }) => node === bubble(page, id)).map(startOf);

  it('goes with its row alone changed, and the rows under it glide up around a reader further up', async () => {
    const { page, server, msgs } = await open(OFFERED);
    const before = [1, 2, 3, 4].map((id) => bubble(page, id));
    scrollTo(page, 50);

    server.rows = [q(1, 'One?'), a(2, 'First.'), ...EIGHT.slice(2)];
    await news();

    expect(bubble(page, 2).querySelectorAll('button.open')).toEqual([]);
    expect([1, 2, 3, 4].map((id, k) => bubble(page, id) === before[k])).toEqual([true, true, true, true]);
    expect(msgs.scrollTop).toBe(50);
    expect([cameBy(page, 2), cameBy(page, 3)]).toEqual([[], [34]]);
  });

  it('gives way to the line of its thread, and the rows under it glide by the difference', async () => {
    lined();
    const { page, server, msgs } = await open(OFFERED);
    scrollTo(page, 50);

    server.conversations = [THREAD];
    await page.telegram('activated');

    expect([bubble(page, 2).querySelector('button.open')?.hidden, msgs.querySelectorAll('.tline').length]).toEqual([true, 1]);
    expect(msgs.scrollTop).toBe(50);
    // The line is 40 px high and the button was 34.
    expect([cameBy(page, 2), cameBy(page, 3)]).toEqual([[], [-6]]);
  });

  it('hands the keyboard to the line of its thread', async () => {
    const { page, server } = await open(OFFERED);
    page.find('button.open', bubble(page, 2)).focus();

    server.conversations = [THREAD];
    await page.telegram('activated');

    expect(page.doc.activeElement.getAttribute('aria-label')).toBe('Thread, 2 messages');
  });

  it('fades back in when the thread is gone', async () => {
    const { page, server } = await open(OFFERED);
    server.conversations = [THREAD];
    await page.telegram('activated');
    moves = [];

    server.conversations = [];
    await page.telegram('activated');

    const button = page.find('button.open', bubble(page, 2));
    expect(button.hidden).toBe(false);
    expect(moves.filter(({ node }) => node === button).map(({ frames, timing }) => [frames, timing.duration])).toEqual([[[{ opacity: 0 }, { opacity: 1 }], 120]]);
  });

  it('comes back as the line of the thread fades where it stood', async () => {
    lined();
    const { page, server } = await open(OFFERED);
    scrollTo(page, 0);
    server.conversations = [THREAD];
    await page.telegram('activated');

    server.conversations = [];
    await page.telegram('activated');

    // Under the time and two messages, without the 34 px of the button.
    expect(page.byId('stage').querySelectorAll('.tline').map((line) => [line.classList.contains('leaving'), line.style.top])).toEqual([[true, '220px']]);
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

  it('comes in as one piece with an answer that arrives', async () => {
    const { page, server } = await open(FOUR);
    server.send = () => ok({ question: { id: 20, at: at(20) }, answer: { ...a(21, 'Part.'), whole: 'The whole answer.', thread: 'offer' } });

    await send(page, 'Three?');

    const button = page.find('button.open', bubble(page, 21));
    expect(bubble(page, 21).querySelector('p')?.querySelectorAll('span').map((word) => word.textContent)).toEqual(['The', 'whole', 'answer.']);
    expect([button.className, button.querySelectorAll('span').length]).toEqual(['open quiet rb', 0]);
  });
});

describe('the message field', () => {
  it('is low again after a long first text is sent', async () => {
    const { page } = await open(FOUR);
    const field = page.byId('text');
    // As in a browser, the content is never read lower than the field stands.
    field.measure = () => Math.max(field.value === '' ? 40 : 120, Number.parseFloat(field.style.height) || 0);
    await page.type(field, 'A long question');
    expect(field.style.height).toBe('120px');

    await page.click(page.byId('go'));

    expect(field.style.height).toBe('40px');
  });
});

describe('a card between the messages', () => {
  const step = (id: number, state = 'done') => ({ id: String(id), text: `Step ${id}`, state });
  const cameBy = (page: Page, id: number) => slides().filter(({ node }) => node === bubble(page, id)).map(startOf);
  /** Animations of a height lay the list out again on every frame. */
  const heights = () => moves.filter(({ frames }) => frames.some((frame) => 'height' in frame || 'maxHeight' in frame));
  const plan = (page: Page): FakeElement => page.find('.phead', page.byId('msgs'));

  /** The chat after a question was answered in two steps, which stand folded over its answer. */
  async function planned({ reduced = false } = {}) {
    const chat = await open(FOUR, { reduced });
    chat.server.send = () => ok({ ...(answered(20, 'Third.').body as object), steps: [step(1), step(2)] });
    await send(chat.page, 'Three?');
    chat.server.rows = [...FOUR, q(20, 'Three?'), a(21, 'Third.')];
    await news();
    arrive();
    return chat;
  }

  it('has the rows above an error card glide up by its height, for a reader at the end', async () => {
    const { page, server, msgs } = await open(FOUR);
    let fail: (reply: Reply) => void = () => undefined;
    server.send = () => new Promise((resolve) => (fail = resolve));
    await send(page, 'Three?');
    arrive();
    const top = msgs.scrollTop;

    fail(BROKE);
    await flush();

    // The card and the actions of the answer above it take 40 px more than the line of the run did.
    expect([msgs.scrollTop - top, cameBy(page, 4), heights()]).toEqual([40, [40], []]);
  });

  it('sends the question of an error card in the frame of the tap', async () => {
    const { page, server } = await open(FOUR);
    server.send = () => BROKE;
    await send(page, 'Three?');
    arrive();

    fire(tryAgain(page)[0]!, 'click');

    expect(page.byId('msgs').querySelectorAll('.kard.err').length).toBe(0);
    expect(heights()).toEqual([]);
  });

  it('has the rows above a line that becomes a plan glide up by what it adds, for a reader at the end', async () => {
    const { page, server, msgs } = await open(FOUR);
    server.work = { verb: 'Reading', startedAt: '2026-03-10T09:01:00.000Z' };
    await send(page, 'Three?');
    await news();
    arrive();
    const top = msgs.scrollTop;

    server.work = { verb: 'Reading', startedAt: '2026-03-10T09:01:00.000Z', steps: [step(1, 'running'), step(2, 'waiting')] };
    await news();

    // The steps add 60 px.
    expect([msgs.scrollTop - top, cameBy(page, 4), heights()]).toEqual([60, [60], []]);
  });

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

  it('opens a plan under the finger, and the answer below it glides down by what it adds', async () => {
    const { page, msgs } = await planned();
    const top = msgs.scrollTop;

    await page.click(plan(page));

    expect([msgs.scrollTop, cameBy(page, 20), cameBy(page, 21), heights()]).toEqual([top, [], [-60], []]);
  });

  it('shuts a plan at once, and the answer below it glides up by what goes', async () => {
    const { page, msgs } = await planned();
    await page.click(plan(page));
    arrive();
    const top = msgs.scrollTop;

    await page.click(plan(page));

    expect([msgs.querySelector('.stw')?.hidden, msgs.scrollTop, cameBy(page, 21), heights()]).toEqual([true, top, [60], []]);
  });

  /** Four actions of the last answer, one card each. */
  const ACTIONS = [9, 10, 11, 12].map((id) => ({ id: `c${id}`, messageId: id, kind: 'create_issue', title: `Create ${id}`, lines: ['Operations'], state: 'waiting', doAll: true }));
  const ASKED = [...FOUR, ...ACTIONS.map(({ messageId }): Row => ({ ...a(messageId, 'A card'), card: true }))];
  const STEPS = ['Hall', 'Posters', 'Call'].map((title) => ({ what: 'New task in Linear', title, facts: [] }));
  const BATCH = { id: 'B', messageId: 9, kind: 'linear_batch', title: '3 tasks in Linear', lines: [], items: STEPS, state: 'waiting', doAll: true };

  it('has the rows above a card glide up as its list comes back from one by one, for a reader at the end', async () => {
    const { page, msgs } = await open([...FOUR, { ...a(9, 'A card'), card: true }], { cards: [BATCH] });
    await page.click(page.find('.bfoot .one', msgs));
    arrive();
    const top = msgs.scrollTop;

    await page.click(page.find('.tolist', msgs));

    // The list is 60 px of the card.
    expect([msgs.querySelectorAll('.rows li').length, msgs.scrollTop - top, cameBy(page, 4), heights()]).toEqual([3, 60, [60], []]);
  });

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

  it('moves nothing for a plan that is opened under reduced motion', async () => {
    const { page, msgs } = await planned({ reduced: true });

    await page.click(plan(page));

    expect([msgs.querySelector('.stw')?.hidden, slides()]).toEqual([false, []]);
  });
});

describe('what comes in after an answer', () => {
  const HALL = { id: 'HALL', messageId: 22, kind: 'create_issue', title: 'Create HALL', lines: [], state: 'waiting', doAll: true };
  const card22: Row = { ...a(22, 'Card 22'), card: true };
  const UNCARDED: Row[] = [...FOUR, q(20, 'Three?'), { ...a(21, 'Third.'), thread: 'offer' }];
  const ANSWERED: Row[] = [...UNCARDED, card22];
  const KINDS = ['deckrow', 'open', 'acts', 'think'];
  /** The fades under way, in the order they were set out: what fades, from when and for how long. */
  const fades = () =>
    moves
      .filter(({ node, frames, running }) => running && 'opacity' in frames[0]! && KINDS.some((kind) => node.classList.contains(kind)))
      .map(({ node, timing }) => [KINDS.find((kind) => node.classList.contains(kind)), timing.delay ?? 0, timing.duration]);
  const cardRow = (page: Page): FakeElement => page.find('.deckrow', page.byId('msgs'));

  /** A question on its way with the line of the work under it; `reply` answers it with one card. `early` has the card up before that. */
  async function asking({ reduced = false, early = null as Row[] | null } = {}) {
    const chat = await open(FOUR, { reduced });
    let take: (reply: Reply) => void = () => undefined;
    let clientId: unknown;
    chat.server.send = (body) => {
      clientId = body.clientId;
      return new Promise((resolve) => (take = resolve));
    };
    await send(chat.page, 'Three?');
    if (early !== null) {
      Object.assign(chat.server, { rows: early.map((row) => (row.id === 20 ? { ...row, clientId } : row)), cards: [HALL], work: { verb: 'Reading', startedAt: at(20) } });
      await news();
    }
    arrive();
    const reply = async () => {
      Object.assign(chat.server, { rows: ANSWERED, cards: [HALL], work: undefined });
      take(ok({ question: { id: 20, at: at(20) }, answer: { ...a(21, 'Third.'), thread: 'offer' }, cards: [HALL] }));
      await flush();
    };
    return { ...chat, reply };
  }

  it('shows the card, the button into a thread and the actions 50 ms apart, once the rows have made room', async () => {
    const { reply } = await asking();

    await reply();
    await news();

    expect(fades()).toEqual([['think', 0, 100], ['deckrow', 180, 200], ['open', 230, 200], ['acts', 280, 200]]);
  });

  it('shows them together once the line of the work is gone under reduced motion', async () => {
    const { reply } = await asking({ reduced: true });

    await reply();
    await news();

    expect(fades()).toEqual([['think', 0, 120], ['deckrow', 120, 120], ['open', 120, 120], ['acts', 120, 120]]);
  });

  it('holds them until the words of the answer are in', async () => {
    const { reply } = await asking();
    const words = function (this: FakeElement) {
      const word = this.querySelector('.w');
      return word === null ? [] : [{ effect: { target: word, getComputedTiming: () => ({ endTime: 900 }) }, currentTime: 0 }];
    };
    Object.defineProperty(FakeElement.prototype, 'getAnimations', { configurable: true, value: words });
    onTestFinished(() => void Reflect.deleteProperty(FakeElement.prototype, 'getAnimations'));

    await reply();
    await news();

    expect(fades()).toEqual([['think', 0, 100], ['deckrow', 900, 200], ['open', 950, 200], ['acts', 1000, 200]]);
  });

  it('starts no wait over when the list is drawn again in the middle of one', async () => {
    const { page, server, reply } = await asking();
    await reply();
    await news();
    scrollTo(page, 100_000);
    for (const { run } of slides()) run.onfinish?.();
    for (const { node, run } of moves) if (!node.classList.contains('think')) Object.assign(run, { currentTime: 100 });

    server.rows = [q(1, 'One, changed?'), ...ANSWERED.slice(1)];
    await news();

    expect(fades()).toEqual([['think', 0, 100], ['deckrow', 80, 200], ['open', 130, 200], ['acts', 180, 200]]);
  });

  it('brings in a card that comes later once, and nothing in it by itself', async () => {
    const { page, server } = await open(UNCARDED);

    Object.assign(server, { rows: ANSWERED, cards: [HALL] });
    await news();

    expect(moves.filter(({ node }) => cardRow(page).contains(node)).map(({ node, timing }) => [node === cardRow(page), timing.delay, timing.duration])).toEqual([[true, 180, 200]]);
  });

  it('brings a card that the question passes in at its new place, without a way across it', async () => {
    const { page, reply } = await asking({ early: [...FOUR, card22] });

    await reply();

    expect(slides().filter(({ node }) => node === cardRow(page))).toEqual([]);
    expect(fades().filter(([kind]) => kind === 'deckrow')).toEqual([['deckrow', 180, 200]]);
  });

  it('keeps a card out of sight and reach until its turn', async () => {
    const { page, reply } = await asking();

    await reply();
    await news();

    const [card] = moves.filter(({ node }) => node === cardRow(page));
    expect([card!.frames.map(({ visibility }) => visibility), (card!.timing as { fill?: string }).fill]).toEqual([['hidden', 'visible'], 'backwards']);
  });

  it('moves a card that holds the focus like any row when the question passes it', async () => {
    const { page, reply } = await asking({ early: [...FOUR, card22] });
    const field = cardRow(page).querySelector('input')!;
    field.focus();

    await reply();

    expect(fades().filter(([kind]) => kind === 'deckrow')).toEqual([]);
    expect(slides().filter(({ node }) => node === cardRow(page)).length).toBe(1);
    expect(page.doc.activeElement).toBe(field);
  });

  it('takes the line of the work away at once where a card stands under reduced motion', async () => {
    const { page, reply } = await asking({ reduced: true, early: [...FOUR, q(20, 'Three?'), card22] });

    await reply();

    expect(page.byId('msgs').querySelectorAll('.think')).toEqual([]);
    expect(fades().filter(([kind]) => kind === 'think')).toEqual([]);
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

  it('keeps a reader at the end there when its row comes back', async () => {
    const { page, msgs } = await asking();
    await send(page, 'By date');
    await act(page, 'waiting-remove');
    arrive();
    // The browser moves a list that has got too short for its place, and says so.
    scrollTo(page, msgs.scrollTop);
    expect(msgs.scrollTop).toBe(320);

    await page.click(page.find('.undo', page.byId('toastw')));

    expect([waits(page), msgs.scrollTop]).toEqual(['By date', 372]);
  });

  it('leaves a reader further up at the message in view as it starts to wait', async () => {
    const { page, msgs } = await asking();
    scrollTo(page, 100);

    await send(page, 'By date');

    expect([waits(page), msgs.scrollTop, slides()]).toEqual(['By date', 100, []]);
  });

  it('has its words in the field at once when it is taken back', async () => {
    const { page, field } = await asking();
    for (const words of ['By date', 'UK only', 'Short']) await send(page, words);
    arrive();

    await act(page, 'waiting-edit');

    expect([waits(page), field.value, field.style.height]).toEqual([null, 'By date\nUK only\nShort', '60px']);
  });

  it('goes when the walk down a long answer has come to its end', async () => {
    const { page, msgs, sent, reply } = await asking();
    await send(page, 'By date');
    await reply(0, answered(20, LONG));
    const walked = [[...sent], waits(page), msgs.scrollTop];
    // The words take 242 ms and the last part of the way 280.
    await later(480);
    const settling = [...sent];
    await later(80);

    expect(walked).toEqual([['Three?'], 'By date', 372]);
    expect(settling).toEqual(['Three?']);
    expect([sent, waits(page)]).toEqual([['Three?', 'By date'], null]);
  });

  it('goes at once under reduced motion', async () => {
    const { page, sent, reply } = await asking({ reduced: true });
    await send(page, 'By date');

    await reply(0, answered(20, LONG));

    expect(sent).toEqual(['Three?', 'By date']);
  });

  it('goes at once when the answer comes to a hidden page', async () => {
    const { page, sent, reply } = await asking();
    await send(page, 'By date');
    await hide(page);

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

  it('rises into the list out of the row it stood in', async () => {
    const { page, reply } = await asking();
    Object.defineProperty(page.byId('waiting'), 'getBoundingClientRect', { value: () => ({ top: 500 }) });
    await send(page, 'By date');
    await reply(0, answered(20, 'Yes.'));
    await later(480);
    const own = slides().filter(({ node }) => node.contains(asked(page, 'By date'))).map((move) => [(move.node as FakeElement & { offsetTop: number }).offsetTop - page.byId('msgs').scrollTop + startOf(move), move.timing.duration]);

    expect([waits(page), own]).toEqual([null, [[500, 320]]]);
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

  it('walks down with the words only until the answer starts under the header', async () => {
    const rect = Object.getOwnPropertyDescriptor(FakeElement.prototype, 'getBoundingClientRect')!.value as (this: FakeElement) => unknown;
    // Every word stands far below the view, so the walk would go to the end of the list.
    const value = function (this: FakeElement): unknown {
      return this.tagName === 'SPAN' ? { top: 5000, left: 0, right: 0, bottom: 5000, width: 0, height: 0 } : rect.call(this);
    };
    Object.defineProperty(FakeElement.prototype, 'getBoundingClientRect', { configurable: true, value });

    const { msgs } = await keeping();

    expect(Math.floor(msgs.scrollTop)).toBe(436);
  });

  it('keeps the start of a long answer under the header under reduced motion', async () => {
    const { msgs, sent } = await keeping({ reduced: true });

    expect([sent, msgs.scrollTop]).toEqual([['Three?', 'By date'], 436]);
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

  it('goes only once the card of that answer has come in', async () => {
    const { page, server, sent, reply } = await asking();
    await send(page, 'By date');
    Object.assign(server, { rows: carded('Yes.'), cards: [HALL] });

    await reply(0, answered(20, 'Yes.'));
    await later(1500);
    const before = [page.byId('msgs').querySelectorAll('.deckrow').length, [...sent]];
    arrive();
    await flush();

    expect([before, sent]).toEqual([[1, ['Three?']], ['Three?', 'By date']]);
  });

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

  it.each([
    ['a long', LONG],
    ['a short', 'Yes.'],
  ])('keeps the start of %s answer under the header as its card comes in below it', async (_name, words) => {
    const { page, server, msgs, sent, reply } = await asking({ reduced: true });
    await send(page, 'By date');
    Object.assign(server, { rows: carded(words), cards: [HALL] });

    await reply(0, answered(20, words));
    arrive();
    await flush();

    expect([msgs.querySelectorAll('.deckrow').length, sent, msgs.scrollTop]).toEqual([1, ['Three?', 'By date'], 436]);
  });

  it('keeps the start of an answer under the header as the plan of the next one grows', async () => {
    const { page, server, msgs, reply } = await asking({ reduced: true });
    await send(page, 'By date');
    await reply(0, answered(20, 'Yes.'));
    // The reader's view has just the room for what stands under that start.
    Object.defineProperty(msgs, 'clientHeight', { configurable: true, value: msgs.scrollHeight - msgs.scrollTop });
    server.work = { verb: 'Reading', steps: [{ id: '1', text: 'Step 1', state: 'running' }] };

    await news();

    expect([page.find('.phead', msgs).getAttribute('aria-expanded'), msgs.scrollHeight - msgs.clientHeight, msgs.scrollTop]).toEqual(['true', 496, 436]);
  });

  it('takes the list to the end after a short answer in a view with room for it', async () => {
    const { page, msgs, sent, reply } = await asking({ reduced: true });
    await send(page, 'By date');
    Object.defineProperty(msgs, 'clientHeight', { configurable: true, value: 600 });

    await reply(0, answered(20, 'Yes.'));

    expect([sent, msgs.scrollTop, msgs.classList.contains('up')]).toEqual([['Three?', 'By date'], 220, false]);
  });

  it('leaves a reader further up in place when a file of the message that went is uploaded', async () => {
    const uploads: { onload?: () => void; status?: number; responseText?: string }[] = [];
    vi.stubGlobal(
      'XMLHttpRequest',
      class {
        upload = {};
        onload?: () => void;
        status?: number;
        responseText?: string;
        open(): void {}
        setRequestHeader(): void {}
        send(): void {
          uploads.push(this);
        }
      },
    );
    const { page, msgs, sent, reply } = await asking({ reduced: true });
    const input = page.byId('pick-file');
    Object.assign(input, { files: [{ name: 'plan.pdf', type: 'application/pdf', size: 1000 }] });
    fire(input, 'change');
    await flush();
    await send(page, 'By date');
    scrollTo(page, 100);
    await reply(0, answered(20, LONG));
    const before = [[...sent], msgs.scrollTop];

    Object.assign(uploads[0]!, { status: 200, responseText: JSON.stringify({ fileId: 'f1', kind: 'pdf', name: 'plan.pdf', bytes: 1000, pages: 1 }) });
    uploads[0]!.onload!();
    await flush();

    expect(before).toEqual([['Three?'], 100]);
    expect([sent, msgs.scrollTop]).toEqual([['Three?', 'By date'], 100]);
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

  it('goes to the end by the button to the latest answer', async () => {
    const { page, msgs } = await keeping({ reduced: true });

    await page.click(page.find('[data-action="latest"]'));

    expect([msgs.scrollTop, msgs.scrollHeight - msgs.clientHeight]).toEqual([820, 820]);
  });

  it('follows the next answer to its end for a reader who stands at the end by then', async () => {
    const { page, msgs, reply } = await keeping({ reduced: true });
    scrollTo(page, msgs.scrollHeight - msgs.clientHeight);

    await reply(1, answered(22, 'Done.'));
    const end = msgs.scrollHeight - msgs.clientHeight;

    expect([end > 820, msgs.scrollTop]).toEqual([true, end]);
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

  it('counts a reader 40 px short of the end of another chat as being at its end', async () => {
    const other = [...EIGHT];
    const { page, msgs } = await keeping({ reduced: true, other });
    await visit(page, 'Budget');
    scrollTo(page, msgs.scrollHeight - msgs.clientHeight - 40);

    // A question asked there from another device.
    other.push(q(9, 'Five?'));
    await news();

    expect(msgs.scrollTop).toBe(msgs.scrollHeight - msgs.clientHeight);
  });

  /** How the height of the row's slot was moved: from, to and how long. */
  const heights = () => moves.filter(({ node }) => node.id === 'waiting').map(({ frames, timing }) => [frames[0]!.height, frames[1]!.height, timing.duration]);
  /** A slot that is as high as its row, `ROW` px with one line of words and 20 px more for each further one. */
  const measured = (page: Page): void => {
    const slot = page.byId('waiting');
    const high = (node: FakeElement) => ROW + ((node.querySelector('.wt')?.textContent ?? '').split('\n').length - 1) * 20;
    Object.defineProperty(slot, 'offsetHeight', { get: () => (slot.children.length > 0 ? high(slot.children[0]!) : 0) });
    Object.defineProperty(FakeElement.prototype, 'offsetHeight', { configurable: true, get: function (this: FakeElement) { return this.className.startsWith('waitrow') ? high(this) : (layout(this) ?? 0); } });
  };
  const fades = (name: string) => moves.filter(({ node, frames }) => node.className.split(' ').includes(name) && 'opacity' in frames[0]!).map(({ timing }) => timing.duration);

  it('opens its height as a message starts to wait, in 240 ms', async () => {
    const { page } = await asking();
    measured(page);

    await send(page, 'By date');

    expect(heights()).toEqual([['0px', '52px', 240]]);
  });

  it('closes its height in 240 ms as it is removed, out of reach while it goes', async () => {
    const { page } = await asking();
    measured(page);
    await send(page, 'By date');
    arrive();

    await act(page, 'waiting-remove');
    const going = [heights(), page.byId('waiting').children.map((node) => node.inert), page.byId('waiting').querySelectorAll('[data-action]').length];
    arrive();

    expect([...going, page.byId('waiting').children.length]).toEqual([[['52px', '0px', 240]], [true], 0, 0]);
  });

  it('takes its place at once under reduced motion, and only fades for 120 ms', async () => {
    const { page } = await asking({ reduced: true });
    measured(page);
    await send(page, 'By date');
    const came = [heights(), fades('waitrow')];
    arrive();

    await act(page, 'waiting-remove');
    const left = page.byId('composer').querySelectorAll('.leaving').map((node) => [node.inert, (node.style as unknown as { zIndex: string }).zIndex]);

    expect([came, heights(), page.byId('waiting').children.length, left, fades('leaving')]).toEqual([[[], [120]], [], 0, [[true, '-1']], [120]]);
  });

  it('follows the height of a joined line in 200 ms', async () => {
    const { page } = await asking();
    measured(page);
    await send(page, 'By date');
    arrive();

    await send(page, 'UK only');

    expect(heights()).toEqual([['52px', '72px', 200]]);
  });

  it('brings in the sign and the words Not sent in 160 ms as it is held', async () => {
    const { page, reply } = await asking();
    await send(page, 'By date');
    arrive();

    await reply(0, DOWN);

    expect([fades('wi'), fades('wn')]).toEqual([[160], [160]]);
  });

  it('is drawn in its place without motion when its chat is opened again', async () => {
    const { page } = await asking({ other: EIGHT });
    await send(page, 'By date');
    await visit(page, 'Budget');
    arrive();

    await visit(page, null);

    expect([waits(page), heights()]).toEqual(['By date', []]);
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

  /** Presses the control as a mouse does; true when the focus is left where it was. */
  const pressed = (control: FakeElement): boolean => {
    let kept = false;
    fire(control, 'mousedown', { preventDefault: () => (kept = true) });
    return kept;
  };

  it('does not take the focus as a pointer presses the x', async () => {
    const { page } = await asking();
    await send(page, 'By date');

    expect(pressed(page.find('[data-action="waiting-remove"]'))).toBe(true);
  });

  it('does not take the focus as a pointer presses Undo', async () => {
    const { page } = await asking();
    await send(page, 'By date');
    await act(page, 'waiting-remove');

    expect(pressed(page.find('.undo', page.byId('toastw')))).toBe(true);
  });

  it('does not bring the reader to the field after an x pressed from elsewhere', async () => {
    const { page, field } = await asking();
    await send(page, 'By date');
    field.blur();
    // Some browsers give a pressed button the focus.
    page.find('[data-action="waiting-remove"]').focus();

    await act(page, 'waiting-remove');

    expect([waits(page), page.doc.activeElement === field]).toEqual([null, false]);
  });

  it('leaves the focus where it was after Undo by pointer, not on the menu button', async () => {
    const { page, field } = await asking();
    await send(page, 'By date');
    await act(page, 'waiting-remove');

    await page.click(page.find('.undo', page.byId('toastw')));

    expect([waits(page), page.doc.activeElement === field]).toEqual(['By date', true]);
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

  it('stays with its chat, its row and the draft beside it, when another one is opened and left', async () => {
    const { page, msgs, field } = await asking({ other: EIGHT });
    await send(page, 'By date');
    await page.type(field, 'And the\nrooms');

    await visit(page, 'Budget');
    const there = [waits(page), field.value, msgs.clientHeight, msgs.scrollTop];
    await visit(page, null);

    expect(there).toEqual([null, '', 300, 560]);
    expect([waits(page), field.value, msgs.clientHeight, msgs.scrollTop]).toEqual(['By date', 'And the\nrooms', 228, 392]);
  });

  it('stays in its thread when the reader goes back, and goes there', async () => {
    const { page, msgs, sent, reply } = await asking({ rows: [...FOUR.slice(0, 3), { ...a(4, 'Second.'), thread: 'offer' }], thread: true });
    await send(page, 'By date');
    const inside = [waits(page), msgs.clientHeight];

    await page.back();
    const outside = [waits(page), msgs.clientHeight, msgs.scrollTop, texts(page).at(-1)];
    await reply(0, answered(20, LONG));

    expect(inside).toEqual(['By date', 248]);
    // The time, four messages, the button into the thread and the row of actions: 494 px.
    expect(outside).toEqual([null, 300, 194, 'Second.']);
    expect(sent).toEqual(['Three?', 'By date']);
  });

  it('goes in its own chat when the reader leaves during the walk', async () => {
    const { page, sent, reply } = await asking({ other: EIGHT });
    await send(page, 'By date');
    await reply(0, answered(20, LONG));

    await visit(page, 'Budget');

    expect([sent, waits(page), texts(page).at(-1)]).toEqual([['Three?', 'By date'], null, 'Fourth.']);
  });
});
