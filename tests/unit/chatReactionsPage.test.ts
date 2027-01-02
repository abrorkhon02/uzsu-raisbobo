import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// Reactions on the chat page: the real shell and module, driven by taps and keys. Calls that must stay open are held.

const ROWS = [
  { id: 1, role: 'user', at: '2026-03-10T09:12:00.000Z', markdown: 'Who approves leave?' },
  { id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Your line manager approves it.' },
  { id: 3, role: 'user', at: '2026-03-10T09:13:00.000Z', markdown: 'How many days?' },
  { id: 4, role: 'rais', at: '2026-03-10T09:13:30.000Z', markdown: 'Twenty one days a year.' },
];

/** The rows with a reaction on one of them. */
const reacted = (id: number, reaction: string) => ROWS.map((row) => (row.id === id ? { ...row, reaction } : row));

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const FAILED: Reply = { status: 500, body: null };
const REFUSED: Reply = { status: 403, body: { state: 'not_available' } };

function held(): { reply: Promise<Reply>; answer: (value: Reply) => Promise<void> } {
  let resolve: (value: Reply) => void = () => undefined;
  const reply = new Promise<Reply>((done) => {
    resolve = done;
  });
  return {
    reply,
    answer: async (value) => {
      resolve(value);
      await flush();
    },
  };
}

interface Setup {
  rows?: unknown[];
  limit?: boolean;
  react?: Array<Reply | Promise<Reply>>;
  send?: Array<Reply | Promise<Reply>>;
  mouse?: boolean;
}

const open = ({ rows = ROWS, limit, react = [ok()], send = [], mouse }: Setup = {}): Promise<Page> =>
  openPage('index.html', {
    ...(mouse === undefined ? {} : { finePointer: mouse }),
    replies: {
      '/api/chat/history': [ok({ rows, ...(limit === true ? { limit: true } : {}) })],
      '/api/chat/react': react,
      '/api/chat/send': send,
    },
  });

const list = (page: Page): FakeElement => page.byId('msgs');
/** The picker that is open, not one playing its exit. */
const picker = (page: Page): FakeElement | null => list(page).querySelectorAll('.rxp').find((node) => !node.classList.contains('leaving')) ?? null;
const reactButton = (page: Page, id: number): FakeElement => page.find(`[data-action="react"][data-id="${id}"]`);
const option = (page: Page, name: string): FakeElement => page.find(`[aria-label="${name}"]`, picker(page)!);
const optionNames = (page: Page) => (picker(page)?.querySelectorAll('.emo-b') ?? []).map((node) => node.getAttribute('aria-label'));
/** The reactions that stand on bubbles, by their spoken names. */
const marks = (page: Page) => list(page).querySelectorAll('.rmk').map((node) => node.getAttribute('aria-label'));
const mark = (page: Page): FakeElement => page.find('.rmk', list(page));
/** What each reaction stands on: the first class of that box and the message of its bubble. */
const corners = (page: Page) => list(page).querySelectorAll('.rmk').map((node) => [node.parentElement!.className.split(' ')[0], node.parentElement!.closest('.ai, .me')!.getAttribute('data-id')]);
const calls = (page: Page) => page.requests.filter((request) => request.path === '/api/chat/react').map((request) => request.body as { messageId: number; emoji: string | null });
const emojisSent = (page: Page) => calls(page).map((body) => body.emoji);
const toast = (page: Page): string | null => (page.byId('note').hidden ? null : page.byId('note').textContent);
/** The list's children as a reader meets them, by their first class. */
const thread = (page: Page) => list(page).children.map((node) => node.className.split(' ')[0]);
const key = (page: Page, name: string) => fire(page.doc.activeElement, 'keydown', { key: name });
const focused = (page: Page) => page.doc.activeElement.getAttribute('aria-label');

async function pick(page: Page, id: number, name: string): Promise<void> {
  await page.click(reactButton(page, id));
  await page.click(option(page, name));
}

async function submit(page: Page, value: string): Promise<void> {
  await page.type(page.byId('text'), value);
  await page.click(page.byId('go'));
}

const answered = (question: Record<string, unknown> = {}): Reply =>
  ok({ question: { id: 20, at: '2026-03-10T10:00:01.000Z', ...question }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'The quick brown fox jumps over the lazy dog.' } });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('chat reactions: on the corner of their bubble', () => {
  it('shows the reader’s and Rais’s reactions read from the history, named for a screen reader', async () => {
    const rows = [{ ...ROWS[0], reaction: '❤️' }, ROWS[1], ROWS[2], { ...ROWS[3], reaction: '👍' }];
    const page = await open({ rows });

    expect(marks(page)).toEqual(['Rais reacted with heart', 'Reacted with thumbs up, remove']);
    // The emoji alone, without a count. Rais's is a picture, the reader's own a button.
    expect(list(page).querySelectorAll('.rmk').map((node) => [node.textContent, node.tagName, node.getAttribute('role')])).toEqual([['❤️', 'SPAN', 'img'], ['👍', 'BUTTON', null]]);
    expect(corners(page)).toEqual([['me', '1'], ['ai', '4']]);
  });

  it('shows nothing for an emoji that is not one of the reactions', async () => {
    const page = await open({ rows: reacted(4, '<b>') });

    expect(marks(page)).toEqual([]);
  });

  it('shows Rais’s reaction to the message just sent', async () => {
    const page = await open({ send: [answered({ reaction: '🎉' })] });

    await submit(page, 'We won');

    expect([marks(page), corners(page)]).toEqual([['Rais reacted with party'], [['me', '20']]]);
  });

  it('moves the emoji by what this device paints it off centre', async () => {
    const page = await open();
    // A canvas of 192 px at three to one: the emoji, 21 px of room from 20, paints columns 63 to 107 instead of 69 to 113.
    const data = new Uint8ClampedArray(192 * 192 * 4);
    for (let column = 63; column < 108; column += 1) data[(96 * 192 + column) * 4 + 3] = 255;
    page.doc.canvas = { scale: () => undefined, fillText: () => undefined, measureText: () => ({ width: 21 }), getImageData: () => ({ data }) };

    await pick(page, 4, 'thumbs up');

    expect(page.byId('root').style.getPropertyValue('--emo-dx')).toBe('2.00px');
  });

  it('takes no line of its own between the answer and the action row', async () => {
    const page = await open();

    await pick(page, 4, 'thumbs up');

    expect([thread(page), corners(page)]).toEqual([['ts', 'me', 'acts', 'ai', 'acts', 'mrow', 'acts', 'ai', 'acts'], [['ai', '4']]]);
  });

  it.each([
    ['the lead bubble of an answer in cards', 'Two points.\n\n## Hall\n\nBooked.\n\n## Food\n\nOpen.', 'rais'],
    ['the first card of one without a lead', '## Hall\n\nBooked.\n\n## Food\n\nOpen.', 'card'],
  ])('stands on %s, read with the history or picked on the page', async (_name, markdown, box) => {
    const rows = ROWS.map((row) => (row.id === 4 ? { ...row, markdown } : row));
    const read = await open({ rows: rows.map((row) => (row.id === 4 ? { ...row, reaction: '👍' } : row)) });
    expect(corners(read)).toEqual([[box, '4']]);
    const page = await open({ rows });

    await pick(page, 4, 'thumbs up');

    expect(corners(page)).toEqual([[box, '4']]);
    await page.click(mark(page));
    expect(marks(page)).toEqual([]);
  });

  it('keeps a reaction set on the page when a later message is sent', async () => {
    const page = await open({ send: [answered()] });
    await pick(page, 4, 'party');

    await submit(page, 'Thanks');

    expect(marks(page)).toEqual(['Reacted with party, remove']);
  });
});

describe('chat reactions: setting and removing', () => {
  it('shows the reaction and closes the picker at once, before the server answers, on the bubble that is there', async () => {
    const call = held();
    const page = await open({ react: [call.reply] });
    const bubble = page.find('.ai[data-id="4"]');

    await pick(page, 4, 'heart');

    expect([marks(page), picker(page), calls(page)]).toEqual([['Reacted with heart, remove'], null, [{ initData: 'query_id=TEST', messageId: 4, emoji: '❤️' }]]);
    expect(page.find('.ai[data-id="4"]') === bubble).toBe(true);
  });

  it('takes the reaction off when the emoji already set is chosen again', async () => {
    const page = await open({ rows: reacted(4, '👍') });

    await pick(page, 4, 'thumbs up');

    expect([marks(page), emojisSent(page)]).toEqual([[], [null]]);
  });

  it('takes the reaction off on a tap on it', async () => {
    const page = await open({ rows: reacted(2, '😂') });

    await page.click(mark(page));

    expect([marks(page), calls(page).map((body) => [body.messageId, body.emoji])]).toEqual([[], [[2, null]]]);
  });

  it.each([
    ['a server error', FAILED, 'Couldn’t react. Try again.'],
    ['a refusal', REFUSED, 'Couldn’t react. Try again.'],
    ['the reaction limit', { status: 429, body: { state: 'rate_limited', notice: 'limit' } }, 'Too many reactions. Try again in a few minutes.'],
    ['the server’s general rate limit', { status: 429, body: { state: 'rate_limited' } }, 'Couldn’t react. Try again.'],
  ])('puts the earlier reaction back and says so after %s', async (_name, failure, text) => {
    const page = await open({ rows: reacted(4, '🎉'), react: [failure] });

    await pick(page, 4, 'thumbs up');

    expect([marks(page), toast(page)]).toEqual([['Reacted with party, remove'], text]);
  });

  it('lets the toast pass at the daily limit and brings the limit note back', async () => {
    const page = await open({ limit: true, react: [FAILED] });
    await pick(page, 4, 'thumbs up');
    expect(toast(page)).toBe('Couldn’t react. Try again.');

    await vi.advanceTimersByTimeAsync(2660);

    expect(toast(page)).toBe('You’ve reached today’s question limit.');
  });
});

describe('chat reactions: fast taps on one answer', () => {
  it('sends one call at a time and then only the last choice', async () => {
    const first = held();
    const page = await open({ react: [first.reply, ok()] });
    await pick(page, 4, 'thumbs up');
    await pick(page, 4, 'heart');
    await pick(page, 4, 'laughing');
    expect([emojisSent(page), marks(page)]).toEqual([['👍'], ['Reacted with laughing, remove']]);

    await first.answer(ok());

    expect([emojisSent(page), marks(page), toast(page)]).toEqual([['👍', '😂'], ['Reacted with laughing, remove'], null]);
  });

  it('still sends the last choice after an earlier call failed, and keeps it', async () => {
    const first = held();
    const page = await open({ react: [first.reply, ok()] });
    await pick(page, 4, 'thumbs up');
    await pick(page, 4, 'heart');

    await first.answer(REFUSED);

    expect([emojisSent(page), marks(page), toast(page)]).toEqual([['👍', '❤️'], ['Reacted with heart, remove'], null]);
  });

  it('puts back what the server holds when the last choice fails after an accepted one', async () => {
    const first = held();
    const page = await open({ react: [first.reply, FAILED] });
    await pick(page, 4, 'thumbs up');
    await pick(page, 4, 'heart');

    await first.answer(ok());

    expect([marks(page), toast(page)]).toEqual([['Reacted with thumbs up, remove'], 'Couldn’t react. Try again.']);
  });

  it('sends the removal after a call that may have been written without an answer', async () => {
    const first = held();
    const page = await open({ react: [first.reply, ok()] });
    await pick(page, 4, 'thumbs up');
    await page.click(mark(page));

    await first.answer(FAILED);

    expect([emojisSent(page), marks(page), toast(page)]).toEqual([['👍', null], [], null]);
  });

  it('does not call again when a refused choice was already taken back', async () => {
    const first = held();
    const page = await open({ react: [first.reply] });
    await pick(page, 4, 'thumbs up');
    await page.click(mark(page));

    await first.answer(REFUSED);

    expect([emojisSent(page), marks(page), toast(page)]).toEqual([['👍'], [], null]);
  });

  it('keeps the calls of two answers independent', async () => {
    const first = held();
    const page = await open({ react: [first.reply, ok()] });
    await pick(page, 4, 'thumbs up');

    await pick(page, 2, 'heart');

    expect(calls(page).map((body) => [body.messageId, body.emoji])).toEqual([[4, '👍'], [2, '❤️']]);
  });
});

describe('chat reactions: where the React button is', () => {
  it('is on the answers only, not on questions, the pending message or the thinking bubble', async () => {
    const page = await open({ send: [held().reply] });

    await submit(page, 'And holidays?');

    expect(list(page).querySelectorAll('[data-action="react"]').map((node) => node.getAttribute('data-id'))).toEqual(['2', '4']);
    expect(list(page).querySelector('.think')?.querySelector('button')).toBe(null);
  });

  it('is not offered on a confirmation card, which keeps its other actions', async () => {
    const page = await open({ rows: ROWS.map((row) => (row.id === 4 ? { ...row, card: true } : row)) });
    const tools = (id: number) => list(page).querySelectorAll(`[data-id="${id}"]`).map((node) => node.getAttribute('data-action')).filter((action) => ['copy', 'react', 'reply', 'more'].includes(String(action)));

    expect(tools(2)).toEqual(['copy', 'react', 'reply', 'more']);
    expect(tools(4)).toEqual(['copy', 'reply', 'more']);
  });

  it('is out of reach while the answer is still being revealed, and there once it shows in full', async () => {
    const page = await open({ send: [answered()] });
    await submit(page, 'Tell me more');
    await page.click(reactButton(page, 21));
    expect([reactButton(page, 21).disabled, picker(page)]).toEqual([true, null]);
    // A reaction on an older answer leaves the reveal of the new one running.
    await pick(page, 2, 'thumbs up');
    expect([marks(page), page.find('.ai[data-id="21"]').classList.contains('rv')]).toEqual([['Reacted with thumbs up, remove'], true]);

    await vi.advanceTimersByTimeAsync(1200);
    await page.click(reactButton(page, 21));

    expect([reactButton(page, 21).disabled, picker(page) !== null]).toEqual([false, true]);
  });
});

describe('chat reactions: the picker', () => {
  const QUICK = ['thumbs up', 'heart', 'laughing', 'party', 'thinking', 'folded hands', 'More reactions'];

  it('offers six emojis and, after the plus, the ten others in the same popover', async () => {
    const page = await open();
    await page.click(reactButton(page, 4));
    expect(optionNames(page)).toEqual(QUICK);

    await page.click(option(page, 'More reactions'));

    expect(optionNames(page)).toEqual([...QUICK, 'fire', 'clapping hands', 'heart eyes', 'surprise', 'sad', 'thumbs down', 'eyes', 'hundred', 'check mark', 'handshake']);
    expect(picker(page)!.textContent).toBe('👍❤️😂🎉🤔🙏🔥👏😍😮😢👎👀💯✅🤝');
  });

  it('marks the emoji already set and starts the keyboard on it', async () => {
    const page = await open({ rows: reacted(4, '🎉') });

    await page.click(reactButton(page, 4));

    expect([focused(page), option(page, 'party').getAttribute('aria-pressed'), option(page, 'heart').getAttribute('aria-pressed')]).toEqual(['party', 'true', 'false']);
  });

  it('moves with the arrow keys, Home and End, across both rows', async () => {
    const page = await open();
    await page.click(reactButton(page, 4));
    await page.click(option(page, 'More reactions'));
    option(page, 'thumbs up').focus();
    const visited = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowLeft', 'End', 'Home'].map((name) => {
      key(page, name);
      return focused(page);
    });

    expect(visited).toEqual(['heart', 'clapping hands', 'fire', 'thumbs up', 'handshake', 'handshake', 'thumbs up']);
  });

  it('closes on Escape and gives focus back to React', async () => {
    const page = await open();
    await page.click(reactButton(page, 4));
    expect(reactButton(page, 4).getAttribute('aria-expanded')).toBe('true');

    expect(picker(page)).not.toBe(null);
    key(page, 'Escape');
    await flush();

    expect([picker(page), page.doc.activeElement === reactButton(page, 4), reactButton(page, 4).getAttribute('aria-expanded')]).toEqual([null, true, 'false']);
  });

  it('gives focus back to React after an emoji is chosen from it', async () => {
    const page = await open();
    await page.click(reactButton(page, 4));
    option(page, 'heart').focus();

    await page.click(option(page, 'heart'));

    expect(page.doc.activeElement === reactButton(page, 4)).toBe(true);
  });

  it('is gone from the page once its exit has played', async () => {
    const page = await open();
    await page.click(reactButton(page, 4));
    expect(picker(page)).not.toBe(null);
    await page.click(reactButton(page, 4));

    await vi.advanceTimersByTimeAsync(100);

    expect(list(page).querySelectorAll('.rxp')).toEqual([]);
  });

  it('closes on a tap outside it', async () => {
    const page = await open();
    await page.click(reactButton(page, 4));

    expect(picker(page)).not.toBe(null);
    await page.click(page.byId('text'));

    expect(picker(page)).toBe(null);
  });

  it('closes on a tap on a message', async () => {
    const page = await open();
    await page.click(reactButton(page, 4));

    expect(picker(page)).not.toBe(null);
    await page.click(page.find('.ai[data-id="2"]'));

    expect(picker(page)).toBe(null);
  });

  it('closes when the thread is scrolled', async () => {
    const page = await open();
    list(page).scrollHeight = 2000;
    list(page).clientHeight = 800;
    list(page).scrollTop = 1200;
    await page.click(reactButton(page, 4));

    expect(picker(page)).not.toBe(null);
    list(page).scrollTop = 1100;
    fire(list(page), 'scroll');

    expect(picker(page)).toBe(null);
  });

  it('closes when a message is sent', async () => {
    const page = await open({ send: [held().reply] });
    await page.type(page.byId('text'), 'Thanks');
    await page.click(reactButton(page, 4));

    expect(picker(page)).not.toBe(null);
    fire(page.byId('composer'), 'submit');
    await flush();

    expect(picker(page)).toBe(null);
  });

  it('closes when Tab moves focus away from it', async () => {
    const page = await open();
    await page.click(reactButton(page, 4));

    expect(picker(page)).not.toBe(null);
    fire(page.doc.activeElement, 'keydown', { key: 'Tab' });
    page.byId('text').focus();
    await vi.advanceTimersByTimeAsync(0);

    expect(picker(page)).toBe(null);
  });

  it('takes the place of the More menu, and the menu takes its place', async () => {
    const page = await open();
    const more = () => page.find('[data-action="more"][data-id="4"]');
    const open4 = () => [list(page).querySelector('.moremenu') !== null, picker(page) !== null];
    await page.click(more());

    await page.click(reactButton(page, 4));
    expect(open4()).toEqual([false, true]);
    await page.click(more());

    expect(open4()).toEqual([true, false]);
  });

  it('closes when the Quote popover opens over a selection', async () => {
    const page = await open();
    await page.click(reactButton(page, 4));
    expect(picker(page)).not.toBe(null);
    const words = page.find('.ai[data-id="2"]').querySelector('p')!.childNodes[0]!;
    const range = { startContainer: words, endContainer: words, cloneRange: () => range, getBoundingClientRect: () => ({ top: 100, bottom: 120, left: 0, right: 80 }) };
    Object.assign(page.doc, { getSelection: () => ({ rangeCount: 1, isCollapsed: false, toString: () => 'line manager', getRangeAt: () => range }) });

    fire(page.doc.body, 'selectionchange');
    await flush();

    expect([picker(page), list(page).querySelector('.qpop') !== null]).toEqual([null, true]);
  });

  it('moves the pressed state back on every button when a call fails with the picker open', async () => {
    const call = held();
    const page = await open({ rows: reacted(4, '🎉'), react: [call.reply] });
    await page.click(reactButton(page, 4));
    await page.click(option(page, 'More reactions'));
    await page.click(option(page, 'fire'));
    await page.click(reactButton(page, 4));
    await page.click(option(page, 'More reactions'));
    const pressed = () => optionNames(page).filter((name) => option(page, name!).getAttribute('aria-pressed') === 'true');
    expect(pressed()).toEqual(['fire']);

    await call.answer(FAILED);

    expect(pressed()).toEqual(['party']);
  });

  it('keeps focus on an emoji of the second rows when a call fails under it', async () => {
    const call = held();
    const page = await open({ react: [call.reply] });
    await pick(page, 4, 'thumbs up');
    await page.click(reactButton(page, 4));
    await page.click(option(page, 'More reactions'));
    option(page, 'fire').focus();

    await call.answer(FAILED);

    expect([focused(page), option(page, 'fire') === page.doc.activeElement]).toEqual(['fire', true]);
  });

  it('stays open when the list scrolls to hold the newest action row after a failed call', async () => {
    const call = held();
    const page = await open({ react: [call.reply] });
    list(page).measure = () => 2000 + 18 * list(page).querySelectorAll('.rmk').length;
    list(page).clientHeight = 800;
    list(page).scrollTop = 1200;
    await pick(page, 4, 'thumbs up');
    await page.click(reactButton(page, 4));

    await call.answer(FAILED);
    // A browser reports the scroll that held the row.
    fire(list(page), 'scroll');

    expect([list(page).scrollTop, picker(page) !== null]).toEqual([1200, true]);
  });

  it('opens from the row of an older answer, which holds it', async () => {
    const page = await open();

    await page.click(reactButton(page, 2));

    expect(picker(page)?.parentElement?.previousElementSibling?.getAttribute('data-id')).toBe('2');
  });
});

describe('chat reactions: the thread stays put', () => {
  /** A list of 2000 px on an 800 px view; a reaction takes 18 px more above its bubble. */
  async function measured(top: number): Promise<Page> {
    const page = await open();
    list(page).measure = () => 2000 + 18 * list(page).querySelectorAll('.rmk').length;
    list(page).clientHeight = 800;
    list(page).scrollTop = top;
    return page;
  }

  it.each([
    ['the newest answer, scrolled up', 4, 1000, 1018],
    ['the newest answer, at the bottom', 4, 1200, 1218],
    ['an older answer, scrolled up', 2, 1000, 1018],
    ['an older answer, at the bottom', 2, 1200, 1218],
  ])('scrolls by the room made above the bubble, so that it stays where it is: %s', async (_name, id, top, after) => {
    const page = await measured(top);

    await pick(page, id, 'thumbs up');

    expect(list(page).scrollTop).toBe(after);
  });

  it('keeps the question where the reader sees it when Rais’s reaction arrives on it', async () => {
    const reply = held();
    const page = await open({ send: [reply.reply] });
    const msgs = list(page);
    // Every child of the list is 200 px high, a reaction takes 18 px more above its bubble, the list stands at the top.
    const marked = (nodes: FakeElement[]) => nodes.filter((node) => node.querySelector('.rmk') !== null).length;
    const topOf = (node: FakeElement): number => {
      const at = msgs.children.findIndex((child) => child.contains(node));
      return at * 200 + 18 * marked(msgs.children.slice(0, at + 1)) - msgs.scrollTop;
    };
    vi.spyOn(Object.getPrototypeOf(msgs) as FakeElement, 'getBoundingClientRect').mockImplementation(function (this: FakeElement) {
      const top = this === msgs ? 0 : topOf(this);
      return { top, bottom: top + 200, left: 0, right: 0, width: 0, height: 200 };
    });
    msgs.clientHeight = 100;
    msgs.measure = () => msgs.children.length * 200 + 18 * marked(msgs.children);
    await submit(page, 'We won');
    const question = () => msgs.querySelectorAll('.me[data-id]').at(-1)!;
    msgs.scrollTop += topOf(question()) - 40;
    fire(msgs, 'scroll');

    await reply.answer(answered({ reaction: '🎉' }));

    expect([marks(page), topOf(question())]).toEqual([['Rais reacted with party'], 40]);
  });

  /** Three answers, reactions on those named, the reader at the bottom. `least` is the height a short thread still measures, as in a browser. */
  async function atBottom(ids: number[], view = 800): Promise<Page> {
    const later = [
      { id: 5, role: 'user', at: '2026-03-10T09:14:00.000Z', markdown: 'And on Friday?' },
      { id: 6, role: 'rais', at: '2026-03-10T09:14:30.000Z', markdown: 'The office closes at 16:00.' },
    ];
    const page = await open({ rows: [...ROWS, ...later].map((row) => (ids.includes(row.id) ? { ...row, reaction: '👍' } : row)) });
    list(page).measure = () => Math.max(view, 2000 + 18 * list(page).querySelectorAll('.rmk').length);
    list(page).clientHeight = view;
    list(page).scrollTop = list(page).scrollHeight - view;
    return page;
  }

  const markOf = (page: Page, id: number): FakeElement => page.find(`.rmk[data-id="${id}"]`);
  const standing = (page: Page) => [list(page).scrollTop, list(page).firstElementChild!.style.marginTop ?? ''];

  it('gives the room back when reactions are taken off two answers in turn', async () => {
    const page = await atBottom([2, 4]);
    expect(list(page).scrollTop).toBe(1236);

    await page.click(markOf(page, 2));
    await page.click(markOf(page, 4));

    expect(standing(page)).toEqual([1200, '']);
  });

  it('holds the bubble from above when there is nothing left to scroll by', async () => {
    const page = await atBottom([2]);
    list(page).scrollTop = 0;

    await page.click(markOf(page, 2));

    expect(standing(page)).toEqual([0, '18px']);
  });

  it.each([
    ['the reader at the end: the auto margin of a short thread holds it', 8, [0, '']],
    ['the reader above it: the first row holds it', 0, [0, '8px']],
  ])('holds the bubble when the thread gets shorter than the view: %s', async (_name, top, after) => {
    const page = await atBottom([2], 2010);
    list(page).scrollTop = top;

    await page.click(markOf(page, 2));

    expect(standing(page)).toEqual(after);
  });
});
