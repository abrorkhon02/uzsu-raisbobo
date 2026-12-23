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
  clipboard?: boolean;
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
    clipboard: options.clipboard === false ? undefined : { writeText: () => Promise.resolve() },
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
const delayOf = (node: FakeElement): number => Number.parseFloat(node.style.getPropertyValue('--rd'));

/** Answers a question from a list that ends at 1200 px, in a view of 800; the answer makes the list `height` high. */
async function mountLongAnswer(height = 3000): Promise<Mounted> {
  const pending = held();
  const env = await mountWith(QUESTION, { send: [pending.reply] });
  env.msgs.measure = () => (env.msgs.querySelector('.ai[data-id="21"]') === null ? 2000 : height);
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

  it('takes the card and the header bob away after two minutes without news', async () => {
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

  it('keeps the same card when the pending chat is drawn again', async () => {
    const env = await mountWith(HISTORY, { send: [held().reply] });
    submitComposer(env, 'When is the meeting?');
    await env.flush();
    const first = card(env);

    fire(env.msgs.querySelector('.me[data-id="1"]') as FakeElement, 'click');
    await env.flush();

    expect(env.msgs.querySelector('.me[data-id="1"]')?.querySelector('.pick')?.getAttribute('aria-label')).toBe('Message actions');
    expect(card(env)).toBe(first);
    expect(first).not.toBeNull();
  });

  it('takes the card away when an answer without steps lands', async () => {
    const pending = held();
    const env = await mountWith(QUESTION, { send: [pending.reply] });
    submitComposer(env, 'When is the meeting?');
    await env.flush();

    pending.answer(answerBody('Done.'));
    await env.flush();

    expect(env.msgs.querySelectorAll('.turn')).toEqual([]);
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

describe('chat motion: live answer reveal', () => {
  it('reveals an answer that arrives while the chat is open, word by word in reading order', async () => {
    const env = await mountWith(QUESTION, { send: [answerBody('One two three.')] });
    submitComposer(env, 'Tell me more');
    await env.flush();

    const words = answerOf(env, 21).querySelectorAll('.w');
    expect(answerOf(env, 21).classList.contains('rv')).toBe(true);
    expect(words.map((word) => word.textContent)).toEqual(['One', 'two', 'three.']);
    expect(words.map(delayOf)).toEqual([0, 22, 44]);
  });

  it('shows the stored history at once', async () => {
    const env = await mountWith(HISTORY);

    expect(answerOf(env, 2).classList.contains('rv')).toBe(false);
    expect(answerOf(env, 2).querySelectorAll('.w')).toEqual([]);
  });

  it('lifts list items one after another and shows a code block in one piece', async () => {
    const env = await mountWith(QUESTION, { send: [answerBody('- first item\n- second item\n\n```\nnpm run build\n```')] });
    submitComposer(env, 'How?');
    await env.flush();

    const live = answerOf(env, 21);
    const items = live.querySelectorAll('li');
    const code = live.querySelector('pre') as FakeElement;
    expect(items.map((item) => item.classList.contains('rb'))).toEqual([true, true]);
    expect(code.classList.contains('rb')).toBe(true);
    expect(code.querySelectorAll('.w')).toEqual([]);
    expect(delayOf(items[0] as FakeElement)).toBe(0);
    expect(delayOf(items[1] as FakeElement)).toBe(44);
    expect(delayOf(code)).toBe(88);
  });

  it('keeps the whole answer text in the page from the first frame', async () => {
    const text = 'Every word of this answer is present before its turn to fade in.';
    const env = await mountWith(QUESTION, { send: [answerBody(text)] });
    submitComposer(env, 'Tell me more');
    await env.flush();

    expect(answerOf(env, 21).classList.contains('rv')).toBe(true);
    expect(answerOf(env, 21).textContent).toBe(text);
  });

  it('ends the reveal of a 300 word answer after 1.2 seconds', async () => {
    const words = Array.from({ length: 300 }, (_unused, at) => `word${at + 1}`);
    const env = await mountWith(QUESTION, { send: [answerBody(words.join(' '))] });
    submitComposer(env, 'Tell me everything');
    await env.flush();
    const live = answerOf(env, 21);
    const delays = live.querySelectorAll('.w').map(delayOf);
    expect(delays).toHaveLength(300);
    expect(Math.max(...delays)).toBe(980);

    await vi.advanceTimersByTimeAsync(1199);
    expect(live.classList.contains('rv')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(live.classList.contains('rv')).toBe(false);
  });

  it('finishes the reveal at once when the answer is tapped', async () => {
    const env = await mountWith(QUESTION, { send: [answerBody(SENTENCE)] });
    submitComposer(env, 'Tell me more');
    await env.flush();
    const live = answerOf(env, 21);
    expect(live.classList.contains('rv')).toBe(true);

    fire(live.querySelector('.w') as FakeElement, 'click');

    expect(live.classList.contains('rv')).toBe(false);
  });

  it('finishes the reveal at once when the reader scrolls up', async () => {
    const env = await mountWith(QUESTION, { send: [answerBody(SENTENCE)] });
    submitComposer(env, 'Tell me more');
    await env.flush();
    const live = answerOf(env, 21);
    expect(live.classList.contains('rv')).toBe(true);

    scrollListTo(env, 1000);

    expect(live.classList.contains('rv')).toBe(false);
  });

  it('shows the earlier answer in full as soon as another message is sent', async () => {
    const env = await mountWith(QUESTION, { send: [answerBody(SENTENCE), held().reply] });
    submitComposer(env, 'Tell me more');
    await env.flush();
    expect(answerOf(env, 21).classList.contains('rv')).toBe(true);

    submitComposer(env, 'Another question');

    expect(answerOf(env, 21).classList.contains('rv')).toBe(false);
    expect(answerOf(env, 21).textContent).toBe(SENTENCE);
  });

  it('brings a link in as one piece, so none of it shows before its first word', async () => {
    const env = await mountWith(QUESTION, { send: [answerBody('Read [the room guide](https://example.com/guide) today.')] });
    submitComposer(env, 'How?');
    await env.flush();

    const anchor = answerOf(env, 21).querySelector('a') as FakeElement;
    expect([anchor.classList.contains('w'), delayOf(anchor), anchor.textContent]).toEqual([true, 22, 'the room guide']);
    expect(anchor.querySelectorAll('.w')).toEqual([]);
  });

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
    ['is at the end at once for an answer that needs half the view', 2400, 1600],
    ['walks down to an answer that needs one pixel more', 2401, 1200],
  ])('%s', async (_name, height, top) => {
    const env = await mountLongAnswer(height);

    expect(answerOf(env, 21).querySelectorAll('.w')).not.toEqual([]);
    expect(env.msgs.scrollTop).toBe(top);
    await vi.advanceTimersByTimeAsync(2000);
    expect(env.msgs.scrollTop).toBe(height - 800);
  });

  it('leaves the list where a finger put it down and shows the answer in full', async () => {
    const env = await mountLongAnswer();

    fire(env.msgs, 'pointerdown');
    expect(answerOf(env, 21).classList.contains('rv')).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);

    expect(env.msgs.scrollTop).toBe(1200);
    expect(env.latest().classList.contains('on')).toBe(true);
  });

  it.each([-10, 10])('stops walking on a wheel event of %i px, before the list has moved', async (deltaY) => {
    const env = await mountLongAnswer();

    fire(env.msgs, 'wheel', { deltaY });
    expect(answerOf(env, 21).classList.contains('rv')).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);

    expect(env.msgs.scrollTop).toBe(1200);
  });

  it.each(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])('stops walking when "%s" is pressed on the list', async (key) => {
    const env = await mountLongAnswer();

    fire(env.msgs, 'keydown', { key });
    expect(answerOf(env, 21).classList.contains('rv')).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);

    expect(env.msgs.scrollTop).toBe(1200);
  });

  it('stops walking when a scroll key is pressed with nothing focused', async () => {
    const env = await mountLongAnswer();

    fire(env.doc.body, 'keydown', { key: 'PageUp' });
    await vi.advanceTimersByTimeAsync(2000);

    expect(env.msgs.scrollTop).toBe(1200);
  });

  it('keeps walking while the caret keys move through the composer', async () => {
    const env = await mountLongAnswer();

    fire(env.text, 'keydown', { key: 'ArrowUp' });
    expect(answerOf(env, 21).classList.contains('rv')).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);

    expect(env.msgs.scrollTop).toBe(2200);
  });

  it.each(['wheel', 'pointerdown', 'keydown'])('lets a %s event stop the closing scroll to the end part way', async (type) => {
    const env = await mountLongAnswer();
    await vi.advanceTimersByTimeAsync(500);
    const reached = env.msgs.scrollTop;
    expect(reached).toBeGreaterThan(1200);
    expect(reached).toBeLessThan(2200);

    fire(env.msgs, type, { key: 'ArrowUp' });
    await vi.advanceTimersByTimeAsync(2000);

    expect(env.msgs.scrollTop).toBe(reached);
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

  it('retires the arrow beside the newest question while the button is up', async () => {
    const env = await mountWith(HISTORY);

    scrollListTo(env, 100);
    expect(env.msgs.classList.contains('far')).toBe(true);
    scrollListTo(env, 1200);
    expect(env.msgs.classList.contains('far')).toBe(false);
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

  it('marks an answer that landed off screen with a dot', async () => {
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
  });

  it('drops the dot once the reader has been back at the end', async () => {
    const pending = held();
    const env = await mountWith(QUESTION, { send: [pending.reply] });
    submitComposer(env, 'Tell me more');
    await env.flush();
    scrollListTo(env, 100);
    pending.answer(answerBody(SENTENCE));
    await env.flush();

    scrollListTo(env, 1200);
    scrollListTo(env, 100);

    expect(env.latest().classList.contains('on')).toBe(true);
    expect(env.latest().classList.contains('unread')).toBe(false);
  });
});

describe('chat motion: composer, separators and copy', () => {
  it('fades a day separator in with the message it introduces and leaves stored ones still', async () => {
    const env = await mountWith([{ id: 1, role: 'user', at: '2026-03-08T09:12:00.000Z', markdown: 'Old question' }], { send: [held().reply] });
    expect(env.msgs.querySelectorAll('.ts').map((stamp) => stamp.classList.contains('enter'))).toEqual([false]);

    submitComposer(env, 'New question');

    expect(env.msgs.querySelectorAll('.ts').map((stamp) => stamp.classList.contains('enter'))).toEqual([false, true]);
  });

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

  /** The field in a page that can be resized, with letters 10 px wide on lines 24 px high. */
  async function measuredField(value: string, width: number) {
    let resized = (): void => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly run: () => void) {}
        observe(element: FakeElement) {
          if (element.id === 'msgs') resized = this.run;
        }
      },
    );
    const { text } = await mountWith(QUESTION);
    const box = Object.assign(text, { clientWidth: width });
    // As in a browser: never less than the field stands high, and nothing while it is hidden.
    text.measure = () => (box.clientWidth === 0 ? 0 : Math.max(Math.ceil((text.value.length * 10) / box.clientWidth) * 24, text.style.height === '0px' ? 0 : text.clientHeight));
    const type = (next: string) => {
      text.value = next;
      fire(text, 'input');
    };
    type(value);
    return { text, type, resize: (to: number) => {
      box.clientWidth = to;
      resized();
    } };
  }

  it.each([
    ['narrower', 200, '72px'],
    ['wider', 600, '24px'],
  ])('fits the field to its text when the page gets %s', async (_way, width, height) => {
    const { text, resize } = await measuredField('x'.repeat(60), 300);
    text.clientHeight = 48;
    expect(text.style.height).toBe('48px');

    resize(width);

    expect(text.style.height).toBe(height);
  });

  it('keeps the height of a field that a recording hides', async () => {
    const { text, resize } = await measuredField('x'.repeat(60), 300);
    text.clientHeight = 0;

    resize(0);

    expect(text.style.height).toBe('48px');
  });

  it('measures the text and not the field while that is still on its way down', async () => {
    const { text, type } = await measuredField('x'.repeat(120), 300);
    text.clientHeight = 96;
    type('x'.repeat(10));
    text.clientHeight = 60;

    type('x'.repeat(11));

    expect(text.style.height).toBe('24px');
  });

  it('cross-fades the copy icon to a check', async () => {
    const env = await mountWith(HISTORY);
    const pair = (): FakeElement => env.msgs.querySelector('[data-action="copy"][data-id="2"]')?.querySelector('.icw') as FakeElement;
    expect(pair().classList.contains('on')).toBe(false);

    fire(env.msgs.querySelector('[data-action="copy"][data-id="2"]') as FakeElement, 'click');
    await env.flush();

    expect(pair().classList.contains('on')).toBe(true);
    expect(pair().classList.contains('swap')).toBe(true);
  });

  it('keeps the floating toolbar of an older answer in place while its copy icon swaps', async () => {
    const env = await mountWith([...HISTORY, { ...HISTORY[0], id: 3 }, { ...HISTORY[1], id: 4 }]);
    fire(answerOf(env, 2), 'click');
    await env.flush();
    const bar = env.msgs.querySelector('.pick.on') as FakeElement;
    const button = bar.querySelector('[data-action="copy"]') as FakeElement;
    const pair = button.querySelector('.icw') as FakeElement;
    const state = (): unknown[] => [env.msgs.querySelector('.pick.on') === bar, pair.classList.contains('on')];

    fire(button, 'click');
    await env.flush();
    expect(state()).toEqual([true, true]);
    fire(button, 'click');
    await env.flush();
    expect(state()).toEqual([true, true]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(state()).toEqual([true, false]);
  });

  it('cross-fades the check back to the copy icon after 1500 ms', async () => {
    const env = await mountWith(HISTORY);
    const pair = (): FakeElement => env.msgs.querySelector('[data-action="copy"][data-id="2"]')?.querySelector('.icw') as FakeElement;
    fire(env.msgs.querySelector('[data-action="copy"][data-id="2"]') as FakeElement, 'click');
    await env.flush();

    await vi.advanceTimersByTimeAsync(1499);
    expect(pair().classList.contains('on')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(pair().classList.contains('on')).toBe(false);
    expect(pair().classList.contains('swapback')).toBe(true);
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

  it('closes the menu when Shift+Tab moves back past the More button', async () => {
    const env = await mountWith(HISTORY);
    const more = await openMenu(env, 2);
    const reply = find(env, '[data-action="reply"][data-id="2"]');
    more.focus();

    await pressTab(env, reply, true);

    expect([menuOpen(env), more.getAttribute('aria-expanded'), env.doc.activeElement === reply]).toEqual([false, 'false', true]);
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

  it('highlights the original and closes the menu on a quote', async () => {
    const env = await mountWith([...HISTORY, { ...HISTORY[0], id: 3, reply: { messageId: 2, quote: 'line manager' } }, { ...HISTORY[1], id: 4 }]);
    await openMenu(env, 4);

    fire(find(env, '[data-action="quote-jump"]'), 'click');

    expect([menuOpen(env), answerOf(env, 2).classList.contains('hl')]).toEqual([false, true]);
  });

  it('sends the failed question again and closes the menu on Retry', async () => {
    const env = await mountWith(HISTORY, { send: [{ status: 500, body: null }, held().reply] });
    submitComposer(env, 'Tell me more');
    await env.flush();
    await openMenu(env, 2);

    fire(find(env, '[data-action="retry"]'), 'click');
    await env.flush();

    expect([menuOpen(env), env.requests.filter((request) => request.path === '/api/chat/send').map((request) => request.body.text)]).toEqual([false, ['Tell me more', 'Tell me more']]);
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

  it('goes to the newest message and closes the menu on the arrow beside the question', async () => {
    const env = await mountWith(HISTORY);
    await openMenu(env, 2);
    scrollListTo(env, 100);

    fire(find(env, '[data-action="jump"]'), 'click');
    await vi.advanceTimersByTimeAsync(400);

    expect([menuOpen(env), env.msgs.scrollTop]).toEqual([false, 1200]);
  });

  it('only closes the menu on a tap on a message bubble', async () => {
    const env = await mountWith(TWO_TURNS);
    await openMenu(env, 4);

    fire(answerOf(env, 2), 'click');

    expect([menuOpen(env), env.msgs.querySelector('.pick.on')]).toEqual([false, null]);
  });

  it('only closes the menu on a tap on empty space', async () => {
    const env = await mountWith(HISTORY);
    const more = await openMenu(env, 2);

    fire(env.msgs, 'click');

    expect([menuOpen(env), more.getAttribute('aria-expanded'), env.composer.querySelector('.replybar')]).toEqual([false, 'false', null]);
  });
});

describe('chat keyboard: the newest answer', () => {
  it('is no Tab stop and leaves Space to the list, unlike an older answer', async () => {
    const env = await mountWith(TWO_TURNS);
    let prevented = false;

    fire(answerOf(env, 4), 'keydown', { key: ' ', preventDefault: () => (prevented = true) });

    expect([answerOf(env, 2).tabIndex, answerOf(env, 4).tabIndex, answerOf(env, 4).getAttribute('data-action'), prevented]).toEqual([0, -1, null, false]);
  });

  it('keeps its focus when the list is drawn again', async () => {
    const pending = held();
    const env = await mountWith(HISTORY, { send: [pending.reply] });
    submitComposer(env, 'Tell me more');
    await env.flush();
    answerOf(env, 2).focus();

    pending.answer(answerBody(SENTENCE));
    await env.flush();

    expect([env.doc.activeElement.className, env.doc.activeElement.dataset.id]).toEqual(['ai', '2']);
  });
});

describe('chat quote jumps', () => {
  const QUOTED = [
    ...HISTORY,
    { ...HISTORY[0], id: 3, reply: { messageId: 2, quote: 'line manager' } },
    { ...HISTORY[0], id: 5, reply: { messageId: 2, quote: 'approves it' } },
  ];
  const quoteIn = (env: Mounted, id: number): FakeElement => find(env, `.me[data-id="${id}"]`).querySelector('.qblock') as FakeElement;

  it('keeps focus on the quote that was used when several point to one message', async () => {
    const env = await mountWith(QUOTED);
    quoteIn(env, 5).focus();

    fire(quoteIn(env, 5), 'click');

    expect(env.doc.activeElement === quoteIn(env, 5)).toBe(true);
  });

  it('gives a second jump within the highlight time its full 1.8 seconds', async () => {
    const env = await mountWith(QUOTED);
    fire(quoteIn(env, 3), 'click');
    await vi.advanceTimersByTimeAsync(1000);
    fire(quoteIn(env, 5), 'click');

    await vi.advanceTimersByTimeAsync(1799);
    expect(answerOf(env, 2).classList.contains('hl')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(answerOf(env, 2).classList.contains('hl')).toBe(false);
  });
});

describe('chat at the daily limit', () => {
  it('opens no reply bar from Reply', async () => {
    const env = await mountChat({ history: { status: 200, body: { rows: HISTORY, limit: true } } });

    fire(find(env, '[data-action="reply"][data-id="2"]'), 'click');

    expect(env.composer.querySelector('.replybar')).toBe(null);
  });
});
