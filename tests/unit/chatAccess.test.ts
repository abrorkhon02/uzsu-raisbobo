import { afterEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// What a keyboard, Telegram's Back and a screen reader get on the chat page: the real shell and module, with a server,
// a microphone and an upload request that are stand-ins.

const PAGE = 'Abcd1234Efgh5678Ijkl_-';
const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const DOWN: Reply = { status: 500, body: null };
const row = (id: number, role: 'user' | 'rais', markdown: string, more: Record<string, unknown> = {}) => ({ id, role, at: new Date(Date.UTC(2026, 2, 10, 9, 0, id)).toISOString(), markdown, ...more });
const budget = { id: 'c1', kind: 'chat', title: 'Budget', at: '2026-03-10T09:00:00.000Z' };
const fees = { id: 't1', kind: 'thread', title: 'Stall fees', at: '2026-03-10T08:30:00.000Z', parent: 'main', pageId: PAGE, messageId: 2, messages: 2 };

function held() {
  let finish!: (reply: Reply) => void;
  const reply = new Promise<Reply>((resolve) => (finish = resolve));
  return {
    reply,
    async finish(value: Reply): Promise<void> {
      finish(value);
      await flush();
    },
  };
}

function server() {
  const state = {
    conversations: [budget, fees] as Array<Record<string, unknown>>,
    history: (body: Record<string, unknown>): Reply | Promise<Reply> => {
      const id = (body.conversation as string | undefined) ?? 'main';
      const rows = id === 'main' ? [row(1, 'user', 'Who has the keys?'), row(2, 'rais', 'Rustam has them.', { pageId: PAGE })] : [row(21, 'user', 'How much?'), row(22, 'rais', 'Forty euros.')];
      const conversation = state.conversations.find((item) => item.id === id);
      return ok({ rows, mark: 'm', answering: false, ...(conversation === undefined ? {} : { conversation }) });
    },
    send: (): Reply | Promise<Reply> => DOWN,
    remove: (): Reply | Promise<Reply> => ok(),
    rename: (): Reply | Promise<Reply> => DOWN,
  };
  const serve = {
    '/api/chat/history': (body: Record<string, unknown>) => state.history(body),
    '/api/chat/send': () => state.send(),
    '/api/chat/delete': () => state.remove(),
    '/api/chat/remove': () => ok({ removed: [] }),
    '/api/chat/restore': () => ok(),
    '/api/chat/rename': () => state.rename(),
    '/api/chat/changes': () => ok({ mark: 'm' }),
    '/api/chat/conversations': () => ok({ conversations: state.conversations }),
    '/api/chat/targets': () => ok([{ chatId: -1001, title: 'Berlin Team' }]),
    '/api/chat/unload': () => ok({ state: 'unloaded' }),
    [`/api/answers/${PAGE}`]: () => ok({ question: 'Keys', createdAt: '2026-03-02T10:00:00.000Z', markdown: 'Rustam has them.' }),
  };
  return Object.assign(state, { serve });
}

/** An upload that stays on its way. */
class FakeXhr {
  upload = {};
  open(): void {}
  setRequestHeader(): void {}
  send(): void {}
  abort(): void {}
}

class FakeRecorder {
  static isTypeSupported = (): boolean => true;
  state = 'inactive';
  start(): void {
    this.state = 'recording';
  }
  stop(): void {
    this.state = 'inactive';
  }
}
const microphone = { mediaDevices: { getUserMedia: () => Promise.resolve({ getTracks: () => [{ addEventListener() {}, stop() {} }] }) } };

async function open(world = server()) {
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  const page = await openPage('index.html', { serve: world.serve, navigator: microphone });
  const back = { shown: false };
  const confirmations: boolean[] = [];
  const webApp = (globalThis as unknown as { Telegram: { WebApp: { BackButton: object } } }).Telegram.WebApp;
  Object.assign(webApp.BackButton, { show: () => (back.shown = true), hide: () => (back.shown = false) });
  Object.assign(webApp, { enableClosingConfirmation: () => confirmations.push(true), disableClosingConfirmation: () => confirmations.push(false) });
  return Object.assign(page, { button: back, confirmations });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Every line written to the live region from here on, in order. */
function lines(page: Page): string[] {
  const written: string[] = [];
  Object.defineProperty(page.byId('announce'), 'textContent', { set: (value: string) => written.push(value), get: () => written.at(-1) ?? '' });
  return written;
}
const msgs = (page: Page): FakeElement => page.byId('msgs');
const header = (page: Page): string => (page.byId('who').hidden ? page.byId('chattl').textContent : page.byId('who').textContent.trim());
const press = async (page: Page, key: string, more: Record<string, unknown> = {}): Promise<void> => {
  fire(page.doc.activeElement, 'keydown', { key, ...more });
  await flush();
};
/** A control used with the keyboard: it has the focus, and its click has no count of taps. */
const enter = async (page: Page, element: FakeElement): Promise<void> => {
  element.focus();
  fire(element, 'click', { detail: 0 });
  await flush();
};
const focused = (page: Page): Array<string | null> => {
  const element = page.doc.activeElement;
  return [element.getAttribute('data-nav') ?? element.getAttribute('data-action'), element.getAttribute('data-id') ?? element.getAttribute('data-key')];
};
const menuRow = (page: Page, title: string): FakeElement =>
  page
    .byId('drawer')
    .querySelectorAll('.trow')
    .find((node) => node.querySelector('.rt')?.textContent === title)!;
async function goTo(page: Page, title: string): Promise<void> {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('[data-nav="open"]', menuRow(page, title)));
}
async function goToMain(page: Page): Promise<void> {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('[data-nav="main"]', page.byId('drawer')));
}
async function openThread(page: Page): Promise<void> {
  await page.click(msgs(page).querySelector('.tline')!);
}
async function ask(page: Page, words: string): Promise<void> {
  await page.type(page.byId('text'), words);
  await page.click(page.byId('go'));
}
const openMore = (page: Page, id: number) => page.click(page.find(`[data-action="more"][data-id="${id}"]`, msgs(page)));
async function deleteMessage(page: Page, id: number): Promise<void> {
  await openMore(page, id);
  await enter(page, page.find(`[data-action="delete"][data-id="${id}"]`, msgs(page)));
}
/** The keyboard's way to delete through the title of the chat on screen. */
async function deleteByTitle(page: Page): Promise<void> {
  await enter(page, page.find('[data-nav="titlemenu"]', page.byId('chattl')));
  await enter(page, page.find('[data-nav="delete"]', page.byId('navpop')));
}
const undo = (page: Page) => enter(page, page.find('[data-nav="undo"]', page.byId('toastw')));
async function choose(page: Page, ...files: Array<{ name: string; type: string }>): Promise<void> {
  const input = page.byId('pick-file');
  Object.assign(input, { files: files.map((file) => ({ ...file, size: 2048 })) });
  fire(input, 'change');
  await flush();
}
const archive = { name: 'old.zip', type: 'application/zip' };
const notes = { name: 'plan.txt', type: 'text/plain' };

describe('Escape', () => {
  it('leads from a thread to where Telegram Back leads', async () => {
    const page = await open();
    await openThread(page);
    const inside = header(page);

    await press(page, 'Escape');

    expect([inside.startsWith('Thread'), header(page)]).toEqual([true, 'Rais']);
  });

  it('stays in a separate chat', async () => {
    const page = await open();
    await goTo(page, 'Budget');

    await press(page, 'Escape');

    expect(header(page)).toBe('Budget');
  });

  it('gives the focus back to the button a rename was opened from', async () => {
    const page = await open();
    await page.click(page.byId('menubtn'));
    await enter(page, page.find('[data-nav="rowmenu"]', menuRow(page, 'Budget')));
    await enter(page, page.find('[data-nav="rename"]', page.byId('navpop')));
    const editing = (page.doc.activeElement).className;

    await press(page, 'Escape');

    expect([editing, focused(page)]).toEqual(['rin', ['rowmenu', menuRow(page, 'Budget').getAttribute('data-row')]]);
  });
});

describe('a recording', () => {
  it('has Telegram ask before closing for as long as it runs', async () => {
    const page = await open();
    await page.click(page.byId('mic'));
    // The microphone is asked for one frame after the tap.
    await vi.waitFor(() => expect(page.confirmations).toEqual([true]));
    await press(page, 'Escape');
    const during = [...page.confirmations];

    await page.click(page.find('[data-action="voice-cancel"]'));

    expect([during, page.confirmations]).toEqual([[true], [true, false]]);
  });

  it('keeps going when Telegram Back closes the menu open during it, and at the next Back, which leaves no thread', async () => {
    const page = await open();
    await openThread(page);
    const inside = header(page);
    await page.click(page.byId('mic'));
    // Telegram asks before closing from the moment the microphone runs until it stops.
    await vi.waitFor(() => expect(page.confirmations).toEqual([true]));
    await openMore(page, 22);
    const seen = () => [msgs(page).querySelectorAll('.moremenu').length, page.byId('rec').hidden, page.confirmations.length, header(page) === inside];
    const steps = [seen()];

    for (let step = 0; step < 2; step += 1) {
      await page.back();
      steps.push(seen());
    }

    expect(steps).toEqual([
      [1, false, 1, true],
      [0, false, 1, true],
      [0, false, 1, true],
    ]);
  });
});

describe('the plus menu', () => {
  it('calls up Telegram Back in a separate chat, which closes it', async () => {
    const page = await open();
    await goTo(page, 'Budget');
    const before = page.button.shown;
    await page.click(page.byId('add'));
    const during = page.button.shown;

    await page.back();

    expect([before, during, page.byId('add').getAttribute('aria-expanded'), page.button.shown]).toEqual([false, true, 'false', false]);
  });
});

describe('the post sheet', () => {
  async function openSheet(page: Page): Promise<void> {
    await openMore(page, 2);
    await page.click(page.find('[data-action="post-open"]', msgs(page)));
  }
  const behind = (page: Page) => [page.find('.hdr').inert, page.byId('stage').inert, page.byId('composer').inert];

  it('keeps Tab and Shift+Tab inside itself', async () => {
    const page = await open();
    await openSheet(page);
    const inside = page.byId('layer').querySelector('.sheet')!.querySelectorAll('button, [tabindex="0"]').filter((node) => !node.disabled);
    inside.at(-1)!.focus();

    await press(page, 'Tab');
    const forward = page.doc.activeElement === inside[0];
    await press(page, 'Tab', { shiftKey: true });

    expect([inside.length > 1, forward, page.doc.activeElement === inside.at(-1)]).toEqual([true, true, true]);
  });

  it('makes the page behind it inert until it closes', async () => {
    const page = await open();
    await openSheet(page);
    const during = behind(page);

    await press(page, 'Escape');

    expect([during, behind(page)]).toEqual([
      [true, true, true],
      [false, false, false],
    ]);
  });
});

describe('the focus after an Undo by keyboard', () => {
  it('goes to the More button of the restored message', async () => {
    const page = await open();
    await deleteMessage(page, 2);

    await undo(page);

    expect(focused(page)).toEqual(['more', '2']);
  });

  it('goes to the menu row of the restored chat', async () => {
    const page = await open();
    await page.click(page.byId('menubtn'));
    await enter(page, page.find('[data-nav="rowmenu"]', menuRow(page, 'Budget')));
    await enter(page, page.find('[data-nav="delete"]', page.byId('navpop')));
    const key = () => menuRow(page, 'Budget').getAttribute('data-row');

    await undo(page);

    expect(focused(page)).toEqual(['open', key()]);
  });
});

describe('a delete of a chat that fails', () => {
  it('puts the reader back in that chat, with the focus on its title button', async () => {
    const world = server();
    const gone = held();
    world.remove = () => gone.reply;
    const page = await open(world);
    await goTo(page, 'Budget');
    await deleteByTitle(page);
    const meanwhile = header(page);

    await gone.finish(DOWN);

    expect([meanwhile, header(page), focused(page)[0]]).toEqual(['Rais', 'Budget', 'titlemenu']);
  });

  it('is told in one line, with nothing about a delete before it', async () => {
    const world = server();
    world.remove = () => DOWN;
    const page = await open(world);
    await goTo(page, 'Budget');
    const written = lines(page);

    await deleteByTitle(page);

    expect(written).toEqual(['Couldn’t delete. Try again.']);
  });
});

describe('the live region', () => {
  it('says Restored after an Undo', async () => {
    const page = await open();
    await deleteMessage(page, 2);
    const written = lines(page);

    await undo(page);

    expect(written).toEqual(['Restored']);
  });

  it('says once that a message was not sent', async () => {
    const page = await open();
    const written = lines(page);

    await ask(page, 'Is the hall free?');

    expect(written).toEqual(['Couldn’t send. Try again.']);
  });

  it('names the chat a new reply came to', async () => {
    const world = server();
    const answer = held();
    world.send = () => answer.reply;
    const page = await open(world);
    await goTo(page, 'Budget');
    await ask(page, 'And the hall?');
    await goToMain(page);
    const written = lines(page);

    await answer.finish(ok({ question: { id: 30, at: '2026-03-10T12:00:01.000Z' }, answer: { id: 31, at: '2026-03-10T12:00:02.000Z', markdown: 'Free.' } }));

    expect(written).toEqual(['New reply in Budget']);
  });

  it('says Loading chat once while the chat on screen draws again', async () => {
    const world = server();
    const read = world.history;
    world.history = (body) => (body.conversation === 'c1' ? new Promise<Reply>(() => {}) : read(body));
    const page = await open(world);
    const written = lines(page);
    await goTo(page, 'Budget');
    // A rename that fails puts a note under the chat, which draws it again while it is still being read.
    await enter(page, page.find('[data-nav="titlemenu"]', page.byId('chattl')));
    await enter(page, page.find('[data-nav="rename"]', page.byId('navpop')));
    page.find('.rin', page.byId('chattl')).value = 'Money';

    await page.click(page.byId('renok'));

    expect([written, msgs(page).querySelectorAll('[role="status"]').length]).toEqual([['Loading chat', 'Couldn’t rename. Try again.'], 0]);
  });

  it('is the only one while a note and a refused file are on screen', async () => {
    const world = server();
    world.remove = () => DOWN;
    const page = await open(world);
    await goTo(page, 'Budget');
    await deleteByTitle(page);

    await choose(page, archive);

    const regions = page.doc.body.querySelectorAll('[aria-live], [role="status"], [role="alert"]');
    expect([page.byId('note').hidden, page.byId('tray').querySelectorAll('.pend').length, regions.map((node) => node.id)]).toEqual([false, 1, ['announce']]);
  });

  it('says once that a thread is loading', async () => {
    const world = server();
    const read = world.history;
    world.history = (body) => (body.conversation === 't1' ? new Promise<Reply>(() => {}) : read(body));
    world.serve[`/api/answers/${PAGE}`] = () => new Promise<Reply>(() => {}) as unknown as Reply;
    const page = await open(world);
    const written = lines(page);
    await openThread(page);
    await enter(page, page.byId('thdots'));
    await enter(page, page.find('[data-nav="rename"]', page.byId('navpop')));
    page.find('.rin', page.byId('chattl')).value = 'Money';

    await page.click(page.byId('renok'));

    expect([written, msgs(page).querySelectorAll('[role="status"]').length]).toEqual([['Loading thread', 'Couldn’t rename. Try again.'], 0]);
  });

  it('says a refused file and its reason once', async () => {
    const page = await open();
    const written = lines(page);
    await choose(page, archive);
    await goTo(page, 'Budget');

    await goToMain(page);

    expect(written.filter((line) => line.startsWith('old.zip'))).toEqual(['old.zip. Can’t open archives']);
  });

  it('keeps the refusal as the line when other files of the same choice start to upload', async () => {
    const page = await open();
    const written = lines(page);

    await choose(page, archive, notes);

    expect(written).toEqual(['Uploading plan.txt', 'old.zip. Can’t open archives']);
  });
});

describe('a thread in the menu', () => {
  it('is named as a thread to a screen reader, on its row and on its button', async () => {
    const page = await open();

    await page.click(page.byId('menubtn'));

    const entry = menuRow(page, 'Stall fees');
    expect([entry.querySelector('.vh')?.textContent, entry.querySelector('.rowx')!.getAttribute('aria-label')]).toEqual(['Thread: ', 'Rename or delete Thread: Stall fees']);
  });
});
