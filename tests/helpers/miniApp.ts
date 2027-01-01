import { readFileSync } from 'node:fs';
import path from 'node:path';
import { onTestFinished, vi } from 'vitest';
import { FakeDocument, FakeElement, fire } from './fakeDom';

// Opens a Mini App page the way the WebView does: the real shell from site/chat is parsed into the fake DOM, the
// page's own module boots on it, and Telegram, fetch, storage and the viewport are stubbed around it.

const CHAT = path.resolve(__dirname, '../../site/chat');
const VOID = new Set(['meta', 'link', 'input', 'img', 'br', 'source']);

export interface Reply {
  status: number;
  body: unknown;
}

export interface Request {
  path: string;
  body: unknown;
}

export interface OpenOptions {
  /** The replies of each API path in order; the last one repeats, and a path without any answers 500. A promise holds its call open. */
  replies?: Record<string, Array<Reply | Promise<Reply>>>;
  /** Paths answered by a function of the request's body, for a server whose state changes under an open page. */
  serve?: Record<string, (body: Record<string, unknown>) => Reply | Promise<Reply>>;
  /** sessionStorage, shared between the pages of one Mini App session. */
  storage?: Map<string, string>;
  /** The path of the page; the answer page finds its answer in it. */
  pathname?: string;
  /** The query of the page's address, with its question mark. */
  search?: string;
  /** What stands behind the address's "#", with it; Telegram's own data alone unless a test says more. */
  hash?: string;
  startParam?: string;
  /** When this launch of the Mini App was signed. */
  authDate?: string;
  /** The Telegram id of the person the launch names. */
  userId?: number;
  /** Their first name, without which the menu has no row for them. */
  userName?: string;
  /** Telegram's question whether the bot may write, in a client that can ask; the person has not allowed it yet. */
  requestWriteAccess?: () => void;
  /** A mouse rather than a finger. */
  finePointer?: boolean;
  /** A finger: the device can take a new picture. */
  coarsePointer?: boolean;
  /** The person asked for less motion. */
  reduced?: boolean;
  /** The height Telegram reports. */
  telegramHeight?: number;
  /** The kind of Telegram app, as `WebApp.platform` names it. */
  platform?: string;
  /** The visual viewport: its height and pinch zoom scale. */
  viewport?: { height: number; scale?: number };
  /** The height of the page's layout, which the keyboard does not shrink. */
  layoutHeight?: number;
  /** What the browser offers on top of its language, such as the microphone and the clipboard. */
  navigator?: Record<string, unknown>;
  /** What a version of Telegram that knows these requests answers to each, as [event, data]. */
  webView?: Record<string, [string, unknown]>;
  /** The content height of the elements a test cares about, there from the first draw. */
  layout?: (element: FakeElement) => number | undefined;
}

/** `host` is an empty page with the details module loaded, for a test that mounts the form itself. */
export type Shell = 'details.html' | 'index.html' | 'answer' | 'host';

/**
 * Stubs the page's `window` and its frames: the global object, with timers that live no longer than the page. A timer
 * of a page whose globals are gone, or belong to another page now, does nothing, and whatever is still pending is
 * stopped when the test ends. Without this a check timer fires after the teardown and finds no `window`.
 */
export function stubPageWindow(): void {
  const stops: Array<() => void> = [];
  let isOpen = true;
  const window: unknown = new Proxy(globalThis, {
    get: (global, name): unknown => (name === 'setTimeout' ? later : name === 'setInterval' ? every : Reflect.get(global, name)),
  });
  const whileOpen = (run: () => void) => (): void => {
    if (isOpen && Reflect.get(globalThis, 'window') === window) run();
  };
  // Read when called, since a test may have put fake timers in place of the real ones.
  const later = (run: () => void, ms?: number) => {
    const stop = globalThis.clearTimeout;
    const timer = globalThis.setTimeout(whileOpen(run), ms);
    stops.push(() => stop(timer));
    return timer;
  };
  const every = (run: () => void, ms?: number) => {
    const stop = globalThis.clearInterval;
    const timer = globalThis.setInterval(whileOpen(run), ms);
    stops.push(() => stop(timer));
    return timer;
  };
  onTestFinished(() => {
    isOpen = false;
    for (const stop of stops) stop();
  });
  vi.stubGlobal('window', window);
  vi.stubGlobal('requestAnimationFrame', (run: (at: number) => void) => later(() => run(Date.now()), 16));
  vi.stubGlobal('cancelAnimationFrame', (frame: ReturnType<typeof setTimeout>) => clearTimeout(frame));
}

/**
 * A window of this size. The harness's `matchMedia` knows pointers and motion only, so what asks for a width or a height
 * is answered here, and a change of size is told to who listens.
 */
export function windowOf(width: number, height: number) {
  const size: Record<string, number> = { width, height };
  const heard: Array<() => void> = [];
  const stub = vi.stubGlobal.bind(vi);
  const spy = vi.spyOn(vi, 'stubGlobal').mockImplementation((name, value) => {
    if (name !== 'matchMedia') return stub(name, value);
    const rest = value as (query: string) => object;
    return stub(name, (query: string) => {
      const limits = [...query.matchAll(/min-(width|height): (\d+)px/g)];
      if (limits.length === 0) return rest(query);
      return {
        get matches() {
          return limits.every(([, side, least]) => size[side!]! >= Number(least));
        },
        addEventListener: (_type: string, listener: () => void) => heard.push(listener),
      };
    });
  });
  onTestFinished(() => spy.mockRestore());
  return {
    async resize(toWidth: number, toHeight: number): Promise<void> {
      Object.assign(size, { width: toWidth, height: toHeight });
      for (const listener of heard) listener();
      await flush();
    },
  };
}

/** The shell's body as elements of `doc`. Attributes that are properties on a control are set on it as well. */
function parse(doc: FakeDocument, shell: Shell): void {
  const source = readFileSync(shell === 'answer' ? path.join(CHAT, '../answer-page/page.html') : path.join(CHAT, shell), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const body = /<body>([\s\S]*)<\/body>/.exec(source)?.[1] ?? '';
  const open: FakeElement[] = [doc.body];
  for (const [token, closing, tag, rest, text] of body.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g)) {
    const parent = open[open.length - 1]!;
    if (text !== undefined) {
      if (text.trim() !== '') parent.appendChild(doc.createTextNode(text));
    } else if (closing === '/') {
      if (parent.tagName === tag!.toUpperCase()) open.pop();
    } else {
      const attrs = Object.fromEntries([...rest!.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map((match) => [match[1]!, match[2] ?? '']));
      const element = doc.make(tag!, attrs);
      if ('disabled' in attrs) element.disabled = true;
      if ('readonly' in attrs) Object.assign(element, { readOnly: true });
      parent.appendChild(element);
      if (!VOID.has(tag!) && !token.endsWith('/>')) open.push(element);
    }
  }
}

export async function flush(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
}

export async function openPage(shell: Shell, options: OpenOptions = {}) {
  const doc = new FakeDocument();
  if (shell !== 'host') parse(doc, shell);
  doc.layout = options.layout ?? null;
  const storage = options.storage ?? new Map<string, string>();
  const requests: Request[] = [];
  const navigations: string[] = [];
  const queues = new Map(Object.entries(options.replies ?? {}).map(([url, replies]) => [url, [...replies]]));
  let closes = 0;
  let back = (): void => {};
  const events = new Map<string, Array<() => void>>();
  const webApp = {
    initData: 'query_id=TEST',
    initDataUnsafe: { ...(options.startParam === undefined ? {} : { start_param: options.startParam }), ...(options.authDate === undefined ? {} : { auth_date: options.authDate }), ...(options.userId === undefined ? {} : { user: { id: options.userId, ...(options.userName === undefined ? {} : { first_name: options.userName }) } }) },
    colorScheme: 'light',
    platform: options.platform,
    viewportHeight: options.telegramHeight,
    ...(options.requestWriteAccess === undefined ? {} : { isVersionAtLeast: () => true, requestWriteAccess: options.requestWriteAccess }),
    ready() {},
    expand() {},
    setHeaderColor() {},
    setBackgroundColor() {},
    BackButton: {
      show() {},
      hide() {},
      onClick(listener: () => void) {
        back = listener;
      },
    },
    close() {
      closes += 1;
    },
    onEvent(name: string, listener: () => void) {
      events.set(name, [...(events.get(name) ?? []), listener]);
    },
    offEvent(name: string, listener: () => void) {
      events.set(name, (events.get(name) ?? []).filter((one) => one !== listener));
    },
  };
  let watchers: Array<{ type: string; listener: () => void }> = [];
  const viewport =
    options.viewport === undefined
      ? undefined
      : {
          height: options.viewport.height,
          scale: options.viewport.scale ?? 1,
          offsetTop: 0,
          addEventListener: (type: string, listener: () => void) => watchers.push({ type, listener }),
          removeEventListener: (type: string, listener: () => void) => (watchers = watchers.filter((one) => one.type !== type || one.listener !== listener)),
        };
  Object.assign(doc.documentElement, { clientHeight: options.layoutHeight ?? 752 });

  vi.stubGlobal('document', doc);
  stubPageWindow();
  // The answer page calls these on `window`; a test that listens for the chat's own window events keeps its stubs.
  if (shell === 'answer') {
    vi.stubGlobal('addEventListener', () => {});
    vi.stubGlobal('scrollTo', () => {});
  }
  const location = { pathname: options.pathname ?? '/', search: options.search ?? '', hash: options.hash ?? '#tgWebAppData=TEST', assign: (url: string) => navigations.push(url), replace: (url: string) => navigations.push(url) };
  vi.stubGlobal('location', location);
  // Only the address after the "#" follows: a page that rewrites it without leaving is read back from `location`. A test
  // that watches the history itself sets no `hash` here.
  if (options.hash !== undefined) vi.stubGlobal('history', { replaceState: (_state: unknown, _title: string, url: string) => (location.hash = url.includes('#') ? url.slice(url.indexOf('#')) : '') });
  const posted: string[] = [];
  const viewEvents = new Map<string, Set<(type: string, data: unknown) => void>>();
  const emitView = (type: string, data: unknown): void => [...(viewEvents.get(type) ?? [])].forEach((listener) => listener(type, data));
  const webView = {
    onEvent: (type: string, listener: (type: string, data: unknown) => void) => viewEvents.set(type, (viewEvents.get(type) ?? new Set()).add(listener)),
    offEvent: (type: string, listener: (type: string, data: unknown) => void) => viewEvents.get(type)?.delete(listener),
    postEvent: (type: string) => {
      posted.push(type);
      const answer = options.webView?.[type];
      if (answer !== undefined) emitView(...answer);
    },
  };
  vi.stubGlobal('Telegram', { WebApp: webApp, WebView: webView });
  vi.stubGlobal('visualViewport', viewport);
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('HTMLAnchorElement', FakeElement);
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: (query.includes('pointer:fine') && options.finePointer === true) || (query.includes('pointer:coarse') && options.coarsePointer === true) || (query.includes('prefers-reduced-motion') && options.reduced === true), addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('getComputedStyle', () => ({ maxHeight: '144px', scrollPaddingTop: '0px', lineHeight: '20px', marginTop: '0px' }));
  vi.stubGlobal('performance', { now: () => Date.now() });
  vi.stubGlobal('navigator', { language: 'en-US', ...options.navigator });
  vi.stubGlobal('fetch', (url: string, init: { body: string; signal?: AbortSignal }) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    requests.push({ path: url, body });
    const queue = queues.get(url) ?? [];
    const next = options.serve?.[url]?.(body) ?? (queue.length > 1 ? queue.shift() : queue[0]) ?? { status: 500, body: null };
    const answered = Promise.resolve(next).then((reply) => ({ status: reply.status, json: () => Promise.resolve(reply.body) }));
    // As the real fetch does, a call whose signal aborts before its answer rejects.
    const aborted = new Promise<never>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    return Promise.race([answered, aborted]);
  });

  vi.resetModules();
  if (shell === 'details.html' || shell === 'host') await import('../../site/chat/assets/details.js');
  else if (shell === 'answer') await import('../../site/answer-page/page.js');
  else await import('../../site/chat/assets/chat.js');
  await flush();

  const byId = (id: string): FakeElement => {
    const element = doc.getElementById(id);
    if (element === null) throw new Error(`no #${id}`);
    return element;
  };
  const find = (selector: string, within: FakeElement = doc.body): FakeElement => {
    const element = within.querySelector(selector);
    if (element === null) throw new Error(`no ${selector}`);
    return element;
  };
  return {
    doc,
    byId,
    find,
    requests,
    navigations,
    storage,
    closes: () => closes,
    /** How many listeners wait on the visual viewport and on Telegram's events. */
    listening: () => watchers.length + [...events.values()].flat().length,
    /** The names of the raw requests to Telegram, in order, and an event of its answer. */
    posted,
    emitView,
    /** Telegram's Back button. */
    async back(): Promise<void> {
      back();
      await flush();
    },
    /** An event of Telegram's own, such as `activated`. */
    async telegram(name: string): Promise<void> {
      for (const listener of events.get(name) ?? []) listener();
      await flush();
    },
    /** Types into a field: the focus goes there and the value changes. */
    async type(element: FakeElement, value: string): Promise<void> {
      element.focus();
      fire(element, 'focusin');
      element.value = value;
      fire(element, 'input');
      await flush();
    },
    leave(element: FakeElement): void {
      fire(element, 'focusout');
    },
    /** A tap on a control: a disabled one does nothing, and a submit button sends its form. */
    async click(element: FakeElement): Promise<void> {
      if (element.disabled) return;
      fire(element, 'click');
      const form = element.closest('form');
      if (element.getAttribute('type') === 'submit' && form !== null) fire(form, 'submit');
      await flush();
    },
  };
}

export type Page = Awaited<ReturnType<typeof openPage>>;

/** Whether the details form stands as a page of the app. */
export const formOpen = (page: { doc: FakeDocument }): boolean => page.doc.body.querySelector('.dtpage') !== null;
