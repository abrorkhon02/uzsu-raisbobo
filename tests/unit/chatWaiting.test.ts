import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// A message sent while Rais still answers: it waits above the field and goes when the answer is on the page. The real
// page is driven over a server whose answers the test gives when it wants to.

const SEND = '/api/chat/send';
const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const LIMIT = ok({ answer: null, notice: 'limit' });
const BUDGET = { id: 'n1', kind: 'chat', title: 'Budget', at: '2026-03-10T09:30:00.000Z' };
const HISTORY = [
  { id: 1, role: 'user', at: '2026-03-10T09:12:00.000Z', markdown: 'Who approves leave?' },
  { id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Your line manager approves it.' },
];

/** The answer to a question stored as `id`. */
const stored = (id: number, answer: string, more: Record<string, unknown> = {}): Reply =>
  ok({ question: { id, at: `2026-03-10T10:00:${id}.000Z` }, answer: { id: id + 1, at: `2026-03-10T10:00:${id + 1}.000Z`, markdown: answer }, ...more });

/** A server that leaves every send open: `answer(at, reply)` answers the one at `at`. `seen` is what the page showed as each came. */
function server(conversations: unknown[] = []) {
  const finish: Array<(reply: Reply) => void> = [];
  const seen: string[][] = [];
  let shown = (): string[] => [];
  const serve: NonNullable<OpenOptions['serve']> = {
    '/api/chat/history': (body) => ok({ rows: body.conversation === undefined ? HISTORY : [], mark: 'm', answering: false }),
    '/api/chat/changes': () => ok({ mark: 'm' }),
    '/api/chat/conversations': () => ok({ conversations }),
    '/api/chat/unload': () => ok({ state: 'unloaded' }),
    '/api/chat/remove': (body) => ok({ removed: [body.message] }),
    [SEND]: () => {
      seen.push(shown());
      return new Promise<Reply>((resolve) => finish.push(resolve));
    },
  };
  return {
    seen,
    async open(options: OpenOptions = {}): Promise<Page> {
      const page = await openPage('index.html', { serve, ...options });
      shown = () => messages(page);
      return page;
    },
    async answer(at: number, reply: Reply): Promise<void> {
      finish[at]!(reply);
      await flush();
    },
  };
}

const field = (page: Page) => page.byId('text');
const messages = (page: Page) => page.byId('msgs').querySelectorAll('.me[data-id], .ai[data-id]').map((node) => node.querySelector('p')?.textContent ?? '');
const sends = (page: Page) => page.requests.filter((request) => request.path === SEND).map((request) => request.body as Record<string, unknown>);
const texts = (page: Page) => sends(page).map((body) => body.text);
/** The row above the field as the name of its mark and its words, null while nothing waits. */
const row = (page: Page) => {
  const slot = page.byId('waiting');
  return slot.children.length === 0 ? null : [slot.querySelector('.wi')!.getAttribute('aria-label'), slot.querySelector('.wt')!.textContent];
};
const press = (page: Page, action: string) => page.click(page.find(`[data-action="${action}"]`));
const undo = (page: Page) => page.click(page.byId('toastw').querySelector('.undo')!);
const sendOn = (page: Page) => page.byId('go').classList.contains('on');
async function ask(page: Page, value: string): Promise<void> {
  await page.type(field(page), value);
  await page.click(page.byId('go'));
}
async function goTo(page: Page, title: string | null): Promise<void> {
  await page.click(page.byId('menubtn'));
  const drawer = page.byId('drawer');
  const named = drawer.querySelectorAll('.trow').find((node) => node.querySelector('.rt')?.textContent === title);
  await page.click(title === null ? page.find('[data-nav="main"]', drawer) : named!.querySelector('[data-nav="open"]')!);
}
const typing = (page: Page, value: string) => page.type(field(page), value);
/** Quotes the stored answer into the reply bar. */
const quote = async (page: Page) => {
  await page.click(page.find('[data-action="reply"][data-id="2"]'));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('a message sent while Rais answers', () => {
  it('leaves the field, waits, and goes once when the answer is there', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'List the ops tasks');
    await ask(page, 'Only the UK ones');
    const during = [field(page).value, row(page), texts(page)];
    await rais.answer(0, stored(20, 'Twelve tasks.'));
    const after = [row(page), texts(page)];
    await rais.answer(1, stored(30, 'Three tasks.'));

    expect(during).toEqual(['', ['Waiting', 'Only the UK ones'], ['List the ops tasks']]);
    expect(after).toEqual([null, ['List the ops tasks', 'Only the UK ones']]);
    expect(messages(page).slice(2)).toEqual(['List the ops tasks', 'Twelve tasks.', 'Only the UK ones', 'Three tasks.']);
    expect(texts(page)).toEqual(['List the ops tasks', 'Only the UK ones']);
  });

  it('goes only after the answer it corrects is on the page', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'Plan the briefing at 18:00');
    await ask(page, 'Make it 20:00');
    await rais.answer(0, stored(20, 'Shall I plan it for 18:00?'));

    expect(rais.seen[1]).toEqual(['Who approves leave?', 'Your line manager approves it.', 'Plan the briefing at 18:00', 'Shall I plan it for 18:00?', 'Make it 20:00']);
  });

  it('takes a second one as a new line and goes as one message', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'List the ops tasks');
    await ask(page, 'Only the UK ones');
    await ask(page, 'And by date');
    const during = row(page);
    await rais.answer(0, stored(20, 'Twelve tasks.'));

    expect(during).toEqual(['Waiting', 'Only the UK ones\nAnd by date']);
    expect(texts(page)).toEqual(['List the ops tasks', 'Only the UK ones\nAnd by date']);
  });

  it.each([
    ['takes one that fills it to 4000 characters', 3996, ['', 4000]],
    ['leaves one that would make it 4001 characters in the field', 3997, ['a'.repeat(3997), 3]],
  ])('%s', async (_name, length, expected) => {
    const page = await server().open();
    await ask(page, 'First');
    await ask(page, 'UK?');
    await ask(page, 'a'.repeat(length));

    expect([field(page).value, row(page)![1]!.length]).toEqual(expected);
  });

  it('leaves a second one with a quote in the field while the first has one', async () => {
    const page = await server().open();
    await ask(page, 'First');
    await quote(page);
    await ask(page, 'About this');
    await quote(page);
    await ask(page, 'And this');

    expect([row(page), field(page).value, page.byId('reply').children.length]).toEqual([['Waiting', 'About this'], 'And this', 1]);
  });

  it('goes with the quote it was written with', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await quote(page);
    await ask(page, 'About this');
    await rais.answer(0, stored(20, 'Done.'));

    expect(sends(page)[1]!.reply).toEqual({ messageId: 2, quote: 'Your line manager approves it.' });
  });

  it('is sent once when the send button is tapped twice, half a second apart', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await vi.advanceTimersByTimeAsync(500);
    await page.click(page.byId('go'));
    const during = [row(page), texts(page)];
    await rais.answer(0, stored(20, 'Done.'));
    await page.click(page.byId('go'));

    expect(during).toEqual([['Waiting', 'Second'], ['First']]);
    expect(texts(page)).toEqual(['First', 'Second']);
  });
});

describe('a waiting message, taken back', () => {
  it('returns to the field with its quote by the pencil, ahead of what is typed there', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await quote(page);
    await ask(page, 'Only the UK ones');
    await page.type(field(page), 'by date');
    await press(page, 'waiting-edit');
    const back = [row(page), field(page).value, page.byId('reply').querySelector('.rb-t')?.textContent];
    await rais.answer(0, stored(20, 'Done.'));

    expect(back).toEqual([null, 'Only the UK ones\nby date', 'Your line manager approves it.']);
    expect(texts(page)).toEqual(['First']);
  });

  it('is gone with the x and is not sent', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await press(page, 'waiting-remove');
    await rais.answer(0, stored(20, 'Done.'));

    expect([row(page), texts(page)]).toEqual([null, ['First']]);
  });

  it('waits again after Undo and goes with the answer', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await press(page, 'waiting-remove');
    await undo(page);
    const again = row(page);
    await rais.answer(0, stored(20, 'Done.'));

    expect([again, texts(page)]).toEqual([['Waiting', 'Second'], ['First', 'Second']]);
  });

  it('joins what was sent to wait since, after Undo', async () => {
    const page = await server().open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await press(page, 'waiting-remove');
    await ask(page, 'Third');
    await undo(page);

    expect(row(page)).toEqual(['Waiting', 'Second\nThird']);
  });

  it('is left to the reader when Undo comes after the answer', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await press(page, 'waiting-remove');
    await rais.answer(0, stored(20, 'Done.'));
    await undo(page);

    expect([row(page), texts(page)]).toEqual([['Not sent', 'Second'], ['First']]);
  });
});

describe('a waiting message whose answer does not come', () => {
  it.each([
    ['failed', { status: 500, body: {} }],
    ['was refused', { status: 503, body: { reason: 'crowded' } }],
    ['asks for details first', { status: 409, body: { state: 'details' } }],
  ])('stays and says so when the answer %s', async (_name, reply) => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await rais.answer(0, reply);

    expect([row(page), texts(page)]).toEqual([['Not sent', 'Second'], ['First']]);
  });

  it('is sent once by the arrow beside the empty field', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    const before = sendOn(page);
    await rais.answer(0, { status: 500, body: {} });
    const held = sendOn(page);
    await page.click(page.byId('go'));
    await page.click(page.byId('go'));

    expect([before, held, row(page), texts(page)]).toEqual([false, true, null, ['First', 'Second']]);
  });

  it('stays when the failed question is answered at the second try', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await rais.answer(0, { status: 500, body: {} });
    await press(page, 'retry');
    await rais.answer(1, stored(20, 'Done.'));

    expect([row(page), texts(page)]).toEqual([['Not sent', 'Second'], ['First', 'First']]);
  });

  it('becomes an unsent question when its own send fails, tried again under the same id', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await rais.answer(0, stored(20, 'Done.'));
    await rais.answer(1, { status: 500, body: {} });
    const failed = [row(page), page.byId('msgs').querySelectorAll('button[data-action="retry"]').length];
    await press(page, 'retry');
    const [, second, third] = sends(page);

    expect(failed).toEqual([null, 1]);
    expect(third).toEqual(second);
  });
});

describe('a waiting message in another chat', () => {
  it('goes to its own chat while another one is open, and shows only there', async () => {
    const rais = server([BUDGET]);
    const page = await rais.open();
    await goTo(page, 'Budget');
    await ask(page, 'First');
    await ask(page, 'Second');
    await goTo(page, null);
    const inMain = row(page);
    await rais.answer(0, stored(20, 'Done.'));

    expect(inMain).toBeNull();
    expect(sends(page).map((body) => [body.text, body.conversation])).toEqual([['First', 'n1'], ['Second', 'n1']]);
  });

  it('leaves each chat its own', async () => {
    const rais = server([BUDGET]);
    const page = await rais.open();
    await ask(page, 'Main one');
    await ask(page, 'Main two');
    await goTo(page, 'Budget');
    await ask(page, 'Budget one');
    await ask(page, 'Budget two');
    await rais.answer(1, stored(20, 'Done.'));
    await goTo(page, null);

    expect([row(page), texts(page)]).toEqual([['Waiting', 'Main two'], ['Main one', 'Budget one', 'Budget two']]);
  });
});

describe('the limit reached at the turn of a waiting message', () => {
  async function limited(meanwhile: (page: Page) => Promise<void>): Promise<Page> {
    const rais = server([BUDGET]);
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await rais.answer(0, stored(20, 'Done.'));
    await meanwhile(page);
    await rais.answer(1, LIMIT);
    return page;
  }

  it('puts it back into the empty field with the notice', async () => {
    const page = await limited(async () => {});

    expect([row(page), field(page).value, page.byId('note').hidden, messages(page).slice(2)]).toEqual([null, 'Second', false, ['First', 'Done.']]);
  });

  it('leaves it waiting while the field holds text', async () => {
    const page = await limited((open) => typing(open, 'typed since'));

    expect([row(page), field(page).value]).toEqual([['Not sent', 'Second'], 'typed since']);
  });

  it('leaves it waiting in a chat that is not open', async () => {
    const page = await limited((open) => goTo(open, 'Budget'));
    const elsewhere = field(page).value;
    await goTo(page, null);

    expect([elsewhere, field(page).value, row(page)]).toEqual(['', '', ['Not sent', 'Second']]);
  });
});


describe('a waiting message after a reload', () => {
  it('is a draft with its quote in the field of the main chat, and is not sent', async () => {
    const storage = new Map<string, string>();
    const before = await server().open({ storage });
    await ask(before, 'First');
    await quote(before);
    await ask(before, 'Second');

    const page = await server().open({ storage });

    expect([field(page).value, page.byId('reply').querySelector('.rb-t')?.textContent, row(page), texts(page)]).toEqual(['Second', 'Your line manager approves it.', null, []]);
  });

  it('is a draft in the chat it waited in, still there after two reloads', async () => {
    const storage = new Map<string, string>();
    const before = await server([BUDGET]).open({ storage });
    await goTo(before, 'Budget');
    await ask(before, 'First');
    await ask(before, 'Second');
    await goTo(before, null);

    await server([BUDGET]).open({ storage });
    const page = await server([BUDGET]).open({ storage });
    const main = field(page).value;
    await goTo(page, 'Budget');

    expect([main, field(page).value, texts(page)]).toEqual(['', 'Second', []]);
  });

  it('is a draft in the new chat its first question has started meanwhile', async () => {
    const storage = new Map<string, string>();
    const before = await server().open({ storage });
    await before.click(before.byId('newchat'));
    await ask(before, 'First');
    await ask(before, 'Second');
    const startedBy = sends(before)[0]!.clientId;

    const page = await server([{ ...BUDGET, startedBy }]).open({ storage });
    const draft = field(page).value;
    await ask(page, draft);

    expect(sends(page).map((body) => [body.text, body.conversation])).toEqual([['Second', 'n1']]);
  });

  it('follows the question that was handed back by the details form', async () => {
    const storage = new Map<string, string>();
    const rais = server();
    const before = await rais.open({ storage });
    await ask(before, 'First');
    await ask(before, 'Second');
    await rais.answer(0, { status: 409, body: { state: 'details' } });

    const page = await server().open({ storage });

    expect([field(page).value, texts(page)]).toEqual(['First\nSecond', []]);
  });

  it('is no draft once it was sent', async () => {
    const storage = new Map<string, string>();
    const rais = server();
    const before = await rais.open({ storage });
    await ask(before, 'First');
    await ask(before, 'Second');
    await rais.answer(0, stored(20, 'Done.'));

    const page = await server().open({ storage });

    expect(field(page).value).toBe('');
  });
});

describe('the x of an unsent question', () => {
  async function twoUnsent(): Promise<Page> {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await rais.answer(0, { status: 500, body: {} });
    await ask(page, 'Second');
    await rais.answer(1, { status: 500, body: {} });
    return page;
  }

  it('removes that question alone', async () => {
    const page = await twoUnsent();
    await press(page, 'unsent-remove');

    expect(messages(page)).toEqual(['Who approves leave?', 'Your line manager approves it.', 'Second']);
  });

  it('is taken back by Undo, in its place and ready to be tried again under its id', async () => {
    const page = await twoUnsent();
    await press(page, 'unsent-remove');
    await undo(page);
    const back = messages(page).slice(2);
    await press(page, 'retry');
    const [first, , third] = sends(page);

    expect(back).toEqual(['First', 'Second']);
    expect(third).toEqual(first);
  });
});
