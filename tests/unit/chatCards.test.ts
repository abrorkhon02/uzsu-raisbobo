import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// An answer of sections in the chat: a bubble for the text before them and one card for each.

const AT = '2026-03-10T09:00:00.000Z';
const TWO = 'Here is what I do.\n\n## 🏛️ UzSU\n\n- How it works\n\n## 👥 People\n\n- Look up people\n- Ping people on the register';
const ONE = 'Here is what I do.\n\n## 👥 People\n\n- Look up people';

const question = { id: 1, role: 'user', at: AT, markdown: 'What can you help me with?' };
const answer = (markdown: string, more: Record<string, unknown> = {}) => ({ id: 2, role: 'rais', at: AT, markdown, ...more });
const ok = (body: unknown): Reply => ({ status: 200, body });
const open = (rows: unknown[], send?: Reply): Promise<Page> =>
  openPage('index.html', { replies: { '/api/chat/history': [ok({ rows })], ...(send === undefined ? {} : { '/api/chat/send': [send] }) } });

const row = (page: Page, id = 2): FakeElement => page.find(`.ai[data-id="${id}"]`, page.byId('msgs'));
/** The blocks of an answer in order: the class of each and the words it shows. */
const blocks = (node: FakeElement) => node.children.filter((child) => !child.classList.contains('pick')).map((child) => [child.getAttribute('class'), child.textContent]);

/** Selects `words` inside one text of the answer, which offers Quote and Reply over them. */
async function select(page: Page, holder: FakeElement, words: string): Promise<void> {
  const node = holder.childNodes[0]!;
  const range = { startContainer: node, endContainer: node, cloneRange: () => range, getBoundingClientRect: () => ({ top: 100, bottom: 120, left: 0, right: 80 }) };
  Object.assign(page.doc, { getSelection: () => ({ rangeCount: 1, isCollapsed: false, toString: () => words, getRangeAt: () => range, removeAllRanges: () => undefined }) });
  fire(page.doc.body, 'selectionchange');
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('an answer of sections in the chat', () => {
  it('stands as a bubble and cards with two sections and as one bubble with one', async () => {
    const page = await open([question, answer(TWO), { ...question, id: 3 }, answer(ONE, { id: 4 })]);

    expect(blocks(row(page))).toEqual([
      ['rais', 'Here is what I do.'],
      ['card rich', '🏛️UzSUHow it works'],
      ['card rich', '👥PeopleLook up peoplePing people on the register'],
    ]);
    expect([row(page).getAttribute('class'), row(page, 4).getAttribute('class')]).toEqual(['ai deck', 'ai']);
    expect(row(page, 4).querySelectorAll('.card')).toHaveLength(0);
  });

  it('marks only the second card on a jump back to a quote made in it', async () => {
    const page = await open([question, answer(TWO)], ok({ question: { id: 3, at: AT }, answer: { id: 4, role: 'rais', at: AT, markdown: 'The staff one.' } }));

    const second = row(page).querySelectorAll('.card')[1]!;
    await select(page, second.querySelectorAll('li')[1]!, 'on the register');
    await page.click(page.find('[data-action="quote-sel"]'));
    await page.type(page.byId('text'), 'Which register?');
    await page.click(page.byId('go'));
    const quoted = page.find('[data-action="quote-jump"]', page.byId('msgs'));
    await page.click(quoted);

    expect(quoted.textContent).toBe('Raison the register');
    expect(row(page).classList.contains('hl')).toBe(false);
    expect(row(page).querySelectorAll('.hl').map((node) => node.textContent)).toEqual(['👥PeopleLook up peoplePing people on the register']);
  });

  it('keeps the button of a cut answer under its last card', async () => {
    const part = TWO.slice(0, TWO.indexOf('\n- Ping people'));
    const page = await open([question, answer(TWO, { firstPart: part, thread: 'button' })]);

    expect(blocks(row(page))).toEqual([
      ['rais', 'Here is what I do.'],
      ['card rich', '🏛️UzSUHow it works'],
      ['card rich', '👥PeopleLook up people'],
    ]);
    expect(row(page).nextElementSibling?.querySelector('[data-action="thread-start"]')?.textContent).toBe('Continue in a thread');
  });

  it('leaves each number at the words it cites', async () => {
    const sources = [
      { title: 'Fact sheet', url: 'https://example.com/facts' },
      { title: 'Register', url: 'https://example.com/register' },
    ];
    const marks = [
      { at: TWO.indexOf('How it works') + 'How it works'.length, n: 1 },
      { at: TWO.length, n: 2 },
    ];
    const page = await open([question, answer(TWO, { sources, marks })]);

    const cited = row(page)
      .querySelectorAll('.card')
      .map((card) => card.querySelectorAll('li').map((item) => [item.textContent, item.querySelectorAll('.cite').map((node) => node.getAttribute('data-n'))]));
    expect(cited).toEqual([
      [['How it works', ['1']]],
      [
        ['Look up people', []],
        ['Ping people on the register', ['2']],
      ],
    ]);
  });
});
