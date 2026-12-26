import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filterMarkdownLinks, turnLinkSet, unaskedPolicy } from '../../src/format/links';
import { FakeElement, fire } from '../helpers/fakeDom';
import { answerButton, lines, question } from '../helpers/linkQuestion';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// The chat page opened on stored answers, as on every reload: the source row is made from the stored text alone.

const WMO = 'https://worldweather.wmo.int/en/city.html?cityId=57';
const W25 = 'https://www.weather25.com/europe/germany/berlin?page=today';
const NOTION = 'https://www.notion.so/Travel-abc123';
const ANSWER = `Berlin is cloudy, 4 °C ([WMO](${WMO}), [Weather25](${W25})).`;
// WMO and Weather25 are sites nobody knows: their links carry no href and ask before they open.
const ASKS_WMO = `asks ${WMO}`;
const ASKS_W25 = `asks ${W25}`;

async function open(markdown: string, extra: Record<string, unknown> = {}, navigator: Record<string, unknown> = {}): Promise<Page> {
  const rows = [{ id: 2, role: 'rais', at: '2026-03-10T09:12:00.000Z', markdown, ...extra }];
  return openPage('index.html', { replies: { '/api/chat/history': [{ status: 200, body: { rows } }] }, navigator });
}

const linksIn = (element: FakeElement | null): Array<[string, string | null]> | null =>
  element === null ? null : [...element.querySelectorAll('a')].map((link) => [(link.querySelector('.src-title') ?? link).textContent, link.getAttribute('href') ?? `asks ${link.getAttribute('data-url')}`]);

/** The answer's own words, block by block, without the source row. */
const words = (page: Page): string[] => page.find('.ai').children.filter((child) => !child.classList.contains('src')).map((child) => child.textContent);
const row = (page: Page) => linksIn(page.find('.ai').querySelector('.src'));
const within = (page: Page, tag: string): FakeElement => page.find(tag, page.find('.ai'));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('web sources in a chat bubble', () => {
  it('moves the links of a weather answer from the sentence into the source row', async () => {
    const page = await open(ANSWER);

    expect(words(page)).toEqual(['Berlin is cloudy, 4 °C.']);
    expect(row(page)).toEqual([
      ['WMO', ASKS_WMO],
      ['Weather25', ASKS_W25],
    ]);
  });

  it('lists knowledge sources first and each address once', async () => {
    const page = await open(`Take the train ([Guide](${NOTION}), [WMO](${WMO})). Pack a coat ([WMO again](${WMO})).`, { sources: [{ title: 'Travel guide', url: NOTION }] });

    expect(words(page)).toEqual(['Take the train. Pack a coat.']);
    expect(row(page)).toEqual([
      ['Travel guide', NOTION],
      ['WMO', ASKS_WMO],
    ]);
  });

  it('names a bare address in parentheses, as the link rule writes it, by its site', async () => {
    const page = await open(filterMarkdownLinks(`Cloudy (${W25}) all day.`, { ...unaskedPolicy(), turnUrls: turnLinkSet([W25]) }));

    expect(words(page)).toEqual(['Cloudy all day.']);
    expect(row(page)).toEqual([['weather25.com', ASKS_W25]]);
  });

  it('leaves a link that is part of a sentence, or shares its parentheses with words, where it is', async () => {
    const page = await open(`See [WMO](${WMO}) today ([Weather25](${W25}) and **radio**).`);

    expect(words(page)).toEqual(['See WMO today (Weather25 and radio).']);
    expect(linksIn(within(page, 'p'))).toEqual([
      ['WMO', ASKS_WMO],
      ['Weather25', ASKS_W25],
    ]);
    expect(row(page)).toBeNull();
  });

  it('leaves a group after a colon in the sentence', async () => {
    const page = await open(`Source: ([WMO](${WMO}))`);

    expect(words(page)).toEqual(['Source: (WMO)']);
    expect(row(page)).toBeNull();
  });

  it('leaves a group in double parentheses in the sentence', async () => {
    const page = await open(`Cloudy (([WMO](${WMO}))) today`);

    expect(words(page)).toEqual(['Cloudy ((WMO)) today']);
    expect(row(page)).toBeNull();
  });

  it('keeps the space between bold text and the words after a group', async () => {
    const page = await open(`**Berlin** ([WMO](${WMO})) today\n\n**Bonn** ([WMO](${WMO}))tomorrow`);

    expect(words(page)).toEqual(['Berlin today', 'Bonn tomorrow']);
    expect(row(page)).toEqual([['WMO', ASKS_WMO]]);
  });

  it('keeps a numbered item that holds only links, so the items after it keep their numbers', async () => {
    const page = await open(`1. Berlin\n2. ([WMO](${WMO}))\n3. Bonn`);

    expect(within(page, 'ol').children.map((item) => item.textContent)).toEqual(['Berlin', '(WMO)', 'Bonn']);
    expect(row(page)).toBeNull();
  });

  it('takes groups out of list items and drops a paragraph that held nothing else', async () => {
    const page = await open(`- Berlin 4 °C ([WMO](${WMO}))\n- Bonn 6 °C\n\n([Weather25](${W25})).`);

    expect(words(page)).toEqual(['Berlin 4 °CBonn 6 °C']);
    expect(row(page)).toEqual([
      ['WMO', ASKS_WMO],
      ['Weather25', ASKS_W25],
    ]);
  });

  it('keeps the links of a table cell that holds nothing else', async () => {
    const page = await open(`| City | Source |\n|---|---|\n| Bonn | ([WMO](${WMO})) |`);

    expect(linksIn(within(page, 'td'))).toEqual([['WMO', ASKS_WMO]]);
    expect(row(page)).toBeNull();
  });

  it('reads a link in a bold line as a link', async () => {
    const page = await open(`**Forecast by [WMO](${WMO})**\n\nCloudy.`);

    expect(words(page)).toEqual(['Forecast by WMO', 'Cloudy.']);
    expect(linksIn(within(page, 'b'))).toEqual([['WMO', ASKS_WMO]]);
  });

  it('opens a source outside the Mini App through Telegram, after a yes for an unknown site', async () => {
    const page = await open(ANSWER);
    const openLink = vi.fn();
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openLink });

    await page.click(page.find('a', page.find('.src')));
    expect(openLink).not.toHaveBeenCalled();
    await page.click(answerButton(page.doc.body, 'Open'));

    expect(openLink.mock.calls).toEqual([[WMO]]);
    expect(page.navigations).toEqual([]);
  });

  it('copies the text with its links', async () => {
    const copied: string[] = [];
    const page = await open(ANSWER, {}, { clipboard: { writeText: (text: string) => Promise.resolve(void copied.push(text)) } });

    await page.click(page.find('[data-action="copy"]'));

    expect(copied).toEqual([`Berlin is cloudy, 4 °C ([WMO](${WMO}), [Weather25](${W25})).`]);
  });

  it('copies a block made for copying exactly as it was typed, from its own button', async () => {
    const copied: string[] = [];
    const page = await open('Send this.\n\n```text\nHello Aziza,\n\tthe hall is booked.\n```', {}, { clipboard: { writeText: (text: string) => Promise.resolve(void copied.push(text)) } });

    await page.click(page.find('[data-action="pre-copy"]'));

    expect(copied).toEqual(['Hello Aziza,\n\tthe hall is booked.']);
    expect(page.find('.icw', page.find('[data-action="pre-copy"]')).classList.contains('on')).toBe(true);
  });
});

// The line under an answer, the sheet and the popover it opens and the numbers of the text, used as a person does.

const GUIDE = { title: 'Travel guide', url: 'https://uzsu.notion.site/travel', ours: true };
const HALL = { title: 'Hall plan', url: 'https://example.org/hall' };
const BUDGET = { title: 'Budget', url: 'https://www.studentsunion.uz/budget' };
const EIGHT = Array.from({ length: 8 }, (_, k) => ({ title: `Source ${k + 1} title`, url: `https://example.org/${k + 1}` }));
const TEXT = 'Hall B is booked. Lunch is at one.';
/** A number after each sentence: 1 the guide, 2 the hall plan. */
const MARKS = [
  { at: 'Hall B is booked.'.length, n: 1 },
  { at: TEXT.length, n: 2 },
];
const CITED = { sources: [GUIDE, HALL], marks: MARKS };
const PAGE = 'p'.repeat(22);
const AT = '2026-03-10T09:12:00.000Z';

interface Stored {
  id: number;
  role: 'rais' | 'user';
  at: string;
  markdown: string;
  pageId?: string;
  thread?: string;
  sources?: Array<{ title: string; url: string; ours?: boolean }>;
  marks?: Array<{ at: number; n: number }>;
}
const answer = (id: number, markdown: string, extra: Partial<Stored> = {}): Stored => ({ id, role: 'rais', at: AT, markdown, ...extra });

const ok = (body: unknown): Reply => ({ status: 200, body });
const pageReply = { question: 'Venue', createdAt: '2026-03-02T10:00:00.000Z', removeAt: '2026-04-01T10:00:00.000Z', markdown: TEXT, ...CITED };

/** A chat whose stored rows a test can change under the open page. */
async function chat(rows: Stored[] = [answer(2, TEXT, CITED)], thread: Stored[] = []) {
  const server = { rows, mark: 'm', thread };
  const stored = thread.length === 0 ? [] : [{ id: 't1', kind: 'thread', title: 'Seats', at: AT, pageId: PAGE, messageId: 2, messages: thread.length }];
  const page = await openPage('index.html', {
    serve: {
      '/api/chat/history': (body) => ok({ rows: body.conversation === undefined ? server.rows : server.thread, mark: server.mark, answering: false }),
      '/api/chat/changes': () => ok({ mark: server.mark }),
      '/api/chat/conversations': () => ok({ conversations: stored }),
      [`/api/answers/${PAGE}`]: () => ok(pageReply),
    },
  });
  const openLink = vi.fn();
  const button = { shown: false };
  const webApp = (globalThis as unknown as { Telegram: { WebApp: { BackButton: object } } }).Telegram.WebApp;
  Object.assign(webApp, { openLink });
  Object.assign(webApp.BackButton, { show: () => (button.shown = true), hide: () => (button.shown = false) });
  return Object.assign(page, { server, openLink, button });
}

async function answerPage(extra: Record<string, unknown> = {}) {
  const page = await openPage('answer', { pathname: `/a/${PAGE}`, replies: { [`/api/answers/${PAGE}`]: [ok({ ...pageReply, ...extra })] } });
  const openLink = vi.fn();
  Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openLink });
  return Object.assign(page, { openLink });
}

const widen = () => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width: 560px)', addEventListener() {}, removeEventListener() {} }));

const later = async (ms = 400): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const bubble = (page: Page, id = 2): FakeElement => page.find(`.ai[data-id="${id}"]`);
const lineOf = (within: FakeElement): FakeElement => within.querySelector('.src-line')!;
const numbers = (within: FakeElement): FakeElement[] => within.querySelectorAll('.cite');
const layers = (page: Page): FakeElement[] => page.doc.body.querySelectorAll('.src-layer').filter((layer) => !layer.classList.contains('leaving'));
const dialog = (page: Page): FakeElement | null => layers(page)[0]?.querySelector('[role="dialog"]') ?? null;
/** The rows of what is open: title, second line, number badge and address. */
const rows = (page: Page) =>
  (dialog(page)?.querySelectorAll('a') ?? []).map((a) => [a.querySelector('.src-title')!.textContent, a.querySelector('.src-site')?.textContent ?? null, a.querySelector('.src-num')?.textContent ?? null, a.getAttribute('href') ?? `asks ${a.getAttribute('data-url')}`]);
const isOpen = (page: Page): boolean => dialog(page) !== null;
const titles = (page: Page) => rows(page).map(([title]) => title);
const press = async (page: Page, element: FakeElement, extra: Record<string, unknown> = {}): Promise<void> => {
  fire(element, 'click', { detail: 0, ...extra });
  await flush();
};
const escape = async (page: Page): Promise<void> => {
  fire(page.doc.activeElement, 'keydown', { key: 'Escape' });
  await flush();
};
// Elements are compared to booleans: a failed comparison of two of the fake ones cannot be printed.
const focused = (page: Page) => page.doc.activeElement;

interface Box {
  top: number;
  bottom: number;
  left?: number;
  right?: number;
}
/** Where things stand on an 800 by 390 screen with the composer from 600 down; a number or a line is at `place`. */
function layout(place: { current: Box }) {
  vi.stubGlobal('innerHeight', 800);
  vi.stubGlobal('innerWidth', 390);
  vi.spyOn(FakeElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: FakeElement) {
    const box: Box = this.classList.contains('composer') ? { top: 600, bottom: 800 } : this.classList.contains('src-layer') ? { top: 0, bottom: 800 } : this.classList.contains('cite') || this.classList.contains('src-line') ? place.current : { top: 0, bottom: 0 };
    const left = box.left ?? 20;
    const right = box.right ?? 40;
    return { ...box, left, right, width: right - left, height: box.bottom - box.top };
  });
}

describe('the line under an answer', () => {
  it.each([
    [2, [GUIDE, HALL], '2 sources'],
    [8, EIGHT, '8 sources'],
  ])('counts %s sources', async (_n, sources, text) => {
    const page = await chat([answer(2, TEXT, { sources })]);

    expect(lineOf(bubble(page)).textContent).toBe(text);
  });

  it('is the link itself for one source, which opens at once', async () => {
    const page = await chat([answer(2, TEXT, { sources: [GUIDE] })]);
    const solo = lineOf(bubble(page));

    expect([solo.tagName, solo.getAttribute('href'), solo.textContent]).toEqual(['A', GUIDE.url, 'Travel guideUzSU page']);
    await press(page, solo);
    expect(page.openLink.mock.calls).toEqual([[GUIDE.url]]);
    expect(isOpen(page)).toBe(false);
  });

  it('is absent without a source', async () => {
    const page = await chat([answer(2, TEXT)]);

    expect(bubble(page).querySelectorAll('.src').length).toBe(0);
  });

  it('lists each row with its title, its site or "UzSU page" and no second line where the title is the site', async () => {
    const same = { title: 'Example.org', url: 'https://www.example.org/x' };
    const page = await chat([answer(2, TEXT, { sources: [GUIDE, HALL, same] })]);

    await press(page, lineOf(bubble(page)));

    expect(rows(page)).toEqual([
      ['Travel guide', 'UzSU page', null, GUIDE.url],
      ['Hall plan', 'example.org', null, 'asks https://example.org/hall'],
      ['Example.org', null, null, 'asks https://www.example.org/x'],
    ]);
  });

  it('names a Notion page by its site where the server does not call it ours, in the list and alone', async () => {
    const foreign = { title: 'UzSU fees', url: 'https://other.notion.site/fees' };
    const page = await chat([answer(2, TEXT, { sources: [GUIDE, foreign] }), answer(3, TEXT, { sources: [foreign] }), answer(4, `Pay first ([Fees](${foreign.url})).`)]);

    await press(page, lineOf(bubble(page)));

    expect(rows(page)).toEqual([
      ['Travel guide', 'UzSU page', null, GUIDE.url],
      ['UzSU fees', 'other.notion.site', null, foreign.url],
    ]);
    expect([3, 4].map((id) => lineOf(bubble(page, id)).textContent)).toEqual(['UzSU feesother.notion.site', 'Feesother.notion.site']);
  });

  it('shows the site of a web result once', async () => {
    const page = await chat([answer(2, TEXT, { sources: [{ title: 'Cologne weather', url: 'https://www.yr.no/cologne' }] })]);

    expect(lineOf(bubble(page)).textContent).toBe('Cologne weatheryr.no');
  });

  it('puts the number on each row only where the text has numbers', async () => {
    const page = await chat([answer(2, TEXT, CITED), answer(3, TEXT, { sources: [GUIDE, HALL] })]);
    const badges = async (id: number) => {
      await press(page, lineOf(bubble(page, id)));
      const read = rows(page).map((r) => r[2]);
      await escape(page);
      await later();
      return read;
    };

    expect(await badges(2)).toEqual(['1', '2']);
    expect(await badges(3)).toEqual([null, null]);
  });
});

describe('the sheet of a narrow screen', () => {
  it('holds the focus, and the line says it is open', async () => {
    const page = await chat();

    await press(page, lineOf(bubble(page)));

    expect(dialog(page)?.getAttribute('aria-modal')).toBe('true');
    expect(dialog(page)?.querySelector('h2')?.textContent).toBe('2 sources');
    expect(focused(page) === dialog(page)).toBe(true);
    expect(lineOf(bubble(page)).getAttribute('aria-expanded')).toBe('true');
    expect(page.button.shown).toBe(true);
  });

  it.each([
    ['Escape', (page: Page) => escape(page)],
    ['Telegram Back', (page: Page) => page.back()],
    ['the x', (page: Page) => press(page, dialog(page)!.querySelector('.src-x')!)],
    ['a tap beside it', (page: Page) => press(page, layers(page)[0]!.querySelector('.src-scrim')!)],
  ])('closes by %s and gives the focus back to the line', async (_how, close) => {
    const page = await chat();
    await press(page, lineOf(bubble(page)));

    await close(page);

    expect(isOpen(page)).toBe(false);
    expect(focused(page) === lineOf(bubble(page))).toBe(true);
    expect(lineOf(bubble(page)).getAttribute('aria-expanded')).toBe('false');
    expect(page.button.shown).toBe(false);
    await later();
    expect(page.doc.body.querySelectorAll('.src-layer').length).toBe(0);
  });

  it('is closed by Telegram Back before the thread it is over', async () => {
    const page = await chat([answer(2, 'Hall B is booked.', { pageId: PAGE, thread: 'button' })]);
    await page.click(page.find('[data-action="thread-start"][data-id="2"]'));
    await later();
    const block = () => page.find('.ans');
    await press(page, lineOf(block()));

    await page.back();

    expect(isOpen(page)).toBe(false);
    expect(page.doc.body.querySelectorAll('.ans').length).toBe(1);
    await page.back();
    await later();
    expect(page.doc.body.querySelectorAll('.ans').length).toBe(0);
  });

  it('keeps Tab inside, from the last row round to the x and back', async () => {
    const page = await chat();
    await press(page, lineOf(bubble(page)));
    const stops = () => [dialog(page)!.querySelector('.src-x')!, ...dialog(page)!.querySelectorAll('a')];
    const tab = async (shiftKey = false) => {
      fire(focused(page), 'keydown', { key: 'Tab', shiftKey });
      await flush();
      return stops().indexOf(focused(page));
    };

    expect([await tab(), await tab(), await tab(), await tab()]).toEqual([0, 1, 2, 0]);
    expect(await tab(true)).toBe(2);
  });

  it('gives the focus to the line of the answer as it was drawn again', async () => {
    const page = await chat();
    await press(page, lineOf(bubble(page)));
    page.server.rows = [answer(2, 'Hall C is booked. Lunch is at one.', CITED)];
    page.server.mark = 'n';
    await later(5000);
    expect(bubble(page).textContent).toContain('Hall C');

    await escape(page);

    expect(focused(page) === lineOf(bubble(page))).toBe(true);
  });
});

describe('pulling the sources sheet down', () => {
  const sheet = (page: Page): FakeElement => page.find('.src-sheet', page.doc.body);
  const transform = (page: Page) => sheet(page).style.transform;
  /** The open sheet, 300 px high, and what Telegram was told about its own vertical swipe. */
  async function opened(where: 'chat' | 'answer page' = 'chat') {
    vi.spyOn(FakeElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: FakeElement) {
      return this.classList.contains('src-sheet') ? 300 : 0;
    });
    const page = where === 'chat' ? await chat() : await answerPage();
    const told: string[] = [];
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { disableVerticalSwipes: () => told.push('off'), enableVerticalSwipes: () => told.push('on') });
    await press(page, page.find('.src-line', page.doc.body));
    return Object.assign(page, { told });
  }
  const finger = async (page: Page, type: string, y: number, at: number, { on = '.src-head', isPrimary = true } = {}): Promise<void> => {
    fire(sheet(page).querySelector(on)!, type, { pointerType: 'touch', isPrimary, clientX: 200, clientY: y, timeStamp: at });
    await flush();
  };

  it.each(['chat', 'answer page'] as const)('follows a finger on the handle and closes past a third, in the %s', async (where) => {
    const page = await opened(where);
    await finger(page, 'pointerdown', 500, 0, { on: '.src-grab' });
    await finger(page, 'pointermove', 601, 400, { on: '.src-grab' });
    expect(transform(page)).toBe('translateY(101px)');

    await finger(page, 'pointerup', 601, 900, { on: '.src-grab' });

    expect(isOpen(page)).toBe(false);
    await later();
    expect(page.doc.body.querySelectorAll('.src-layer').length).toBe(0);
  });

  it('goes back up when let go at a third', async () => {
    const page = await opened();
    await finger(page, 'pointerdown', 500, 0);
    await finger(page, 'pointermove', 600, 400);
    expect(transform(page)).toBe('translateY(100px)');
    await finger(page, 'pointerup', 600, 900);

    expect([isOpen(page), transform(page)]).toEqual([true, '']);
  });

  it('closes on a quick flick short of a third', async () => {
    const page = await opened();
    await finger(page, 'pointerdown', 500, 0);
    await finger(page, 'pointermove', 540, 40);
    await finger(page, 'pointerup', 540, 50);

    expect(isOpen(page)).toBe(false);
  });

  it('leaves from where the finger let it go', async () => {
    const page = await opened();
    vi.stubGlobal('getComputedStyle', (node: FakeElement) => (node.classList.contains('src-sheet') ? { transform: 'matrix(1, 0, 0, 1, 0, 101)', opacity: '1' } : { transform: 'none', opacity: '0.66' }));
    const layer = layers(page)[0]!;
    await escape(page);

    expect(['--src-from', '--src-seen'].map((name) => layer.style.getPropertyValue(name))).toEqual(['matrix(1, 0, 0, 1, 0, 101)', '0.66']);
  });

  it('leaves a drag over the rows to their scroll', async () => {
    const page = await opened();
    await finger(page, 'pointerdown', 600, 0, { on: '.src-rows' });
    await finger(page, 'pointermove', 750, 400, { on: '.src-rows' });
    expect(transform(page)).toBe('');
    await finger(page, 'pointerup', 750, 900, { on: '.src-rows' });

    expect(isOpen(page)).toBe(true);
  });

  it('stays with the first finger when a second one moves and lifts', async () => {
    const page = await opened();
    await finger(page, 'pointerdown', 500, 0);
    await finger(page, 'pointermove', 550, 100);
    await finger(page, 'pointermove', 780, 200, { isPrimary: false });
    await finger(page, 'pointerup', 780, 300, { isPrimary: false });

    expect([isOpen(page), transform(page)]).toEqual([true, 'translateY(50px)']);
  });

  it('takes the downward finger from Telegram only while the sheet is open', async () => {
    const page = await opened();
    expect(page.told).toEqual(['off']);

    await escape(page);

    expect(page.told).toEqual(['off', 'on']);
  });

  it('stands still under the finger with reduced motion and closes past a third all the same', async () => {
    const page = await opened();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion') }));
    await finger(page, 'pointerdown', 500, 0);
    await finger(page, 'pointermove', 601, 400);
    expect([isOpen(page), transform(page)]).toEqual([true, '']);

    await finger(page, 'pointerup', 601, 900);

    expect(isOpen(page)).toBe(false);
  });
});

describe('a sheet or a number card whose answer changes under it', () => {
  const GONE = [answer(3, 'Something else.')];
  const OTHER = [answer(2, TEXT, { sources: [GUIDE, BUDGET], marks: MARKS })];
  const mouse = () => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('pointer:fine'), addEventListener() {}, removeEventListener() {} }));
  const redraw = async (page: Awaited<ReturnType<typeof chat>>, rows: Stored[]) => {
    page.server.rows = rows;
    page.server.mark = 'n';
    await later(5000);
  };
  const lastNumber = (page: Page) => numbers(bubble(page)).at(-1)!;

  it.each([
    ['the sources of its answer change', OTHER],
    ['its answer goes', GONE],
  ])('closes the sheet once %s', async (_what, rows) => {
    const page = await chat();
    await press(page, lineOf(bubble(page)));

    await redraw(page, rows);

    expect([isOpen(page), page.button.shown]).toEqual([false, false]);
  });

  it('keeps the sheet open while the sources stay the same', async () => {
    const page = await chat();
    await press(page, lineOf(bubble(page)));

    await redraw(page, [answer(2, 'Hall C is booked. Lunch is at one.', CITED), answer(3, 'Also the keys.')]);

    expect(bubble(page).textContent).toContain('Hall C');
    expect(titles(page)).toEqual(['Travel guide', 'Hall plan']);
    expect(lineOf(bubble(page)).getAttribute('aria-expanded')).toBe('true');
  });

  it('gives the focus of a sheet to the line with the new sources', async () => {
    const page = await chat();
    await press(page, lineOf(bubble(page)));

    await redraw(page, OTHER);

    expect(focused(page) === lineOf(bubble(page))).toBe(true);
  });

  it('gives the focus of a number card to the same number with its new source', async () => {
    const page = await chat();
    expect(lastNumber(page).getAttribute('data-n')).toBe('2');
    await press(page, lastNumber(page));

    await redraw(page, OTHER);

    expect(isOpen(page)).toBe(false);
    expect(focused(page) === lastNumber(page)).toBe(true);
  });

  it.each([
    ['the sheet', (page: Page) => lineOf(bubble(page))],
    ['a number card', lastNumber],
  ])('gives the focus of %s to the message field once the answer is gone, on a page with a mouse', async (_what, opener) => {
    const page = await chat();
    mouse();
    await press(page, opener(page));

    await redraw(page, GONE);

    expect(focused(page) === page.byId('text')).toBe(true);
  });

  it('brings up no keyboard on a phone once the answer is gone', async () => {
    const page = await chat();
    await press(page, lineOf(bubble(page)));

    await redraw(page, GONE);

    expect(focused(page) === page.doc.body).toBe(true);
  });

  it('leaves a focus that is elsewhere where it is', async () => {
    const page = await chat();
    mouse();
    await press(page, lastNumber(page));
    page.byId('menubtn').focus();

    await redraw(page, OTHER);

    expect(isOpen(page)).toBe(false);
    expect(focused(page) === page.byId('menubtn')).toBe(true);
  });

  it('closes a number card as a finger pulls the menu in from the edge', async () => {
    const page = await chat();
    await press(page, lastNumber(page));

    for (const [type, x, at] of [['pointerdown', 10, 0], ['pointermove', 130, 300]] as const) fire(page.byId('msgs'), type, { pointerType: 'touch', clientX: x, clientY: 400, timeStamp: at });

    expect([isOpen(page), page.byId('drawer').hidden]).toEqual([false, false]);
  });
});

describe('the popover of a wide screen', () => {
  it('lists the sources without holding the page', async () => {
    const page = await chat();
    widen();

    await press(page, lineOf(bubble(page)));

    expect(layers(page)[0]?.classList.contains('pop')).toBe(true);
    expect(dialog(page)?.getAttribute('aria-modal')).toBeNull();
    expect(titles(page)).toEqual(['Travel guide', 'Hall plan']);
    expect(focused(page) === dialog(page)).toBe(true);
  });

  it.each([
    ['Escape', (page: Page) => escape(page)],
    ['Telegram Back', (page: Page) => page.back()],
    ['a second press of its line', (page: Page) => press(page, lineOf(bubble(page)))],
  ])('closes by %s and gives the focus back', async (_how, close) => {
    const page = await chat();
    widen();
    await press(page, lineOf(bubble(page)));

    await close(page);

    expect(isOpen(page)).toBe(false);
    expect(focused(page) === lineOf(bubble(page))).toBe(true);
  });

  it('closes on a tap on a bubble', async () => {
    const page = await chat([answer(2, 'Earlier.'), answer(3, TEXT, CITED)]);
    widen();
    await press(page, lineOf(bubble(page, 3)));

    await press(page, bubble(page, 2), { detail: 1 });

    expect(isOpen(page)).toBe(false);
  });

  it('closes on a tap beside on the composer and leaves the focus where it went', async () => {
    const page = await chat();
    widen();
    await press(page, lineOf(bubble(page)));
    page.byId('text').focus();

    await press(page, page.byId('text'), { detail: 1 });

    expect(isOpen(page)).toBe(false);
    expect(focused(page) === page.byId('text')).toBe(true);
  });

  it('closes on Tab past its last row and on Shift+Tab past its first, back to its line', async () => {
    const page = await chat();
    widen();
    const tabFrom = async (pick: (links: FakeElement[]) => FakeElement, shiftKey: boolean) => {
      await press(page, lineOf(bubble(page)));
      const from = pick(dialog(page)!.querySelectorAll('a'));
      from.focus();
      fire(from, 'keydown', { key: 'Tab', shiftKey });
      await flush();
      const closed = dialog(page) === null && focused(page) === lineOf(bubble(page));
      await later();
      return closed;
    };

    expect(await tabFrom((links) => links.at(-1)!, false)).toBe(true);
    expect(await tabFrom((links) => links[0]!, true)).toBe(true);
  });
});

describe('a number in the text', () => {
  it.each([
    [0, ['Travel guide']],
    [1, ['Hall plan']],
  ])('number %s in a chat bubble opens its own source', async (at, expected) => {
    const page = await chat();

    await press(page, numbers(bubble(page))[at]!);

    expect(titles(page)).toEqual(expected);
    expect(numbers(bubble(page))[at]!.getAttribute('aria-expanded')).toBe('true');
    expect(layers(page)[0]?.classList.contains('card')).toBe(true);
  });

  it('opens its source in the answer a thread follows', async () => {
    const page = await chat([answer(2, 'Hall B is booked.', { pageId: PAGE, thread: 'button' })]);
    await page.click(page.find('[data-action="thread-start"][data-id="2"]'));
    await later();

    await press(page, numbers(page.find('.ans'))[1]!);

    expect(titles(page)).toEqual(['Hall plan']);
  });

  it('opens its source in a message of a thread', async () => {
    const page = await chat([answer(2, 'Hall B is booked.', { pageId: PAGE, thread: 'button' })], [answer(22, TEXT, { sources: [BUDGET, GUIDE], marks: MARKS })]);
    await page.click(page.find('[data-action="thread-start"][data-id="2"]'));
    await later();

    await press(page, numbers(bubble(page, 22))[1]!);

    expect(titles(page)).toEqual(['Travel guide']);
  });

  it('opens its source on the answer page', async () => {
    const page = await answerPage();

    await press(page, numbers(page.byId('app'))[1]!);

    expect(titles(page)).toEqual(['Hall plan']);
    expect(numbers(page.byId('app'))[1]!.getAttribute('aria-expanded')).toBe('true');
    await escape(page);
    expect(isOpen(page)).toBe(false);
    expect(focused(page) === numbers(page.byId('app'))[1]).toBe(true);
  });

  it('is opened by Enter and by Space', async () => {
    const page = await chat();
    const key = async (k: string) => {
      fire(numbers(bubble(page))[1]!, 'keydown', { key: k });
      await flush();
      const read = titles(page);
      await escape(page);
      return read;
    };

    expect([await key('Enter'), await key(' ')]).toEqual([['Hall plan'], ['Hall plan']]);
  });

  /** A tap that begins at 0, 0 and ends at `to` after `ms`; `selected` is what is selected by then. */
  const tap = async (page: Page, element: FakeElement, { ms = 0, to = 0, selected = '' } = {}) => {
    let text = '';
    page.doc.getSelection = (() => ({ toString: () => text, isCollapsed: text === '' })) as never;
    fire(element, 'pointerdown', { clientX: 0, clientY: 0 });
    await vi.advanceTimersByTimeAsync(ms);
    text = selected;
    fire(element, 'click', { detail: 1, clientX: to, clientY: 0 });
    await flush();
    return dialog(page) !== null;
  };

  it.each([
    ['a short still tap', { ms: 499, to: 10 }, true],
    ['a press held half a second', { ms: 500 }, false],
    ['a drag of more than ten points', { to: 11 }, false],
    ['a tap that selected text', { selected: 'Hall' }, false],
  ])('%s opens it: %j', async (_name, how, opens) => {
    const page = await chat();

    expect(await tap(page, numbers(bubble(page))[0]!, how)).toBe(opens);
  });
});

describe('a popover while the page moves', () => {
  const opened = async () => {
    const place = { current: { top: 300, bottom: 320 } as Box };
    const page = await chat();
    layout(place);
    await press(page, numbers(bubble(page))[0]!);
    const style = () => (dialog(page) as FakeElement).style;
    return { page, place, style };
  };

  it('stays with its number after it moved', async () => {
    const { place, style } = await opened();
    expect(style().top).toBe('292px');

    place.current = { top: 200, bottom: 220 };
    await later(50);

    expect(style().top).toBe('192px');
  });

  it('stays with its number after a new message and a refresh redrew the answer', async () => {
    const { page, place, style } = await opened();
    page.server.rows = [answer(2, 'Hall B is booked! Lunch is at one.', CITED), answer(3, 'Also the keys.')];
    page.server.mark = 'n';
    await later(5000);
    place.current = { top: 250, bottom: 270 };
    await later(50);

    expect(bubble(page, 3).textContent).toContain('Also the keys.');
    expect(bubble(page).textContent).toContain('booked!');
    expect(titles(page)).toEqual(['Travel guide']);
    expect(style().top).toBe('242px');
    expect(numbers(bubble(page))[0]!.getAttribute('aria-expanded')).toBe('true');
  });

  it.each([
    ['above the screen', { top: -40, bottom: -20 }],
    ['behind the composer', { top: 600, bottom: 620 }],
    ['past the right edge', { top: 300, bottom: 320, left: 390, right: 410 }],
  ])('closes once the number is %s', async (_where, to) => {
    const { page, place } = await opened();

    place.current = to;
    await later(50);

    expect(isOpen(page)).toBe(false);
  });

  it('closes once its answer goes', async () => {
    const { page } = await opened();

    page.server.rows = [answer(3, 'Something else.')];
    page.server.mark = 'n';
    await later(5000);

    expect(isOpen(page)).toBe(false);
  });

  it('closes once the sources of its answer change', async () => {
    const { page } = await opened();

    page.server.rows = [answer(2, TEXT, { sources: [BUDGET, HALL], marks: MARKS })];
    page.server.mark = 'n';
    await later(5000);

    expect(isOpen(page)).toBe(false);
  });

  const messages = (page: Page) => page.byId('msgs');
  it.each([
    ['a wheel', (page: Page) => fire(messages(page), 'wheel')],
    ['a finger', (page: Page) => fire(messages(page), 'touchmove')],
    ['the arrow keys', (page: Page) => fire(messages(page), 'keydown', { key: 'ArrowDown' })],
    ['a dragged scrollbar', (page: Page) => fire(messages(page), 'pointerdown', { clientX: 0, clientY: 0 })],
  ])('closes when the person scrolls by %s', async (_how, act) => {
    const { page } = await opened();

    act(page);
    fire(messages(page), 'scroll');
    await flush();

    expect(isOpen(page)).toBe(false);
  });

  it('stays while the person scrolls inside the question over it', async () => {
    const page = await chat();
    layout({ current: { top: 300, bottom: 320 } });
    await press(page, numbers(bubble(page))[1]!);
    await press(page, dialog(page)!.querySelector('a')!);
    const ask = question(page.doc.body)!;

    fire(ask, 'wheel');
    fire(ask, 'scroll');
    await flush();

    expect(isOpen(page)).toBe(true);
  });

  it('stays when the page scrolls by itself', async () => {
    const { page } = await opened();

    fire(messages(page), 'wheel');
    await later(200);
    fire(messages(page), 'scroll');
    await flush();

    expect(titles(page)).toEqual(['Travel guide']);
  });
});

describe('opening a source', () => {
  const press1 = async (page: Page, title: string) => {
    await press(page, lineOf(bubble(page)));
    const row = dialog(page)!.querySelectorAll('a').find((a) => a.querySelector('.src-title')!.textContent === title)!;
    await press(page, row);
  };

  it('opens a known site at once and closes the list', async () => {
    const page = await chat([answer(2, TEXT, { sources: [GUIDE, BUDGET] })]);

    await press1(page, 'Budget');

    expect(question(page.doc.body)).toBeNull();
    expect(page.openLink.mock.calls).toEqual([[BUDGET.url]]);
    expect(isOpen(page)).toBe(false);
  });

  const PLAN_URL = 'https://example.org/hall/plan?floor=2&room=B';
  const listOfPlan = async (): Promise<{ page: Awaited<ReturnType<typeof chat>>; plan: () => FakeElement }> => {
    const page = await chat([answer(2, TEXT, { sources: [GUIDE, { title: 'Hall plan', url: PLAN_URL }] })]);
    await press(page, lineOf(bubble(page)));
    const plan = (): FakeElement => dialog(page)!.querySelectorAll('a')[1]!;
    plan().focus();
    await press(page, plan());
    return { page, plan };
  };

  it.each<[string, (page: Page) => Promise<void>]>([
    ['Cancel', (page) => press(page, answerButton(page.doc.body, 'Cancel'))],
    ['a tap beside it', (page) => press(page, page.find('.lq-scrim'))],
    ['Escape', escape],
    ['Telegram’s Back', (page) => page.back()],
  ])('asks before an unknown site over its list, which %s leaves open', async (_name, leave) => {
    const { page, plan } = await listOfPlan();
    expect(lines(question(page.doc.body))).toEqual(['example.org', PLAN_URL, 'Rais hasn’t checked this site.']);

    await leave(page);

    expect([question(page.doc.body), isOpen(page)]).toEqual([null, true]);
    expect(page.doc.activeElement).toBe(plan());
    expect(page.openLink).not.toHaveBeenCalled();
  });

  it('asks from a row of a number card too, and opens and closes the list after a yes', async () => {
    const page = await chat();

    await press(page, numbers(bubble(page))[1]!);
    await press(page, dialog(page)!.querySelector('a')!);
    await press(page, answerButton(page.doc.body, 'Open'));

    expect(page.openLink.mock.calls).toEqual([[HALL.url]]);
    expect(isOpen(page)).toBe(false);
  });

  it('asks on the answer page as well, where Back closes the question before the list', async () => {
    const page = await answerPage();

    await press(page, lineOf(page.byId('app')));
    await press(page, dialog(page)!.querySelectorAll('a')[1]!);
    expect(question(page.doc.body)).not.toBeNull();
    await page.back();

    expect([question(page.doc.body), isOpen(page)]).toEqual([null, true]);
    expect(page.openLink).not.toHaveBeenCalled();
    expect(page.navigations).toEqual([]);
  });

  it('lists only http and https addresses as links, in the chat and on the answer page', async () => {
    const bad = [
      { title: 'Script', url: 'javascript:alert(1)' },
      { title: 'Data', url: 'data:text/html,hi' },
      { title: 'File', url: 'ftp://example.org/a' },
    ];
    const listed = async (page: Page, within: FakeElement) => {
      await press(page, lineOf(within));
      return titles(page);
    };

    const inChat = await chat([answer(2, TEXT, { sources: [...bad, GUIDE, HALL] })]);
    expect(await listed(inChat, bubble(inChat))).toEqual(['Travel guide', 'Hall plan']);
    const onPage = await answerPage({ sources: [...bad, GUIDE, HALL], marks: [] });
    expect(await listed(onPage, onPage.byId('app'))).toEqual(['Travel guide', 'Hall plan']);
  });
});
