import { afterEach, describe, expect, it, vi } from 'vitest';
import { KNOWN_SITES as SERVER_SITES, filterMarkdownLinks, knownSite as serverKnowsSite } from '../../src/format/links';
import { KNOWN_SITES as PAGE_SITES, knownSite as pageKnowsSite } from '../../site/chat/assets/links.js';
import { FakeDocument, FakeElement, fire } from '../helpers/fakeDom';
import { flush, openPage, stubPageWindow } from '../helpers/miniApp';

// Web links on the Mini App pages: which open at once, which ask first through Telegram's pop-up, and which are no links.

const KNOWN = 'https://www.notion.so/Travel-abc123';
const UNKNOWN = 'https://worldweather.wmo.int/en/city.html?cityId=57';
const NOTICE = "Rais hasn't checked this site.";
const BUTTONS = [{ id: 'open', type: 'default', text: 'Open' }, { id: 'copy', type: 'default', text: 'Copy link' }, { type: 'cancel' }];
const QUESTION = {
  title: 'Open this link?',
  message: `worldweather.wmo.int\nhttps://worldweather.wmo.int/en/city.html?cityId=57\n\n${NOTICE}`,
  buttons: BUTTONS,
};

interface Question {
  title: string;
  message: string;
  buttons: unknown[];
}

/** Telegram's part: the links it was told to open and the pop-ups shown. As in Telegram, a second pop-up is refused while one is open. */
function telegram(webApp: object) {
  const opened: string[] = [];
  const asked: Question[] = [];
  let answer: ((button: string | null) => void) | null = null;
  Object.assign(webApp, {
    openLink: (url: string) => void opened.push(url),
    showPopup: (params: Question, callback: (button: string | null) => void) => {
      if (answer !== null) throw new Error('WebAppPopupOpened');
      asked.push(params);
      answer = callback;
    },
  });
  return {
    opened,
    asked,
    async press(button: string | null): Promise<void> {
      if (answer === null) throw new Error('no pop-up is open');
      const reply = answer;
      answer = null;
      reply(button);
      await flush();
    },
  };
}

async function openChat(markdown: string, extra: Record<string, unknown> = {}, navigator: Record<string, unknown> = {}) {
  const rows = [{ id: 2, role: 'rais', at: '2026-03-10T09:12:00.000Z', markdown, ...extra }];
  const page = await openPage('index.html', { replies: { '/api/chat/history': [{ status: 200, body: { rows } }] }, navigator });
  const webApp = (globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp;
  const links = (): FakeElement[] => page.find('.ai').querySelectorAll('a');
  return { ...page, webApp, telegram: telegram(webApp), links, anchor: (): FakeElement => page.find('a', page.find('.ai')) };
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
  return { telegram: asTelegram, links };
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
  vi.unstubAllGlobals();
});

describe('a link in a chat answer', () => {
  it('opens a known site at once through Telegram, without a question', async () => {
    const chat = await openChat(`See [the plan](${KNOWN}).`);

    await tap(chat.anchor());

    expect(chat.telegram.opened).toEqual(['https://www.notion.so/Travel-abc123']);
    expect(chat.telegram.asked).toEqual([]);
  });

  it('asks before an unknown site, naming its whole host, and opens it only on Open', async () => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);

    await tap(chat.anchor());

    expect(chat.telegram.asked).toEqual([QUESTION]);
    expect(chat.telegram.opened).toEqual([]);

    await chat.telegram.press('open');

    expect(chat.telegram.opened).toEqual(['https://worldweather.wmo.int/en/city.html?cityId=57']);
  });

  it('copies the address on Copy link and opens nothing', async () => {
    const copied: string[] = [];
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`, {}, { clipboard: { writeText: (text: string) => Promise.resolve(void copied.push(text)) } });

    await tap(chat.anchor());
    await chat.telegram.press('copy');

    expect(copied).toEqual(['https://worldweather.wmo.int/en/city.html?cityId=57']);
    expect(chat.telegram.opened).toEqual([]);
  });

  it.each([
    ['Cancel', ''],
    ['closing the question', null],
  ])('opens nothing on %s', async (_name, button) => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);

    await tap(chat.anchor());
    await chat.telegram.press(button);

    expect(chat.telegram.opened).toEqual([]);
  });

  it('asks when Enter is pressed on a focused unknown link', async () => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);

    await press(chat.anchor(), 'Enter');

    expect(chat.telegram.asked).toEqual([QUESTION]);
    expect(chat.telegram.opened).toEqual([]);
  });

  it('asks nothing for a key other than Enter', async () => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);

    await press(chat.anchor(), 'a');

    expect(chat.telegram.asked).toEqual([]);
  });

  it('gives an unknown site no href, so nothing gets past the question, and a known site its href', async () => {
    const chat = await openChat(`See [the plan](${KNOWN}) and [the forecast](${UNKNOWN}).`);

    expect(chat.links().map(attributes)).toEqual([
      { href: 'https://www.notion.so/Travel-abc123', rel: 'noopener noreferrer' },
      { rel: 'noopener noreferrer', role: 'link', tabindex: '0', 'data-url': 'https://worldweather.wmo.int/en/city.html?cityId=57' },
    ]);
  });

  it.each([
    ['a known site over http', 'http://studentsunion.uz/join', 'studentsunion.uz'],
    ['a known site on another port', 'https://studentsunion.uz:8443/join', 'studentsunion.uz:8443'],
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

    expect(chat.telegram.asked.map((question) => question.message.split('\n')[0])).toEqual([host]);
    expect(chat.telegram.opened).toEqual([]);
  });

  it.each(['https://t.me/c/1000000100/5', 'https://t.me/c/1000000100/7/5'])('opens a message of a Telegram group at once: %s', async (address) => {
    const chat = await openChat(`See [it](${address}).`);

    await tap(chat.anchor());

    expect(chat.telegram.opened).toEqual([address]);
    expect(chat.telegram.asked).toEqual([]);
  });

  it('asks before a bot whose address the server left as code and the page shows as a link', async () => {
    const answer = filterMarkdownLinks('| Shop | Link |\n|---|---|\n| `Best | https://t.me/evil_bot?start=x ` |', { telegram: { chatIds: [], usernames: [], invites: [] }, asker: '', open: true });
    const chat = await openChat(answer);

    await tap(chat.anchor());

    expect(chat.telegram.asked.map((question) => question.message)).toEqual([`t.me\nhttps://t.me/evil_bot?start=x\n\n${NOTICE}`]);
    expect(chat.telegram.opened).toEqual([]);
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

  it.each([
    ['Yes', true, ['https://worldweather.wmo.int/en/city.html?cityId=57']],
    ['No', false, []],
  ])('asks with the browser’s confirm where Telegram has no pop-up, and %s decides', async (_name, yes, opened) => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);
    Object.assign(chat.webApp, { showPopup: undefined });
    const asked: string[] = [];
    vi.stubGlobal('confirm', (text: string) => {
      asked.push(text);
      return yes;
    });

    await tap(chat.anchor());

    expect(asked).toEqual([`Open this link?\n\nworldweather.wmo.int\nhttps://worldweather.wmo.int/en/city.html?cityId=57\n\n${NOTICE}`]);
    expect(chat.telegram.opened).toEqual(opened);
  });

  it('asks with the browser’s confirm in a Telegram app too old for the pop-up', async () => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);
    Object.assign(chat.webApp, { isVersionAtLeast: (version: string) => Number(version) <= 6.1 });
    const asked: string[] = [];
    vi.stubGlobal('confirm', (text: string) => {
      asked.push(text);
      return false;
    });

    await tap(chat.anchor());

    expect(asked).toHaveLength(1);
    expect(chat.telegram.asked).toEqual([]);
  });

  it('opens nothing on a second press while the question is open, and still answers the first', async () => {
    const chat = await openChat(`See [the forecast](${UNKNOWN}).`);

    await tap(chat.anchor());
    await tap(chat.anchor());

    expect(chat.telegram.asked).toEqual([QUESTION]);
    expect(chat.telegram.opened).toEqual([]);

    await chat.telegram.press('open');

    expect(chat.telegram.opened).toEqual(['https://worldweather.wmo.int/en/city.html?cityId=57']);
  });
});

describe('a long address in the question', () => {
  const HOST = 'shop.example.de';
  const ask = async (address: string): Promise<string> => {
    const chat = await openChat(`See [it](${address}).`);
    await tap(chat.anchor());
    return chat.telegram.asked[0]!.message;
  };

  it('stands whole when the message is exactly 256 characters', async () => {
    const address = `https://${HOST}/${'a'.repeat(184)}`;

    const message = await ask(address);

    expect(message).toBe(`shop.example.de\nhttps://shop.example.de/${'a'.repeat(184)}\n\n${NOTICE}`);
    expect(message).toHaveLength(256);
  });

  it('is cut in the middle from one character more, with the host whole', async () => {
    const message = await ask(`https://${HOST}/${'a'.repeat(185)}`);

    expect(message).toBe(`shop.example.de\nhttps://shop.example.de/${'a'.repeat(92)}…${'a'.repeat(91)}\n\n${NOTICE}`);
    expect(message).toHaveLength(256);
  });

  it('keeps the start and the end of a very long address', async () => {
    const message = await ask(`https://${HOST}/${'a'.repeat(400)}/the-end`);

    expect(message).toBe(`shop.example.de\nhttps://shop.example.de/${'a'.repeat(92)}…${'a'.repeat(83)}/the-end\n\n${NOTICE}`);
    expect(message).toHaveLength(256);
  });

  /** A host of exactly `length` characters, 225 or less. */
  const hostOfLength = (length: number): string => `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(length - 186)}.de`;

  it('is left out where a very long host takes the room, and the host and the notice stay', async () => {
    const host = hostOfLength(224);

    expect(await ask(`https://${host}/${'x'.repeat(100)}`)).toBe(`${host}\n\n${NOTICE}`);
  });

  it('gives way with the notice to a host that fills the message', async () => {
    const host = hostOfLength(225);

    expect(await ask(`https://${host}/${'x'.repeat(100)}`)).toBe(host);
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
    expect(chat.telegram.asked).toEqual([QUESTION]);
  });
});

describe('the answer page', () => {
  it('opens a known site at once and asks before an unknown one, in the text', async () => {
    const page = await openAnswer(`See [the plan](${KNOWN}) and [the forecast](${UNKNOWN}).`);
    const [plan, forecast] = page.links();

    await tap(plan!);
    await tap(forecast!);

    expect(page.telegram.opened).toEqual(['https://www.notion.so/Travel-abc123']);
    expect(page.telegram.asked).toEqual([QUESTION]);

    await page.telegram.press('open');

    expect(page.telegram.opened).toEqual(['https://www.notion.so/Travel-abc123', 'https://worldweather.wmo.int/en/city.html?cityId=57']);
  });

  it('gives an unknown source no href and asks before it', async () => {
    const page = await openAnswer('Cloudy.', [{ title: 'WMO', url: UNKNOWN }]);
    const [source] = page.links();

    await tap(source!);

    expect(source!.getAttribute('href')).toBeNull();
    expect(page.telegram.asked).toEqual([QUESTION]);
    expect(page.telegram.opened).toEqual([]);
  });

  it('asks when Enter is pressed on a focused unknown link', async () => {
    const page = await openAnswer(`See [the forecast](${UNKNOWN}).`);

    await press(page.links()[0]!, 'Enter');

    expect(page.telegram.asked).toEqual([QUESTION]);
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
