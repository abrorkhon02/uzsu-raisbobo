import { afterEach, describe, expect, it, vi } from 'vitest';
import { KNOWN_SITES as SERVER_SITES, filterMarkdownLinks, knownSite as serverKnowsSite } from '../../src/format/links';
import { KNOWN_SITES as PAGE_SITES, knownSite as pageKnowsSite } from '../../site/chat/assets/links.js';
import { FakeDocument, FakeElement, fire } from '../helpers/fakeDom';
import { answerButton, lines, question } from '../helpers/linkQuestion';
import { flush, openPage, stubPageWindow } from '../helpers/miniApp';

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

async function openChat(markdown: string, extra: Record<string, unknown> = {}, navigator: Record<string, unknown> = {}) {
  const rows = [{ id: 2, role: 'rais', at: '2026-03-10T09:12:00.000Z', markdown, ...extra }];
  const page = await openPage('index.html', { replies: { '/api/chat/history': [{ status: 200, body: { rows } }] }, navigator });
  const webApp = (globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp;
  const links = (): FakeElement[] => page.find('.ai').querySelectorAll('a');
  const asked = (): string[] | null => lines(question(page.doc.body));
  const choose = (words: 'Open' | 'Copy link' | 'Cancel') => tap(answerButton(page.doc.body, words));
  return { ...page, webApp, telegram: telegram(webApp), asked, choose, links, anchor: (): FakeElement => page.find('a', page.find('.ai')) };
}

/** The answer page booted on one stored answer. */
async function openAnswer(markdown: string, sources: Array<{ title: string; url: string }> = []) {
  const doc = new FakeDocument();
  const app = doc.make('main', { id: 'app' });
  doc.body.appendChild(app);
  const webApp = { initData: 'query_id=TEST', ready() {}, expand() {} };
  const asTelegram = telegram(webApp);
  const answer = { question: 'Q', createdAt: '2026-12-21T10:00:00Z', removeAt: '2027-01-20T10:00:00Z', markdown, sources };
  vi.stubGlobal('document', doc);
  stubPageWindow();
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('location', { pathname: '/a/Abcd1234Efgh5678', hash: '' });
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
  return { telegram: asTelegram, asked, choose, links };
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

    expect([question(chat.doc.body)!.className, question(chat.doc.body)!.querySelectorAll('button').map((button) => button.textContent)]).toEqual([form, buttons]);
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
