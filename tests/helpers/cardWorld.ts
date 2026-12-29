import { afterEach, beforeEach, vi } from 'vitest';
import { fire, type FakeElement, type FakeText } from './fakeDom';
import { flush, openPage, type Reply } from './miniApp';

// The real chat page over a server that holds cards waiting for a yes. The clock is faked, so checks, the settle of an
// answered card and the pause on a moving card run when a test lets time pass.

export const ok = (body: unknown = {}): Reply => ({ status: 200, body });
export const CONFIRM = '/api/chat/confirm';
export const SEND = '/api/chat/send';
export const CHANGES = '/api/chat/changes';
export const TRIP = 'trip';

export const at = (id: number): string => new Date(Date.UTC(2026, 2, 10, 9, 0, id)).toISOString();

export interface Row {
  id: number;
  role: 'user' | 'rais';
  at: string;
  markdown: string;
  card?: true;
}
export const row = (id: number, role: Row['role'], markdown: string, extra: Partial<Row> = {}): Row => ({ id, role, at: at(id), markdown, ...extra });
export const cardRow = (id: number, markdown = `Card ${id}`): Row => row(id, 'rais', markdown, { card: true });

export interface Card {
  id: string;
  messageId: number;
  kind: string;
  title: string;
  lines: string[];
  notIncluded?: string;
  items: Item[];
  state: 'waiting' | 'running';
  doAll: boolean;
}
export interface Item {
  what: string;
  title: string;
  text?: string;
  facts: { label: string; value: string; before?: string }[];
}
export const item = (title: string, extra: Partial<Item> = {}): Item => ({ what: 'New task in Linear', title, facts: [{ label: 'Team', value: 'Operations' }], ...extra });
/** What became of one action of an ended card. */
export interface Outcome {
  what: string;
  title: string;
  state: string;
  url?: string;
  sentence?: string;
  person?: string;
}
/** A card that ended, as the server tells it for a while. */
type Listed = Card | (Pick<Card, 'id' | 'messageId' | 'kind'> & { state: string; replaced?: true; results?: Outcome[] });
export const card = (name: string, messageId: number, extra: Partial<Card> = {}): Card => ({ id: name, messageId, kind: 'create_issue', title: `Create ${name}`, lines: ['Operations'], state: 'waiting', doAll: true, items: [item(extra.title ?? `Create ${name}`)], ...extra });

/** One question, one answer and the card rows 3, 4, ... of its cards. */
export function turn(cards: Card[], answer = 'These wait for your yes.'): Row[] {
  return [row(1, 'user', 'Sort the venue.'), row(2, 'rais', answer), ...cards.map((item) => cardRow(item.messageId))];
}
export const cardsNamed = (...names: string[]): Card[] => names.map((name, index) => card(name, 3 + index));

export interface Result {
  id: string;
  state: string;
  again?: boolean;
}

/** A reply a test gives when it wants to. */
export function held() {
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

interface Pressed {
  cards?: string[];
  skip?: string[];
  own?: string;
}

export function world(cards: Card[] = [], rows: Row[] = turn(cards)) {
  const server = {
    rows: { main: rows, [TRIP]: [row(50, 'user', 'When do we sail?'), row(51, 'rais', 'On Friday.')] } as Record<string, Row[]>,
    cards: { main: cards, [TRIP]: [] } as Record<string, Listed[]>,
    mark: 1,
    /** Set to answer every check with this. */
    check: null as Reply | null,
    /** How the call of a press is answered; null gives every card its plain end. */
    confirm: null as ((body: Pressed) => Reply | Promise<Reply>) | null,
    /** The reply of each send, in order. */
    sends: [] as ReturnType<typeof held>[],
    /** The server's side of a change: the next check reads the chat again. */
    changed(): void {
      server.mark += 1;
    },
    /** A card ends in Telegram or by a press: the list says how, and nothing else of it. */
    end(id: string, state: string, extra: { replaced?: true; results?: Outcome[]; restored?: 'all' | 'part' } = {}): void {
      server.cards.main = server.cards.main!.map((item) => (item.id === id ? { id, messageId: item.messageId, kind: item.kind, state, ...extra } : item));
      server.changed();
    },
    /** The time an ended card is told is over. */
    forget(id: string): void {
      server.cards.main = server.cards.main!.filter((item) => item.id !== id);
      server.changed();
    },
  };
  const of = (body: Record<string, unknown>): string => (body.conversation as string | undefined) ?? 'main';
  const serve = {
    [CHANGES]: (body: Record<string, unknown>): Reply => server.check ?? ok({ mark: `m${server.mark}`, cards: server.cards[of(body)] ?? [] }),
    '/api/chat/history': (body: Record<string, unknown>): Reply => {
      const id = of(body);
      return ok({ rows: server.rows[id] ?? [], mark: `m${server.mark}`, cards: server.cards[id] ?? [], ...(id === TRIP ? { conversation: { id: TRIP, kind: 'chat', title: 'Harbour trip', at: at(0) } } : {}) });
    },
    [CONFIRM]: (body: Record<string, unknown>): Reply | Promise<Reply> => {
      const pressed = body as Pressed;
      if (server.confirm !== null) return server.confirm(pressed);
      const run = pressed.own === undefined ? (pressed.cards ?? []) : [pressed.own];
      return ok({ cards: [...run.map((id) => ({ id, state: 'done' })), ...(pressed.skip ?? []).map((id) => ({ id, state: 'skipped' }))] });
    },
    [SEND]: (): Promise<Reply> => {
      const send = held();
      server.sends.push(send);
      return send.reply;
    },
    '/api/chat/conversations': (): Reply => ok({ conversations: [{ id: TRIP, kind: 'chat', title: 'Harbour trip', at: at(0) }] }),
    '/api/chat/unload': (): Reply => ok({ state: 'unloaded' }),
  };
  return Object.assign(server, { serve });
}

export type World = ReturnType<typeof world>;

/** The clock of a test file; call once at its top. */
export function fakeClock(): void {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
}

export const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** Long enough for one check of the chat. */
export const checked = (): Promise<void> => pass(4100);
/** Long enough for an answered card to give way and for the next one to take taps. */
export const settled = (): Promise<void> => pass(1000);

export async function open(server: World) {
  const page = await openPage('index.html', { serve: server.serve });
  const msgs = page.byId('msgs');

  /** Every line the one live region was given, in order. */
  const said: string[] = [];
  const region = page.byId('announce');
  let line = '';
  Object.defineProperty(region, 'textContent', {
    get: () => line,
    set: (value: string) => {
      line = value;
      said.push(value);
    },
  });

  const decks = (): FakeElement[] => msgs.querySelectorAll('.deckrow');
  const kard = (index = 0): FakeElement => decks()[index]!.querySelector('.kard')!;
  const slides = (): FakeElement[] => kard().querySelectorAll('.slide');
  /** The card of the carousel that takes taps. */
  const shown = (): FakeElement => slides().find((slide) => !slide.hasAttribute('inert'))!;
  const title = (): string => shown().querySelector('h3')!.textContent;
  const counter = (): string | undefined => kard().querySelector('.pager span')?.textContent;
  const button = (name: string, within: FakeElement = shown()): FakeElement => {
    const found = within.querySelectorAll('button').find((node) => node.textContent === name || node.getAttribute('aria-label') === name);
    if (found === undefined) throw new Error(`no button "${name}"`);
    return found;
  };
  /** A tap on the button of that name in the shown card. */
  const tap = (name: string, within?: FakeElement): Promise<void> => page.click(button(name, within ?? shown()));
  /** A tap on a button anywhere on the deck. */
  const press = (name: string, index = 0): Promise<void> => page.click(button(name, kard(index)));
  const calls = (): Record<string, unknown>[] =>
    page.requests.filter((request) => request.path === CONFIRM).map((request) => {
      const { initData: _signIn, ...rest } = request.body as Record<string, unknown>;
      return rest;
    });
  /** The text of the card as a reader gets it, without what is taken out of the page. */
  const text = (node: FakeElement): string => (node.hasAttribute('hidden') ? '' : node.childNodes.map((child) => (child.nodeType === 3 ? (child as FakeText).data : text(child as FakeElement))).join(''));

  return { ...page, msgs, said, decks, kard, slides, shown, title, counter, button, tap, press, calls, text: (index = 0) => text(kard(index)) };
}

export type CardPage = Awaited<ReturnType<typeof open>>;

/** Opens the chat and takes every deck that shows a list to its cards one by one. */
export async function oneByOne(server: World): Promise<CardPage> {
  const page = await open(server);
  for (let index = 0; index < page.decks().length; index += 1) {
    if (page.kard(index).querySelector('.rows') !== null) await page.press('Check each', index);
  }
  return page;
}

export async function swipe(page: CardPage, from: number, to: number): Promise<void> {
  const vps = page.kard().querySelector('.vps')!;
  const move = (type: string, x: number) => fire(vps, type, { clientX: x, clientY: 100, pointerType: 'touch', ...({ pointerId: 1, button: 0 } as object) });
  move('pointerdown', from);
  move('pointermove', to);
  move('pointerup', to);
  await flush();
}

export const key = async (target: FakeElement, name: string): Promise<void> => {
  fire(target, 'keydown', { key: name });
  await flush();
};

