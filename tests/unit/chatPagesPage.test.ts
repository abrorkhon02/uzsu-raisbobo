import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageHoldsQuote } from '../../src/format/quotedWords.js';
import { type FakeElement, type FakeNode, FakeRange, FakeSelection, FakeText, fire } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply, formOpen } from '../helpers/miniApp';

// The Pages page: the Notion pages of the person's branches, opened from the row in the menu that the conversations
// carry, with the front, groups, search and the pages themselves over it.

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const EDITED = '2026-12-20T10:00:00.000Z';
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [START, EVENTS, TEAM, WEEK1, WEEK2, LOST, LINKED, UK_HOME] = [1, 2, 3, 4, 5, 6, 7, 8].map(id) as [string, string, string, string, string, string, string, string];

const card = (at: string, title: string, line: string, more: object = {}): object => ({ id: at, title, icon: null, line, edited: EDITED, ...more });
const START_CARD = card(START, 'Start here', 'Welcome to the team.', { icon: '👋' });
const WEEK1_CARD = card(WEEK1, 'Week 1', 'Write to for the keys.');
const WEEK2_CARD = card(WEEK2, 'Week 2', 'Meet the lighthouse keepers.');
const LOST_CARD = card(LOST, 'Old notes', 'Not for this person.');
const EVENTS_TILE = { id: EVENTS, title: 'Events', icon: '🎪', count: 2, kind: 'rows' };
const TEAM_TILE = { id: TEAM, title: 'Onboarding', icon: '🧭', count: 2, kind: 'pages' };
const GERMANY = { key: 'DE', name: 'Germany', home: START_CARD, groups: [EVENTS_TILE, TEAM_TILE], pages: [START_CARD, WEEK1_CARD, WEEK2_CARD] };
const UK_HOME_CARD = card(UK_HOME, 'Renting a lighthouse', 'Ask for the contract.', { icon: '🏠' });
const UK = { key: 'UK', name: 'UK', home: UK_HOME_CARD, groups: [], pages: [UK_HOME_CARD] };
const GLOBAL = [GERMANY, UK];
const DOWN = { key: 'DE', name: 'Germany', down: true, home: null, groups: [], pages: [] };
const GROUP = { state: 'ok', title: 'Onboarding', icon: '🧭', page: TEAM, items: [WEEK1_CARD, WEEK2_CARD] };

const notionUrl = (at: string): string => `https://www.notion.so/${at.replaceAll('-', '')}`;
const pageFor = (at: string, more: object = {}): object => ({ id: at, title: 'Start here', icon: '👋', url: notionUrl(at), edited: EDITED, minutes: 2, back: null, next: null, props: [], blocks: [], ...more });
const pageReply = (at: string, more: object = {}): Reply => ok({ state: 'ok', page: pageFor(at, more) });

const MAIN_BLOCKS = [
  { type: 'heading', level: 1, text: [{ t: '👋 Welcome' }] },
  { type: 'text', text: [{ t: 'Plain ' }, { t: 'bold', b: true }, { t: ' ' }, { t: 'italic', i: true }, { t: ' ' }, { t: 'struck', s: true }, { t: ' ' }, { t: 'code', c: true }] },
  { type: 'text', text: [{ t: '<img src=x onerror=alert(1)> <b>stays text</b>' }, { t: ' ' }, { t: 'bad link', a: 'javascript:alert(1)' }, { t: ' ' }, { t: 'web', a: 'https://linear.app/uzsu/issue/UZ-1' }] },
  { type: 'bullet', text: [{ t: 'First point' }], children: [{ type: 'text', text: [{ t: 'Nested note' }] }] },
  { type: 'bullet', text: [{ t: 'Second point' }] },
  { type: 'number', text: [{ t: 'One' }] },
  { type: 'number', text: [{ t: 'Two' }] },
  { type: 'quote', text: [{ t: 'Quoted words' }], children: [{ type: 'text', text: [{ t: 'Below quote' }] }] },
  { type: 'toggle', text: [{ t: 'More detail' }], children: [{ type: 'text', text: [{ t: 'Inside toggle' }] }] },
  { type: 'callout', icon: '💡', tone: 'info', text: [{ t: 'A tip' }], children: [{ type: 'text', text: [{ t: 'Tip detail' }] }] },
  { type: 'code', language: 'ts', text: 'const a = 1;' },
  { type: 'divider' },
  { type: 'table', head: [[{ t: 'Name' }], [{ t: 'Value' }]], rows: [[[{ t: 'A' }], [{ t: '1' }]], [[{ t: 'B' }], [{ t: '2' }]]] },
  { type: 'file', name: 'handbook.pdf', kind: 'pdf' },
  { type: 'page', id: LINKED, title: 'Week 1', icon: null },
  { type: 'link', url: 'https://studentsunion.uz/guide', title: 'Handbook' },
  { type: 'heading', level: 3, text: [{ t: 'Small heading' }] },
  { type: 'text', text: [{ t: 'After the small heading' }] },
  { type: 'heading', level: 2, text: [{ t: '📋 Checklist' }] },
  { type: 'todo', done: true, text: [{ t: 'Pack' }] },
  { type: 'todo', done: false, text: [{ t: 'Book' }], children: [{ type: 'text', text: [{ t: 'Ticket first' }] }] },
  { type: 'todo', done: false, text: [{ t: 'Go' }] },
];
const MAIN_PROPS = [
  { name: 'Tickets', type: 'url', text: 'https://Linear.app/uzsu/übersicht', url: 'https://linear.app/uzsu/%C3%BCbersicht' },
  { name: 'City', type: 'select', text: 'Berlin' },
  { name: 'Empty', type: 'text', text: '' },
];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Serve = NonNullable<OpenOptions['serve']>;

const chat = (serve: Serve = {}, options: OpenOptions = {}) =>
  openPage('index.html', {
    reduced: true,
    finePointer: true,
    userId: 7,
    userName: 'Lena',
    serve: {
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
      '/api/chat/changes': () => ok({ mark: 'm' }),
      '/api/chat/conversations': () => ok({ conversations: [], pages: true }),
      '/api/chat/skills': () => ok({ skills: [] }),
      '/api/chat/settings': () => ok({ reminders: 1, notes: { enabled: false, count: 0 }, skills: 1 }),
      '/api/chat/tasks': () => ok({ state: 'none' }),
      '/api/chat/routines': () => ok({ routines: [], mayPlan: true }),
      '/api/chat/reminders': () => ok({ reminders: [] }),
      '/api/chat/notes': () => ok({ enabled: true, notes: [] }),
      ...serve,
    },
    ...options,
  });

const openPages = async (page: Page): Promise<void> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.pagesrow'));
};

/** The open layer of Pages, the front or the one over it. */
const topLayer = (page: Page): FakeElement => {
  const opened = page.doc.body.querySelectorAll('.pgpage').filter((node) => !node.hidden && !node.inert);
  if (opened.length === 0) throw new Error('no open page');
  return opened[opened.length - 1]!;
};
const pagesOpen = (page: Page): boolean => page.doc.body.querySelectorAll('.pgpage').some((node) => !node.hidden && !node.inert);
const textOf = (page: Page, within: FakeElement, selector: string): string => page.find(selector, within).textContent;
const buttonByName = (page: Page, within: FakeElement, selector: string, name: string): FakeElement => {
  const found = within.querySelectorAll(selector).find((node) => node.textContent === name);
  if (found === undefined) throw new Error(`no ${selector} named ${name}`);
  return found;
};
const viewWords = (page: Page): string[] => {
  const layer = topLayer(page);
  const slot = layer.querySelector('.pgslot') ?? layer.querySelector('.pgunder')!;
  if (slot.querySelector('.pgwait') !== null) return ['loading'];
  return slot.querySelectorAll('.pgrow .pgname, .mcenter p, .mcenter button, .rempty p, .pgtx').map((node) => node.getAttribute('aria-label') ?? node.textContent);
};
const openedLinks = (): string[] => {
  const opened: string[] = [];
  (globalThis as unknown as { Telegram: { WebApp: { openLink: (url: string) => void } } }).Telegram.WebApp.openLink = (url) => opened.push(url);
  return opened;
};

/** The id a question goes under is made by the app. */
const MADE_ID: unknown = expect.any(String);
const WELCOME = [
  { type: 'callout', icon: '💡', tone: 'info', text: [{ t: 'A tip' }] },
  { type: 'heading', level: 2, text: [{ t: '📋 Checklist' }] },
  { type: 'todo', done: true, text: [{ t: 'Pack' }] },
  { type: 'todo', done: false, text: [{ t: 'Book' }] },
];
const stored = (at: number, answer: string): Reply => ok({ question: { id: at, at: EDITED }, answer: { id: at + 1, at: EDITED, markdown: answer } });
const sends = (page: Page): unknown[] =>
  page.requests
    .filter(({ path }) => path === '/api/chat/send')
    .map(({ body }) => {
      const { initData: _signed, ...rest } = body as Record<string, unknown>;
      return rest;
    });
/** Types into the field over the page and presses its button. */
const ask = async (page: Page, words: string): Promise<void> => {
  await page.type(page.find('.pgfield textarea', topLayer(page)), words);
  await page.click(page.find('[data-action="ask-send"]', topLayer(page)));
};
/** The "Start here" page, open; `first` is a question the main chat was asked before, `draft` what its field holds. */
const onStart = async (serve: Serve, { first, draft }: { first?: string; draft?: string } = {}, options: OpenOptions = {}): Promise<Page> => {
  const page = await chat({ '/api/chat/pages': () => ok({ state: 'ok', branches: [GERMANY] }), '/api/chat/notion_page': () => pageReply(START, { blocks: WELCOME }), ...serve }, options);
  if (first !== undefined) {
    await page.type(page.byId('text'), first);
    await page.click(page.byId('go'));
  }
  if (draft !== undefined) await page.type(page.byId('text'), draft);
  await openPages(page);
  await page.click(topLayer(page).querySelector('.pghero')!);
  return page;
};
/** Selects from the start of the text `from` to the end of the text `to` on the open page. */
function select(page: Page, from: string, to: string): void {
  const body = page.find('.pgdocbody', topLayer(page));
  const walk = (node: FakeNode): FakeText[] => (node instanceof FakeText ? [node] : node.childNodes.flatMap(walk));
  const texts = walk(body);
  const start = texts.find((node) => node.data === from);
  const end = texts.find((node) => node.data === to);
  if (start === undefined || end === undefined) throw new Error(`no text ${from} or ${to}`);
  page.doc.selection = new FakeSelection(page.doc, new FakeRange(body, start, 0, end, end.data.length));
  fire(page.doc.body, 'selectionchange');
}

/**
 * What a quote press marks: the words from the start of the marked range to its end, which stands 500 px down the fake
 * page, and the mark is read back from the highlight the browser would draw.
 */
const marks = (page: Page): (() => string | undefined) => {
  const highlights = new Map<string, { range: { from: FakeText; start: number; to: FakeText; end: number } }>();
  vi.stubGlobal('CSS', { highlights });
  vi.stubGlobal('Highlight', class { constructor(readonly range: unknown) {} });
  Object.assign(page.doc, {
    createRange: () => ({
      setStart(node: FakeText, offset: number) {
        Object.assign(this, { from: node, start: offset, startContainer: node });
      },
      setEnd(node: FakeText, offset: number) {
        Object.assign(this, { to: node, end: offset, endContainer: node });
      },
      getBoundingClientRect: () => ({ top: 500, bottom: 520, left: 0, right: 0, width: 0, height: 20 }),
    }),
  });
  return () => {
    const range = highlights.get('pagequote')?.range;
    if (range === undefined) return undefined;
    return range.from === range.to ? range.from.data.slice(range.start, range.end) : `${range.from.data.slice(range.start)}…${range.to.data.slice(0, range.end)}`;
  };
};
/** A question as the history gives it after a reload: the quote stands with its page. */
const askedOf = (words: string): Reply =>
  ok({ rows: [{ id: 5, at: EDITED, role: 'user', markdown: 'What is this?', mentions: [{ kind: 'page', id: START, name: 'Start here', url: notionUrl(START), quote: words }] }], mark: 'm', answering: false });
const FOLDED = [{ type: 'toggle', text: [{ t: 'More' }], children: [{ type: 'text', text: [{ t: 'The room is booked in May.' }] }] }];

describe('the Pages page', () => {
  it('stands in the menu only with pages in the conversations, and opens the front with home, tiles, rows and the branch kept', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    const without = await chat({ '/api/chat/conversations': () => ok({ conversations: [] }) });
    await without.click(without.byId('menubtn'));
    const withoutRow = without.doc.body.querySelectorAll('.pagesrow').length;

    const page = await chat({ '/api/chat/pages': () => ok({ state: 'ok', branches: GLOBAL }) });
    await page.click(page.byId('menubtn'));
    const menuRow = page.find('.pagesrow').textContent;
    await page.click(page.find('.pagesrow'));
    const front = topLayer(page);
    const summary = (layer: FakeElement): unknown => ({
      hero: [textOf(page, layer, '.pghero .pgname'), textOf(page, layer, '.pghero .pgline'), textOf(page, layer, '.pghero .pgmeta')],
      tiles: layer.querySelectorAll('.pgtile').map((node) => `${page.find('.pgname', node).textContent} | ${page.find('.pgcount', node).textContent}`),
      rows: layer.querySelectorAll('.pgrow').map((node) => [page.find('.pgname', node).textContent, page.find('.pgline', node).textContent, page.find('.pgmeta', node).textContent].join(' | ')),
      branches: layer.querySelectorAll('.pgswitch button').map((node) => `${node.textContent}:${node.getAttribute('aria-pressed')}`),
    });
    const germany = summary(front);

    await page.click(buttonByName(page, front, '.pgswitch button', 'UK'));
    const uk = summary(topLayer(page));
    await page.back();
    await openPages(page);

    expect({ withoutRow, menuRow, germany, uk, reopened: summary(topLayer(page)) }).toEqual({
      withoutRow: 0,
      menuRow: 'Notion pages',
      germany: {
        hero: ['Start here', 'Welcome to the team.', '20 Dec'],
        tiles: ['Events | 2 entries', 'Onboarding | 2 pages'],
        rows: ['Week 1 | Write to for the keys. | 20 Dec', 'Week 2 | Meet the lighthouse keepers. | 20 Dec'],
        branches: ['Germany:true', 'UK:false'],
      },
      uk: {
        hero: ['Renting a lighthouse', 'Ask for the contract.', '20 Dec'],
        tiles: [],
        rows: [],
        branches: ['Germany:false', 'UK:true'],
      },
      reopened: {
        hero: ['Renting a lighthouse', 'Ask for the contract.', '20 Dec'],
        tiles: [],
        rows: [],
        branches: ['Germany:false', 'UK:true'],
      },
    });
  });

  it('shows a group own page first, and Back, Escape and Telegram Back step out one layer at a time to the same place', async () => {
    const page = await chat({
      '/api/chat/pages': () => ok({ state: 'ok', branches: [GERMANY] }),
      '/api/chat/pages_group': () => ok(GROUP),
      '/api/chat/notion_page': ({ id: at }) =>
        at === TEAM
          ? pageReply(TEAM, { title: 'Onboarding', icon: '🧭', blocks: [{ type: 'text', text: [{ t: 'Own words' }] }] })
          : pageReply(WEEK1, { title: 'Week 1', blocks: [{ type: 'text', text: [{ t: 'Week words' }] }] }),
    });
    const groupRows = (): string[] => topLayer(page).querySelectorAll('.pgrow .pgname').map((node) => node.textContent);
    const ways = [
      ['Back', () => page.click(page.find('[data-action="pg-back"]', topLayer(page)))],
      ['Escape', async () => (fire(page.doc.activeElement, 'keydown', { key: 'Escape' }), flush())],
      ['Telegram', () => page.back()],
    ] as const;
    const steps: unknown[] = [];

    for (const [name, back] of ways) {
      await openPages(page);
      await page.click(buttonByName(page, topLayer(page), '.pgtile .pgname', 'Onboarding').closest('.pgtile')!);
      const rows = groupRows();
      await page.click(topLayer(page).querySelectorAll('.pgrow')[0]!);
      const opened = [textOf(page, topLayer(page), '.pgh1'), textOf(page, topLayer(page), '.pgdocbody .pgtx')];
      await back();
      const one = [textOf(page, topLayer(page), '.pgtitle'), textOf(page, topLayer(page), '.mback span')];
      await back();
      const two = [topLayer(page).querySelector('.pghero') !== null, textOf(page, topLayer(page), '.mback span')];
      await back();
      steps.push([name, rows, opened, one, two, pagesOpen(page)]);
    }

    expect(steps).toEqual([
      ['Back', ['Onboarding', 'Week 1', 'Week 2'], ['Onboarding', 'Own words'], ['Onboarding', 'Notion pages'], [true, 'Chat'], false],
      ['Escape', ['Onboarding', 'Week 1', 'Week 2'], ['Onboarding', 'Own words'], ['Onboarding', 'Notion pages'], [true, 'Chat'], false],
      ['Telegram', ['Onboarding', 'Week 1', 'Week 2'], ['Onboarding', 'Own words'], ['Onboarding', 'Notion pages'], [true, 'Chat'], false],
    ]);
  });

  it('searches one query at a time after 250 ms from two characters, keeps the last answer and returns to the front when empty', async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    const held: Array<(body: unknown) => void> = [];
    const page = await chat({
      '/api/chat/pages': () => ok({ state: 'ok', branches: [GERMANY] }),
      '/api/chat/pages_search': (body) => {
        asked.push(String(body.query));
        return new Promise<Reply>((resolve) => held.push((answer) => resolve(answer as Reply)));
      },
    });
    await openPages(page);
    const field = page.find('.pgpage .pgsearch input');
    const requests = (): number => page.requests.filter(({ path }) => path === '/api/chat/pages_search').length;
    const hero = (): boolean => topLayer(page).querySelector('.pghero') !== null;

    await page.type(field, 'a');
    await vi.advanceTimersByTimeAsync(1000);
    const oneLetter = [requests(), hero()];
    await page.type(field, 'li');
    await vi.advanceTimersByTimeAsync(249);
    const before = [requests(), viewWords(page)];
    await vi.advanceTimersByTimeAsync(1);
    const at = [requests(), viewWords(page)];
    await page.type(field, 'ligh');
    await vi.advanceTimersByTimeAsync(250);
    await page.type(field, 'light');
    await vi.advanceTimersByTimeAsync(250);
    const oneAtATime = [[...asked], requests()];
    held[0]!(ok({ state: 'ok', items: [card(WEEK1, 'Week 1', 'Stale')] }));
    await flush();
    const stale = [[...asked], viewWords(page)];
    held[1]!(ok({ state: 'ok', items: [card(WEEK2, 'Week 2', 'Meet the lighthouse keepers')] }));
    await flush();
    const last = [viewWords(page)];
    await page.type(field, 'zzz');
    await vi.advanceTimersByTimeAsync(250);
    held[2]!(ok({ state: 'ok', items: [] }));
    await flush();
    const none = [viewWords(page)];
    // One the server has no room for is asked for again after two seconds, once.
    await page.type(field, 'full');
    await vi.advanceTimersByTimeAsync(250);
    held[3]!({ status: 429, body: null });
    await vi.advanceTimersByTimeAsync(1999);
    const waiting = [requests(), viewWords(page)];
    await vi.advanceTimersByTimeAsync(1);
    held[4]!({ status: 429, body: null });
    await vi.advanceTimersByTimeAsync(5000);
    const full = [requests(), viewWords(page)];
    // Escape empties the field first and stays on the front.
    fire(field, 'keydown', { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(1000);

    expect({ oneLetter, before, at, oneAtATime, stale, last, none, waiting, full, empty: [hero(), requests(), field.value] }).toEqual({
      oneLetter: [0, true],
      before: [0, ['loading']],
      at: [1, ['loading']],
      oneAtATime: [['li'], 1],
      stale: [['li', 'light'], ['loading']],
      last: [['Week 2']],
      none: [['Nothing found']],
      waiting: [4, ['Nothing found']],
      full: [5, ['Too many at once, try later', 'Try again']],
      empty: [true, 5, ''],
    });
  });

  it('says Notion did not answer only when nothing is kept, reads again on Try again, and keeps a branch that went down', async () => {
    let answer: Reply = { status: 500, body: null };
    const page = await chat({ '/api/chat/pages': () => answer });
    await openPages(page);
    const failed = viewWords(page);
    answer = ok({ state: 'ok', branches: GLOBAL });
    await page.click(topLayer(page).querySelector('[data-action="pg-retry"]')!);
    const loaded = [textOf(page, topLayer(page), '.pghero .pgname'), viewWords(page)];
    await page.back();
    answer = { status: 500, body: null };
    await openPages(page);
    const kept = [textOf(page, topLayer(page), '.pghero .pgname'), topLayer(page).querySelectorAll('.mcenter').length];

    answer = ok({ state: 'ok', branches: [DOWN, UK] });
    await page.back();
    await openPages(page);
    const oneDown = [textOf(page, topLayer(page), '.pghero .pgname'), topLayer(page).querySelectorAll('.pgswitch button').map((node) => `${node.textContent}:${node.getAttribute('aria-pressed')}`)];
    await page.click(buttonByName(page, topLayer(page), '.pgswitch button', 'UK'));
    const other = textOf(page, topLayer(page), '.pghero .pgname');
    await page.back();

    // A branch that was never read and is down shows the failure, and the other branch is still there.
    const freshDown = await chat({ '/api/chat/pages': () => ok({ state: 'ok', branches: [DOWN, UK] }) });
    await openPages(freshDown);
    const down = viewWords(freshDown);
    await freshDown.click(buttonByName(freshDown, topLayer(freshDown), '.pgswitch button', 'UK'));
    const freshOther = textOf(freshDown, topLayer(freshDown), '.pghero .pgname');

    // A branch read before and down now keeps what was read, beside the branch that answered.
    let calls = 0;
    const staysPage = await chat({
      '/api/chat/pages': () => {
        calls += 1;
        return ok({ state: 'ok', branches: calls === 1 ? [GERMANY, UK] : [DOWN, UK] });
      },
    });
    await openPages(staysPage);
    await staysPage.back();
    await openPages(staysPage);
    const stayed = [textOf(staysPage, topLayer(staysPage), '.pghero .pgname'), topLayer(staysPage).querySelectorAll('.mcenter').length];

    expect({ failed, loaded, kept, oneDown, other, down, freshOther, stayed }).toEqual({
      failed: ['Notion did not answer', 'Try again'],
      loaded: ['Start here', ['Week 1', 'Week 2']],
      kept: ['Start here', 0],
      oneDown: ['Start here', ['Germany:true', 'UK:false']],
      other: 'Renting a lighthouse',
      down: ['Notion did not answer', 'Try again'],
      freshOther: 'Renting a lighthouse',
      stayed: ['Start here', 0],
    });
  });

  it('draws every block kind, keeps HTML and unsafe links as text, counts to-dos, follows a page link and opens a file in Notion', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    const replies: Record<string, Reply[]> = {
      [START]: [pageReply(START, { blocks: MAIN_BLOCKS, props: MAIN_PROPS, cut: true })],
      [LINKED]: [pageReply(LINKED, { title: 'Week 1', icon: null, blocks: [{ type: 'text', text: [{ t: 'Linked words' }] }] })],
    };
    const page = await chat({
      '/api/chat/pages': () => ok({ state: 'ok', branches: [GERMANY] }),
      '/api/chat/notion_page': ({ id: at }) => replies[String(at)]?.shift() ?? { status: 403, body: { state: 'not_available' } },
    });
    const opened = openedLinks();
    await openPages(page);
    await page.click(topLayer(page).querySelector('.pghero')!);
    const layer = topLayer(page);
    const doc = layer.querySelector('.pgdocbody')!;
    const cards = doc.querySelectorAll('.pgcard');
    const checklist = cards[1]!;
    const toggle = doc.querySelector('.pgtoggle')!;
    const toggleButton = toggle.querySelector('.pgtogrow')!;
    const beforeToggle = [toggle.classList.contains('shut'), toggleButton.getAttribute('aria-expanded'), toggle.querySelector('.pgkids')?.textContent];
    await page.click(toggleButton);
    const afterToggle = [toggle.classList.contains('shut'), toggleButton.getAttribute('aria-expanded')];
    const callout = doc.querySelector('.pgcall')!;
    const code = doc.querySelector('.pgcode')!;
    const fileButton = doc.querySelector('.pgref[data-action="pg-out"]')!;
    const pageLink = doc.querySelector('.pgref[data-action="pg-link"]')!;
    const webLink = doc.querySelector('a.pgref')!;
    const shown = {
      titles: cards.map((node) => [node.querySelector('.pgicon')?.textContent ?? '', node.querySelector('h2')?.textContent ?? '']),
      todos: [checklist.querySelector('.pgof')?.textContent ?? '', checklist.querySelector('.pgbar')?.dataset.n ?? '', ((checklist.querySelector('.pgbar')?.firstElementChild?.style as unknown as { width?: string } | undefined)?.width ?? '')],
      sub: doc.querySelector('.pgsub')?.textContent ?? '',
      lists: doc.querySelectorAll('.pglist').map((list) => `${list.tagName}:${[...list.children].map((item) => item.textContent).join('|')}`),
      quote: [...doc.querySelector('.pgquote')!.querySelectorAll('.pgtx')].map((node) => node.textContent),
      beforeToggle,
      afterToggle,
      callout: [callout.className, callout.querySelector('.pgcallhead .pgem')?.textContent, [...callout.querySelectorAll('.pgtx')].map((node) => node.textContent)],
      code: [code.querySelector('pre code')?.textContent, code.querySelector('.pgcopy')?.hasAttribute('data-id')],
      dividers: doc.querySelectorAll('.pghr').length,
      table: [[...doc.querySelectorAll('.pgtable thead th')].map((node) => node.textContent), [...doc.querySelectorAll('.pgtable tbody td')].map((node) => node.textContent)],
      file: [fileButton.querySelector('.pgrefname')?.textContent, fileButton.getAttribute('data-action')],
      pageLink: [pageLink.querySelector('.pgrefname')?.textContent, pageLink.getAttribute('data-action'), pageLink.getAttribute('data-id')],
      webLink: [webLink.textContent, webLink.getAttribute('href')],
      anchors: doc.querySelectorAll('a').map((node) => [node.textContent, node.getAttribute('href')]),
      words: [doc.querySelectorAll('img, script').length, [...doc.querySelectorAll('.pgtx b')].map((node) => node.textContent), [...doc.querySelectorAll('.pgtx i')].map((node) => node.textContent), [...doc.querySelectorAll('.pgtx .pgs')].map((node) => node.textContent), [...doc.querySelectorAll('.pgtx code')].map((node) => node.textContent), [...doc.querySelectorAll('.pgtx')].some((node) => node.textContent.includes('<img src=x onerror=alert(1)> <b>stays text</b>')), [...doc.querySelectorAll('.pgtx')].some((node) => node.textContent.includes('bad link'))],
      props: layer.querySelectorAll('.pgprop').map((node) => [page.find('.pgkey', node).textContent, page.find('.pgval', node).textContent, node.querySelector('a')?.getAttribute('href') ?? null]),
      next: [...doc.querySelectorAll('.pgnext')].map((node) => node.textContent),
    };

    await page.click(fileButton);
    const afterFile = [...opened];
    await page.click(pageLink);
    const linked = [textOf(page, topLayer(page), '.pgh1'), textOf(page, topLayer(page), '.pgdocbody .pgtx')];
    await page.click(page.find('[data-action="pg-back"]', topLayer(page)));
    const back = [textOf(page, topLayer(page), '.pgh1'), topLayer(page).querySelector('.pgdocbody')?.textContent?.includes('handbook.pdf') ?? false];
    await page.click(topLayer(page).querySelector('.pgnext')!);
    const afterCut = [...opened];

    expect({ shown, afterFile, linked, back, afterCut }).toEqual({
      shown: {
        titles: [['👋', 'Welcome'], ['📋', 'Checklist']],
        todos: ['1 of 3', '33', '33%'],
        sub: 'Small heading',
        lists: ['UL:First pointNested note|Second point', 'OL:One|Two'],
        quote: ['Quoted words', 'Below quote'],
        beforeToggle: [true, 'false', 'Inside toggle'],
        afterToggle: [false, 'true'],
        callout: ['pgcall info titled', '💡', ['A tip', 'Tip detail']],
        code: ['const a = 1;', true],
        dividers: 1,
        table: [['Name', 'Value'], ['A', '1', 'B', '2']],
        file: ['handbook.pdf', 'pg-out'],
        pageLink: ['Week 1', 'pg-link', LINKED],
        webLink: ['Handbook', 'https://studentsunion.uz/guide'],
        anchors: [['web', 'https://linear.app/uzsu/issue/UZ-1'], ['Handbook', 'https://studentsunion.uz/guide']],
        words: [0, ['bold'], ['italic'], ['struck'], ['code'], true, true],
        props: [['Tickets', 'linear.app', 'https://linear.app/uzsu/%C3%BCbersicht'], ['City', 'Berlin', null]],
        next: ['Continue in Notion'],
      },
      afterFile: [notionUrl(START)],
      linked: ['Week 1', 'Linked words'],
      back: ['Start here', true],
      afterCut: [notionUrl(START), notionUrl(START)],
    });
  });

  it('says a refused page is not there and reads a failed page again on Try again, one over the limit by itself', async () => {
    vi.useFakeTimers();
    let reads = 0;
    const page = await chat({
      '/api/chat/pages': () => ok({ state: 'ok', branches: [{ ...GERMANY, pages: [START_CARD, WEEK2_CARD, LOST_CARD] }] }),
      '/api/chat/notion_page': ({ id: at }) => {
        if (at === LOST) return { status: 403, body: { state: 'not_available' } };
        reads += 1;
        if (reads === 2) return { status: 429, body: null };
        return reads === 1 ? { status: 500, body: null } : pageReply(WEEK2, { title: 'Week 2', blocks: [{ type: 'text', text: [{ t: 'Second week' }] }] });
      },
    });
    await openPages(page);
    const row = (name: string): FakeElement => buttonByName(page, topLayer(page), '.pgrow .pgname', name).closest('.pgrow')!;

    await page.click(row('Week 2'));
    const failed = viewWords(page);
    await page.click(topLayer(page).querySelector('[data-action="pg-retry"]')!);
    await vi.advanceTimersByTimeAsync(1999);
    const waiting = [viewWords(page), topLayer(page).querySelector('[data-action="pg-retry"]')!.getAttribute('aria-busy'), reads];
    await vi.advanceTimersByTimeAsync(1);
    const read = [textOf(page, topLayer(page), '.pgh1'), textOf(page, topLayer(page), '.pgdocbody .pgtx')];
    await page.click(page.find('[data-action="pg-back"]', topLayer(page)));
    await page.click(row('Old notes'));
    const refused = [viewWords(page), topLayer(page).querySelector('.pgask')?.hidden ?? null];
    await page.click(page.find('[data-action="pg-back"]', topLayer(page)));

    expect({ failed, waiting, read, refused, back: topLayer(page).querySelector('.pghero') !== null }).toEqual({
      failed: ['Notion did not answer', 'Try again'],
      waiting: [['Notion did not answer', 'Try again'], 'true', 2],
      read: ['Week 2', 'Second week'],
      refused: [['Nothing found'], true],
      back: true,
    });
  });

  it('asks the main chat from the field of the big button, and the reader stays on the page', async () => {
    let answer = (_reply: Reply): void => {};
    const page = await chat({
      '/api/chat/pages': () => ok({ state: 'ok', branches: [GERMANY] }),
      '/api/chat/notion_page': () => new Promise<Reply>((resolve) => (answer = resolve)),
      '/api/chat/send': () => new Promise<Reply>(() => {}),
    });
    await page.type(page.byId('text'), 'Half a thought');
    await openPages(page);
    await page.click(topLayer(page).querySelector('.pghero')!);
    const before = [topLayer(page).querySelector('.pgask')?.hidden, topLayer(page).querySelector('.pgdocbody')];
    answer(pageReply(START, { blocks: WELCOME }));
    await flush();
    const loaded = [topLayer(page).querySelector('.pgask')?.hidden, textOf(page, topLayer(page), '.pgask')];

    await page.click(page.find('.pgask', topLayer(page)));
    const field = page.find('.pgfield textarea', topLayer(page));
    const opened = [field.getAttribute('placeholder'), page.doc.activeElement === field];
    await ask(page, 'Is this right?');

    expect({ before, loaded, opened, sent: sends(page), field: topLayer(page).querySelector('.pgfield') !== null, note: textOf(page, topLayer(page), '.pgnote'), title: textOf(page, topLayer(page), '.pgh1'), draft: page.byId('text').value }).toEqual({
      before: [true, null],
      loaded: [false, 'Ask Rais'],
      opened: ['Ask about this', true],
      sent: [{ text: 'Is this right?', clientId: MADE_ID, mentions: [{ kind: 'page', id: START }] }],
      field: false,
      note: 'Sent to RaisOpen chat',
      title: 'Start here',
      draft: 'Half a thought',
    });
  });

  it('lets a question asked while Rais answers wait, and sends it the same way afterwards', async () => {
    let answer = (_reply: Reply): void => {};
    const page = await onStart({ '/api/chat/send': () => new Promise<Reply>((resolve) => (answer = resolve)) }, { first: 'First', draft: 'Half a thought' });

    await page.click(page.find('.pgask', topLayer(page)));
    await ask(page, 'Is this right?');
    const busy = [sends(page).length, textOf(page, topLayer(page), '.pgnote')];
    answer(stored(20, 'Done.'));
    await flush();

    expect(busy).toEqual([1, 'Sent to RaisOpen chat']);
    expect(sends(page).slice(1)).toEqual([{ text: 'Is this right?', clientId: MADE_ID, mentions: [{ kind: 'page', id: START }] }]);
    expect(page.byId('text').value).toBe('Half a thought');
  });

  it('quotes the selected words of the page, without its icons and the count of its tasks', async () => {
    const page = await onStart({ '/api/chat/send': () => new Promise<Reply>(() => {}) });

    select(page, '💡', 'Book');
    const button = page.find('[data-action="ask-sel"]', topLayer(page));
    fire(page.doc.body, 'keydown', { key: 'Tab' });
    const reached = page.doc.activeElement === button;
    await page.click(button);
    await ask(page, 'What is this?');

    expect([reached, sends(page)]).toEqual([true, [{ text: 'What is this?', clientId: MADE_ID, reply: { page: START, quote: 'A tip Checklist Pack Book' }, mentions: [{ kind: 'page', id: START }] }]]);
  });

  it('holds a question that came to nothing in the chat, and says so on the page', async () => {
    const page = await onStart({ '/api/chat/send': () => ok({ answer: null, notice: 'limit' }) });

    await page.click(page.find('.pgask', topLayer(page)));
    await ask(page, 'Is this right?');
    const onPage = [textOf(page, topLayer(page), '.pgnote'), topLayer(page).querySelector('.pgfield') !== null];
    await page.click(page.find('[data-action="ask-chat"]', topLayer(page)));

    expect([onPage, pagesOpen(page), page.byId('waiting').querySelector('.wt')?.textContent, page.byId('text').value]).toEqual([['Not sentOpen chat', false], false, 'Is this right?', '']);
  });

  it('keeps a newer draft on the page when a question comes back', async () => {
    let answer = (_reply: Reply): void => {};
    const page = await onStart({ '/api/chat/send': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    await page.click(page.find('.pgask', topLayer(page)));
    await ask(page, 'Is this right?');
    await page.click(page.find('.pgask', topLayer(page)));
    await page.type(page.find('.pgfield textarea', topLayer(page)), 'And the keys?');

    answer(ok({ answer: null, notice: 'limit' }));
    await flush();
    const open = page.find('.pgfield textarea', topLayer(page)).value;
    fire(page.doc.body, 'click');
    await flush();
    const note = textOf(page, topLayer(page), '.pgnote');
    await page.click(page.find('.pgask', topLayer(page)));

    expect([open, note, page.find('.pgfield textarea', topLayer(page)).value]).toEqual(['And the keys?', 'Not sentOpen chat', 'And the keys?']);
  });

  it.each([
    ['the chat did not load', 'The chat is not ready yet', { '/api/chat/history': (): Reply => ({ status: 500, body: null }) }],
    ['the day is used up', 'You’ve reached today’s question limit.', { '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false, limit: true }) }],
  ] as const)('says why the words stay in the field when %s', async (_, why, serve) => {
    const page = await onStart(serve);

    await page.click(page.find('.pgask', topLayer(page)));
    await ask(page, 'Is this right?');

    expect([textOf(page, topLayer(page), '.pgwhy'), page.find('.pgfield textarea', topLayer(page)).value, sends(page).length]).toEqual([why, 'Is this right?', 0]);
  });

  it('puts a question that waited for the details into the field once they are saved, without a load', async () => {
    let owed = true;
    const page = await onStart({
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false, details: owed }),
      '/api/chat/send': () => new Promise<Reply>(() => {}),
      '/api/details/get': () => ok({ name: 'Lena', email: 'lena@example.org', position: 'Volunteer', saved: false, place: { country: 'DE', team: 'it', position: 'member', title: '' } }),
      // A question asked in Telegram waits too, which alone would close the form by itself.
      '/api/details/save': () => {
        owed = false;
        return ok({ state: 'saved', waiting: true });
      },
    });
    select(page, 'Pack', 'Pack');
    await page.click(page.find('[data-action="ask-sel"]', topLayer(page)));
    await ask(page, 'What is this?');
    await page.click(page.find('[data-action="ask-chat"]', topLayer(page)));
    const held = page.byId('waiting').querySelector('.wt')?.textContent;

    await page.click(page.byId('menubtn'));
    await page.click(page.find('.merow'));
    await page.click(page.find('[data-action="st-open"][data-id="details"]'));
    await page.click(page.byId('submit'));
    expect(page.byId('done').hidden).toBe(false);
    await page.click(page.find('button', page.byId('done')));

    expect([held, formOpen(page), page.byId('waiting').querySelector('.wt'), page.byId('text').value, page.navigations, sends(page).length]).toEqual(['What is this?', false, null, 'What is this?', [], 0]);
    await page.click(page.byId('go'));
    expect(sends(page)).toEqual([{ text: 'What is this?', clientId: MADE_ID, reply: { page: START, quote: 'Pack' }, mentions: [{ kind: 'page', id: START }] }]);
  });

  it('keeps the words refused in the field when a question from a page waits for the same form', async () => {
    let owed = true;
    let answer!: (reply: Reply) => void;
    const serve: Serve = {
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false, details: owed }),
      '/api/chat/send': () => new Promise<Reply>((resolve) => (answer = resolve)),
      '/api/details/get': () => ok({ name: 'Lena', email: 'lena@example.org', position: 'Volunteer', saved: false, place: { country: 'DE', team: 'it', position: 'member', title: '' } }),
      '/api/details/save': () => {
        owed = false;
        return ok({ state: 'saved', waiting: false });
      },
    };
    // The typed question is still on its way when the one from the page is asked, which waits for the form.
    const page = await onStart(serve, { first: 'And when?' });
    await page.click(page.find('.pgask', topLayer(page)));
    await ask(page, 'What is this?');
    await page.click(page.find('[data-action="ask-chat"]', topLayer(page)));
    await page.click(page.byId('newchat'));
    answer({ status: 409, body: { state: 'details' } });
    await flush();

    await page.click(page.byId('menubtn'));
    await page.click(page.find('.merow'));
    await page.click(page.find('[data-action="st-open"][data-id="details"]'));
    await page.click(page.byId('submit'));
    await page.click(page.find('button', page.byId('done')));
    await page.click(page.byId('menubtn'));
    await page.click(page.find('[data-nav="main"]'));

    expect([page.byId('text').value, page.byId('waiting').querySelector('.wt')?.textContent]).toEqual(['And when?', 'What is this?']);
  });

  it('waits with the details form behind a question half written on a page, until the pages are left', async () => {
    let answer!: (reply: Reply) => void;
    const page = await onStart({ '/api/chat/send': () => new Promise<Reply>((resolve) => (answer = resolve)) }, { first: 'First' });
    await page.click(page.find('.pgask', topLayer(page)));
    await page.type(page.find('.pgfield textarea', topLayer(page)), 'Half a question');

    answer({ status: 409, body: { state: 'details' } });
    await flush();

    expect([formOpen(page), page.find('.pgfield textarea', topLayer(page)).value]).toEqual([false, 'Half a question']);
    // The field goes, and the page under it stays.
    await page.back();
    expect([formOpen(page), pagesOpen(page)]).toEqual([false, true]);
    // From the page back to the front, which is still not the chat.
    await page.back();
    expect([formOpen(page), pagesOpen(page)]).toEqual([false, true]);
    await page.back();

    expect([formOpen(page), pagesOpen(page), page.byId('text').value]).toEqual([true, false, 'First']);
  });

  it('takes a question asked before the details form through the form, with its quote', async () => {
    const storage = new Map<string, string>();
    const owed = () => ok({ rows: [], mark: 'm', answering: false, details: true });
    const before = await onStart({ '/api/chat/history': owed, '/api/chat/send': () => ({ status: 409, body: { state: 'details' } }) }, {}, { storage });
    select(before, 'Pack', 'Pack');
    await before.click(before.find('[data-action="ask-sel"]', topLayer(before)));
    await ask(before, 'What is this?');
    const onPage = [textOf(before, topLayer(before), '.pgnote'), sends(before).length];
    await before.click(before.find('[data-action="ask-chat"]', topLayer(before)));
    const held = before.byId('waiting').querySelector('.wt')?.textContent;
    await before.click(before.byId('go'));
    const toForm = [sends(before).length, before.navigations, formOpen(before), before.byId('text').value];

    const after = await chat({ '/api/chat/send': () => new Promise<Reply>(() => {}) }, { storage });
    const back = [after.byId('text').value, after.byId('reply').querySelector('.rb-t')?.textContent];
    await after.click(after.byId('go'));

    expect([onPage, held, toForm]).toEqual([['Not sentOpen chat', 0], 'What is this?', [1, [], true, 'What is this?']]);
    expect(back).toEqual(['What is this?', 'Pack']);
    expect(sends(after)).toEqual([{ text: 'What is this?', clientId: MADE_ID, reply: { page: START, quote: 'Pack' }, mentions: [{ kind: 'page', id: START }] }]);
  });

  it('says that the details are needed while another message waits, and keeps the words', async () => {
    const page = await onStart({ '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false, details: true }), '/api/chat/send': () => new Promise<Reply>(() => {}) }, { first: 'First' });

    await page.click(page.find('.pgask', topLayer(page)));
    await ask(page, 'Is this right?');
    const first = topLayer(page).querySelector('.pgnote') !== null;
    await page.click(page.find('.pgask', topLayer(page)));
    await ask(page, 'And the keys?');

    expect([first, textOf(page, topLayer(page), '.pgwhy'), page.find('.pgfield textarea', topLayer(page)).value]).toEqual([true, 'Your details are needed firstOpen chat', 'And the keys?']);
  });

  it('sends nothing more on a second press of one question', async () => {
    const page = await onStart({ '/api/chat/send': () => new Promise<Reply>(() => {}) });
    await page.click(page.find('.pgask', topLayer(page)));
    const field = page.find('.pgfield textarea', topLayer(page));
    await page.type(field, 'Is this right?');

    fire(field, 'keydown', { key: 'Enter' });
    fire(field, 'keydown', { key: 'Enter' });
    await flush();

    expect([topLayer(page).querySelector('.pgfield') !== null, sends(page).length]).toEqual([false, 1]);
  });

  it('draws a late read only once no selection and no open field are on the page', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    let reads = 0;
    let answer = (_reply: Reply): void => {};
    const page = await onStart({
      '/api/chat/notion_page': () => {
        reads += 1;
        return reads === 1 ? pageReply(START, { blocks: WELCOME }) : new Promise<Reply>((resolve) => (answer = resolve));
      },
    });
    const shown = (): boolean => topLayer(page).querySelector('.pgdocbody')!.textContent.includes('Changed since');
    await page.click(page.find('[data-action="pg-back"]', topLayer(page)));
    vi.setSystemTime(new Date('2026-12-25T11:00:00Z'));
    await page.click(topLayer(page).querySelector('.pghero')!);

    select(page, 'Pack', 'Pack');
    answer(pageReply(START, { blocks: [{ type: 'text', text: [{ t: 'Changed since' }] }] }));
    await flush();
    const underSelection = shown();
    expect(underSelection).toBe(false);
    await page.click(page.find('[data-action="ask-sel"]', topLayer(page)));
    const underField = [shown(), topLayer(page).querySelector('.pgfield') !== null];
    fire(page.doc.body, 'click');
    await flush();

    expect({ reads, underField, after: shown() }).toEqual({ reads: 2, underField: [false, true], after: true });
  });

  it('opens the page of a quote pressed in the chat at its words, and the way back leads to the chat', async () => {
    const page = await onStart({ '/api/chat/send': () => new Promise<Reply>(() => {}) });
    const marked = marks(page);
    select(page, 'Pack', 'Book');
    await page.click(page.find('[data-action="ask-sel"]', topLayer(page)));
    await ask(page, 'What is this?');
    Object.assign(topLayer(page).querySelector('.mbody')!, { scrollHeight: 2000, clientHeight: 600 });
    await page.click(page.find('[data-action="ask-chat"]', topLayer(page)));

    const quote = page.find('[data-action="page-quote"]', page.byId('msgs'));
    await page.click(quote);
    const there = [textOf(page, topLayer(page), '.pgh1'), textOf(page, topLayer(page), '.mback'), marked(), topLayer(page).querySelector('.mbody')!.scrollTop];
    await page.click(topLayer(page).querySelector('.mback')!);

    // The chat under it is held while a page is open, and the quote takes the focus again.
    const back = [pagesOpen(page), page.find('.hdr').inert, page.doc.activeElement === quote];
    expect([there, back]).toEqual([['Start here', 'Chat', 'Pack…Book', 492], [false, false, true]]);
  });

  it('opens a quote read from the history at its words, with the toggle over them opened', async () => {
    const page = await chat({ '/api/chat/history': () => askedOf('booked in May.'), '/api/chat/notion_page': () => pageReply(START, { blocks: FOLDED }) });
    const marked = marks(page);
    const quote = page.find('[data-action="page-quote"]', page.byId('msgs'));
    const named = quote.getAttribute('aria-label');

    await page.click(quote);
    const toggle = topLayer(page).querySelector('.pgtoggle')!;

    expect([named, marked(), toggle.classList.contains('shut'), toggle.querySelector('.pgtogrow')!.getAttribute('aria-expanded')]).toEqual(['Show in Start here: booked in May.', 'booked in May.', false, 'true']);
  });

  it('opens the page at its top when the quoted words are gone, and says so when the page is', async () => {
    let reply = pageReply(START, { blocks: WELCOME });
    const page = await chat({ '/api/chat/history': () => askedOf('Words since taken out'), '/api/chat/notion_page': () => reply });
    const marked = marks(page);
    const press = async (): Promise<void> => page.click(page.find('[data-action="page-quote"]', page.byId('msgs')));

    await press();
    const body = Object.assign(topLayer(page).querySelector('.mbody')!, { scrollHeight: 2000, clientHeight: 600, scrollTop: 700 });
    await page.click(topLayer(page).querySelector('.mback')!);
    await press();
    const without = [textOf(page, topLayer(page), '.pgh1'), marked(), body.scrollTop];
    await page.click(topLayer(page).querySelector('.mback')!);
    reply = { status: 403, body: {} };
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await press();

    expect([without, textOf(page, topLayer(page), '.rempty')]).toEqual([['Start here', undefined, 0], 'Nothing found']);
  });

  it('cuts a long selection at a whole word, which the check of the server finds in the page', async () => {
    const text = `${'Budget talks follow the plan. '.repeat(16)}Treasurers confirmation arrives later.`;
    const page = await onStart({ '/api/chat/send': () => new Promise<Reply>(() => {}), '/api/chat/notion_page': () => pageReply(START, { blocks: [{ type: 'text', text: [{ t: text }] }] }) });

    select(page, text, text);
    await page.click(page.find('[data-action="ask-sel"]', topLayer(page)));
    await ask(page, 'What is this?');
    const sent = (sends(page)[0] as { reply: { quote: string } }).reply.quote;

    expect([sent.length, sent.slice(-24), pageHoldsQuote(text, sent)]).toEqual([490, 'low the plan. Treasurers', true]);
  });
});
