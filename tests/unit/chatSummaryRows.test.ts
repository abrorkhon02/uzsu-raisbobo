import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChat, type ChatApi } from '../../site/chat/assets/chat.js';
import { fire } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// A chat summary in the web chat: its history row holds a neutral line, the first part of its page comes beside it,
// and nothing of its words is offered to a group or kept in the browser's storage.

const PAGE_ID = 'Abcd1234Efgh5678Ijkl_-';
const LINE = 'Summary: DE Infocom, 3 Mar 2026';
const FIRST_PART = 'The zebrabudget was agreed.';
const CLOSED = 'This answer isn’t available to you.';

const at = (second: number): string => new Date(Date.UTC(2026, 2, 10, 9, 0, second)).toISOString();
const question = (id: number, markdown: string) => ({ id, role: 'user', at: at(id), markdown });
const summaryRow = (part: { firstPart: string } | { closed: true }) => ({ id: 2, role: 'rais', at: at(2), markdown: LINE, pageId: PAGE_ID, summary: true, ...('firstPart' in part ? { thread: 'button' } : {}), ...part });
/** A summary row between two other messages, so that it is not the newest one and holds its own action buttons. */
const historyWith = (part: { firstPart: string } | { closed: true }) => [question(1, 'What happened there?'), summaryRow(part), question(3, 'Thanks')];
const ok = (body: unknown): Reply => ({ status: 200, body });

const open = (rows: unknown[], send?: Reply): Promise<Page> =>
  openPage('index.html', { replies: { '/api/chat/history': [ok({ rows })], ...(send === undefined ? {} : { '/api/chat/send': [send] }) } });

const bubble = (page: Page) => page.find('.ai[data-id="2"]');
const links = (page: Page) => page.byId('msgs').querySelectorAll('[data-action="thread-start"][data-id="2"]').map((node) => [node.getAttribute('data-action'), node.textContent]);

/** Selects `words` of the summary bubble, which offers Quote and Reply over them. */
async function select(page: Page, words: string): Promise<void> {
  const node = bubble(page).querySelector('p')!.childNodes[0]!;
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
  vi.unstubAllGlobals();
});

describe('a chat summary in the web chat', () => {
  it('shows the first part of an open summary with the way into its thread', async () => {
    const page = await open(historyWith({ firstPart: FIRST_PART }));

    expect(bubble(page).querySelector('p')!.textContent).toBe('The zebrabudget was agreed.');
    expect(links(page)).toEqual([['thread-start', 'Continue in a thread']]);
  });

  it('says a closed summary is not available', async () => {
    const page = await open(historyWith({ closed: true }));

    expect(bubble(page).querySelector('p')!.textContent).toBe(CLOSED);
  });

  it('offers no actions on a closed summary, and keeps them on an open one', async () => {
    const actions = (page: Page) => page.byId('msgs').querySelectorAll('button[data-id="2"]').filter((node) => !node.classList.contains('open')).map((node) => node.getAttribute('aria-label'));

    expect(actions(await open(historyWith({ closed: true })))).toEqual([]);
    expect(actions(await open(historyWith({ firstPart: FIRST_PART })))).toEqual(['Copy', 'React', 'Reply', 'More']);
  });

  it('gives a closed summary no row and no place to tap, as the last answer and above another', async () => {
    const offered = async (rows: Parameters<typeof open>[0]) => {
      const page = await open(rows);
      return [page.byId('msgs').querySelectorAll('[role="toolbar"] [data-id="2"]').length, bubble(page).getAttribute('data-action'), bubble(page).getAttribute('tabindex')];
    };

    expect(await offered(historyWith({ closed: true }))).toEqual([0, null, '-1']);
    expect(await offered([...historyWith({ closed: true }), { id: 4, role: 'rais', at: at(4), markdown: 'You are welcome.' }])).toEqual([0, null, '-1']);
  });

  it('leads into no thread from a closed summary, whatever its row says', async () => {
    const [asked, closed] = historyWith({ closed: true });
    const page = await open([asked!, { ...closed!, thread: 'button' }]);

    expect(page.byId('msgs').querySelectorAll('button.open')).toEqual([]);
  });

  it('offers no link on a closed summary', async () => {
    const page = await open(historyWith({ closed: true }));

    expect(links(page)).toEqual([]);
  });

  it('offers no Post to chat in the More menu of a summary, and keeps it on an ordinary answer', async () => {
    const page = await open([...historyWith({ firstPart: FIRST_PART }), { id: 4, role: 'rais', at: at(4), markdown: 'You are welcome.' }, question(5, 'Bye')]);
    const menu = async (id: number) => {
      await page.click(page.find(`[data-action="more"][data-id="${String(id)}"]`));
      return page.find('.moremenu').querySelectorAll('button').map((node) => node.textContent);
    };

    expect(await menu(2)).toEqual(['Start thread', 'Delete']);
    expect(await menu(4)).toEqual(['Start thread', 'Post to chat', 'Delete']);
  });

  it('opens no Post to chat sheet for a summary, and asks for no groups', async () => {
    let asked = 0;
    const api = {
      history: () => Promise.resolve(ok({ rows: historyWith({ firstPart: FIRST_PART }) })),
      targets: () => ((asked += 1), Promise.resolve(ok([{ chatId: -1001, title: 'Berlin Team' }]))),
    } as unknown as ChatApi;
    const chat = createChat({ api, newId: () => 'client-id-0001', now: () => new Date('2026-03-10T10:00:00.000Z') });
    await chat.load();

    await chat.openSheet(2);

    expect([chat.state.sheet, asked]).toEqual([null, 0]);
  });
});

describe('the message kept in the browser while the details form is open', () => {
  it.each([
    ['replied to', 'Replying to Rais', 'reply', (page: Page) => page.click(page.find('[data-action="reply"][data-id="2"]'))],
    ['replied to from selected words', 'Replying to Rais', 'reply', async (page: Page) => (await select(page, 'zebrabudget'), page.click(page.find('[data-action="reply-sel"]')))],
    ['quoted', 'Quoting', 'quote', async (page: Page) => (await select(page, 'zebrabudget'), page.click(page.find('[data-action="quote-sel"]')))],
  ])('holds no words of a summary that was %s', async (_how, label, glyph, pick) => {
    const page = await open(historyWith({ firstPart: FIRST_PART }), { status: 409, body: { state: 'details' } });
    await pick(page);
    expect(page.byId('reply').textContent).toContain('zebrabudget');

    await page.type(page.byId('text'), 'Why?');
    await page.click(page.byId('go'));

    expect([...page.storage.values()].join('\n')).not.toContain('zebrabudget');
    expect(JSON.parse(page.storage.get('rais.draft')!)).toEqual({ text: 'Why?', reply: { messageId: 2, quote: '', label, icon: glyph, summary: true, kept: true }, pageId: null });
  });
});

describe('an open chat: a summary whose page closes', () => {
  it('takes the text and the link of a summary answered on this visit off the screen', async () => {
    const server = { rows: [] as unknown[], mark: 'one' };
    const page = await openPage('index.html', {
      serve: {
        '/api/chat/history': () => ok({ mark: server.mark, rows: server.rows }),
        '/api/chat/changes': () => ok({ mark: server.mark }),
        '/api/chat/send': () => ok({ question: { id: 1, at: at(1) }, answer: { id: 2, at: at(2), markdown: FIRST_PART, pageId: PAGE_ID, thread: 'button', summary: true } }),
      },
    });
    await page.type(page.byId('text'), 'What happened there?');
    await page.click(page.byId('go'));
    expect([bubble(page).querySelector('p')!.textContent, links(page).length]).toEqual(['The zebrabudget was agreed.', 1]);

    // A page that closes leaves the mark as it is; the next message is what has the chat read again.
    server.rows = [question(1, 'What happened there?'), summaryRow({ closed: true }), question(3, 'Thanks')];
    server.mark = 'two';
    await vi.advanceTimersByTimeAsync(5000);
    await flush();

    expect(page.byId('msgs').textContent).toContain('Thanks');
    expect(page.byId('msgs').textContent).not.toContain('zebrabudget');
    expect([bubble(page).querySelector('p')!.textContent, links(page)]).toEqual([CLOSED, []]);
  });
});

describe('a summary whose page could not be judged just now', () => {
  it('keeps what the page shows of it, and shows its new state once that is known', async () => {
    let mark = 'm1';
    let reply: object = { rows: historyWith({ firstPart: FIRST_PART }), mark: 'm1' };
    const reads: number[] = [];
    const page = await openPage('index.html', {
      serve: {
        '/api/chat/history': () => (reads.push(1), ok(reply)),
        '/api/chat/changes': () => ok({ mark }),
      },
    });
    expect(bubble(page).textContent).toContain(FIRST_PART);

    // Another message arrives while the lookup behind the page fails: the answer comes without a mark.
    mark = 'm2';
    const unproven = { id: 2, role: 'rais', at: at(2), markdown: LINE, pageId: PAGE_ID, summary: true, unproven: true };
    reply = { rows: [question(1, 'What happened there?'), unproven, question(3, 'Thanks'), question(4, 'Anyone?')] };
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.byId('msgs').textContent).toContain('Anyone?');
    expect(bubble(page).textContent).toContain(FIRST_PART);
    expect(links(page).length).toBeGreaterThan(0);

    // Nothing changes in the chat, yet the next check reads again.
    const before = reads.length;
    reply = { rows: historyWith({ closed: true }), mark: 'm2' };
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads.length).toBe(before + 1);
    expect(bubble(page).textContent).toContain(CLOSED);
    expect(bubble(page).textContent).not.toContain(FIRST_PART);
  });
});
