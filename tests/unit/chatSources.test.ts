import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filterMarkdownLinks, turnLinkSet, unaskedPolicy } from '../../src/format/links';
import type { FakeElement } from '../helpers/fakeDom';
import { openPage, type Page } from '../helpers/miniApp';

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
    const showPopup = vi.fn((_params: unknown, answer: (button: string) => void) => answer('open'));
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openLink, showPopup });

    await page.click(page.find('a', page.find('.src')));

    expect(showPopup).toHaveBeenCalledOnce();
    expect(openLink.mock.calls).toEqual([[WMO]]);
    expect(page.navigations).toEqual([]);
  });

  it('copies the text with its links', async () => {
    const copied: string[] = [];
    const page = await open(ANSWER, {}, { clipboard: { writeText: (text: string) => Promise.resolve(void copied.push(text)) } });

    await page.click(page.find('[data-action="copy"]'));

    expect(copied).toEqual([`Berlin is cloudy, 4 °C ([WMO](${WMO}), [Weather25](${W25})).`]);
  });
});
