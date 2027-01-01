import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDocument, FakeElement, fire } from '../helpers/fakeDom';
import { stubPageWindow } from '../helpers/miniApp';

// The real chat module booted from its shell on the fake DOM and driven the way a reader does: fetch is stubbed per
// route, timers are fake and the clock only moves when a test moves it.

interface ApiReply {
  status: number;
  body: unknown;
}

interface MountOptions {
  history?: ApiReply;
  send?: Array<ApiReply | Promise<ApiReply>>;
  reduced?: boolean;
}

interface Mounted {
  doc: FakeDocument;
  root: FakeElement;
  msgs: FakeElement;
  stage: FakeElement;
  composer: FakeElement;
  text: FakeElement;
  go: FakeElement;
  requests: Array<{ path: string; body: Record<string, unknown> }>;
  latest: () => FakeElement;
  flush: () => Promise<void>;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};

async function mountChat(options: MountOptions = {}): Promise<Mounted> {
  const doc = new FakeDocument();
  const root = doc.make('div', { id: 'root', class: 'ui vp' });
  const stage = doc.make('div', { id: 'stage', class: 'stage' });
  const header = doc.make('header', { id: 'chathdr', class: 'hdr chathdr' });
  header.appendChild(doc.make('div', { id: 'face', class: 'rface' }));
  root.appendChild(header);
  const msgs = doc.make('div', { id: 'msgs', class: 'msgs' });
  msgs.scrollHeight = 2000;
  msgs.clientHeight = 800;
  stage.appendChild(msgs);
  root.appendChild(stage);
  const composer = doc.make('form', { id: 'composer', class: 'composer' });
  const reply = doc.make('div', { id: 'reply', class: 'replyslot' });
  const note = doc.make('p', { id: 'note', class: 'note' });
  note.setAttribute('hidden', '');
  const pill = doc.make('div', { id: 'pill', class: 'pill' });
  const text = doc.make('textarea', { id: 'text' });
  text.scrollHeight = 24;
  const go = doc.make('button', { id: 'go', class: 'go' });
  go.setAttribute('hidden', '');
  pill.appendChild(text);
  pill.appendChild(go);
  composer.appendChild(doc.make('div', { id: 'waiting', class: 'waitslot' }));
  composer.appendChild(reply);
  composer.appendChild(note);
  const trayslot = doc.make('div', { id: 'trayslot' });
  trayslot.appendChild(doc.make('div', { id: 'tray' }));
  composer.appendChild(trayslot);
  composer.appendChild(pill);
  pill.appendChild(doc.make('button', { id: 'add', type: 'button' }));
  const attach = doc.make('div', { id: 'attach', hidden: '' });
  attach.appendChild(doc.make('button', { type: 'button', 'data-action': 'attach-camera' }));
  attach.appendChild(doc.make('button', { type: 'button', 'data-action': 'task-new', hidden: '' }));
  pill.appendChild(attach);
  pill.appendChild(doc.make('button', { id: 'mic', type: 'button', hidden: '' }));
  const rec = doc.make('div', { id: 'rec', hidden: '' });
  rec.appendChild(doc.make('span', { id: 'rtime' }));
  rec.appendChild(doc.make('span', { id: 'rwave' }));
  rec.appendChild(doc.make('button', { id: 'rsend', type: 'button' }));
  composer.appendChild(rec);
  root.appendChild(composer);
  const announce = doc.make('p', { id: 'announce', class: 'vh' });
  root.appendChild(announce);
  const layer = doc.make('div', { id: 'layer' });
  root.appendChild(layer);
  doc.body.appendChild(root);

  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const sendQueue = [...(options.send ?? [])];
  const fetchStub = async (path: string, init: { body?: string }): Promise<{ status: number; json: () => Promise<unknown> }> => {
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    requests.push({ path, body });
    let reply: ApiReply = { status: 500, body: null };
    if (path === '/api/chat/history') reply = options.history ?? { status: 200, body: { rows: [] } };
    else if (path === '/api/chat/send') {
      const next = sendQueue.shift();
      reply = next === undefined ? { status: 500, body: null } : await next;
    }
    return { status: reply.status, json: () => Promise.resolve(reply.body) };
  };

  const reduced = options.reduced === true;
  vi.stubGlobal('document', doc);
  stubPageWindow();
  vi.stubGlobal('location', { hash: '', assign() {}, replace() {} });
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('HTMLAnchorElement', FakeElement);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion') ? reduced : false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('getComputedStyle', () => ({ maxHeight: '144px' }));
  // Frames and the frame clock run on the fake timers, so a test moves them with the rest of the time.
  vi.stubGlobal('performance', { now: () => Date.now() });
  vi.stubGlobal('navigator', {
    language: 'en-US',
    clipboard: { writeText: () => Promise.resolve() },
  });
  vi.stubGlobal('fetch', fetchStub);

  vi.resetModules();
  await import('../../site/chat/assets/chat.js');
  await flush();
  return {
    doc,
    root,
    msgs,
    stage,
    composer,
    text,
    go,
    requests,
    latest: () => {
      const node = stage.querySelector('.latest');
      if (node === null) throw new Error('no jump-to-latest button');
      return node;
    },
    flush,
  };
}

const HISTORY = [
  { id: 1, role: 'user', at: '2026-03-10T09:12:00.000Z', markdown: 'Who approves leave?' },
  { id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Your line manager approves it.' },
];
const QUESTION = [HISTORY[0]];
const SENTENCE = 'The quick brown fox jumps over the lazy dog.';

const answerBody = (markdown: string, id = 21): ApiReply => ({
  status: 200,
  body: {
    question: { id: 20, at: '2026-03-10T10:00:01.000Z' },
    answer: { id, at: '2026-03-10T10:00:02.000Z', markdown },
  },
});
const UNANSWERED: ApiReply = { status: 200, body: { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: null } };

function held(): { reply: Promise<ApiReply>; answer: (value: ApiReply) => void } {
  let answer: (value: ApiReply) => void = () => undefined;
  const reply = new Promise<ApiReply>((resolve) => {
    answer = resolve;
  });
  return { reply, answer };
}

const mountWith = (rows: unknown[], options: MountOptions = {}): Promise<Mounted> => mountChat({ history: { status: 200, body: { rows } }, ...options });

function submitComposer(env: Mounted, value: string): void {
  env.text.value = value;
  fire(env.text, 'input');
  fire(env.composer, 'submit');
}

/** The reader's list at a position, with the scroll event a browser would send. */
function scrollListTo(env: Mounted, top: number): void {
  env.msgs.scrollTop = top;
  fire(env.msgs, 'scroll');
}

const answerOf = (env: Mounted, id: number): FakeElement => {
  const node = env.msgs.querySelector(`.ai[data-id="${id}"]`);
  if (node === null) throw new Error(`no answer ${id}`);
  return node;
};

/** Answers a question from a list that ends at 1200 px, in a view of 800; the answer makes the list 3000 px high. */
async function mountLongAnswer(): Promise<Mounted> {
  const pending = held();
  const env = await mountWith(QUESTION, { send: [pending.reply] });
  env.msgs.measure = () => (env.msgs.querySelector('.ai[data-id="21"]') === null ? 2000 : 3000);
  submitComposer(env, 'Tell me more');
  await env.flush();
  pending.answer(answerBody(SENTENCE));
  await env.flush();
  return env;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('chat motion: thinking', () => {
  const card = (env: Mounted): FakeElement | null => env.msgs.querySelector('.think');

  it('takes the card and the working mark away after two minutes without news', async () => {
    const env = await mountWith(QUESTION, { send: [held().reply] });
    submitComposer(env, 'When is the meeting?');
    await env.flush();

    await vi.advanceTimersByTimeAsync(119_999);
    expect(card(env)?.getAttribute('aria-label')).toBe('Rais is thinking');
    expect(env.root.classList.contains('thinking')).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    expect(card(env)).toBeNull();
    expect(env.root.classList.contains('thinking')).toBe(false);
  });

  it('folds the steps the answer brings into one closed line above it', async () => {
    const reply = answerBody('Done.');
    const steps = [
      { id: '1', text: 'Read the calendar', state: 'done' },
      { id: '2', text: 'Look up the team', state: 'done' },
      { id: '3', text: 'Read the tasks', state: 'failed', note: 'It did not work.' },
    ];
    const env = await mountWith(QUESTION, { send: [{ status: 200, body: { ...(reply.body as object), steps } }] });
    submitComposer(env, 'What is left?');
    await env.flush();

    const above = answerOf(env, 21).previousElementSibling as FakeElement;
    const head = above.querySelector('.phead') as FakeElement;
    expect(above.getAttribute('class')).toBe('turn quietline');
    expect(head.querySelector('.sum')?.textContent).toBe('3 steps');
    expect(head.getAttribute('aria-label')).toBe('3 steps, 1 failed');
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(env.root.classList.contains('thinking')).toBe(false);
  });
});

describe('chat motion: live answer under reduced motion', () => {
  it('cross-fades a live answer once with no per-word motion under reduced motion', async () => {
    const env = await mountWith(QUESTION, { send: [answerBody(SENTENCE)], reduced: true });
    submitComposer(env, 'Tell me more');
    await env.flush();

    const live = answerOf(env, 21);
    expect(live.classList.contains('rev')).toBe(true);
    expect(live.classList.contains('rv')).toBe(false);
    expect(live.querySelectorAll('.w, .rb')).toEqual([]);
    expect(live.textContent).toBe(SENTENCE);
  });
});

describe('chat motion: following a long answer', () => {
  it('starts where the answer begins and reaches its end once the words are in', async () => {
    const env = await mountLongAnswer();
    expect(env.msgs.scrollTop).toBe(1200);
    expect(env.latest().classList.contains('on')).toBe(false);

    await vi.advanceTimersByTimeAsync(2000);

    expect(env.msgs.scrollTop).toBe(2200);
  });

  it.each([
    ['a finger goes down on the list', 'pointerdown', {}],
    ['the wheel turns, before the list has moved', 'wheel', { deltaY: -10 }],
    ['a page key is pressed', 'keydown', { key: 'PageUp' }],
    ['Space is pressed', 'keydown', { key: ' ' }],
  ])('stops walking and shows the answer in full when %s', async (_name, type, event) => {
    const env = await mountLongAnswer();

    fire(env.msgs, type, event);
    expect(answerOf(env, 21).classList.contains('rv')).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);

    expect(env.msgs.scrollTop).toBe(1200);
    expect(env.latest().classList.contains('on')).toBe(true);
  });

  it('does not pull the reader back after a scroll up during the reveal', async () => {
    const env = await mountLongAnswer();

    scrollListTo(env, 500);
    await vi.advanceTimersByTimeAsync(2000);

    expect(env.msgs.scrollTop).toBe(500);
    expect(answerOf(env, 21).classList.contains('rv')).toBe(false);
  });

  it('does not pull a reader who had already scrolled up down to the answer', async () => {
    const pending = held();
    const env = await mountWith(QUESTION, { send: [pending.reply] });
    submitComposer(env, 'Tell me more');
    await env.flush();
    scrollListTo(env, 100);

    pending.answer(answerBody(SENTENCE));
    await env.flush();
    await vi.advanceTimersByTimeAsync(2000);

    expect(env.msgs.scrollTop).toBe(100);
  });
});

describe('chat motion: jump to latest', () => {
  it('shows the button only when the newest message is more than one screen below', async () => {
    const env = await mountWith(HISTORY);
    const button = env.latest();
    expect(button.classList.contains('on')).toBe(false);

    scrollListTo(env, 400);
    expect(button.classList.contains('on')).toBe(false);
    scrollListTo(env, 399);
    expect(button.classList.contains('on')).toBe(true);
    scrollListTo(env, 1200);
    expect(button.classList.contains('on')).toBe(false);
  });

  it('goes to the newest message when tapped', async () => {
    const env = await mountWith(HISTORY);
    scrollListTo(env, 100);

    fire(env.latest(), 'click');
    await vi.advanceTimersByTimeAsync(400);

    expect(env.msgs.scrollTop).toBe(1200);
    expect(env.latest().classList.contains('on')).toBe(false);
  });

  it('hands its focus to the newest answer when it goes away', async () => {
    const env = await mountWith(HISTORY);
    scrollListTo(env, 100);
    env.latest().focus();

    fire(env.latest(), 'click');

    expect([env.doc.activeElement.className, env.doc.activeElement.dataset.id]).toEqual(['ai', '2']);
  });

  it('marks an answer that landed off screen with a dot until the reader has been at the end', async () => {
    const pending = held();
    const env = await mountWith(QUESTION, { send: [pending.reply] });
    submitComposer(env, 'Tell me more');
    await env.flush();
    scrollListTo(env, 100);
    expect(env.latest().classList.contains('unread')).toBe(false);

    pending.answer(answerBody(SENTENCE));
    await env.flush();

    expect(env.latest().classList.contains('on')).toBe(true);
    expect(env.latest().classList.contains('unread')).toBe(true);

    scrollListTo(env, 1200);
    scrollListTo(env, 100);

    expect(env.latest().classList.contains('unread')).toBe(false);
  });
});

describe('chat motion: composer and copy', () => {
  it('shows the send button only while there is something to send', async () => {
    const env = await mountWith(QUESTION);
    expect(env.go.classList.contains('on')).toBe(false);

    env.text.value = 'Hello';
    fire(env.text, 'input');
    expect(env.go.classList.contains('on')).toBe(true);
    expect(env.go.hasAttribute('hidden')).toBe(false);

    env.text.value = '  ';
    fire(env.text, 'input');
    expect(env.go.classList.contains('on')).toBe(false);
  });

  it('leaves the field empty and focused after the send button is used', async () => {
    const env = await mountWith(QUESTION, { send: [UNANSWERED] });
    env.text.value = 'Hello';
    fire(env.text, 'input');
    env.go.focus();

    fire(env.composer, 'submit');
    await env.flush();

    expect(env.text.value).toBe('');
    expect(env.doc.activeElement.id).toBe('text');
    expect(env.go.classList.contains('on')).toBe(false);
  });

  it('grows the field with its text up to the cap', async () => {
    const env = await mountWith(QUESTION);

    env.text.scrollHeight = 72;
    fire(env.text, 'input');
    expect(env.text.style.height).toBe('72px');

    env.text.scrollHeight = 400;
    fire(env.text, 'input');
    expect(env.text.style.height).toBe('144px');
  });

  it('shows a check on Copy and the copy icon again after 1500 ms', async () => {
    const env = await mountWith(HISTORY);
    const pair = (): FakeElement => env.msgs.querySelector('[data-action="copy"][data-id="2"]')?.querySelector('.icw') as FakeElement;
    fire(env.msgs.querySelector('[data-action="copy"][data-id="2"]') as FakeElement, 'click');
    await env.flush();

    await vi.advanceTimersByTimeAsync(1499);
    expect(pair().classList.contains('on')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(pair().classList.contains('on')).toBe(false);
  });
});

const find = (env: Mounted, selector: string): FakeElement => {
  const node = env.msgs.querySelector(selector);
  if (node === null) throw new Error(`nothing matches ${selector}`);
  return node;
};

async function openMenu(env: Mounted, id: number): Promise<FakeElement> {
  const button = (): FakeElement => find(env, `[data-action="more"][data-id="${id}"]`);
  button().focus();
  fire(button(), 'click');
  await env.flush();
  // The list is drawn again when the menu opens, so this is the button that is on the page now.
  return button();
}

const menuOpen = (env: Mounted): boolean => env.msgs.querySelector('.moremenu') !== null;

/** A Tab key press: the key event first, then the browser moves focus, then whatever was queued runs. */
async function pressTab(env: Mounted, to: FakeElement, shiftKey = false): Promise<void> {
  fire(env.doc.activeElement, 'keydown', { key: 'Tab', shiftKey });
  to.focus();
  await vi.advanceTimersByTimeAsync(0);
}

const TWO_TURNS = [...HISTORY, { ...HISTORY[0], id: 3 }, { ...HISTORY[1], id: 4 }];

describe('chat keyboard: leaving the More menu', () => {
  it('closes the menu when Tab moves on and leaves focus where it was heading', async () => {
    const env = await mountWith(TWO_TURNS);
    const more = await openMenu(env, 2);
    const next = find(env, '.me[data-id="3"]');

    await pressTab(env, next);

    expect([menuOpen(env), more.getAttribute('aria-expanded'), env.doc.activeElement === next]).toEqual([false, 'false', true]);
  });

  it('keeps the menu open while Tab moves between the More button and its items', async () => {
    const env = await mountWith(HISTORY);
    const more = await openMenu(env, 2);

    await pressTab(env, more, true);
    expect([menuOpen(env), more.getAttribute('aria-expanded')]).toEqual([true, 'true']);

    await pressTab(env, find(env, '.moremenu').querySelector('button') as FakeElement);
    expect([menuOpen(env), more.getAttribute('aria-expanded')]).toEqual([true, 'true']);
  });
});

describe('chat clicks while the More menu is open', () => {
  it('copies the answer and closes the menu on Copy', async () => {
    const env = await mountWith(HISTORY);
    await openMenu(env, 2);

    fire(find(env, '[data-action="copy"][data-id="2"]'), 'click');
    await env.flush();

    expect([menuOpen(env), find(env, '[data-action="copy"][data-id="2"]').querySelector('.icw')?.classList.contains('on')]).toEqual([false, true]);
  });

  it('opens the reply bar and closes the menu on Reply', async () => {
    const env = await mountWith(HISTORY);
    await openMenu(env, 2);

    fire(find(env, '[data-action="reply"][data-id="2"]'), 'click');

    expect([menuOpen(env), env.composer.querySelector('.rb-t')?.textContent]).toEqual([false, 'Your line manager approves it.']);
  });

  it('boxes the quoted words for a while where the browser cannot highlight them, and closes the menu on a quote', async () => {
    const env = await mountWith([...HISTORY, { ...HISTORY[0], id: 3, reply: { messageId: 2, quote: 'line manager' } }, { ...HISTORY[1], id: 4 }]);
    await openMenu(env, 4);
    const lines = [{ left: 20, top: 120, width: 60, height: 27 }, { left: 0, top: 147, width: 45, height: 27 }];
    Object.assign(env.doc, { createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => lines, getBoundingClientRect: () => ({ top: 120, height: 54 }) }) });
    const answer = answerOf(env, 2);
    const drawn = () => env.msgs.parentElement!.querySelectorAll('.quotemarks i').map((box) => {
      const at = box.style as unknown as Record<'left' | 'top' | 'width' | 'height', string>;
      return [at.left, at.top, at.width, at.height];
    });

    fire(find(env, '[data-action="quote-jump"]'), 'click');

    expect([menuOpen(env), answer.classList.contains('hl'), answer.querySelectorAll('i').length, drawn()]).toEqual([
      false,
      false,
      0,
      [['20px', '120px', '60px', '27px'], ['0px', '147px', '45px', '27px']],
    ]);
    await vi.advanceTimersByTimeAsync(1800);
    expect(drawn()).toEqual([]);
  });

  it.each([
    ['the keyboard', 0, 'text'],
    ['a tap', 1, ''],
  ])('leaves the focus where it belongs after Try again by %s', async (_name, detail, focus) => {
    const env = await mountWith(HISTORY, { send: [{ status: 500, body: null }, held().reply] });
    submitComposer(env, 'Tell me more');
    await env.flush();
    const button = find(env, '[data-action="retry"]');
    button.focus();

    fire(button, 'click', { detail });
    await env.flush();

    expect(env.msgs.querySelector('[data-action="retry"]')).toBeNull();
    expect(env.doc.activeElement.id).toBe(focus);
  });

  it('closes the menu on a tap on a message bubble', async () => {
    const env = await mountWith(TWO_TURNS);
    await openMenu(env, 4);

    fire(answerOf(env, 2), 'click');

    expect(menuOpen(env)).toBe(false);
  });
});

describe('chat keyboard: the newest answer', () => {
  it('is no Tab stop, nor is an older one, and leaves Space to the list', async () => {
    const env = await mountWith(TWO_TURNS);
    let prevented = false;

    fire(answerOf(env, 4), 'keydown', { key: ' ', preventDefault: () => (prevented = true) });

    expect([answerOf(env, 2).tabIndex, answerOf(env, 4).tabIndex, answerOf(env, 4).getAttribute('data-action'), prevented]).toEqual([-1, -1, null, false]);
  });
});

describe('chat at the daily limit', () => {
  it('opens no reply bar from Reply', async () => {
    const env = await mountChat({ history: { status: 200, body: { rows: HISTORY, limit: true } } });

    fire(find(env, '[data-action="reply"][data-id="2"]'), 'click');

    expect(env.composer.querySelector('.replybar')).toBe(null);
  });
});
