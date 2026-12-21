import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A small stand-in for the browser DOM, enough to boot the real chat module from its shell and drive it the way a
// reader does: fetch is stubbed per route, timers are fake and the clock only moves when a test moves it.

type Listener = (event: FakeEvent) => void;

interface FakeEvent {
  type: string;
  target: unknown;
  key?: string;
  deltaY?: number;
  shiftKey?: boolean;
  isComposing?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

class Style {
  private props = new Map<string, string>();
  height = '';
  opacity = '';
  animation = '';
  animationDelay = '';
  top = '';
  left = '';
  right = '';
  display = '';
  transform = '';
  setProperty(name: string, value: string): void {
    this.props.set(name, value);
  }
  removeProperty(name: string): string {
    const old = this.props.get(name) ?? '';
    this.props.delete(name);
    return old;
  }
  getPropertyValue(name: string): string {
    return this.props.get(name) ?? '';
  }
}

class FakeNode {
  readonly nodeType: number;
  parentNode: FakeElement | null = null;
  childNodes: FakeNode[] = [];
  constructor(nodeType: number) {
    this.nodeType = nodeType;
  }
  get parentElement(): FakeElement | null {
    return this.parentNode;
  }
  get previousElementSibling(): FakeElement | null {
    const parent = this.parentNode;
    if (parent === null) return null;
    const at = parent.childNodes.indexOf(this);
    for (let k = at - 1; k >= 0; k -= 1) {
      const node = parent.childNodes[k];
      if (node !== undefined && node.nodeType === 1) return node as FakeElement;
    }
    return null;
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((node): node is FakeElement => node.nodeType === 1);
  }
  appendChild<T extends FakeNode>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this as unknown as FakeElement;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends FakeNode>(child: T, ref: FakeNode | null): T {
    if (ref === null) return this.appendChild(child);
    const at = this.childNodes.indexOf(ref);
    if (at < 0) return this.appendChild(child);
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this as unknown as FakeElement;
    this.childNodes.splice(at, 0, child);
    return child;
  }
  removeChild<T extends FakeNode>(child: T): T {
    const at = this.childNodes.indexOf(child);
    if (at >= 0) {
      this.childNodes.splice(at, 1);
      child.parentNode = null;
    }
    return child;
  }
  replaceChildren(...nodes: FakeNode[]): void {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    for (const node of nodes) this.appendChild(node);
  }
}

class FakeText extends FakeNode {
  data: string;
  constructor(data: string) {
    super(3);
    this.data = data;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(value: string) {
    this.data = value;
  }
}

class TokenList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return (this.el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
  }
  private write(tokens: string[]): void {
    this.el.setAttribute('class', tokens.join(' '));
  }
  contains(token: string): boolean {
    return this.tokens().includes(token);
  }
  add(...tokens: string[]): void {
    const list = this.tokens();
    for (const token of tokens) {
      for (const piece of token.split(/\s+/).filter(Boolean)) if (!list.includes(piece)) list.push(piece);
    }
    this.write(list);
  }
  remove(...tokens: string[]): void {
    const drop = new Set(tokens.flatMap((token) => token.split(/\s+/).filter(Boolean)));
    this.write(this.tokens().filter((token) => !drop.has(token)));
  }
  toggle(token: string, force?: boolean): boolean {
    const has = this.contains(token);
    const on = force === undefined ? !has : force;
    if (on !== has) {
      if (on) this.add(token);
      else this.remove(token);
    }
    return on;
  }
}

function matchesCompound(el: FakeElement, sel: string): boolean {
  if (sel === '') return false;
  let rest = sel;
  const tag = /^[a-zA-Z][\w-]*/.exec(rest)?.[0];
  if (tag !== undefined) {
    if (el.tagName.toUpperCase() !== tag.toUpperCase()) return false;
    rest = rest.slice(tag.length);
  }
  while (rest.length > 0) {
    if (rest.startsWith('.')) {
      const match = /^\.([\w-]+)/.exec(rest);
      if (match === null || !el.classList.contains(match[1] ?? '')) return false;
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith('#')) {
      const match = /^#([\w-]+)/.exec(rest);
      if (match === null || el.id !== match[1]) return false;
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith('[')) {
      const match = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
      if (match === null) return false;
      const name = match[1] ?? '';
      const expected = match[2] ?? match[3] ?? match[4];
      if (!el.hasAttribute(name)) return false;
      if (expected !== undefined && el.getAttribute(name) !== expected) return false;
      rest = rest.slice(match[0].length);
    } else return false;
  }
  return true;
}

class FakeElement extends FakeNode {
  tagName: string;
  readonly ownerDocument: FakeDocument;
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style = new Style();
  classList: TokenList;
  readonly listeners = new Map<string, Listener[]>();
  /** The list's content height follows what is mounted, when a test says how. */
  measure: (() => number) | null = null;
  private height = 0;
  private position = 0;
  get scrollHeight(): number {
    return this.measure === null ? this.height : this.measure();
  }
  set scrollHeight(value: number) {
    this.height = value;
  }
  /** Clamped to the scrollable range, as a browser does. */
  get scrollTop(): number {
    return Math.min(this.position, Math.max(0, this.scrollHeight - this.clientHeight));
  }
  set scrollTop(value: number) {
    this.position = Math.max(0, Math.min(value, Math.max(0, this.scrollHeight - this.clientHeight)));
  }
  clientHeight = 0;
  scrollWidth = 0;
  offsetWidth = 0;
  offsetHeight = 0;
  value = '';
  disabled = false;
  /** As in a browser: the attribute when it is there, else 0 for a control and -1 for anything else. */
  get tabIndex(): number {
    const value = this.attrs.get('tabindex');
    if (value !== undefined) return Number(value);
    return ['BUTTON', 'TEXTAREA', 'A'].includes(this.tagName) ? 0 : -1;
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  inert = false;
  constructor(doc: FakeDocument, tagName: string) {
    super(1);
    this.ownerDocument = doc;
    this.tagName = tagName;
    this.classList = new TokenList(this);
  }
  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(value: string) {
    this.setAttribute('class', value);
  }
  get hidden(): boolean {
    return this.hasAttribute('hidden');
  }
  set hidden(value: boolean) {
    if (value) this.setAttribute('hidden', '');
    else this.removeAttribute('hidden');
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
      this.dataset[key] = String(value);
    }
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
      delete this.dataset[key];
    }
  }
  get textContent(): string {
    return this.childNodes.map((node) => (node.nodeType === 3 ? (node as FakeText).data : (node as FakeElement).textContent)).join('');
  }
  set textContent(value: string) {
    this.replaceChildren(new FakeText(value));
  }
  contains(node: FakeNode | null): boolean {
    let cur: FakeNode | null = node;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((item) => item !== listener),
    );
  }
  focus(_options?: unknown): void {
    this.ownerDocument.activeElement = this;
  }
  scrollTo(options: { top?: number } | number, y?: number): void {
    this.scrollTop = typeof options === 'number' ? (y ?? 0) : (options.top ?? this.scrollTop);
  }
  getBoundingClientRect(): { top: number; left: number; right: number; bottom: number; width: number; height: number } {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  matches(selector: string): boolean {
    return selector.split(',').some((part) => matchesCompound(this, part.trim()));
  }
  closest(selector: string): FakeElement | null {
    if (this.matches(selector)) return this;
    let parent = this.parentElement;
    while (parent !== null) {
      if (parent.matches(selector)) return parent;
      parent = parent.parentElement;
    }
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeDocument {
  readonly documentElement = new FakeElement(this, 'HTML');
  readonly body = new FakeElement(this, 'BODY');
  private focused: FakeElement = this.body;
  /** A focused element that leaves the page hands focus back to the body. */
  get activeElement(): FakeElement {
    return this.body.contains(this.focused) ? this.focused : this.body;
  }
  set activeElement(element: FakeElement) {
    this.focused = element;
  }
  readonly listeners = new Map<string, Listener[]>();
  readonly byId = new Map<string, FakeElement>();
  make(tag: string, attrs: Record<string, string> = {}): FakeElement {
    const element = new FakeElement(this, tag.toUpperCase());
    for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
    if (attrs.id !== undefined) this.byId.set(attrs.id, element);
    return element;
  }
  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag.toUpperCase());
  }
  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(this, tag);
  }
  createTextNode(text: string): FakeText {
    return new FakeText(text);
  }
  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((item) => item !== listener),
    );
  }
  getSelection(): null {
    return null;
  }
}

function fire(target: FakeElement, type: string, extra: Partial<FakeEvent> = {}): void {
  const event: FakeEvent = {
    type,
    target,
    preventDefault() {},
    stopPropagation() {},
    ...extra,
  };
  let cur: FakeNode | null = target;
  while (cur !== null) {
    if (cur.nodeType === 1) {
      for (const listener of (cur as FakeElement).listeners.get(type) ?? []) listener(event);
    }
    cur = cur.parentNode;
  }
  for (const listener of target.ownerDocument.listeners.get(type) ?? []) listener(event);
}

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
  composer.appendChild(reply);
  composer.appendChild(note);
  composer.appendChild(pill);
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
  vi.stubGlobal('window', globalThis);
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
  vi.stubGlobal('requestAnimationFrame', (run: (at: number) => void) => setTimeout(() => run(Date.now()), 16));
  vi.stubGlobal('cancelAnimationFrame', (frame: ReturnType<typeof setTimeout>) => clearTimeout(frame));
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

const thinkingLine = (env: Mounted): string | undefined => env.msgs.querySelector('.tw')?.textContent;
const answerOf = (env: Mounted, id: number): FakeElement => {
  const node = env.msgs.querySelector(`.ai[data-id="${id}"]`);
  if (node === null) throw new Error(`no answer ${id}`);
  return node;
};
const delayOf = (node: FakeElement): number => Number.parseFloat(node.style.getPropertyValue('--rd'));

/** A chat whose live answer is three screens long: 2000 px before it lands and 3000 px after, on an 800 px list. */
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
  it('adds the still-working line under the dots once eight seconds have passed', async () => {
    const env = await mountWith(QUESTION, { send: [held().reply] });
    submitComposer(env, 'When is the meeting?');
    await env.flush();

    await vi.advanceTimersByTimeAsync(7999);
    expect(env.root.classList.contains('slow')).toBe(false);
    expect(thinkingLine(env)).toBe('');

    await vi.advanceTimersByTimeAsync(1);
    expect(env.root.classList.contains('slow')).toBe(true);
    expect(thinkingLine(env)).toBe('Still working on it');
  });

  it('keeps the still-working line when the pending chat is drawn again', async () => {
    const env = await mountWith(HISTORY, { send: [held().reply] });
    submitComposer(env, 'When is the meeting?');
    await env.flush();
    await vi.advanceTimersByTimeAsync(8000);

    fire(env.msgs.querySelector('.me[data-id="1"]') as FakeElement, 'click');
    await env.flush();

    expect(env.msgs.querySelector('.me[data-id="1"]')?.querySelector('.pick')?.getAttribute('aria-label')).toBe('Message actions');
    expect(thinkingLine(env)).toBe('Still working on it');
  });

  it('takes the still-working line away when the answer lands', async () => {
    const pending = held();
    const env = await mountWith(QUESTION, { send: [pending.reply] });
    submitComposer(env, 'When is the meeting?');
    await env.flush();
    await vi.advanceTimersByTimeAsync(8000);

    pending.answer(answerBody('Done.'));
    await env.flush();

    expect(env.root.classList.contains('slow')).toBe(false);
    expect(thinkingLine(env)).toBeUndefined();
  });

  it('counts the eight seconds anew for the next question', async () => {
    const env = await mountWith(QUESTION, { send: [answerBody('Done.'), held().reply] });
    submitComposer(env, 'Quick one');
    await env.flush();
    await vi.advanceTimersByTimeAsync(5000);
    submitComposer(env, 'Slow one');
    await env.flush();

    await vi.advanceTimersByTimeAsync(7999);
    expect(env.root.classList.contains('slow')).toBe(false);
    expect(thinkingLine(env)).toBe('');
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
