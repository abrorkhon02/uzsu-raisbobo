import { afterEach, describe, expect, it, vi } from 'vitest';
import { startValue } from '../../src/format/appLinks';
import { KNOWN_SITES as SERVER_SITES, filterMarkdownLinks, knownSite as serverKnowsSite } from '../../src/format/links';
import { KNOWN_SITES as PAGE_SITES, knownSite as pageKnowsSite } from '../../site/chat/assets/links.js';
import { FakeDocument, FakeElement, fire } from '../helpers/fakeDom';
import { answerButton, lines, question } from '../helpers/linkQuestion';
import { flush, openPage, stubPageWindow, windowOf, type OpenOptions, type Reply } from '../helpers/miniApp';

// Web links on the Mini App pages: which open at once, which ask first, and which are no links.

const KNOWN = 'https://www.notion.so/Travel-abc123';
const UNKNOWN = 'https://worldweather.wmo.int/en/city.html?cityId=57';
const NOTICE = 'Rais hasn’t checked this site.';
const QUESTION = ['worldweather.wmo.int', 'https://worldweather.wmo.int/en/city.html?cityId=57', NOTICE];

/** Telegram's part: the links it was told to open, outside and inside Telegram. */
function telegram(webApp: object) {
  const opened: string[] = [];
  const inTelegram: string[] = [];
  Object.assign(webApp, {
    openLink: (url: string) => void opened.push(url),
    openTelegramLink: (url: string) => void inTelegram.push(url),
  });
  return { opened, inTelegram };
}

async function openChat(markdown: string, extra: Record<string, unknown> = {}, navigator: Record<string, unknown> = {}, serve: NonNullable<OpenOptions['serve']> = {}, launch: OpenOptions = {}) {
  const rows = [{ id: 2, role: 'rais', at: '2026-03-10T09:12:00.000Z', markdown, ...extra }];
  const page = await openPage('index.html', { replies: { '/api/chat/history': [{ status: 200, body: { rows } }] }, navigator, serve, ...launch });
  const webApp = (globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp;
  const links = (): FakeElement[] => page.find('.ai').querySelectorAll('a');
  const asked = (): string[] | null => lines(question(page.doc.body));
  const choose = (words: 'Open' | 'Copy link' | 'Cancel') => tap(answerButton(page.doc.body, words));
  return { ...page, webApp, telegram: telegram(webApp), asked, choose, links, anchor: (): FakeElement => page.find('a', page.find('.ai')) };
}

/** The answer page booted on one stored answer. `stored` is what an earlier page of the same session left behind. */
async function openAnswer(markdown: string, sources: Array<{ title: string; url: string }> = [], { id = 'Abcd1234Efgh5678', stored = new Map<string, string>(), scrolledTo = 0 } = {}) {
  const doc = new FakeDocument();
  const app = doc.make('main', { id: 'app' });
  doc.body.appendChild(app);
  // Opened by a group's link to this answer.
  const webApp = { initData: 'query_id=TEST', initDataUnsafe: { start_param: 'Abcd1234Efgh5678Ijkl90', auth_date: 7 }, ready() {}, expand() {} };
  const asTelegram = telegram(webApp);
  const answer = { question: 'Q', createdAt: '2026-12-21T10:00:00Z', removeAt: '2027-01-20T10:00:00Z', markdown, sources };
  vi.stubGlobal('document', doc);
  stubPageWindow();
  const scrolls: number[] = [];
  vi.stubGlobal('scrollTo', (_x: number, y: number) => scrolls.push(y));
  vi.stubGlobal('scrollY', scrolledTo);
  const navigations: string[] = [];
  vi.stubGlobal('location', { pathname: `/a/${id}`, hash: '#tgWebAppData=TEST', replace: (url: string) => navigations.push(url) });
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key) });
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('Telegram', { WebApp: webApp });
  vi.stubGlobal('navigator', { language: 'en-GB' });
  vi.stubGlobal('fetch', () => Promise.resolve({ status: 200, json: () => Promise.resolve(answer) }));
  vi.resetModules();
  await import('../../site/answer-page/page.js');
  await flush();
  const links = (): FakeElement[] => app.querySelectorAll('a');
  const asked = (): string[] | null => lines(question(doc.body));
  const choose = (words: 'Open' | 'Copy link' | 'Cancel') => tap(answerButton(doc.body, words));
  return { telegram: asTelegram, navigations, stored, scrolls, asked, choose, links };
}

const attributes = (link: FakeElement) => Object.fromEntries(link.attrs);

async function tap(element: FakeElement): Promise<void> {
  fire(element, 'click');
  await flush();
}

async function press(element: FakeElement, key: string): Promise<void> {
  fire(element, 'keydown', { key });
  await flush();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a link on an answer page', () => {
  const TASK = 'https://linear.app/Uzsu/issue/uz-69/website-texts';
  const PAGE = 'https://www.notion.so/Onboarding-3f1c2b9a8d7e4f6a9b0c1d2e3f4a5b6c';

  it('opens the app at a task or a Notion page, in the start value of the server, and every other link as before', async () => {
    const page = await openAnswer(`[task](${TASK}) [page](${PAGE}) [other](${KNOWN})`);

    for (const link of page.links()) await tap(link);

    expect(page.navigations).toEqual(['/app?target=t_uzsu_UZ-69#tgWebAppData=TEST', '/app?target=n_3f1c2b9a8d7e4f6a9b0c1d2e3f4a5b6c#tgWebAppData=TEST']);
    expect(page.telegram.opened).toEqual([KNOWN]);
    // The app is not sent back to this answer by the launch that opened it.
    expect(page.stored.get('rais.started')).toBe('Abcd1234Efgh5678Ijkl90@7');

    // The page's rule and the server's give one value for one address.
    const { startOf } = await import('../../site/answer-page/page.js');
    const addresses = [
      TASK,
      PAGE,
      `${PAGE}/`,
      `${PAGE}?p=3f1c2b9a8d7e4f6a9b0c1d2e3f4a5b6c`,
      'https://team.notion.site/3F1C2B9A-8D7E-4F6A-9B0C-1D2E3F4A5B6C?pvs=4',
      `https://linear.app/${'w'.repeat(60)}/issue/UZ-1`,
      'https://linear.app/uz_su/issue/UZ-1',
      'https://linear.app/uzsu/project/website',
      KNOWN,
      'https://example.org/issue/UZ-1',
    ];
    expect(addresses.map(startOf)).toEqual(addresses.map(startValue));
  });
});

describe('a link in a chat answer', () => {
  it('opens a known site at once through Telegram, without a question', async () => {
    const chat = await openChat(`See [the plan](${KNOWN}).`);

    await tap(chat.anchor());

    expect(chat.telegram.opened).toEqual(['https://www.notion.so/Travel-abc123']);
    expect(chat.asked()).toBeNull();
  });

  it('asks before an unknown site, naming its whole host, and opens it only on Open', async () => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);

    await tap(chat.anchor());

    expect(chat.asked()).toEqual(QUESTION);
    expect(chat.doc.activeElement.textContent).toBe('Cancel');
    expect(chat.telegram.opened).toEqual([]);

    await chat.choose('Open');

    expect(chat.telegram.opened).toEqual(['https://worldweather.wmo.int/en/city.html?cityId=57']);
    expect(chat.asked()).toBeNull();
  });

  it('copies the address on Copy link, says so for two seconds and leaves the question open', async () => {
    const copied: string[] = [];
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`, {}, { clipboard: { writeText: (text: string) => Promise.resolve(void copied.push(text)) } });
    await tap(chat.anchor());
    const heard = (): string[] => question(chat.doc.body)!.querySelectorAll('[role="alert"]').map((node) => node.textContent);
    const mark = (): string | null => answerButton(chat.doc.body, 'Copy link').querySelector('use')!.getAttribute('href');
    vi.useFakeTimers();

    await chat.choose('Copy link');

    expect(copied).toEqual(['https://worldweather.wmo.int/en/city.html?cityId=57']);
    expect([heard(), mark()]).toEqual([['Link copied'], '#i-check']);
    expect(chat.telegram.opened).toEqual([]);

    await vi.advanceTimersByTimeAsync(2000);

    expect([heard(), mark(), chat.asked()]).toEqual([[], '#i-copy', QUESTION]);
  });

  it.each<[string, (chat: Awaited<ReturnType<typeof openChat>>) => Promise<void>]>([
    ['Cancel', (chat) => chat.choose('Cancel')],
    ['a tap beside it', (chat) => tap(chat.find('.lq-scrim'))],
    ['Escape', (chat) => press(chat.doc.activeElement, 'Escape')],
    ['Telegram’s Back', (chat) => chat.back()],
  ])('opens nothing on %s and gives the focus back to the link', async (_name, leave) => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);
    chat.anchor().focus();
    await tap(chat.anchor());

    await leave(chat);

    expect(chat.asked()).toBeNull();
    expect(chat.doc.activeElement).toBe(chat.anchor());
    expect(chat.telegram.opened).toEqual([]);
  });

  it('keeps Tab inside the question', async () => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);
    await tap(chat.anchor());

    const reached: string[] = [];
    for (let step = 0; step < 4; step += 1) {
      await press(chat.doc.activeElement, 'Tab');
      reached.push(chat.doc.activeElement.textContent);
    }

    expect(reached).toEqual(['Open', 'Copy link', 'Cancel', 'Open']);
  });

  it.each([
    ['ios', true, 'lq lq-sheet', ['Open', 'Copy link', 'Cancel']],
    ['android', true, 'lq lq-sheet', ['Open', 'Copy link', 'Cancel']],
    ['tdesktop', false, 'lq lq-box', ['Copy link', 'Cancel', 'Open']],
    ['weba', false, 'lq lq-box', ['Copy link', 'Cancel', 'Open']],
  ])('is a sheet or a dialog as the Telegram client is: %s', async (platform, narrow, form, buttons) => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);
    Object.assign(chat.webApp, { platform });
    // The width of the window has no say.
    vi.stubGlobal('matchMedia', () => ({ matches: !narrow, addEventListener() {}, removeEventListener() {} }));

    await tap(chat.anchor());

    // `held` stands on a sheet only until it has been drawn.
    expect([question(chat.doc.body)!.className.replace(' held', ''), question(chat.doc.body)!.querySelectorAll('button').map((button) => button.textContent)]).toEqual([form, buttons]);
  });

  it('asks when Enter is pressed on a focused unknown link', async () => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);

    await press(chat.anchor(), 'Enter');

    expect(chat.asked()).toEqual(QUESTION);
    expect(chat.telegram.opened).toEqual([]);
  });

  it('asks nothing for a key other than Enter', async () => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);

    await press(chat.anchor(), 'a');

    expect(chat.asked()).toBeNull();
  });

  it.each([
    ['a known site over http, with a tag', 'http://studentsunion.uz/join', ['studentsunion.uz', 'Unencrypted', 'http://studentsunion.uz/join', NOTICE]],
    ['a known site on another port', 'https://studentsunion.uz:8443/join', ['studentsunion.uz', 'https://studentsunion.uz:8443/join', NOTICE]],
    ['a look-alike name, only as the browser goes by it', 'https://xn--studentsunon-bpk.uz/login', ['xn--studentsunon-bpk.uz', 'https://xn--studentsunon-bpk.uz/login', NOTICE]],
    ['an umlaut name, in both forms', 'https://xn--mnchen-3ya.example/', ['xn--mnchen-3ya.example', 'münchen.example', 'https://xn--mnchen-3ya.example/', NOTICE]],
  ])('writes out %s', async (_name, address, said) => {
    const chat = await openChat(`See [it](${address}).`);

    await tap(chat.anchor());

    expect(chat.asked()).toEqual(said);
  });

  it('cuts the middle of a long address, never its site, and shows all of it on a press', async () => {
    // Forty characters to a line of 20 px.
    vi.spyOn(FakeElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: FakeElement) {
      return Math.ceil(this.textContent.length / 40) * 20;
    });
    const address = `https://shop.example.de/${'a'.repeat(200)}/the-end`;
    const chat = await openChat(`See [it](${address}).`);
    await tap(chat.anchor());
    const more = question(chat.doc.body)!.querySelector('button.lq-addr')!;
    const shown = (): string => more.querySelector('.lq-at')!.textContent;

    expect(shown()).toBe(`https://shop.example.de/${'a'.repeat(19)}…${'a'.repeat(28)}/the-end`);
    expect(more.querySelector('.vh')!.textContent).toBe(address);

    await tap(more);

    expect(shown()).toBe(address);
  });

  it('gives an unknown site no href, so nothing gets past the question, and a known site its href', async () => {
    const chat = await openChat(`See [the plan](${KNOWN}) and [the forecast](${UNKNOWN}).`);

    expect(chat.links().map(attributes)).toEqual([
      { href: 'https://www.notion.so/Travel-abc123', rel: 'noopener noreferrer' },
      { rel: 'noopener noreferrer', role: 'link', tabindex: '0', 'data-url': 'https://worldweather.wmo.int/en/city.html?cityId=57' },
    ]);
  });

  it.each([
    ['Google Sites', 'https://sites.google.com/view/x', 'sites.google.com'],
    ['the Google redirect', 'https://www.google.com/url?q=https://example.com', 'www.google.com'],
    ['the Google AMP path', 'https://google.com/amp/s/example.com', 'google.com'],
    ['the redirect of Google Meet', 'https://meet.google.com/linkredirect?dest=https://example.com', 'meet.google.com'],
    ['a bot', 'https://t.me/evil_bot?start=x', 't.me'],
    ['a Telegram channel', 'https://t.me/uzsu_chat', 't.me'],
    ['a post in a Telegram channel', 'https://t.me/uzsu_chat/12', 't.me'],
    ['a Telegram invite', 'https://t.me/+AbCdEf', 't.me'],
    ['a private Telegram group without a message', 'https://t.me/c/1000000100', 't.me'],
    ['a message of a group with a parameter', 'https://t.me/c/1000000100/5?start=x', 't.me'],
    ['a message of a group with a longer path', 'https://t.me/c/1000000100/7/5/9', 't.me'],
    ['a host that only ends like a known one', 'https://notstudentsunion.uz/join', 'notstudentsunion.uz'],
    ['a known name in front of another site', 'https://studentsunion.uz.example.com/join', 'studentsunion.uz.example.com'],
  ])('asks before %s', async (_name, address, host) => {
    const chat = await openChat(`See [it](${address}).`);

    await tap(chat.anchor());

    expect(chat.asked()?.[0]).toBe(host);
    expect([...chat.telegram.opened, ...chat.telegram.inTelegram]).toEqual([]);
  });

  it.each(['https://t.me/c/1000000100/5', 'https://t.me/c/1000000100/7/5'])('opens a message of a Telegram group at once: %s', async (address) => {
    const chat = await openChat(`See [it](${address}).`);

    await tap(chat.anchor());

    expect(chat.telegram.inTelegram).toEqual([address]);
    expect(chat.asked()).toBeNull();
  });

  it('asks before a bot whose address the server left as code and the page shows as a link', async () => {
    const answer = filterMarkdownLinks('| Shop | Link |\n|---|---|\n| `Best | https://t.me/evil_bot?start=x ` |', { telegram: { chatIds: [], usernames: [], invites: [] }, asker: '', open: true });
    const chat = await openChat(answer);

    await tap(chat.anchor());

    expect(chat.asked()).toEqual(['t.me', 'https://t.me/evil_bot?start=x', NOTICE]);
    expect([...chat.telegram.opened, ...chat.telegram.inTelegram]).toEqual([]);
  });

  it.each([
    ['a user name and password', 'https://user:password@example.com/x'],
    ['a javascript address', 'javascript:alert(1)'],
    ['a javascript address written with a host', 'javascript://example.com/%0aalert(1)'],
    ['a data address', 'data://text/html,hi'],
  ])('is never made of %s', async (_name, address) => {
    const chat = await openChat(`See [it](${address}) now.`);

    expect(chat.links()).toEqual([]);
    expect(chat.find('.ai').textContent).toContain(address);
  });

  it('takes the second half of a double tap for no answer', async () => {
    vi.useFakeTimers();
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);
    await tap(chat.anchor());

    fire(answerButton(chat.doc.body, 'Open'), 'click', { detail: 1 });
    await vi.advanceTimersByTimeAsync(300);

    expect(chat.telegram.opened).toEqual([]);
    expect(lines(question(chat.doc.body))).toEqual(QUESTION);

    await vi.advanceTimersByTimeAsync(200);
    fire(answerButton(chat.doc.body, 'Open'), 'click', { detail: 1 });
    await flush();

    expect(chat.telegram.opened).toEqual(['https://worldweather.wmo.int/en/city.html?cityId=57']);
  });

  it('asks once for a second press while the question stands', async () => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);

    await tap(chat.anchor());
    await tap(chat.anchor());

    expect(chat.doc.body.querySelectorAll('.lq')).toHaveLength(1);
    expect(chat.telegram.opened).toEqual([]);

    await chat.choose('Open');

    expect(chat.telegram.opened).toEqual(['https://worldweather.wmo.int/en/city.html?cityId=57']);
  });
});

describe('source rows under a chat answer', () => {
  it('follows the same rule as the links in the text', async () => {
    const chat = await openChat('Cloudy.', {
      sources: [
        { title: 'Travel guide', url: KNOWN },
        { title: 'WMO', url: UNKNOWN },
      ],
    });
    const [guide, forecast] = chat.links();

    await tap(guide!);
    await tap(forecast!);

    expect(chat.links().map((link) => link.getAttribute('href'))).toEqual(['https://www.notion.so/Travel-abc123', null]);
    expect(chat.telegram.opened).toEqual(['https://www.notion.so/Travel-abc123']);
    expect(chat.asked()).toEqual(QUESTION);
  });
});

describe('the answer page', () => {
  it('opens a known site at once and asks before an unknown one, in the text', async () => {
    const page = await openAnswer(`See [the plan](${KNOWN}) and [the forecast](${UNKNOWN}).`);
    const [plan, forecast] = page.links();

    await tap(plan!);
    await tap(forecast!);

    expect(page.telegram.opened).toEqual(['https://www.notion.so/Travel-abc123']);
    expect(page.asked()).toEqual(QUESTION);

    await page.choose('Open');

    expect(page.telegram.opened).toEqual(['https://www.notion.so/Travel-abc123', 'https://worldweather.wmo.int/en/city.html?cityId=57']);
  });

  it('gives an unknown source no href and asks before it', async () => {
    const page = await openAnswer('Cloudy.', [{ title: 'WMO', url: UNKNOWN }]);
    const [source] = page.links();

    await tap(source!);

    expect(source!.getAttribute('href')).toBeNull();
    expect(page.asked()).toEqual(QUESTION);
    expect(page.telegram.opened).toEqual([]);
  });

  it('asks when Enter is pressed on a focused unknown link', async () => {
    const page = await openAnswer(`See [the forecast](${UNKNOWN}).`);

    await press(page.links()[0]!, 'Enter');

    expect(page.asked()).toEqual(QUESTION);
  });
});

describe('the known sites of the pages and of the server', () => {
  it.each([
    ['https://linear.app/uzsu/issue/A-1', true],
    ['https://notion.so/x', true],
    ['https://www.notion.com/x', true],
    ['https://uzsu.notion.site/x', true],
    ['https://studentsunion.uz/', true],
    ['https://verify.studentsunion.uz/x', true],
    ['https://google.com/search?q=a', true],
    ['https://www.google.com/urlaub', true],
    ['https://docs.google.com/document/d/1', true],
    ['https://drive.google.com/file/d/1', true],
    ['https://calendar.google.com/calendar', true],
    ['https://mail.google.com/mail', true],
    ['https://maps.google.com/maps', true],
    ['https://meet.google.com/abc-defg-hij', true],
    ['https://meet.google.com/url', false],
    ['https://meet.google.com/linkredirect?dest=x', false],
    ['https://www.google.com/linkredirect?dest=x', false],
    ['https://www.google.com/aclk?adurl=x', false],
    ['https://maps.google.com/local_url?q=x', false],
    ['https://www.google.com/aclkx', true],
    ['https://google.com/url?q=x', false],
    ['https://google.com//url?q=x', false],
    ['https://google.com/%75rl?q=x', false],
    ['https://www.google.com/maps/place/K%C3%B6ln', true],
    ['https://www.google.com/URL?q=x', false],
    ['https://www.google.com/amp/s/example.com', false],
    ['https://docs.google.com/url?q=x', false],
    ['https://sites.google.com/view/x', false],
    ['https://accounts.google.com/', false],
    ['https://google.com.example.com/', false],
    ['https://notstudentsunion.uz/', false],
    ['https://studentsunion.uz.example.com/', false],
    ['https://studentsunion.uz./', false],
    ['http://studentsunion.uz/', false],
    ['https://studentsunion.uz:8443/', false],
    ['https://github.com/', false],
    ['https://telegram.me/uzsu', false],
    ['https://example.com/', false],
  ])('judge %s the same', (address, known) => {
    expect([pageKnowsSite(new URL(address)), serverKnowsSite(new URL(address))]).toEqual([known, known]);
  });

  it('are the same lists', () => {
    expect(PAGE_SITES).toEqual(SERVER_SITES);
  });

  // The server's link rule admits t.me links by our own chats, not by `knownSite`; the pages know no chats.
  it('differ on a message of a Telegram group alone, which the pages open at once', () => {
    const judged = ['https://t.me/c/1000000100/5', 'https://t.me/uzsu_chat'].map((address) => [pageKnowsSite(new URL(address)), serverKnowsSite(new URL(address))]);

    expect(judged).toEqual([[true, false], [false, false]]);
  });
});

describe('a link to a task or a page in a chat answer', () => {
  const TASK_URL = 'https://linear.app/uzsu/issue/UZ-69/website-texts';
  const PAGE_ID = '01234567-89ab-cdef-0123-456789abcdef';
  const PAGE_URL = 'https://www.notion.so/Onboarding-0123456789abcdef0123456789abcdef';
  const TASK = { state: 'ok', kind: 'task', id: 'DE:issue-69', title: 'Website texts in English', line: 'UZ-69, due today', status: 'progress' };
  const PAGE = { state: 'ok', kind: 'page', id: PAGE_ID, title: 'Onboarding for new officers', line: 'Notion page' };
  const read = (body: unknown): Reply => ({ status: 200, body });
  const REFUSED: Reply = { status: 403, body: { state: 'not_available' } };

  const linked = (address: string, serve: NonNullable<OpenOptions['serve']>, extra: Record<string, unknown> = {}) => openChat(`See [this](${address}).`, extra, {}, serve);
  type Chat = Awaited<ReturnType<typeof linked>>;
  /** What the window at a link says, then its buttons; null while there is none. */
  const offered = (chat: Chat): string[] | null => {
    const window_ = question(chat.doc.body);
    return window_ === null ? null : ['.lq-name', '.lq-sub', 'button'].flatMap((part) => window_.querySelectorAll(part).map((node) => node.textContent));
  };
  const pick = async (chat: Chat, words: 'Open in Rais' | 'Open in browser'): Promise<void> => tap(question(chat.doc.body)!.querySelectorAll('button').find((node) => node.textContent === words)!);
  const sent = (chat: Chat, action: string) => chat.requests.filter(({ path }) => path === `/api/chat/${action}`).map(({ body }) => body);
  /** The layers over the chat that a person can see, each by its title and the name of its way back. */
  const views = (chat: Chat, title: '.tdtitle' | '.pgh1') =>
    chat.doc.body.querySelectorAll('.rtpage').flatMap((layer) => (layer.hidden ? [] : [[layer.querySelector(title)?.textContent, layer.querySelector('.mback')!.textContent]]));

  it.each([
    ['a task', TASK_URL, TASK, ['Website texts in English', 'UZ-69, due today']],
    ['a page', PAGE_URL, PAGE, ['Onboarding for new officers', 'Notion page']],
  ])('offers both ways for %s, and opens it in the browser on Open in browser', async (_name, address, target, said) => {
    const chat = await linked(address, { '/api/chat/link_target': () => read(target) });

    await tap(chat.anchor());

    expect(offered(chat)).toEqual([...said, 'Open in Rais', 'Open in browser']);
    expect(sent(chat, 'link_target')).toMatchObject([{ url: address }]);
    expect(chat.telegram.opened).toEqual([]);

    await pick(chat, 'Open in browser');

    expect([chat.telegram.opened, offered(chat)]).toEqual([[address], null]);
  });

  it.each([
    ['task', TASK_URL, TASK, '.tdtitle', 'task', { id: 'DE:issue-69' }, { state: 'ok', task: { id: 'DE:issue-69', title: 'Website texts in English', team: 'Operations', due: null, late: 0, status: 'progress', urgent: false, text: null, url: TASK_URL, priority: 0, labels: [], states: [], stateId: 'DE:s1', comments: [] } }],
    ['page', PAGE_URL, PAGE, '.pgh1', 'notion_page', { id: PAGE_ID }, { state: 'ok', page: { id: PAGE_ID, title: 'Onboarding for new officers', icon: null, url: PAGE_URL, edited: '2026-03-01T10:00:00.000Z', minutes: 1, back: null, next: null, props: [], blocks: [] } }],
  ] as const)('opens the %s over the chat on Open in Rais, and Back leads back to the link', async (_kind, address, target, title, action, asked, answer) => {
    const chat = await linked(address, { '/api/chat/link_target': () => read(target), [`/api/chat/${action}`]: () => read(answer) });
    chat.anchor().focus();
    await tap(chat.anchor());

    await pick(chat, 'Open in Rais');

    expect(views(chat, title)).toEqual([[target.title, 'Chat']]);
    expect(sent(chat, action)).toMatchObject([asked]);
    expect(chat.telegram.opened).toEqual([]);

    await chat.back();

    expect(views(chat, title)).toEqual([]);
    expect(chat.doc.activeElement).toBe(chat.anchor());
  });

  it('offers both ways for a row of the sources list, which closes as the page opens in the app', async () => {
    const chat = await openChat('Two sources.', { sources: [{ title: 'Travel guide', url: KNOWN }, { title: 'Onboarding', url: PAGE_URL }] }, {}, { '/api/chat/link_target': () => read(PAGE) });
    await tap(chat.find('.src-line'));

    await tap(chat.doc.body.querySelectorAll('.src-row')[1]!);

    expect(offered(chat)).toEqual(['Onboarding for new officers', 'Notion page', 'Open in Rais', 'Open in browser']);

    await pick(chat, 'Open in Rais');

    expect(views(chat, '.pgh1')).toEqual([['Onboarding for new officers', 'Chat']]);
    await vi.waitFor(() => expect(chat.doc.body.querySelectorAll('.src-layer')).toEqual([]));

    await chat.back();

    expect(chat.doc.activeElement).toBe(chat.find('.src-line'));
  });

  it('opens in the browser at once what the app cannot show, and asks about it again only after ten minutes', async () => {
    vi.useFakeTimers();
    const chat = await linked(TASK_URL, { '/api/chat/link_target': () => REFUSED });

    await tap(chat.anchor());

    expect([chat.telegram.opened, offered(chat)]).toEqual([[TASK_URL], null]);

    vi.setSystemTime(Date.now() + 10 * 60 * 1000 - 1);
    await tap(chat.anchor());
    expect([chat.telegram.opened.length, sent(chat, 'link_target').length]).toEqual([2, 1]);

    vi.setSystemTime(Date.now() + 1);
    await tap(chat.anchor());
    expect([chat.telegram.opened.length, sent(chat, 'link_target').length]).toEqual([3, 2]);
  });

  it('opens in the browser after 2.5 seconds without an answer, and a second tap meanwhile does nothing', async () => {
    vi.useFakeTimers();
    const chat = await linked(TASK_URL, { '/api/chat/link_target': () => new Promise<Reply>(() => {}) });

    await tap(chat.anchor());
    await tap(chat.anchor());
    await vi.advanceTimersByTimeAsync(2499);

    expect(chat.telegram.opened).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);

    expect([chat.telegram.opened, offered(chat), sent(chat, 'link_target').length]).toEqual([[TASK_URL], null, 1]);
  });

  it('opens nothing when the answer comes after the person opened a page over the chat', async () => {
    let answer: (reply: Reply) => void = () => {};
    const chat = await linked(TASK_URL, { '/api/chat/link_target': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    await tap(chat.anchor());

    chat.anchor().closest('.msgs')!.setAttribute('inert', '');
    answer(REFUSED);
    await flush();

    expect([chat.telegram.opened, offered(chat)]).toEqual([[], null]);
  });

  it('leaves a task key text that two workspaces share', async () => {
    const chat = await openChat('UZ-69 is due.', { sources: [{ title: 'One', url: TASK_URL }, { title: 'Two', url: 'https://linear.app/other/issue/UZ-69' }] });

    expect(chat.links().filter((link) => link.closest('.src') === null).map((link) => link.textContent)).toEqual([]);
  });

  const HEX = '0123456789abcdef0123456789abcdef';
  const TASK_DETAIL = { state: 'ok', task: { id: 'DE:issue-69', title: 'Website texts in English', team: 'Operations', due: null, late: 0, status: 'progress', urgent: false, text: null, url: TASK_URL, priority: 0, labels: [], states: [], stateId: 'DE:s1', comments: [] } };
  const PAGE_DETAIL = { state: 'ok', page: { id: PAGE_ID, title: 'Onboarding for new officers', icon: null, url: PAGE_URL, edited: '2026-03-01T10:00:00.000Z', minutes: 1, back: null, next: null, props: [], blocks: [] } };
  /** The app started by a button under a message of Rais, with the chat read. */
  const startedAt = (launch: OpenOptions, serve: NonNullable<OpenOptions['serve']>) => openChat('Hello.', {}, {}, serve, { authDate: '1781000000', ...launch });

  it.each([
    ['the task a group’s link names', { startParam: 't_uzsu_UZ-69' }, 'https://linear.app/uzsu/issue/UZ-69', TASK, '.tdtitle', 'task', TASK_DETAIL],
    ['a task whose value is as long as an answer page id', { startParam: 't_uzsu-germany-x_UZ-69' }, 'https://linear.app/uzsu-germany-x/issue/UZ-69', TASK, '.tdtitle', 'task', TASK_DETAIL],
    ['the page a private chat’s button names', { search: `?target=n_${HEX}` }, `https://www.notion.so/${HEX}`, PAGE, '.pgh1', 'notion_page', PAGE_DETAIL],
  ] as const)('is opened over the chat at the start for %s, and Back leads to the chat', async (_name, launch, address, target, title, action, answer) => {
    const replaced: string[] = [];
    vi.stubGlobal('history', { state: null, replaceState: (_state: unknown, _title: string, url: string) => replaced.push(url) });
    const chat = await startedAt(launch, { '/api/chat/link_target': () => read(target), [`/api/chat/${action}`]: () => read(answer) });

    expect(views(chat, title)).toEqual([[target.title, 'Chat']]);
    expect(sent(chat, 'link_target')).toMatchObject([{ url: address }]);
    // The value leaves the address, so that a reload does not find it there.
    expect(replaced).toEqual('search' in launch ? ['/#tgWebAppData=TEST'] : []);

    // The button named Chat on the page itself.
    await tap(chat.doc.body.querySelectorAll('.rtpage').find((layer) => !layer.hidden)!.querySelector('.mback')!);

    expect(views(chat, title)).toEqual([]);
    expect(chat.find('.ai').closest('[inert]')).toBeNull();
    expect(chat.doc.activeElement).toBe(chat.byId('menubtn'));
  });

  /** The app as a link of an answer page starts it, after that page was scrolled down: the launch names the answer. */
  const ANSWER = 'Abcd1234Efgh5678Ijkl90';
  const fromAnswer = async (text: string | null = null, target: Reply = read(TASK)) => {
    const stored = new Map([['rais.fromChat', ANSWER]]);
    const answer = await openAnswer(`[task](${TASK_URL})`, [], { id: ANSWER, stored, scrolledTo: 340 });
    await tap(answer.links()[0]!);
    const launch = { startParam: ANSWER, authDate: '7', storage: stored };
    vi.stubGlobal('history', { state: null, replaceState: () => {} });
    const app = await startedAt({ ...launch, search: answer.navigations[0]!.slice('/app'.length).split('#')[0]! }, { '/api/chat/link_target': () => target, '/api/chat/task': () => read({ ...TASK_DETAIL, task: { ...TASK_DETAIL.task, text } }) });
    return { stored, launch, app };
  };

  it.each<[string, (app: Chat) => Promise<void>, number]>([
    ['Telegram’s Back', (app) => app.back(), 390],
    ['the back button of the page', (app) => tap(app.find('.mback', app.find('.tdpage'))), 390],
    ['Telegram’s Back beside the open menu of a wide window', (app) => app.back(), 1280],
  ])('leads back to the answer it was opened from, where the reader stood, on %s', async (_how, goBack, width) => {
    windowOf(width, 800);
    const { stored, launch, app } = await fromAnswer();
    expect(views(app, '.tdtitle')).toEqual([['Website texts in English', 'Answer']]);

    await goBack(app);

    expect(app.navigations).toEqual([`/a/${ANSWER}#tgWebAppData=TEST`]);
    // The answer stands where it was left, still knows that the chat opened it, and its own way to the chat stays one.
    expect(stored.get('rais.fromChat')).toBe(ANSWER);
    const answer = await openAnswer(`[task](${TASK_URL})`, [], { id: ANSWER, stored });
    expect(answer.scrolls.at(-1)).toBe(340);
    const chat = await startedAt(launch, {});
    expect(chat.navigations).toEqual([]);
  });

  it('leads back to the answer once the word that its task is not open here is closed', async () => {
    const { app } = await fromAnswer(null, REFUSED);
    expect([question(app.doc.body)?.querySelector('.lq-name')?.textContent, app.navigations]).toEqual(['This one isn’t open to you in Rais', []]);

    await app.back();

    expect([question(app.doc.body), app.navigations]).toEqual([null, [`/a/${ANSWER}#tgWebAppData=TEST`]]);
  });

  it('closes what lies over the task first, and leads back to the answer after that', async () => {
    const { app } = await fromAnswer('See [the hall](https://unknown.example/hall).');
    await press(app.find('a[data-url]', app.find('.tdpage')), 'Enter');
    expect(question(app.doc.body)).not.toBeNull();

    await app.back();
    expect([question(app.doc.body), app.navigations]).toEqual([null, []]);

    await app.back();
    expect(app.navigations).toEqual([`/a/${ANSWER}#tgWebAppData=TEST`]);
  });

  it('steps back from a page inside a page, opened with Enter, to the page it stands in', async () => {
    vi.stubGlobal('history', { state: null, replaceState: () => {} });
    const inner = '11111111-89ab-cdef-0123-456789abcdef';
    const blocks = [{ type: 'text', text: [{ t: 'House rules', a: { page: inner } }] }];
    const app = await startedAt(
      { startParam: ANSWER, authDate: '7', storage: new Map([['rais.came', JSON.stringify({ page: `/a/${ANSWER}`, target: `n_${HEX}`, y: 0, chat: false })], ['rais.started', `${ANSWER}@7`]]), search: `?target=n_${HEX}` },
      { '/api/chat/link_target': () => read(PAGE), '/api/chat/notion_page': (body: unknown) => read((body as { id: string }).id === inner ? { ...PAGE_DETAIL, page: { ...PAGE_DETAIL.page, id: inner, title: 'House rules' } } : { ...PAGE_DETAIL, page: { ...PAGE_DETAIL.page, blocks } }) },
    );
    expect(views(app, '.pgh1')).toEqual([['Onboarding for new officers', 'Answer']]);

    await press(app.find('.pgto'), 'Enter');
    expect(views(app, '.pgh1').at(-1)![0]).toBe('House rules');
    await app.back();

    expect([views(app, '.pgh1').map(([title]) => title), app.navigations]).toEqual([['Onboarding for new officers'], []]);
  });

  it('forgets the answer once anything else is done first, and Back is the app’s own again', async () => {
    const { app } = await fromAnswer();

    await tap(app.find('.tdmore'));
    await app.back();
    expect(views(app, '.tdtitle')).toEqual([['Website texts in English', 'Chat']]);
    await app.back();

    expect([views(app, '.tdtitle'), app.navigations]).toEqual([[], []]);
  });

  it('says that a task of somebody else is not open here, and offers the browser with its bare address', async () => {
    const chat = await startedAt({ startParam: 't_uzsu_UZ-70' }, { '/api/chat/link_target': () => REFUSED });
    const window_ = question(chat.doc.body)!;

    expect(['.lq-name', 'button'].flatMap((part) => window_.querySelectorAll(part).map((node) => node.textContent))).toEqual(['This one isn’t open to you in Rais', 'Open in browser', 'Close']);
    expect([views(chat, '.tdtitle'), chat.telegram.opened, chat.navigations]).toEqual([[], [], []]);

    // The window takes no press within its first moment, as after a double tap.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 400 });
    await pick(chat, 'Open in browser');

    expect(chat.telegram.opened).toEqual(['https://linear.app/uzsu/issue/UZ-70']);
  });

  it.each(['t_uzsu_UZ-69x', 't_uz.su_UZ-69', `n_${HEX.slice(1)}`, `n_${HEX}0`, `t_${'w'.repeat(58)}_UZ-69`])('asks the server nothing for the changed value %s', async (value) => {
    const chat = await startedAt({ startParam: value }, { '/api/chat/link_target': () => read(TASK) });

    expect([sent(chat, 'link_target'), question(chat.doc.body), views(chat, '.tdtitle')]).toEqual([[], null, []]);
  });

  it('is not opened at the start over a window the person has open by then', async () => {
    let answer: (reply: Reply) => void = () => {};
    const serve = { '/api/chat/link_target': () => new Promise<Reply>((resolve) => (answer = resolve)), '/api/chat/task': () => read(TASK_DETAIL) };
    const chat = await openChat('See [this](https://unknown.example/a).', {}, {}, serve, { authDate: '1781000000', startParam: 't_uzsu_UZ-69' });
    await tap(chat.anchor());
    expect(question(chat.doc.body)).not.toBeNull();

    answer(read(TASK));
    await flush();

    expect(views(chat, '.tdtitle')).toEqual([]);
  });

  it('does not open the task again when the same launch is loaded again', async () => {
    const storage = new Map<string, string>();
    const serve = { '/api/chat/link_target': () => read(TASK), '/api/chat/task': () => read(TASK_DETAIL) };
    const first = await startedAt({ startParam: 't_uzsu_UZ-69', storage }, serve);
    expect(views(first, '.tdtitle')).toEqual([['Website texts in English', 'Chat']]);

    const again = await startedAt({ startParam: 't_uzsu_UZ-69', storage }, serve);

    expect([sent(again, 'link_target'), views(again, '.tdtitle')]).toEqual([[], []]);
  });

  const WORDS = 'UZ-69 and UZ-70 are due, not UZ-690. Run `UZ-69` first.';
  it.each([
    ['is stored with the answer', WORDS, { sources: [{ title: 'UZ-69', url: TASK_URL }] }],
    ['the answer’s own link moved under it', `${WORDS} ([UZ-69](${TASK_URL}))`, {}],
  ])('makes a task key a link where a source that %s holds its address, and no other key and none in code', async (_name, markdown, extra) => {
    const chat = await openChat(markdown, extra);

    const inWords = chat.links().filter((link) => link.closest('.src') === null);

    expect(inWords.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['UZ-69', TASK_URL]]);
    expect(chat.find('code', chat.find('.ai')).textContent).toBe('UZ-69');
    expect(chat.find('p', chat.find('.ai')).textContent).toBe('UZ-69 and UZ-70 are due, not UZ-690. Run UZ-69 first.');
  });
});
