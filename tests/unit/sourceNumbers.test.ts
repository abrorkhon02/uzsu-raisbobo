import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement, type FakeNode } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// The numbers of sources in an answer, in the chat, a thread and the answer page. `{2}` in a text of these tests is the
// place of a mark there, and in what a page shows a number that is drawn there.

interface Source {
  title: string;
  url: string;
  ours?: boolean;
}
interface Mark {
  at: number;
  n: number;
}

const PAGE = 'p'.repeat(22);
const HISTORY = '/api/chat/history';
const SEND = '/api/chat/send';
const FEES: Source = { title: 'Membership fees', url: 'https://example.org/fees' };
const ROOMS: Source = { title: 'Booking a room', url: 'https://example.org/rooms' };
const SOURCES = [FEES, ROOMS];
const WMO = 'https://worldweather.wmo.int/en/city.html';

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const at = (second: number): string => new Date(Date.UTC(2026, 2, 10, 9, 0, second)).toISOString();

/** The text as the server sends it: without the places written in it, which go beside it as marks. */
function answer(written: string, sources: Source[] = SOURCES): { markdown: string; sources: Source[]; marks: Mark[] } {
  const marks: Mark[] = [];
  let markdown = '';
  let from = 0;
  for (const found of written.matchAll(/\{(\d+)\}/g)) {
    markdown += written.slice(from, found.index);
    marks.push({ at: markdown.length, n: Number(found[1]) });
    from = found.index + found[0].length;
  }
  return { markdown: markdown + written.slice(from), sources, marks };
}

/** What stands in an element, each number as `{2}`. */
function shown(node: FakeNode): string {
  if (node.nodeType === 3) return (node as unknown as { data: string }).data;
  const element = node as FakeElement;
  if (element.classList?.contains('cite')) return `{${element.getAttribute('data-n')}}`;
  return node.childNodes.map(shown).join('');
}

const msgs = (page: Page): FakeElement => page.byId('msgs');
const bubble = (page: Page, id = 2): FakeElement => page.find(`.ai[data-id="${id}"]`, msgs(page));
const blocks = (page: Page, id = 2): string[] => bubble(page, id).children.filter((child) => ['P', 'UL', 'OL', 'H3', 'PRE'].includes(child.tagName.toUpperCase()) || child.classList.contains('tbl')).map(shown);
const numbers = (within: FakeElement): Array<string | null> => within.querySelectorAll('.cite').map((node) => node.getAttribute('data-n'));

const chat = (row: object, navigator: Record<string, unknown> = {}): Promise<Page> =>
  openPage('index.html', { replies: { [HISTORY]: [ok({ rows: [{ id: 2, role: 'rais', at: at(2), ...row }] })] }, navigator });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the place of a number in a chat bubble', () => {
  it.each([
    ['behind a word', 'Book the room{1} at the desk.', ['Book the room{1} at the desk.']],
    ['before a full stop', 'Members pay nothing{2}.', ['Members pay nothing{2}.']],
    ['at the end of a bold run', '**Book early{1}** and pay.', ['Book early{1} and pay.']],
    ['behind a bold run', '**Book early**{1} and pay.', ['Book early{1} and pay.']],
    ['in a list', '- Bring a card{2}\n- Pay later{1}', ['Bring a card{2}Pay later{1}']],
    ['in a table', '| Fee{1} | Month |\n| --- | --- |\n| 40 EUR{1} | May{2} |', ['Fee{1}Month40 EUR{1}May{2}']],
    ['in a heading', '### Fees{1}\n\nNone.', ['Fees{1}', 'None.']],
    ['behind the closing signs of a heading', '# Fees #{1}\n\nNone.', ['Fees{1}', 'None.']],
    ['behind a line that is all bold', '**Fees:**{1}\n\nNone.', ['Fees{1}', 'None.']],
    ['before the colon of a line that is all bold', '**Fees**{1}:\n\nNone.', ['Fees{1}', 'None.']],
    ['inside a line that is all bold, behind its colon', '**Fees:{1}**\n\nNone.', ['Fees{1}', 'None.']],
    ['before links taken out of the sentence', `Cloudy{1} ([WMO](${WMO})). Wear a coat.`, ['Cloudy{1}. Wear a coat.']],
    ['behind links taken out of the sentence', `Cloudy ([WMO](${WMO})){1}. Wear a coat.`, ['Cloudy{1}. Wear a coat.']],
    ['between links taken out of the sentence', `Cloudy ([WMO](${WMO}){2}, [again](${WMO})). Wear a coat.`, ['Cloudy{2}. Wear a coat.']],
    ['behind a colon before links that stay', `See:{1} ([WMO](${WMO})) today.`, ['See:{1} (WMO) today.']],
    ['of two sources as one', 'Members pay nothing{2}{1}.', ['Members pay nothing{1, 2}.']],
    ['of two sources around links taken out as one', `Cloudy{2} ([WMO](${WMO})){1}. Wear a coat.`, ['Cloudy{1, 2}. Wear a coat.']],
    ['behind a character that stands for a number while the text is read', 'Pay\uFDD1 now{2}.', ['Pay now{2}.']],
    ['but none in code', 'Run `npm{1} test` first{2}.', ['Run npm test first{2}.']],
  ])('%s', async (_where, written, expected) => {
    const page = await chat(answer(written));

    expect(blocks(page)).toEqual(expected);
  });

  it('is right behind a bare web address, which stays the address it is', async () => {
    const page = await chat(answer('See https://example.org/a{1}. Then pay.'));

    expect(blocks(page)).toEqual(['See https://example.org/a{1}. Then pay.']);
    expect(page.find('a', page.find('p', bubble(page))).getAttribute('data-url')).toBe('https://example.org/a');
  });

  it('leaves the column names of a table as they are', async () => {
    const page = await chat(answer('| Fee | Month{1} |\n| --- | --- |\n| 40 EUR | May |'));

    expect(numbers(bubble(page))).toEqual(['1']);
    expect(page.find('td', bubble(page)).getAttribute('data-l')).toBe('Month');
  });

  it('is left out with all others where a number would change how the text reads', async () => {
    const page = await chat(answer('*{1}*Book early** and pay{2}.'));

    expect(blocks(page)).toEqual(['Book early and pay.']);
    expect(page.find('strong', bubble(page)).textContent).toBe('Book early');
  });
});

describe('which numbers are drawn', () => {
  it('only those with a place in the text and a source in the list', async () => {
    const markdown = 'Pay now \u{1F600}.';
    const marks = [{ at: 0, n: 1 }, { at: -1, n: 1 }, { at: 1.5, n: 1 }, { at: 9, n: 1 }, { at: 12, n: 1 }, { at: 3, n: 0 }, { at: 3, n: 3 }, { at: 3, n: 2 }, { at: 11, n: 1 }, null];
    const page = await chat({ markdown, sources: SOURCES, marks });

    expect(blocks(page)).toEqual(['Pay{2} now \u{1F600}.{1}']);
  });

  it('none when a source of the list cannot be shown', async () => {
    const page = await chat(answer('Pay{1} now{2}.', [FEES, { title: 'Broken', url: 'javascript:alert(1)' }]));

    expect(blocks(page)).toEqual(['Pay now.']);
  });

  it.each([
    ['its first part', { summary: true, firstPart: 'The venue moved to Hall C.' }, 'The venue moved to Hall C.'],
    ['the line of a closed one', { summary: true, closed: true }, 'This answer isn’t available to you.'],
  ])('none in a summary that shows %s instead of its row', async (_what, extra, expected) => {
    const page = await chat({ ...answer('Summary{1} of the day{2}'), ...extra });

    expect(blocks(page)).toEqual([expected]);
  });

  it('counts two stored sources with one address as two', async () => {
    const page = await chat(answer(`Pay{2} now ([Fees](${FEES.url})).`, [FEES, { title: 'Fees in May', url: FEES.url }]));

    expect(page.find('.src', bubble(page)).querySelectorAll('a').map((link) => link.textContent)).toEqual(['Membership fees', 'Fees in May']);
    expect(blocks(page)).toEqual(['Pay{2} now.']);
  });
});

describe('a number', () => {
  it('is a button named by its sources', async () => {
    const page = await chat(answer('Pay{2} now{1}{2}.'));

    const buttons = bubble(page).querySelectorAll('.cite');
    expect(buttons.map((node) => [node.getAttribute('role'), node.getAttribute('tabindex'), node.getAttribute('aria-label')])).toEqual([
      ['button', '0', 'Source 2, Booking a room, example.org'],
      ['button', '0', 'Source 1, Membership fees, example.org; Source 2, Booking a room, example.org'],
    ]);
  });

  it('says the site of a source that is not ours, and no site for ours', async () => {
    const page = await chat(
      answer('Pay{1} now{2}.', [
        { title: 'UzSU fees', url: 'https://www.evil.example/fees' },
        { title: 'About rooms', url: 'https://uzsu.notion.site/rooms', ours: true },
      ]),
    );

    expect(bubble(page).querySelectorAll('.cite').map((node) => node.getAttribute('aria-label'))).toEqual(['Source 1, UzSU fees, evil.example', 'Source 2, About rooms']);
  });

  it('holds no text, so what is selected over it has none of it', async () => {
    const page = await chat(answer('Pay{2} now.'));

    expect(numbers(bubble(page))).toEqual(['2']);
    expect(page.find('p', bubble(page)).textContent).toBe('Pay now.');
  });

  it('is not in the copied text', async () => {
    const copied: string[] = [];
    const page = await chat(answer('Pay{2} **now**{1}.'), { clipboard: { writeText: (text: string) => Promise.resolve(void copied.push(text)) } });

    await page.click(page.find('[data-action="copy"]'));

    expect(copied).toEqual(['Pay **now**.']);
  });

  it('does not select its bubble when it is pressed', async () => {
    const page = await openPage('index.html', {
      replies: { [HISTORY]: [ok({ rows: [{ id: 2, role: 'rais', at: at(2), ...answer('Pay{2} now.') }, { id: 3, role: 'user', at: at(3), markdown: 'Thanks' }, { id: 4, role: 'rais', at: at(4), markdown: 'Any time.' }] })] },
    });
    const selected = () => bubble(page).querySelector('.pick.on') !== null;

    await page.click(page.find('.cite', bubble(page)));
    expect(selected()).toBe(false);

    // As with the menus, the first tap beside its open card only closes the card.
    await page.click(page.find('p', bubble(page)));
    expect(selected()).toBe(false);

    await page.click(page.find('p', bubble(page)));
    expect(selected()).toBe(true);
  });

  it.each([
    ['chat', 'Enter', true],
    ['chat', ' ', true],
    ['chat', 'a', false],
    ['answer page', 'Enter', true],
    ['answer page', ' ', true],
    ['answer page', 'a', false],
  ])('in the %s takes the key "%s": %s', async (where, key, taken) => {
    const page = where === 'chat' ? await chat(answer('Pay{2} now.')) : await answerPage('Pay{2} now.');
    let prevented = false;

    fire(page.find('.cite'), 'keydown', { key, preventDefault: () => void (prevented = true) });

    expect(prevented).toBe(taken);
  });

  it('fades in on its own in an answer that has just come', async () => {
    const page = await openPage('index.html', {
      replies: { [HISTORY]: [ok({ rows: [{ id: 1, role: 'user', at: at(1), markdown: 'Hello' }] })], [SEND]: [ok({ question: { id: 20, at: at(20) }, answer: { id: 21, at: at(21), ...answer('Pay now{2}. Then go.') } })] },
    });
    await page.type(page.byId('text'), 'How?');
    await page.click(page.byId('go'));
    await flush();

    const units = bubble(page, 21).querySelectorAll('.w').map((node) => [shown(node), node.style.getPropertyValue('--rd')]);
    expect(units).toEqual([['Pay', '0ms'], ['now', '22ms'], ['{2}', '44ms'], ['.', '66ms'], ['Then', '88ms'], ['go.', '110ms']]);
    expect(page.find('.cite', bubble(page, 21)).classList.contains('rb')).toBe(false);
  });
});

/** The answer page, or the thread over it, of an answer. */
const pageBody = (written: string): Reply => ok({ question: 'What does it cost?', createdAt: '2026-03-02T10:00:00.000Z', removeAt: '2026-04-01T10:00:00.000Z', ...answer(written) });
async function answerPage(written: string): Promise<Page> {
  const page = await openPage('answer', { serve: { [`/api/answers/${PAGE}`]: () => pageBody(written) }, pathname: `/a/${PAGE}` });
  await flush();
  return page;
}

describe('the numbers of a full answer', () => {
  it('stand in the lead and the cards of its page', async () => {
    const page = await answerPage('Members pay nothing{1}.\n\n## Rooms{2}\n\n- Hall B{2}{1}\n- Hall C');

    const app = page.byId('app');
    expect([shown(page.find('.lead', app)), shown(page.find('.card', app))]).toEqual(['Members pay nothing{1}.', 'Rooms{2}Hall B{1, 2}Hall C']);
  });

  it('do not keep a card of sources from its form', async () => {
    const page = await answerPage(`Pay{2} now.\n\n## Sources{1}\n\n- [Fees](${FEES.url}){1}`);

    expect(shown(page.find('.lead'))).toBe('Pay{2} now.');
    expect(page.find('.file-n').tagName.toLowerCase()).toBe('a');
  });
});

/** Selects one whole piece of text on the page, as a double click does. */
async function select(within: FakeElement, words: string): Promise<void> {
  const texts = (node: FakeNode): FakeNode[] => (node.nodeType === 3 ? [node] : node.childNodes.flatMap(texts));
  const node = texts(within).find((item) => (item as unknown as { data: string }).data === words)!;
  const range = { startContainer: node, startOffset: 0, endContainer: node, endOffset: words.length, intersectsNode: (other: FakeNode) => other === node, getBoundingClientRect: () => ({ top: 200, bottom: 220, left: 0, right: 100 }), cloneRange: () => range };
  const { document: doc } = globalThis as unknown as { document: { getSelection: () => unknown; listeners: Map<string, Array<() => void>> } };
  doc.getSelection = () => ({ rangeCount: 1, isCollapsed: false, toString: () => words, getRangeAt: () => range, removeAllRanges: () => {} });
  for (const listener of doc.listeners.get('selectionchange') ?? []) listener();
  await flush();
}

describe('a quote of a full answer', () => {
  it.each([
    ['with numbers', 'Hall B{1} holds **120**{2} people{1}{2}.\n\n- Nilufar at night{1}\n- Otabek by day'],
    ['without numbers', 'Hall B holds **120** people.\n\n- Nilufar at night\n- Otabek by day'],
    ['with a character that stands for a number while the text is read', 'Hall B\uFDD1 holds **120**{2} people.\n\n- Nilufar at night{1}\n- Otabek by day'],
  ])('%s has the same words and the same place', async (_what, written) => {
    const page = await answerPage(written);
    await select(page.byId('app'), 'Nilufar at night');
    await page.click(page.find('[data-action="quote-sel"]'));
    expect(page.find('.rb-t', page.find('.replybar')).textContent).toBe('Nilufar at night');

    await page.type(page.byId('text'), 'Until when?');
    await page.click(page.byId('go'));

    expect(JSON.stringify([...page.storage])).toContain('\\"quote\\":{\\"start\\":25,\\"end\\":41}');
  });
});

describe('the numbers at the top of a thread', () => {
  const top = (page: Page): string[] => page.find('.ans', msgs(page)).querySelectorAll('p.lead').map(shown);
  const keys = { id: 't1', kind: 'thread', title: 'Keys', at: '2026-03-10T09:30:00.000Z', messageId: 2, messages: 2 };
  const asked = [{ id: 31, role: 'user', at: at(31), markdown: 'Until when?' }, { id: 32, role: 'rais', at: at(32), markdown: 'Friday.' }];
  const question = { id: 1, role: 'user', at: at(1), markdown: 'What does it cost?' };

  /** The chat with one answer and, with `told`, the thread under it as its history tells it. */
  function world(row: object, told?: object) {
    const server = { row, told, mark: 'm', rows: asked, page: pageBody('Members pay nothing{2}.') };
    const serve = {
      [HISTORY]: (body: Record<string, unknown>): Reply =>
        body.conversation === 't1' ? ok({ rows: server.rows, mark: server.mark, conversation: { ...keys, ...server.told } }) : ok({ rows: [question, { id: 2, role: 'rais', at: at(2), ...server.row }], mark: server.mark }),
      '/api/chat/changes': (): Reply => ok({ mark: server.mark }),
      '/api/chat/conversations': (): Reply => ok({ conversations: told === undefined ? [] : [{ ...keys, ...told, origin: undefined, sources: undefined, marks: undefined }] }),
      [`/api/answers/${PAGE}`]: (): Reply => server.page,
    };
    return Object.assign(server, { serve });
  }
  const open = async (server: ReturnType<typeof world>): Promise<Page> => {
    const page = await openPage('index.html', { serve: server.serve });
    await flush();
    return page;
  };
  const openLine = async (page: Page): Promise<void> => {
    await page.click(page.find('.tline', msgs(page)));
    await flush();
  };

  it('are those of the page of a full answer', async () => {
    const page = await open(world({ ...answer('It is free{1}.'), pageId: PAGE, thread: 'button' }));
    await page.click(page.find('.open', msgs(page)));
    await flush();

    expect(top(page)).toEqual(['Members pay nothing{2}.']);
  });

  it('are those of the row of a short answer', async () => {
    const page = await open(world(answer('Rustam has the keys{1}.')));
    await page.click(page.find('[data-action="more"]', msgs(page)));
    await page.click(page.find('[data-action="thread-start"]', msgs(page)));
    await flush();

    expect(top(page)).toEqual(['Rustam has the keys{1}.']);
  });

  it('are those its history tells, and go when a later history tells none', async () => {
    const told = answer('Rustam has the keys{1}.');
    const server = world({ markdown: told.markdown }, { origin: told.markdown, sources: told.sources, marks: told.marks });
    const page = await open(server);
    await openLine(page);
    expect(top(page)).toEqual(['Rustam has the keys{1}.']);

    server.told = { origin: told.markdown, sources: told.sources };
    server.rows = [...asked, { id: 33, role: 'user', at: at(33), markdown: 'Thanks.' }];
    server.mark = 'm2';
    await vi.advanceTimersByTimeAsync(30_000);
    await flush();
    expect(top(page)).toEqual(['Rustam has the keys.']);
  });

  it('are left out when the page has another text than the history tells', async () => {
    const page = await open(world({ markdown: 'It is free.', pageId: PAGE }, { pageId: PAGE, origin: 'Members never pay anything.' }));
    await openLine(page);

    expect(top(page)).toEqual(['Members never pay anything.']);
  });
});

describe('the numbers of a row read again', () => {
  const again = async (before: object, after: object): Promise<Page> => {
    const server = { row: before, mark: 'm' };
    const page = await openPage('index.html', {
      serve: {
        [HISTORY]: () => ok({ rows: [{ id: 2, role: 'rais', at: at(2), ...server.row }], mark: server.mark }),
        '/api/chat/changes': () => ok({ mark: server.mark }),
        '/api/chat/conversations': () => ok({ conversations: [] }),
      },
    });
    Object.assign(server, { row: after, mark: 'm2' });
    await vi.advanceTimersByTimeAsync(30_000);
    await flush();
    return page;
  };

  it('are those of the new read', async () => {
    const page = await again(answer('Pay{1} now{2}.'), answer('Pay now{1}.', [ROOMS]));

    expect(blocks(page)).toEqual(['Pay now{1}.']);
    expect(page.find('.cite', bubble(page)).getAttribute('aria-label')).toBe('Source 1, Booking a room, example.org');
  });

  it('go when the new read has none', async () => {
    const page = await again(answer('Pay{1} now{2}.'), { markdown: 'Pay now.', sources: SOURCES });

    expect(blocks(page)).toEqual(['Pay now.']);
  });
});

describe('an answer that shows more of its text than is stored', () => {
  /** Sends a question, then reads the history again, which holds a shorter text of the answer. */
  const stored = async (sources: Source[]): Promise<Page> => {
    const server = { rows: [{ id: 1, role: 'user', at: at(1), markdown: 'Hello' }] as object[], mark: 'm' };
    const page = await openPage('index.html', {
      serve: {
        [HISTORY]: () => ok({ rows: server.rows, mark: server.mark }),
        '/api/chat/changes': () => ok({ mark: server.mark }),
        '/api/chat/conversations': () => ok({ conversations: [] }),
        [SEND]: () => ok({ question: { id: 20, at: at(20) }, answer: { id: 21, at: at(21), ...answer('Dear all, pay now{2}.') } }),
      },
    });
    await page.type(page.byId('text'), 'How?');
    await page.click(page.byId('go'));
    await flush();
    Object.assign(server, { rows: [...server.rows, { id: 20, role: 'user', at: at(20), markdown: 'How?' }, { id: 21, role: 'rais', at: at(21), ...answer('Pay now{1}.', sources) }], mark: 'm2' });
    await vi.advanceTimersByTimeAsync(30_000);
    await flush();
    return page;
  };

  it('keeps its own numbers while its sources stay', async () => {
    expect(blocks(await stored(SOURCES), 21)).toEqual(['Dear all, pay now{2}.']);
  });

  it('has none once its sources are others', async () => {
    expect(blocks(await stored([ROOMS, FEES]), 21)).toEqual(['Dear all, pay now.']);
  });
});
