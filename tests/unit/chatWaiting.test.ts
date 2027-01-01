import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChat, type ChatApi, type ChatReply } from '../../site/chat/assets/chat.js';
import { unsentStore } from '../../site/chat/assets/waiting.js';
import { fire, pressDown } from '../helpers/fakeDom';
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

/** A server that leaves every send open, under a page that shows an answer at once unless a test asks for motion: `answer(at, reply)` answers the one at `at`. `seen` is what the page showed as each came. */
function server(conversations: unknown[] = [], more: NonNullable<OpenOptions['serve']> = {}) {
  const finish: Array<(reply: Reply) => void> = [];
  const seen: string[][] = [];
  let shown = (): string[] => [];
  const serve: NonNullable<OpenOptions['serve']> = {
    '/api/chat/history': (body) => ok({ rows: body.conversation === undefined ? HISTORY : [], mark: 'm', answering: false }),
    '/api/chat/changes': () => ok({ mark: 'm' }),
    '/api/chat/conversations': () => ok({ conversations }),
    '/api/chat/unload': () => ok({ state: 'unloaded' }),
    '/api/chat/remove': (body) => ok({ removed: [body.message] }),
    '/api/chat/delete': () => ok(),
    '/api/chat/restore': () => ok(),
    [SEND]: () => {
      seen.push(shown());
      return new Promise<Reply>((resolve) => finish.push(resolve));
    },
    ...more,
  };
  return {
    seen,
    async open(options: OpenOptions = {}): Promise<Page> {
      const page = await openPage('index.html', { serve, reduced: true, ...options });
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
/** An upload of a file or a recording, which a test ends when it wants to. */
class FakeXhr {
  static sent: FakeXhr[] = [];
  upload = {};
  onload?: () => void;
  onabort?: () => void;
  status = 0;
  responseText = '';
  headers: Record<string, string> = {};
  open(): void {}
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  send(): void {
    FakeXhr.sent.push(this);
  }
  abort(): void {
    this.onabort?.();
  }
}

class FakeRecorder {
  static isTypeSupported = (type: string): boolean => type === 'audio/mp4';
  state = 'inactive';
  mimeType = 'audio/mp4';
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  start(): void {
    this.state = 'recording';
  }
  stop(): void {
    this.state = 'inactive';
    void Promise.resolve().then(() => {
      this.ondataavailable!({ data: new Blob(['spoken']) });
      this.onstop!();
    });
  }
}

const microphone = {
  mediaDevices: { getUserMedia: () => Promise.resolve({ getTracks: () => [{ addEventListener: () => {}, stop: () => {} }] }) },
};

async function upload(at: number, status: number, body: unknown): Promise<void> {
  const request = FakeXhr.sent[at]!;
  request.status = status;
  request.responseText = JSON.stringify(body);
  request.onload!();
  await flush();
}
const arrive = (at: number) => upload(at, 200, { fileId: 'any', kind: 'pdf', name: 'x', bytes: 1, pages: 2 });
const fileId = (at: number) => FakeXhr.sent[at]!.headers['x-file-id'];
async function choose(page: Page, name: string): Promise<void> {
  const input = page.byId('pick-file');
  Object.assign(input, { files: [{ name, type: 'application/pdf', size: 1000 }] });
  fire(input, 'change');
  await flush();
}
/** Records two seconds and sends them. */
async function speak(page: Page): Promise<void> {
  await page.click(page.byId('mic'));
  // The microphone opens once the pill has been painted, one frame later.
  await vi.advanceTimersByTimeAsync(17);
  await vi.advanceTimersByTimeAsync(2000);
  await page.click(page.byId('rsend'));
}
const waitingFiles = (page: Page) => page.byId('waiting').querySelectorAll('.wf').map((node) => node.textContent);
const tray = (page: Page) => (page.byId('trayslot').classList.contains('on') ? page.byId('tray').querySelectorAll('.pend') : []).map((node) => node.querySelector('.file-n')!.textContent);
const unloaded = (page: Page) => page.requests.filter((request) => request.path === '/api/chat/unload').map((request) => (request.body as { fileId?: string }).fileId);
/** The names of the buttons in the row above the field. */
const offers = (page: Page) => page.byId('waiting').querySelectorAll('button').map((node) => node.getAttribute('aria-label'));

const typing = (page: Page, value: string) => page.type(field(page), value);
/** Quotes the stored answer into the reply bar. */
const quote = async (page: Page) => {
  await page.click(page.find('[data-action="reply"][data-id="2"]'));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
  FakeXhr.sent = [];
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  vi.stubGlobal('MediaRecorder', FakeRecorder);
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

  // A turn whose answer is an action card alone replies in this form.
  it('goes when the answer is an action card alone', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'Meeting tomorrow at 19:00');
    await ask(page, 'make it 20:00');
    await rais.answer(0, ok({ question: { id: 20, at: '2026-03-10T10:00:20.000Z' }, answer: null, notice: 'card_in_chat' }));

    expect([row(page), texts(page)]).toEqual([null, ['Meeting tomorrow at 19:00', 'make it 20:00']]);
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

  it('stays in its row at the pencil while the reply bar holds another quote', async () => {
    const page = await server().open();
    await ask(page, 'First');
    await quote(page);
    await ask(page, 'About this');
    await quote(page);
    await press(page, 'waiting-edit');

    expect([row(page), field(page).value]).toEqual([['Waiting', 'About this'], '']);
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

  it.each<[string, boolean, string]>([
    ['the field on a computer', true, 'text'],
    ['the chat on a phone', false, 'msgs'],
  ])('leaves the focus in %s when its x takes it back', async (_where, finePointer, rest) => {
    const page = await server().open({ finePointer });
    await ask(page, 'First');
    await ask(page, 'Second');
    const x = page.find('[data-action="waiting-remove"]');
    // Sent, and the phone keyboard is down.
    field(page).blur();

    pressDown(x);
    fire(x, 'click', { detail: 1 });
    await flush();

    expect(page.doc.activeElement.id).toBe(rest);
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

  it('goes out together with what is typed next, as one message', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await rais.answer(0, { status: 500, body: {} });
    await ask(page, 'Third');

    expect([row(page), field(page).value, texts(page)]).toEqual([null, '', ['First', 'Second\nThird']]);
  });

  it('stays when Rais could only give his fixed line', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await rais.answer(0, stored(20, 'I could not answer that.', { unanswered: true }));

    expect([row(page), texts(page), messages(page).at(-1)]).toEqual([['Not sent', 'Second'], ['First'], 'I could not answer that.']);
  });

  it('stays when the turn ended with neither an answer nor a card', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await rais.answer(0, ok({ question: { id: 20, at: '2026-03-10T10:00:20.000Z' }, answer: null }));

    expect([row(page), texts(page)]).toEqual([['Not sent', 'Second'], ['First']]);
  });

  it('goes once when the failed question is tried again and answered', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await rais.answer(0, { status: 500, body: {} });
    await press(page, 'retry');
    const during = [row(page), texts(page)];
    await rais.answer(1, stored(20, 'Done.'));

    expect(during).toEqual([['Waiting', 'Second'], ['First', 'First']]);
    expect([row(page), texts(page)]).toEqual([null, ['First', 'First', 'Second']]);
  });

  it('stays when the failed question fails again', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Second');
    await rais.answer(0, { status: 500, body: {} });
    await press(page, 'retry');
    await rais.answer(1, { status: 500, body: {} });

    expect([row(page), texts(page)]).toEqual([['Not sent', 'Second'], ['First', 'First']]);
  });

  it('stays when an older question than the one it waited for is tried again and answered', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'Older');
    await rais.answer(0, { status: 500, body: {} });
    await ask(page, 'First');
    await ask(page, 'Second');
    await rais.answer(1, { status: 500, body: {} });
    await press(page, 'retry');
    await rais.answer(2, stored(20, 'Done.'));

    expect([row(page), texts(page)]).toEqual([['Not sent', 'Second'], ['Older', 'First', 'Older']]);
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

describe('a waiting message in a chat that goes away', () => {
  async function inBudget() {
    const rais = server([BUDGET]);
    const page = await rais.open();
    await goTo(page, 'Budget');
    await ask(page, 'First');
    await ask(page, 'Second');
    return { rais, page };
  }

  it('is not sent while the delete of its chat can be undone, and is there after Undo', async () => {
    const { rais, page } = await inBudget();
    await page.click(page.find('[data-nav="titlemenu"]', page.byId('chattl')));
    await page.click(page.find('[data-nav="delete"]', page.byId('navpop')));
    await rais.answer(0, stored(20, 'Done.'));
    await page.click(page.find('[data-nav="undo"]', page.byId('toastw')));

    expect([page.byId('chattl').textContent, row(page), texts(page)]).toEqual(['Budget', ['Not sent', 'Second'], ['First']]);
  });

  it.each([
    ['is refused', { status: 403, body: { state: 'not_available' } }],
    ['was removed', { status: 410, body: { state: 'removed' } }],
  ])('returns to the field of the main chat when its chat %s', async (_name, reply) => {
    const { rais, page } = await inBudget();
    await rais.answer(0, reply);
    const left = row(page);
    await goTo(page, null);

    expect([left, field(page).value, texts(page)]).toEqual([null, 'First\nSecond', ['First']]);
  });

  it('returns to the field of the main chat when its chat was deleted on another device', async () => {
    const conversations = [BUDGET];
    const rais = server(conversations);
    const page = await rais.open();
    await goTo(page, 'Budget');
    await ask(page, 'First');
    await ask(page, 'Second');
    await rais.answer(0, { status: 500, body: {} });
    await goTo(page, null);
    const before = field(page).value;
    conversations.length = 0;
    await page.telegram('activated');

    expect([before, field(page).value, page.storage.get('rais.waiting')]).toEqual(['', 'First\nSecond', undefined]);
  });

  /** A visit that ended while `Second` waited in Budget, on the main chat or on Budget itself. */
  async function leftWaiting(onMain: boolean): Promise<Map<string, string>> {
    const storage = new Map<string, string>();
    const page = await server([BUDGET]).open({ storage });
    await goTo(page, 'Budget');
    await ask(page, 'First');
    await ask(page, 'Second');
    if (onMain) await goTo(page, null);
    return storage;
  }

  it('returns there after a reload too, when its chat is no longer in the list', async () => {
    const storage = await leftWaiting(true);
    const page = await server([]).open({ storage });

    expect([field(page).value, row(page), storage.get('rais.waiting')]).toEqual(['Second', null, undefined]);
  });

  it('returns there without the change to a card that had joined it', async () => {
    const storage = await leftWaiting(true);
    const [left] = JSON.parse(storage.get('rais.waiting')!) as object[];
    const change = { messageId: 90, label: 'Replying to Rais', quote: '', card: 'OPS-1', said: 'Make it Friday', revises: true };
    storage.set('rais.waiting', JSON.stringify([{ ...left, text: 'Second\nMake it Friday', reply: change }]));

    const page = await server([]).open({ storage });

    expect(field(page).value).toBe('Second');
  });

  it('returns there after a reload that comes back to its chat, when the server no longer opens it', async () => {
    const storage = await leftWaiting(false);
    const history = (body: Record<string, unknown>) => (body.conversation === undefined ? ok({ rows: HISTORY, mark: 'm', answering: false }) : { status: 403, body: { state: 'not_available' } });
    const page = await server([], { '/api/chat/history': history }).open({ storage });

    expect([messages(page), field(page).value, texts(page)]).toEqual([['Who approves leave?', 'Your line manager approves it.'], 'Second', []]);
  });
});

describe('the words of a chat that is gone', () => {
  const REFUSED = { status: 403, body: { state: 'not_available' } };
  const REMOVED = { status: 410, body: { state: 'removed' } };
  const DOWN = { status: 500, body: {} };
  const mainRows = ['Who approves leave?', 'Your line manager approves it.'];
  /** Budget with a question that failed, a message held behind it and typed text, over a server that can lose the chat. */
  async function losing(asked: string[] = ['First', 'Second'], typed = 'Typed') {
    const conversations = [BUDGET];
    const gone: { reply: Reply | null } = { reply: null };
    const own = (body: Record<string, unknown>, other: Reply) => (body.conversation !== undefined && gone.reply !== null ? gone.reply : other);
    const rais = server(conversations, {
      '/api/chat/history': (body) => own(body, ok({ rows: HISTORY, mark: 'm', answering: false })),
      '/api/chat/changes': (body) => own(body, ok({ mark: 'm' })),
    });
    const page = await rais.open();
    await goTo(page, 'Budget');
    for (const words of asked) await ask(page, words);
    await typing(page, typed);
    const lose = async (reply: Reply) => {
      gone.reply = reply;
      conversations.length = 0;
      await page.telegram('activated');
    };
    return { rais, page, lose };
  }

  it.each([
    ['is refused', REFUSED],
    ['was removed', REMOVED],
  ])('go to the main chat once, typed text too, when it %s on screen', async (_name, reply) => {
    const { rais, page, lose } = await losing();
    await rais.answer(0, DOWN);
    await lose(reply);
    if (reply === REMOVED) await goTo(page, null);
    await page.telegram('activated');

    expect([messages(page), field(page).value, row(page)]).toEqual([mainRows, 'First\nSecond\nTyped', null]);
  });

  it('go to the main chat once, typed text too, when it is no longer in the list', async () => {
    const { rais, page, lose } = await losing();
    await rais.answer(0, DOWN);
    await goTo(page, null);
    await typing(page, 'Own');
    await lose(REMOVED);
    await page.telegram('activated');

    expect([messages(page), field(page).value]).toEqual([mainRows, 'First\nSecond\nTyped\nOwn']);
  });

  it('go to the main chat once when the reader is in a thread of it, whose Back then leads to the main chat', async () => {
    const { rais, page, lose } = await losing();
    await rais.answer(0, DOWN);
    await press(page, 'more');
    await press(page, 'thread-start');
    await lose(REMOVED);
    await page.click(page.byId('chattl').querySelector('.way')!);

    expect([messages(page), field(page).value]).toEqual([mainRows, 'First\nSecond\nTyped']);
  });

  it('are not given back a second time by a send that ends after the chat went', async () => {
    const { rais, page, lose } = await losing();
    await lose(REMOVED);
    await rais.answer(0, { status: 409, body: { state: 'details' } });
    await goTo(page, null);

    expect(field(page).value).toBe('First\nSecond\nTyped');
  });

  it('go along also when they came back to its field while it was not on screen', async () => {
    const { rais, page, lose } = await losing(['First', 'Second'], '');
    await goTo(page, null);
    await rais.answer(0, LIMIT);
    await lose(REMOVED);

    expect(field(page).value).toBe('Second\nFirst');
  });

  it('leave room for words that came back to the main chat while it was not on screen', async () => {
    const { rais, page, lose } = await losing([], '');
    await goTo(page, null);
    await ask(page, 'M'.repeat(2000));
    await goTo(page, 'Budget');
    await typing(page, 'b'.repeat(3000));
    await rais.answer(0, LIMIT);
    await lose(REFUSED);

    expect([messages(page), field(page).value]).toEqual([[...mainRows, 'b'.repeat(3000)], 'M'.repeat(2000)]);
  });

  it('go with a chat the reader deletes here', async () => {
    const { rais, page, lose } = await losing();
    await rais.answer(0, DOWN);
    await page.click(page.find('[data-nav="titlemenu"]', page.byId('chattl')));
    await page.click(page.find('[data-nav="delete"]', page.byId('navpop')));
    await lose(REMOVED);

    expect([messages(page), field(page).value]).toEqual([mainRows, '']);
  });

  /** The questions of the main chat that were not sent, each with whether it has its x. */
  const unsent = (page: Page) => {
    const buttons = (action: string) => page.byId('msgs').querySelectorAll(`[data-action="${action}"]`).map((node) => node.getAttribute('data-id'));
    return page.byId('msgs').querySelectorAll('.me[data-id]').filter((node) => buttons('retry').includes(node.getAttribute('data-id'))).map((node) => [node.querySelector('p')!.textContent, buttons('unsent-remove').includes(node.getAttribute('data-id'))]);
  };

  it.each([
    ['fit the field to the last character', 1499, ''],
    ['are one character too many for the field', 1500, 'b'.repeat(1500)],
  ])('stand in the main chat as not sent from the part on that has no room, when they %s', async (_name, length, left) => {
    const [long, short] = ['a'.repeat(2500), 'b'.repeat(length)];
    const { rais, page, lose } = await losing([long, short], '');
    await rais.answer(0, DOWN);
    await goTo(page, null);
    await lose(REMOVED);

    expect([field(page).value, unsent(page)]).toEqual(left === '' ? [`${long}\n${short}`, []] : [long, [[left, true]]]);
  });

  it('stand in the main chat as not sent when its field is full, which stays as typed', async () => {
    const { rais, page, lose } = await losing();
    await rais.answer(0, DOWN);
    await goTo(page, null);
    await typing(page, 'm'.repeat(4000));
    await lose(REMOVED);

    expect([field(page).value, unsent(page)]).toEqual(['m'.repeat(4000), [['First', true], ['Second', true], ['Typed', true]]]);
  });

  const waitsIn = (words: string, where: object = {}) => ({ text: words, reply: null, pageId: null, ...where });
  const kept = (storage: Map<string, string>) => (JSON.parse(storage.get('rais.waiting') ?? '[]') as { text: string; reply: { quote: string } | null }[]).map((item) => [item.text, item.reply?.quote]);
  const closed = (main: Reply, other: Reply) => ({ '/api/chat/history': (body: Record<string, unknown>) => (body.conversation === undefined ? main : other) });
  const open = ok({ rows: HISTORY, mark: 'm', answering: false });

  it('stand beside those the main chat kept when both have no room in its field after a reload', async () => {
    const [own, other] = ['m'.repeat(3000), 'k'.repeat(3000)];
    const storage = new Map([['rais.waiting', JSON.stringify([waitsIn(own), waitsIn(other, { conversation: 'n1' })])], ['rais.open', JSON.stringify({ conversation: 'n1' })]]);
    const page = await server([], closed(open, REFUSED)).open({ storage });

    expect([field(page).value, unsent(page)]).toEqual([other, [[own, true]]]);
  });

  it.each([
    ['another chat is open', { conversation: 'n1' }],
    ['it is open itself', null],
  ])('stay stored when the main chat refuses its reader while %s', async (_name, before) => {
    const storage = new Map([['rais.waiting', JSON.stringify([waitsIn('Main words', { reply: { messageId: 2, label: 'Replying to Rais', quote: 'Your line manager' } })])], ...(before === null ? [] : [['rais.open', JSON.stringify(before)] as [string, string]])]);
    const page = await server([BUDGET], closed(REFUSED, open)).open({ storage });
    if (before !== null) await goTo(page, null);

    expect(kept(storage)).toEqual([['Main words', 'Your line manager']]);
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

describe('the limit reached while another message waits already', () => {
  const buttons = (page: Page) => page.byId('msgs').querySelectorAll('[data-action="retry"], [data-action="unsent-remove"]').map((node) => node.getAttribute('data-action'));

  it('leaves a quoted message in the list as a question to try again or remove', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await quote(page);
    await ask(page, 'With one quote');
    await rais.answer(0, stored(20, 'Done.'));
    await quote(page);
    await ask(page, 'With another quote');
    await typing(page, 'typed since');
    await rais.answer(1, LIMIT);

    expect([row(page), messages(page).slice(2), field(page).value]).toEqual([['Not sent', 'With another quote'], ['First', 'Done.', 'With one quote'], 'typed since']);
    expect(buttons(page).sort()).toEqual(['retry', 'unsent-remove']);
  });

  it('leaves a recording in the list as a question to try again or remove', async () => {
    const rais = server();
    const page = await rais.open({ navigator: microphone });
    await ask(page, 'First');
    await speak(page);
    await rais.answer(0, stored(20, 'Done.'));
    await upload(0, 200, { state: 'heard', transcript: 'only the UK ones' });
    await ask(page, 'And by date');
    await rais.answer(1, LIMIT);

    expect([row(page), page.byId('msgs').querySelectorAll('.me[data-id]').length]).toEqual([['Not sent', 'And by date'], 3]);
    expect(buttons(page).sort()).toEqual(['retry', 'unsent-remove']);
  });
});

describe('a file that waits', () => {
  it('does not say again that a held message was not sent when its file is refused', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'List the ops tasks');
    await choose(page, 'a.pdf');
    await ask(page, 'Add this');
    await rais.answer(0, { status: 500, body: {} });
    page.byId('announce').textContent = '';

    await upload(0, 415, { error: 'unsupported_type' });

    expect([row(page), waitingFiles(page)]).toEqual([['Not sent', 'Add this'], []]);
    expect(page.byId('announce').textContent).not.toContain('Next message not sent');
  });

  it.each([
    [2, ['a.pdf', 'b.pdf']],
    [3, ['a.pdf', 'b.pdf+1']],
    [5, ['a.pdf', 'b.pdf+3']],
  ])('names %i files in two lines at most, the second with the count of the rest', async (count, lines) => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'List the ops tasks');
    for (const name of ['a', 'b', 'c', 'd', 'e'].slice(0, count)) await choose(page, `${name}.pdf`);
    await ask(page, 'Add these');

    expect(waitingFiles(page)).toEqual(lines);
  });

  /** The first question is under way and `plan.pdf` was sent after it with these words. */
  async function withFile(words: string, before = async () => {}) {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await choose(page, 'plan.pdf');
    await before();
    await ask(page, words);
    return { rais, page };
  }

  it('goes with its text when the answer is there', async () => {
    const { rais, page } = await withFile('Read it', () => arrive(0));
    const during = [row(page), waitingFiles(page), tray(page)];
    await rais.answer(0, stored(20, 'Done.'));

    expect(during).toEqual([['Waiting', 'Read it'], ['plan.pdf'], []]);
    expect(sends(page).map((body) => [body.text, body.files])).toEqual([['First', undefined], ['Read it', [fileId(0)]]]);
  });

  it('is waited for when it is still going up as the answer comes', async () => {
    const { rais, page } = await withFile('Read it');
    await rais.answer(0, stored(20, 'Done.'));
    const during = texts(page);
    await arrive(0);

    expect(during).toEqual(['First']);
    expect(sends(page).map((body) => [body.text, body.files])).toEqual([['First', undefined], ['Read it', [fileId(0)]]]);
  });

  it('holds the message when its upload fails', async () => {
    const { rais, page } = await withFile('Read it');
    await upload(0, 422, { state: 'file_refused', reason: 'broken' });
    await rais.answer(0, stored(20, 'Done.'));

    expect([row(page), waitingFiles(page), tray(page), texts(page)]).toEqual([['Not sent', 'Read it'], [], ['plan.pdf'], ['First']]);
  });

  it('holds the message also through a second try of the failed question', async () => {
    const { rais, page } = await withFile('Read it');
    await rais.answer(0, { status: 500, body: {} });
    await upload(0, 422, { state: 'file_refused', reason: 'broken' });
    await press(page, 'retry');
    await rais.answer(1, stored(20, 'Done.'));

    expect([row(page), texts(page)]).toEqual([['Not sent', 'Read it'], ['First', 'First']]);
  });

  it('leaves the message, held, when the person cleared their uploads elsewhere', async () => {
    const { rais, page } = await withFile('Read it');
    await upload(0, 410, { state: 'files_gone' });
    const note = page.byId('note').textContent;
    await rais.answer(0, stored(20, 'Done.'));

    expect([row(page), waitingFiles(page), tray(page), texts(page)]).toEqual([['Not sent', 'Read it'], [], [], ['First']]);
    expect(note).toBe('Add your files again.');
  });

  it('leaves the message, held, when its upload is answered by the details form', async () => {
    const { rais, page } = await withFile('Read it');
    await upload(0, 409, { state: 'details' });
    await rais.answer(0, stored(20, 'Done.'));

    expect([row(page), waitingFiles(page), texts(page)]).toEqual([['Not sent', 'Read it'], [], ['First']]);
  });

  it('counts toward the five files a person can have waiting', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    for (const name of ['a', 'b', 'c', 'd']) await choose(page, `${name}.pdf`);
    await ask(page, 'Read them');
    await choose(page, 'fifth.pdf');
    const fifth = FakeXhr.sent.length;
    await choose(page, 'sixth.pdf');

    expect([fifth, FakeXhr.sent.length, tray(page)]).toEqual([5, 5, ['fifth.pdf', 'sixth.pdf']]);
  });

  it('returns to the composer with its text by the pencil', async () => {
    const { page } = await withFile('Read it', () => arrive(0));
    await press(page, 'waiting-edit');

    expect([row(page), field(page).value, tray(page)]).toEqual([null, 'Read it', ['plan.pdf']]);
  });

  it('is let go only when Undo has ended', async () => {
    const { page } = await withFile('Read it', () => arrive(0));
    await press(page, 'waiting-remove');
    await vi.advanceTimersByTimeAsync(5999);
    const offered = unloaded(page);
    await vi.advanceTimersByTimeAsync(1);
    await flush();

    expect([offered, unloaded(page)]).toEqual([[undefined], [undefined, fileId(0)]]);
  });

  it('is back with its text after Undo and goes with it', async () => {
    const { rais, page } = await withFile('Read it', () => arrive(0));
    await press(page, 'waiting-remove');
    await undo(page);
    await rais.answer(0, stored(20, 'Done.'));

    expect(sends(page).map((body) => [body.text, body.files])).toEqual([['First', undefined], ['Read it', [fileId(0)]]]);
  });
});

describe('a recording that waits', () => {
  async function withRecording() {
    const rais = server();
    const page = await rais.open({ navigator: microphone });
    await ask(page, 'First');
    await speak(page);
    return { rais, page };
  }

  it('is sent once, under the id it was heard under', async () => {
    const { rais, page } = await withRecording();
    const during = [row(page), FakeXhr.sent.length, texts(page)];
    await rais.answer(0, stored(20, 'Done.'));
    await upload(0, 200, { state: 'heard', transcript: 'only the UK ones' });
    await rais.answer(1, stored(30, 'Three.'));

    expect(during).toEqual([['Waiting', 'Voice message, 0:02'], 0, ['First']]);
    expect(FakeXhr.sent.length).toBe(1);
    expect(sends(page).slice(1).map((body) => [body.voice, body.text, body.clientId])).toEqual([[true, undefined, FakeXhr.sent[0]!.headers['x-client-id']]]);
  });

  it('keeps its id through a failed send and a second try', async () => {
    const { rais, page } = await withRecording();
    await rais.answer(0, stored(20, 'Done.'));
    await upload(0, 200, { state: 'heard', transcript: 'only the UK ones' });
    await rais.answer(1, { status: 500, body: {} });
    await press(page, 'retry');
    const [, second, third] = sends(page);

    expect([third, FakeXhr.sent.length]).toEqual([second, 1]);
  });

  it('can be removed but not edited', async () => {
    const { rais, page } = await withRecording();
    const offered = offers(page);
    await press(page, 'waiting-remove');
    await rais.answer(0, stored(20, 'Done.'));

    expect([offered, row(page), FakeXhr.sent.length]).toEqual([['Remove next message'], null, 0]);
  });

  it('stays waiting at the limit', async () => {
    const { rais, page } = await withRecording();
    await rais.answer(0, stored(20, 'Done.'));
    await upload(0, 200, { state: 'heard', transcript: 'only the UK ones' });
    await rais.answer(1, LIMIT);

    expect([row(page), field(page).value]).toEqual([['Not sent', 'Voice message, 0:02'], '']);
  });

  it('stands in the list, not sent, when a removed message came back while it was recorded', async () => {
    const rais = server();
    const page = await rais.open({ navigator: microphone });
    await ask(page, 'First');
    await ask(page, 'Second');
    await press(page, 'waiting-remove');
    await page.click(page.byId('mic'));
    await vi.advanceTimersByTimeAsync(17);
    await vi.advanceTimersByTimeAsync(2000);
    // The recording is still being finished when the message comes back.
    fire(page.byId('rsend'), 'click');
    await undo(page);

    expect([row(page), page.byId('msgs').querySelectorAll('.me[data-id]').length, page.byId('msgs').querySelectorAll('[data-action="unsent-remove"]').length]).toEqual([['Waiting', 'Second'], 3, 1]);
  });

  it('leaves text typed after it in the field', async () => {
    const { page } = await withRecording();
    await ask(page, 'And by date');

    expect([row(page), field(page).value, texts(page)]).toEqual([['Waiting', 'Voice message, 0:02'], 'And by date', ['First']]);
  });
});

describe('a message that failed without a connection', () => {
  const storageOver = (lasting: Map<string, string>) => ({ getItem: (key: string) => lasting.get(key) ?? null, setItem: (key: string, value: string) => lasting.set(key, value), removeItem: (key: string) => lasting.delete(key) });
  const lastingStore = () => {
    const lasting = new Map<string, string>();
    vi.stubGlobal('localStorage', storageOver(lasting));
    return lasting;
  };

  it('is there as not sent after the app was closed, goes under the same id by Try again and is then kept no longer', async () => {
    const lasting = lastingStore();
    const first = server();
    const before = await first.open({ userId: 7 });
    await ask(before, 'First');
    await first.answer(0, { status: 0, body: null });
    const tried = sends(before)[0]!.clientId;

    const other = await server().open({ userId: 8 });
    const second = server();
    const page = await second.open({ userId: 7 });
    const found = [messages(other), messages(page).at(-1), texts(page)];
    await press(page, 'retry');
    await second.answer(0, stored(20, 'Done.'));

    expect(found).toEqual([['Who approves leave?', 'Your line manager approves it.'], 'First', []]);
    expect([sends(page)[0]!.clientId, lasting.size]).toEqual([tried, 0]);
  });

  /** The history as a server gives it that stored the question under `clientId`, whose reply the page lost. */
  const withStored = (clientId: unknown, answered: boolean) => ({
    '/api/chat/history': () => ok({ rows: [...HISTORY, { id: 20, role: 'user', at: '2026-03-10T10:00:20.000Z', markdown: 'First', clientId }, ...(answered ? [{ id: 21, role: 'rais', at: '2026-03-10T10:00:21.000Z', markdown: 'Done.', clientId }] : [])], mark: 'm', answering: false }),
  });

  it.each([true, false])('does not come back as not sent when the server had stored it, answered: %s', async (answered) => {
    const lasting = lastingStore();
    const first = server();
    const before = await first.open({ userId: 7 });
    await ask(before, 'First');
    await first.answer(0, { status: 0, body: null });

    const page = await server([], withStored(sends(before)[0]!.clientId, answered)).open({ userId: 7 });

    expect([page.byId('msgs').querySelectorAll('[data-action="retry"]').length, messages(page).filter((text) => text === 'First').length, lasting.size]).toEqual([0, 1, 0]);
  });

  it('leaves the list once an older page holds the send the server stored, and is not sent again', async () => {
    const lasting = lastingStore();
    // Kept without its files: it has another id now, and remembers the one of its first send.
    lasting.set('rais.unsent.7', JSON.stringify([{ clientId: 'r-first', sentAs: 'first', text: 'First', bar: null, pageId: null }]));
    const newest = Array.from({ length: 50 }, (_, at) => ({ id: 100 + at, role: 'user', at: `2026-03-10T11:00:${String(at).padStart(2, '0')}.000Z`, markdown: `m${100 + at}` }));
    const older = [{ id: 20, role: 'user', at: '2026-03-10T10:00:20.000Z', markdown: 'First', clientId: 'first' }];
    const api = server([], { '/api/chat/history': (body) => ok({ rows: body.before === undefined ? newest : older, mark: 'm', answering: false }) });
    const page = await api.open({ userId: 7 });

    fire(page.byId('msgs'), 'scroll');
    await flush();

    expect([page.byId('msgs').querySelectorAll('[data-action="retry"]').length, messages(page).filter((text) => text === 'First').length, lasting.size, sends(page)]).toEqual([0, 1, 0, []]);
  });

  it('starts its new chat by Try again after the app was closed', async () => {
    lastingStore();
    const first = server();
    const before = await first.open({ userId: 7 });
    await before.click(before.byId('newchat'));
    await ask(before, 'First');
    await first.answer(0, { status: 0, body: null });

    const page = await server().open({ userId: 7 });
    await press(page, 'retry');

    expect(sends(page)).toEqual([expect.objectContaining({ new: 'chat', clientId: sends(before)[0]!.clientId })]);
  });

  it('starts its new thread by Try again after the app was closed', async () => {
    lastingStore();
    const threads = { '/api/chat/history': (body: Record<string, unknown>) => ok({ rows: body.conversation === undefined ? [HISTORY[0], { ...HISTORY[1], thread: 'button' }] : [], mark: 'm', answering: false }) };
    const first = server([], threads);
    const before = await first.open({ userId: 7 });
    await before.click(before.find('[data-action="thread-start"][data-id="2"]'));
    await ask(before, 'First');
    await first.answer(0, { status: 0, body: null });

    const page = await server([], threads).open({ userId: 7 });
    await page.click(page.find('[data-action="thread-start"][data-id="2"]'));
    await press(page, 'retry');

    expect(sends(page)).toEqual([expect.objectContaining({ new: 'thread', messageId: 2, clientId: sends(before)[0]!.clientId })]);
  });

  it('is kept under a key of its account, and not at all without an account', async () => {
    const lasting = lastingStore();
    for (const userId of [undefined, 7]) {
      const api = server();
      const page = await api.open({ userId });
      await ask(page, 'First');
      await api.answer(0, { status: 0, body: null });
      expect([...lasting.keys()]).toEqual(userId === undefined ? [] : ['rais.unsent.7']);
    }
  });

  it('is neither erased nor brought back by another open window of the account', () => {
    const lasting = new Map<string, string>();
    const open = () => unsentStore(storageOver(lasting), 7);
    const item = (clientId: string) => ({ clientId, text: clientId });
    const kept = () => open().read().map(({ clientId }) => clientId);

    const one = open();
    one.write([item('a')]);
    const two = open();
    two.read();
    one.write([item('a'), item('b')]);
    two.write([item('a'), item('c')]);
    expect(kept()).toEqual(['a', 'b', 'c']);
    // The first window sends `a`; the second one still holds it.
    one.write([item('b')]);
    two.write([item('a'), item('c')]);
    expect(kept()).toEqual(['b', 'c']);
    // Taken out and put back in one window, it is kept again.
    one.write([]);
    one.write([item('b')]);
    expect(kept()).toEqual(['c', 'b']);
    expect([...lasting.keys()]).toEqual(['rais.unsent.7']);
  });

  it('leaves no sent message behind when storage refuses the write', () => {
    const lasting = new Map<string, string>();
    unsentStore(storageOver(lasting), 7).write([{ clientId: 'a', text: 'a' }, { clientId: 'b', text: 'b' }]);
    const full = { ...storageOver(lasting), setItem: () => { throw new Error('full'); } };
    const store = unsentStore(full, 7);
    store.read();

    store.write([{ clientId: 'b', text: 'b' }]);

    expect(lasting.size).toBe(0);
  });

  it('writes a message that did not fit once there is room', () => {
    const lasting = new Map<string, string>();
    let room = 80;
    const store = unsentStore({ ...storageOver(lasting), setItem: (key: string, value: string) => { if (value.length > room) throw new Error('full'); lasting.set(key, value); } }, 7);
    const items = [{ clientId: 'a', text: 'a' }, { clientId: 'b', text: 'b'.repeat(80) }];
    store.write(items.slice(0, 1));
    store.write(items);
    room = 1000;

    store.write(items);

    expect(unsentStore(storageOver(lasting), 7).read()).toEqual(items);
  });

  it('is never stored while it holds text shaped like an access key', async () => {
    const lasting = lastingStore();
    const first = server();
    const before = await first.open({ userId: 7 });
    await ask(before, 'ABCD-EFGH-JKLM-NPQR');
    await first.answer(0, { status: 0, body: null });

    expect(lasting.size).toBe(0);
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

  it('stands after the question whose file was still going up, in the one new chat of both', async () => {
    const storage = new Map<string, string>();
    const before = await server().open({ storage });
    await before.click(before.byId('newchat'));
    await choose(before, 'plan.pdf');
    await ask(before, 'First');
    await ask(before, 'Second');

    const page = await server().open({ storage });

    expect(field(page).value).toBe('First\nSecond');
  });

  it('keeps no words of a quoted summary in the storage of the browser', async () => {
    const storage = new Map<string, string>();
    const summary = { ...HISTORY[1], markdown: 'Summary: Ops, 9 Mar', pageId: 'page-000000000000000001', summary: true, firstPart: 'Zebra ladder painted.' };
    const page = await server([], { '/api/chat/history': () => ok({ rows: [HISTORY[0], summary], mark: 'm', answering: false }) }).open({ storage });
    await ask(page, 'First');
    await quote(page);
    const quoted = page.byId('reply').querySelector('.rb-t')?.textContent;
    await ask(page, 'Second');
    const [kept] = JSON.parse(storage.get('rais.waiting')!) as Array<{ text: string; reply: { messageId: number; quote: string } }>;

    expect([quoted, kept!.text, kept!.reply.messageId, kept!.reply.quote]).toEqual(['Zebra ladder painted.', 'Second', 2, '']);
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

describe('a message due while its chat takes no question', () => {
  // Driven over the chat alone: on the page the offer to bring a question back ends with the next send.
  const reply = (body: unknown): Promise<ChatReply> => Promise.resolve({ status: 200, body });
  const START = { rows: HISTORY, mark: 'm', answering: false };

  /** A loaded chat whose sends and later calls the test answers itself; `sent` holds the texts that went out. */
  async function chatOver(more: Partial<ChatApi>) {
    const sent: string[] = [];
    const finish: Array<(reply: ChatReply) => void> = [];
    const api = {
      history: () => reply(START),
      changes: () => reply({ mark: 'm' }),
      news: () => reply(START),
      send: (text: string) => {
        sent.push(text);
        return new Promise<ChatReply>((resolve) => finish.push(resolve));
      },
      ...more,
    } as unknown as ChatApi;
    let ids = 0;
    const chat = createChat({ api, newId: () => `client-id-${(ids += 1)}`, now: () => new Date() });
    await chat.load();
    const answer = async (at: number, result: Reply) => {
      finish[at]!(result);
      await flush();
    };
    return { chat, sent, answer };
  }

  /** `First` got no reply, so no other question goes out until it was looked for; it was removed and is brought back while `Second` runs. `Third` is due. */
  async function dueBehindLost() {
    const over = await chatOver({ unborn: () => true });
    const { chat, answer } = over;
    void chat.send('First');
    await answer(0, { status: 0, body: null });
    const removed = chat.removeUnsent(chat.state.failed[0]!.localId)!;
    void chat.send('Second');
    void chat.send('Third');
    removed.undo();
    await answer(1, stored(20, 'Done.'));
    return over;
  }

  it('goes when a check has ended the look for the lost question', async () => {
    const { chat, sent } = await dueBehindLost();
    const during = [...sent];
    await chat.sync();

    expect([during, sent]).toEqual([['First', 'Second'], ['First', 'Second', 'Third']]);
  });

  it('goes when the lost question is removed', async () => {
    const { chat, sent } = await dueBehindLost();
    const during = [...sent];
    chat.removeUnsent(chat.state.failed[0]!.localId);

    expect([during, sent]).toEqual([['First', 'Second'], ['First', 'Second', 'Third']]);
  });

  it('goes when the chat, read again as the answer came, is loaded', async () => {
    let read = (_reply: ChatReply): void => {};
    let reads = 0;
    const history = () => ((reads += 1) === 1 ? reply(START) : new Promise<ChatReply>((resolve) => (read = resolve)));
    const { chat, sent, answer } = await chatOver({ history });
    void chat.send('First');
    void chat.send('Second');
    void chat.load();
    await answer(0, stored(20, 'Done.'));
    const during = [...sent];
    read({ status: 200, body: START });
    await flush();

    expect([during, sent]).toEqual([['First'], ['First', 'Second']]);
  });
});

describe('a new chat that holds nothing but a held message', () => {
  it('is still in the menu, with the message, after another chat was opened', async () => {
    const page = await server().open();
    await page.click(page.byId('newchat'));
    await choose(page, 'plan.pdf');
    await ask(page, 'First');
    await ask(page, 'Second');
    await upload(0, 422, { state: 'file_refused', reason: 'broken' });
    await typing(page, '');
    await goTo(page, null);
    const elsewhere = row(page);
    await goTo(page, 'New chat');

    expect([elsewhere, row(page)]).toEqual([null, ['Not sent', 'Second']]);
  });
});

describe('the x of an unsent question', () => {
  async function twoUnsent(): Promise<Page> {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await rais.answer(0, { status: 503, body: {} });
    await ask(page, 'Second');
    await rais.answer(1, { status: 503, body: {} });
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

describe('a question asked from a page', () => {
  // Driven over the chat alone, by the call the pages make.
  const reply = (body: unknown, status = 200): Promise<ChatReply> => Promise.resolve({ status, body });
  const PAGE = '1f2e3d4c5b6a79881f2e3d4c5b6a7988';
  const PICK = { kind: 'page' as const, id: PAGE, name: 'Leave rules', url: 'https://www.notion.so/leave' };
  const QUOTED = { quote: '14 days a year', page: PAGE, label: 'Quoting', icon: 'quote' as const };
  const HOW = { mentions: [PICK], quoted: QUOTED };
  const ON_PAGE = { page: PAGE, quote: '14 days a year' };

  /** A loaded chat whose sends the test answers itself: `sent` holds the arguments of each, `news` what a later read finds. */
  async function loaded(history: Record<string, unknown> = {}, arriving = () => false) {
    const sent: unknown[][] = [];
    const finish: Array<(result: ChatReply) => void> = [];
    const news: unknown[] = [];
    const api = {
      history: () => reply({ rows: news.length === 0 ? HISTORY : news, mark: 'm', answering: false, ...history }),
      changes: () => reply({ mark: news.length === 0 ? 'm' : 'n' }),
      news: () => reply({ rows: news, mark: 'n', answering: false }),
      removeMessage: () => reply({ removed: [] }),
      unload: () => reply({ state: 'unloaded' }),
      upload: () => ({ done: new Promise(() => {}), abort() {} }),
      send: (...args: unknown[]) => {
        sent.push(args);
        return new Promise<ChatReply>((resolve) => finish.push(resolve));
      },
    } as unknown as ChatApi;
    let ids = 0;
    const chat = createChat({ api, newId: () => `client-id-${(ids += 1)}`, now: () => new Date('2026-03-10T10:00:00.000Z'), arriving });
    await chat.load();
    const answer = async (at: number, result: { status: number; body: unknown }) => {
      finish[at]!(result);
      await flush();
    };
    const asked = () => sent.map((args) => args[0]);
    return { chat, sent, asked, news, answer };
  }
  type Loaded = Awaited<ReturnType<typeof loaded>>;

  /** What the composer holds: a file, a quoted reply and words handed back to its field. */
  function write({ chat }: Loaded) {
    chat.keepTyped('Half written');
    chat.keep({ reply: { messageId: 2, quote: 'line manager', label: 'Quoting', icon: 'quote' }, pageId: null });
    chat.addFiles([{ name: 'rota.pdf', type: 'application/pdf', size: 100 } as unknown as File]);
  }
  const composer = ({ chat }: Loaded) => ({ draft: chat.state.draft, reply: chat.state.reply?.quote, files: chat.state.tray.map((file) => file.name), formAsked: chat.state.formAsked });
  const UNTOUCHED = { draft: { text: 'Half written' }, reply: 'line manager', files: ['rota.pdf'], formAsked: false };

  it('goes with its page and the quoted words, and leaves the composer as it was', async () => {
    const over = await loaded();
    write(over);

    over.chat.askFrom('Is that paid?', HOW);

    expect(over.sent).toEqual([['Is that paid?', 'client-id-1', undefined, ON_PAGE, undefined, undefined, [{ kind: 'page', id: PAGE }]]]);
    expect(composer(over)).toEqual(UNTOUCHED);
  });

  it('is sent once when pressed twice', async () => {
    const over = await loaded();
    const how = { ...HOW, clientId: 'page-ask-0001' };

    const first = over.chat.askFrom('Is that paid?', how);
    const second = over.chat.askFrom('Is that paid?', how);
    await over.answer(0, stored(20, 'Yes.'));

    expect([first, second]).toEqual([{ clientId: 'page-ask-0001' }, { clientId: 'page-ask-0001' }]);
    expect(over.asked()).toEqual(['Is that paid?']);
  });

  it('joins the message that waits once when pressed twice', async () => {
    const over = await loaded();
    void over.chat.send('First');
    void over.chat.send('And sick days?');
    const how = { ...HOW, clientId: 'page-ask-0001' };

    const first = over.chat.askFrom('Is that paid?', how);
    const second = over.chat.askFrom('Is that paid?', how);

    expect([first, second]).toEqual([{ clientId: 'client-id-2' }, { clientId: 'client-id-2' }]);
    expect(over.chat.state.waiting?.text).toBe('And sick days?\nIs that paid?');
  });

  it('waits behind the answer under way, then goes with its page quote and is told as answered', async () => {
    const over = await loaded();
    void over.chat.send('First');
    write(over);
    const told: unknown[] = [];

    const asked = over.chat.askFrom('Is that paid?', { ...HOW, clientId: 'page-ask-0001' });
    over.chat.subscribe(() => told.push(over.chat.outcomeOf('page-ask-0001')));
    const before = [over.chat.outcomeOf('page-ask-0001'), over.asked()];
    await over.answer(0, stored(20, 'Ask your manager.'));
    await over.answer(1, stored(30, 'Yes.'));

    expect(asked).toEqual({ clientId: 'page-ask-0001' });
    expect(before).toEqual(['sent', ['First']]);
    expect(over.sent[1]).toEqual(['Is that paid?', 'page-ask-0001', undefined, ON_PAGE, undefined, undefined, [{ kind: 'page', id: PAGE }]]);
    expect([...new Set(told)]).toEqual(['sent', 'answered']);
    expect(composer(over)).toEqual(UNTOUCHED);
  });

  const CAME_TO_NOTHING = [
    ['the day limit', { status: 200, body: { answer: null, notice: 'limit' } }, false],
    ['an access key', { status: 200, body: { state: 'access_key', keys: [[0, 4]] } }, true],
    ['the feedback command', { status: 200, body: { state: 'feedback' } }, false],
    ['an owed details form', { status: 409, body: { state: 'details' } }, false],
  ] as const;

  const held = ({ chat }: Loaded) => [chat.state.waiting?.stage, chat.state.waiting?.text, chat.state.waiting?.bar?.quote, (chat.state.waiting as { mentions?: Array<{ name: string }> } | null)?.mentions?.map((pick) => pick.name)];
  const HELD = ['held', 'Is that paid?', '14 days a year', ['Leave rules']];

  it.each(CAME_TO_NOTHING)('is held in the chat on %s, with nothing put in the composer', async (_, result, unstored) => {
    const over = await loaded();
    write(over);

    over.chat.askFrom('Is that paid?', { ...HOW, clientId: 'page-ask-0001' });
    await over.answer(0, result);

    expect(held(over)).toEqual(HELD);
    expect(over.chat.state.rows.map((row) => row.markdown)).toEqual(['Who approves leave?', 'Your line manager approves it.']);
    expect(composer(over)).toEqual(UNTOUCHED);
    expect([over.chat.outcomeOf('page-ask-0001'), over.chat.state.unstored]).toEqual(['unsent', unstored]);
  });

  it.each(CAME_TO_NOTHING)('is held in the same way on %s once it has waited', async (_, result, unstored) => {
    const over = await loaded();
    void over.chat.send('First');
    over.chat.askFrom('Is that paid?', { ...HOW, clientId: 'page-ask-0001' });
    await over.answer(0, stored(20, 'Ask your manager.'));

    await over.answer(1, result);

    expect(held(over)).toEqual(HELD);
    expect([over.chat.state.draft, over.chat.state.reply, over.chat.state.formAsked]).toEqual([null, null, false]);
    expect([over.chat.outcomeOf('page-ask-0001'), over.chat.state.unstored]).toEqual(['unsent', unstored]);
  });

  it('is held with its quote when the chat stops opening, and is told of no more', async () => {
    const over = await loaded();
    over.chat.askFrom('Is that paid?', { ...HOW, clientId: 'page-ask-0001' });

    await over.answer(0, { status: 403, body: {} });

    expect([over.chat.state.phase, ...held(over)]).toEqual(['blocked', ...HELD]);
    expect(over.chat.outcomeOf('page-ask-0001')).toBeNull();
  });

  it('goes ahead of the message typed behind it, as one held message, when it comes to nothing', async () => {
    const over = await loaded();
    over.chat.askFrom('Is that paid?', { ...HOW, clientId: 'page-ask-0001' });
    void over.chat.send('And sick days?');

    await over.answer(0, { status: 200, body: { answer: null, notice: 'limit' } });

    expect(held(over)).toEqual(['held', 'Is that paid?\nAnd sick days?', '14 days a year', ['Leave rules']]);
    expect(over.chat.outcomeOf('page-ask-0001')).toBe('unsent');
  });

  it.each(['feedback', 'access_key'])('stands in the list, not sent, after %s, and the message typed behind it goes by itself', async (state) => {
    const over = await loaded();
    over.chat.askFrom('Is that paid?', { ...HOW, clientId: 'page-ask-0001' });
    void over.chat.send('And sick days?');

    await over.answer(0, { status: 200, body: { state } });

    const { rows, waiting, pending } = over.chat.state;
    expect([rows.map((row) => row.markdown).slice(-2), waiting, pending?.text]).toEqual([['Is that paid?', 'And sick days?'], null, 'And sick days?']);
    expect(over.chat.outcomeOf('page-ask-0001')).toBe('unsent');
  });

  it('stands in the list, not sent, when the message typed behind it quotes something else', async () => {
    const over = await loaded();
    over.chat.askFrom('Is that paid?', { ...HOW, clientId: 'page-ask-0001' });
    over.chat.keep({ reply: { messageId: 2, quote: 'line manager', label: 'Quoting', icon: 'quote' }, pageId: null });
    void over.chat.send('Which one?');

    await over.answer(0, { status: 200, body: { answer: null, notice: 'limit' } });

    const last = over.chat.state.rows.at(-1)!;
    expect([last.markdown, last.local, last.reply]).toEqual(['Is that paid?', true, ON_PAGE]);
    expect([over.chat.state.waiting?.stage, over.chat.state.waiting?.text]).toEqual(['held', 'Which one?']);
    expect(over.chat.outcomeOf('page-ask-0001')).toBe('unsent');
  });

  it('is told of as not sent when the question ahead of it comes to nothing and takes it along', async () => {
    const over = await loaded();
    over.chat.askFrom('When is it due?', { mentions: [PICK] });
    over.chat.askFrom('Is that paid?', { mentions: [PICK], clientId: 'page-ask-0002' });

    await over.answer(0, { status: 200, body: { answer: null, notice: 'limit' } });

    expect(over.chat.state.waiting?.text).toBe('When is it due?\nIs that paid?');
    expect(over.chat.outcomeOf('page-ask-0002')).toBe('unsent');
  });

  it('is held at once, unsent, while the details form is owed and nothing waits', async () => {
    const over = await loaded({ details: true });
    write(over);

    const result = over.chat.askFrom('Is that paid?', { ...HOW, clientId: 'page-ask-0001' });

    expect([result, over.asked()]).toEqual([{ clientId: 'page-ask-0001' }, []]);
    expect(held(over)).toEqual(HELD);
    expect(composer(over)).toEqual(UNTOUCHED);
    expect(over.chat.outcomeOf('page-ask-0001')).toBe('unsent');
  });

  const REFUSED = [
    ['unready', 'a chat that did not load', { rows: 'none' }, () => {}],
    ['limit', 'a day that is used up', { limit: true }, () => {}],
    [
      'details',
      'an owed details form and a message that waits',
      { details: true },
      (over: Loaded) => {
        void over.chat.send('First');
        void over.chat.send('Second');
      },
    ],
    [
      'waiting',
      'a held message ahead of it',
      {},
      async (over: Loaded) => {
        void over.chat.send('First');
        void over.chat.send('Second');
        await over.answer(0, { status: 503, body: {} });
        void over.chat.send('Third', null);
      },
    ],
    [
      'waiting',
      'a waiting follow-up to an answer page',
      {},
      (over: Loaded) => {
        void over.chat.send('First');
        over.chat.keep({ reply: null, pageId: PAGE });
        void over.chat.send('Second');
      },
    ],
    ['unready', 'a recording being finished', {}, (over: Loaded) => over.chat.holdSend()],
    [
      'picks',
      'a waiting message that names all it can',
      {},
      (over: Loaded) => {
        void over.chat.send('First');
        void over.chat.send('Second', undefined, undefined, ['1', '2', '3', '4', '5'].map((id) => ({ kind: 'person' as const, id })));
      },
    ],
  ] as const;

  it.each(REFUSED)('is refused as %s with %s, and nothing changes', async (refused, _, history, before) => {
    const over = await loaded(history);
    await before(over);
    const was = [over.asked(), over.chat.state.waiting, over.chat.state.rows];

    const result = over.chat.askFrom('Is that paid?', HOW);

    expect(result).toEqual({ refused });
    expect([over.asked(), over.chat.state.waiting, over.chat.state.rows]).toEqual(was);
  });

  it('goes alone past a held message, which stays', async () => {
    const over = await loaded();
    void over.chat.send('First');
    void over.chat.send('Second');
    await over.answer(0, { status: 503, body: {} });

    over.chat.askFrom('Is that paid?', HOW);

    expect(over.asked()).toEqual(['First', 'Is that paid?']);
    expect([over.chat.state.waiting?.stage, over.chat.state.waiting?.text]).toEqual(['held', 'Second']);
  });

  it('joins a message that is due and goes with it at once', async () => {
    const over = await loaded({}, () => true);
    void over.chat.send('First');
    void over.chat.send('And sick days?');
    await over.answer(0, stored(20, 'Ask your manager.'));

    over.chat.askFrom('Is that paid?', HOW);

    expect(over.asked()).toEqual(['First', 'And sick days?\nIs that paid?']);
    expect(over.sent[1]![3]).toEqual(ON_PAGE);
  });

  it.each([
    ['a check', (chat: Loaded['chat']) => chat.sync()],
    ['a reload', (chat: Loaded['chat']) => chat.load()],
  ])('is told as answered, never as gone, when %s finds the answer whose reply was lost', async (_, read) => {
    const over = await loaded();
    over.chat.askFrom('Is that paid?', { ...HOW, clientId: 'page-ask-0001' });
    await over.answer(0, { status: 0, body: null });
    const lost = over.chat.outcomeOf('page-ask-0001');
    const told: unknown[] = [];
    over.chat.subscribe(() => told.push(over.chat.outcomeOf('page-ask-0001')));

    over.news.push(...HISTORY, { id: 20, role: 'user', at: '2026-03-10T10:00:20.000Z', markdown: 'Is that paid?', clientId: 'page-ask-0001' }, { id: 21, role: 'rais', at: '2026-03-10T10:00:21.000Z', markdown: 'Yes.', clientId: 'page-ask-0001' });
    await read(over.chat);

    expect([lost, told.includes(null), told.at(-1)]).toEqual(['unsent', false, 'answered']);
  });

  const STORED_ON_PAGE = [
    ...HISTORY,
    { id: 3, role: 'user', at: '2026-03-10T09:20:00.000Z', markdown: 'Is that paid?', mentions: [{ ...PICK, quote: '14 days a year' }] },
    { id: 4, role: 'rais', at: '2026-03-10T09:20:30.000Z', markdown: 'Yes.' },
  ];

  it('keeps its page quote when the answer is asked for once more', async () => {
    const over = await loaded({ rows: STORED_ON_PAGE });

    void over.chat.askAnswerAgain(4);

    expect(over.sent).toEqual([['Is that paid?', 'client-id-1', undefined, ON_PAGE, undefined, undefined, [{ kind: 'page', id: PAGE }]]]);
  });

  it('shows the words of its page under the page name after a reload, with no chip for that page', async () => {
    const page = await openPage('index.html', { serve: { '/api/chat/history': () => ok({ rows: STORED_ON_PAGE, mark: 'm', answering: false }), '/api/chat/changes': () => ok({ mark: 'm' }), '/api/chat/conversations': () => ok({ conversations: [] }) } });

    const quote = page.byId('msgs').querySelector('.qblock')!;

    expect([quote.tagName, quote.querySelector('.q-l')!.textContent, quote.querySelector('.q-t')!.textContent]).toEqual(['BUTTON', 'Leave rules', '14 days a year']);
    expect(page.byId('msgs').querySelectorAll('.mp').map((node) => node.textContent)).toEqual([]);
  });

  it.each([
    ['with its page quote while it still names the page', [PICK], ON_PAGE],
    ['without a quote once the page is taken off it', [], undefined],
  ])('goes from the composer, taken back there, %s', async (_, picks, sentReply) => {
    const over = await loaded();
    void over.chat.send('First');
    over.chat.askFrom('Is that paid?', HOW);
    over.chat.editWaiting();
    await over.answer(0, stored(20, 'Ask your manager.'));

    void over.chat.send('Is that paid?', undefined, undefined, picks);

    expect(over.sent[1]![3]).toEqual(sentReply);
  });
});
