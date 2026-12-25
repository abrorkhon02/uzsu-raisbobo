import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  createChat,
  deliverFollowUp,
  FOLLOWUP_KEY,
  FROM_CHAT_KEY,
  formatStamp,
  hideBackOnPageshow,
  initials,
  launchTarget,
  markFromChat,
  MAX_QUOTE_CHARS,
  plainTextOf,
  quoteOf,
  restoreDraft,
  STARTED_KEY,
  startTarget,
  submitFrom,
  swapSheet,
  takeFollowUp,
  view,
  type ChatApi,
  type ChatReply,
  type ChatReplyRef,
  type ChatSheet,
  type ViewNode,
} from '../../site/chat/assets/chat.js';

const CTX = { now: '2026-03-10T10:00:00.000Z', locale: 'en-US', timeZone: 'UTC' };
const PAGE_ID = 'Abcd1234Efgh5678Ijkl_-';

/** Every element of a rendered tree, depth first. */
function elements(node: ViewNode): Array<Exclude<ViewNode, string>> {
  if (typeof node === 'string') return [];
  return [node, ...(node.children ?? []).flatMap(elements)];
}

/** The text a reader sees in a rendered tree. */
function textIn(node: ViewNode): string {
  if (typeof node === 'string') return node;
  return (node.children ?? []).map(textIn).join('');
}

const allElements = (nodes: ViewNode[]) => nodes.flatMap(elements);
const withClass = (nodes: ViewNode[], name: string) => allElements(nodes).filter((node) => (node.attrs?.class ?? '').split(' ').includes(name));
const labels = (nodes: ViewNode[]) =>
  allElements(nodes)
    .filter((node) => node.tag === 'button' && node.attrs?.['aria-label'] !== undefined)
    .map((node) => node.attrs?.['aria-label']);

/** The sprite symbols a rendered tree draws. */
const iconsIn = (nodes: ViewNode[]) => allElements(nodes).filter((node) => node.tag === 'use').map((node) => node.attrs?.href);

const reply = (status: number, body: unknown): ChatReply => ({ status, body });

/** An api whose answers are queued per call; every call is recorded. */
function fakeApi(replies: { history?: ChatReply[]; send?: ChatReply[]; targets?: ChatReply[]; post?: ChatReply[] }) {
  const queues = { history: [...(replies.history ?? [])], send: [...(replies.send ?? [])], targets: [...(replies.targets ?? [])], post: [...(replies.post ?? [])] };
  const calls = { history: [] as unknown[], send: [] as Array<{ text: string; clientId: string; pageId?: string; reply?: ChatReplyRef }>, targets: 0, post: [] as Array<{ answerId: number | string; chatId: number }> };
  const next = (name: keyof typeof queues): ChatReply => queues[name].shift() ?? reply(500, null);
  const api: ChatApi = {
    history: (before) => (calls.history.push(before), Promise.resolve(next('history'))),
    changes: () => Promise.resolve(reply(500, null)),
    news: () => Promise.resolve(reply(500, null)),
    send: (text, clientId, pageId, reply) =>
      (
        calls.send.push({ text, clientId, ...(pageId === undefined ? {} : { pageId }), ...(reply === undefined ? {} : { reply }) }),
        Promise.resolve(next('send'))
      ),
    targets: () => ((calls.targets += 1), Promise.resolve(next('targets'))),
    post: (answerId, chatId) => (calls.post.push({ answerId, chatId }), Promise.resolve(next('post'))),
    react: (messageId, emoji) => Promise.resolve(reply(200, { messageId, reaction: emoji })),
    unload: () => Promise.resolve(reply(200, { state: 'unloaded' })),
    upload: () => ({ done: Promise.resolve(reply(500, null)), abort: () => undefined }),
    voice: () => Promise.resolve(reply(500, null)),
    sendVoice: () => Promise.resolve(reply(500, null)),
  };
  return { api, calls };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    items,
  };
}

function chatWith(api: ChatApi, ids: string[] = ['client-id-0001', 'client-id-0002']) {
  const queue = [...ids];
  let issued = 0;
  const chat = createChat({
    api,
    newId: () => ((issued += 1), queue.shift() ?? 'client-id-spare'),
    now: () => new Date('2026-03-10T10:00:00.000Z'),
  });
  return { chat, issued: () => issued };
}

const HISTORY = [
  { id: 1, role: 'user', at: '2026-03-10T09:12:00.000Z', markdown: 'Who approves leave?' },
  { id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Your **line manager** approves it.', pageId: PAGE_ID, thread: 'button' },
  { id: 3, role: 'user', at: '2026-03-10T09:13:00.000Z', markdown: 'Thanks' },
];

describe('chat screen: history', () => {
  it('shows the stored rows oldest first under one stamp, with the way into a thread only where the server puts it', async () => {
    const { api } = fakeApi({ history: [reply(200, { rows: HISTORY })] });
    const { chat } = chatWith(api);

    await chat.load();
    const screen = view(chat.state, CTX);

    expect(screen.msgs.className).toBe('msgs');
    expect(screen.msgs.nodes.map(textIn)).toEqual(['Today 9:12 AM', 'Who approves leave?', 'Your line manager approves it.', 'Continue in a thread', 'Thanks']);
    const open = withClass(screen.msgs.nodes, 'open');
    expect(open.map((node) => [node.tag, node.attrs?.['data-id']])).toEqual([['button', '2']]);
  });

  it('drops a pageId that is not a page id, so no other path is asked for', async () => {
    const rows = [{ id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Hi', pageId: '../admin' }];
    const { api } = fakeApi({ history: [reply(200, { rows })] });
    const { chat } = chatWith(api);

    await chat.load();

    expect(chat.state.rows.map(({ id, pageId }) => [id, pageId])).toEqual([[2, undefined]]);
  });

  it('shows an answer containing an img tag with an onerror handler as plain text', async () => {
    const rows = [{ id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Try <img src=x onerror=alert(1)> now' }];
    const { api } = fakeApi({ history: [reply(200, { rows })] });
    const { chat } = chatWith(api);

    await chat.load();
    const nodes = view(chat.state, CTX).msgs.nodes;

    expect(allElements(nodes).filter((node) => node.tag === 'img')).toEqual([]);
    expect(nodes.map(textIn).join('|')).toContain('Try <img src=x onerror=alert(1)> now');
  });

  it('shows the not available screen when the history is refused', async () => {
    const { api } = fakeApi({ history: [reply(403, { state: 'not_available' })] });
    const { chat } = chatWith(api);

    await chat.load();
    const screen = view(chat.state, CTX);

    expect(screen.msgs.className).toBe('msgs center');
    expect(screen.msgs.nodes.map(textIn)).toEqual(['', 'This chat isn’t available to you.']);
    expect(iconsIn(withClass(screen.msgs.nodes, 'bigtile'))).toEqual(['#i-lock']);
    expect(screen.composer).toEqual({ locked: true, canSend: false });
    expect(screen.gate).toBe(true);
  });

  it('opens locked with the limit note when the history says today’s limit is used up', async () => {
    const { api, calls } = fakeApi({ history: [reply(200, { rows: HISTORY, limit: true })] });
    const { chat } = chatWith(api);

    await chat.load();
    await chat.send('One more');
    const screen = view(chat.state, CTX);

    expect(screen.composer).toEqual({ locked: true, canSend: false });
    expect(screen.note?.nodes.map(textIn)).toContain('You’ve reached today’s question limit.');
    expect(calls.send).toEqual([]);
  });

  it('opens ready to send with no note when the history carries no limit', async () => {
    const { api } = fakeApi({ history: [reply(200, { rows: HISTORY })] });
    const { chat } = chatWith(api);

    await chat.load();
    const screen = view(chat.state, CTX);

    expect(screen.composer).toEqual({ locked: false, canSend: true });
    expect(screen.note).toBeNull();
  });

  it('unlocks the chat and drops the limit note when a reload says the limit is no longer reached', async () => {
    const { api } = fakeApi({ history: [reply(200, { rows: HISTORY, limit: true }), reply(200, { rows: HISTORY })] });
    const { chat } = chatWith(api);
    await chat.load();
    expect(view(chat.state, CTX).composer).toEqual({ locked: true, canSend: false });

    await chat.load();
    const screen = view(chat.state, CTX);

    expect(screen.composer).toEqual({ locked: false, canSend: true });
    expect(screen.note).toBeNull();
  });

  it('keeps a note that is not the limit note when a reload clears the limit', async () => {
    const { api } = fakeApi({ history: [reply(200, { rows: HISTORY }), reply(200, { rows: HISTORY })], send: [reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: null, notice: 'card_in_chat' })] });
    const { chat } = chatWith(api);
    await chat.load();
    await chat.send('Hello');

    await chat.load();

    expect(view(chat.state, CTX).note?.nodes.map(textIn)).toContain('Rais sent the answer to your Telegram chat.');
  });

  it('offers the history only as load and load older, so no refresh of a chat on screen exists', () => {
    const { api } = fakeApi({ history: [reply(200, { rows: HISTORY })] });
    const { chat } = chatWith(api);

    expect(Object.keys(chat).sort()).toEqual([
      'addFiles',
      'addUnsent',
      'askAboutCard',
      'askAnswerAgain',
      'askFrom',
      'cancelFile',
      'cancelReply',
      'changeRequest',
      'chooseStep',
      'clearCopied',
      'clearHighlight',
      'clearNote',
      'clearVoiceNote',
      'closeMenu',
      'closePicker',
      'closeSheet',
      'detailsFirst',
      'dropPage',
      'editWaiting',
      'emptied',
      'freeRoom',
      'goOn',
      'holdSend',
      'jumpTo',
      'keep',
      'keepTyped',
      'leaveCard',
      'load',
      'loadOlder',
      'lookAgain',
      'markCopied',
      'notify',
      'onUpload',
      'openSheet',
      'outcomeOf',
      'pick',
      'placeOf',
      'post',
      'press',
      'quoteAnswer',
      'react',
      'refuse',
      'removeFile',
      'removeUnsent',
      'removeWaiting',
      'renew',
      'reread',
      'retry',
      'retryTargets',
      'savedCard',
      'seeCard',
      'select',
      'send',
      'sendVoice',
      'sendWaiting',
      'startQuote',
      'startReply',
      'state',
      'subscribe',
      'sync',
      'takeOut',
      'takeUnsent',
      'takes',
      'toggleMenu',
      'toggleMoreReactions',
      'togglePicker',
      'typeOnCard',
      'undoNote',
      'unsent',
      'voiceNote',
    ]);
  });

  it('keeps the rows the reader’s send produced and reads the history no second time', async () => {
    const fake = fakeApi({
      history: [reply(200, { rows: HISTORY })],
      send: [reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Done.' } })],
    });
    const { chat } = chatWith(fake.api);
    await chat.load();

    await chat.send('Hello');

    expect(chat.state.rows.map((row) => row.id)).toEqual([1, 2, 3, 20, 21]);
    expect(fake.calls.history).toHaveLength(1);
  });

  it('keeps the composer on screen for a chat that loaded', async () => {
    const { api } = fakeApi({ history: [reply(200, { rows: [] })] });
    const { chat } = chatWith(api);

    await chat.load();

    expect(view(chat.state, CTX).gate).toBe(false);
  });

  it('asks for older rows with the cursor of the oldest row and puts them above', async () => {
    const page = Array.from({ length: 50 }, (_, at) => ({ id: 100 + at, role: 'user', at: `2026-03-10T08:${String(10 + at).padStart(2, '0')}:00.000Z`, markdown: `m${100 + at}` }));
    const older = [{ id: 7, role: 'user', at: '2026-03-09T08:00:00.000Z', markdown: 'older' }];
    const { api, calls } = fakeApi({ history: [reply(200, { rows: page }), reply(200, { rows: older })] });
    const { chat } = chatWith(api);

    await chat.load();
    await chat.loadOlder();

    expect(calls.history).toEqual([undefined, { at: '2026-03-10T08:10:00.000Z', id: 100 }]);
    expect(chat.state.rows.map((row) => row.id).slice(0, 2)).toEqual([7, 100]);
    expect(chat.state.hasMore).toBe(false);
  });
});

describe('chat screen: toolbar', () => {
  async function ready() {
    const { api } = fakeApi({ history: [reply(200, { rows: HISTORY })] });
    const made = chatWith(api);
    await made.chat.load();
    return made.chat;
  }

  const TWO_ANSWERS = [
    { id: 1, role: 'user', at: '2026-03-10T09:12:00.000Z', markdown: 'Who approves leave?' },
    { id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Your line manager approves it.' },
    { id: 3, role: 'user', at: '2026-03-10T09:13:00.000Z', markdown: 'And travel?' },
    { id: 4, role: 'rais', at: '2026-03-10T09:13:30.000Z', markdown: 'The finance team approves travel.' },
  ];

  async function withTwo() {
    const { api } = fakeApi({ history: [reply(200, { rows: TWO_ANSWERS })] });
    const made = chatWith(api);
    await made.chat.load();
    return made.chat;
  }

  it('shows Copy, React, Reply and More under the newest answer without a tap', async () => {
    const chat = await ready();

    expect(labels(view(chat.state, CTX).msgs.nodes)).toEqual(['Copy', 'React', 'Reply', 'More', 'Scroll to latest']);
    expect(withClass(view(chat.state, CTX).msgs.nodes, 'acts')).toHaveLength(1);
  });

  it('offers Copy, React, Reply and More on an older answer shown on tap', async () => {
    const chat = await withTwo();

    chat.select(2);
    const nodes = view(chat.state, CTX).msgs.nodes;

    expect(withClass(nodes, 'pick').filter((node) => node.attrs?.class === 'pick on').map((node) => labels([node]))).toEqual([['Copy', 'React', 'Reply', 'More']]);
  });

  it('offers Copy and Delete on the reader’s own selected message', async () => {
    const chat = await ready();

    chat.select(1);
    const pick = withClass(view(chat.state, CTX).msgs.nodes, 'pick').find((node) => node.attrs?.class === 'pick on');

    expect(pick === undefined ? null : labels([pick])).toEqual(['Copy', 'Save as skill', 'Delete']);
  });

  it('keeps the newest answer’s action row and hides an older answer’s pick until it is selected', async () => {
    const chat = await withTwo();

    const before = view(chat.state, CTX).msgs.nodes;
    expect(withClass(before, 'pick').map((node) => node.attrs?.class)).toEqual(['pick auto']);
    chat.select(2);
    const after = view(chat.state, CTX).msgs.nodes;
    expect(withClass(after, 'pick').map((node) => node.attrs?.class)).toEqual(['pick on']);
    expect(withClass(after, 'acts')).toHaveLength(1);

    chat.select(2);
    expect(withClass(view(chat.state, CTX).msgs.nodes, 'pick').map((node) => node.attrs?.class)).toEqual(['pick auto']);
  });

  it('offers Start thread, Post to chat and Delete in the More menu, and marks a posted answer as Posted', async () => {
    const { api } = fakeApi({
      history: [reply(200, { rows: HISTORY })],
      targets: [reply(200, [{ chatId: -1001, title: 'Berlin Team' }])],
      post: [reply(200, { messageId: 55 })],
    });
    const { chat } = chatWith(api);
    await chat.load();

    chat.toggleMenu(2);
    const menu = withClass(view(chat.state, CTX).msgs.nodes, 'moremenu');
    expect(menu.map((node) => allElements([node]).filter((item) => item.tag === 'button').map((item) => [textIn(item), item.attrs?.disabled]))).toEqual([
      [['Start thread', undefined], ['Post to chat', undefined], ['Delete', undefined]],
    ]);
    expect(withClass(view(chat.state, CTX).msgs.nodes, 'acts')[0]?.attrs).toEqual({ class: 'foot acts', role: 'toolbar', 'aria-label': 'Message actions' });

    await chat.openSheet(2);
    expect(chat.state.menu).toBeNull();
    chat.pick(-1001);
    await chat.post();
    chat.toggleMenu(2);
    const posted = withClass(view(chat.state, CTX).msgs.nodes, 'moremenu');
    expect(posted.map((node) => allElements([node]).filter((item) => item.tag === 'button').map((item) => [textIn(item), item.attrs?.disabled]))).toEqual([
      [['Start thread', undefined], ['Posted', ''], ['Delete', undefined]],
    ]);
  });
});

describe('chat screen: reply and quote', () => {
  const WITH_REPLY = [
    { id: 1, role: 'user', at: '2026-03-10T09:12:00.000Z', markdown: 'Who approves leave?' },
    { id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Your **line manager** approves it.' },
    { id: 3, role: 'user', at: '2026-03-10T09:13:00.000Z', markdown: 'And for travel?', reply: { messageId: 2, quote: 'Your line manager' } },
  ];

  async function ready(rows: unknown[] = HISTORY) {
    const fake = fakeApi({ history: [reply(200, { rows })] });
    const made = chatWith(fake.api);
    await made.chat.load();
    return made;
  }

  it('shows the stored quote above the question and highlights the original when the quote is tapped', async () => {
    const { chat } = await ready(WITH_REPLY);

    const nodes = view(chat.state, CTX).msgs.nodes;
    const bubble = allElements(nodes).find((node) => node.attrs?.class === 'me reply');
    expect(bubble === undefined ? null : textIn(bubble)).toBe('RaisYour line managerAnd for travel?');
    expect(withClass(nodes, 'qblock').map((node) => [node.tag, node.attrs?.['data-action'], node.attrs?.['data-id'], textIn(node)])).toEqual([
      ['button', 'quote-jump', '2', 'RaisYour line manager'],
    ]);

    chat.jumpTo(2);
    expect(withClass(view(chat.state, CTX).msgs.nodes, 'hl').map((node) => node.attrs?.['data-id'])).toEqual(['2']);
    chat.clearHighlight();
    expect(withClass(view(chat.state, CTX).msgs.nodes, 'hl')).toEqual([]);
  });

  it('starts the reply bar with the plain answer text when Reply is pressed on an answer', async () => {
    const { chat } = await ready();

    chat.startReply(2);
    const screen = view(chat.state, CTX);
    const bar = screen.reply;
    expect(chat.state.reply).toEqual({ messageId: 2, quote: 'Your line manager approves it.', label: 'Replying to Rais', icon: 'reply' });
    expect(bar === null || typeof bar === 'string' ? null : bar.attrs?.class).toBe('replybar');
    if (bar === null) throw new Error('no reply bar');
    expect(allElements([bar]).filter((node) => node.attrs?.class === 'rb-l' || node.attrs?.class === 'rb-t').map(textIn)).toEqual(['Replying to Rais', 'Your line manager approves it.']);
    expect(labels([bar])).toEqual(['Cancel reply']);
    expect(iconsIn([bar])).toEqual(['#i-reply', '#i-close']);
  });

  it('keeps a space between list items, nested items, line breaks and table cells in the quote of a reply', async () => {
    const markdown = ['- Review **open** items', '  - in the tracker', '- Send the weekly note', '', 'Room A', 'Room B', '', '| Day | Time |', '| --- | --- |', '| Monday | 10:00 |'].join('\n');
    const { chat } = await ready([{ id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown }]);

    chat.startReply(2);

    expect(chat.state.reply?.quote).toBe('Review open items in the tracker Send the weekly note Room A Room B Day Time Monday 10:00');
  });

  it('trims a quote and cuts it at 500 characters', () => {
    const exact = 'a'.repeat(500);
    expect(MAX_QUOTE_CHARS).toBe(500);
    expect(quoteOf(`  ${exact}  `)).toBe(exact);
    expect(quoteOf('a'.repeat(501))).toBe(exact);
    expect(quoteOf('   ')).toBe('');
    expect(plainTextOf('Your **line manager** approves it.\n\nSecond line.')).toBe('Your line manager approves it. Second line.');
  });

  it('never cuts a quote inside an emoji at the 500 character limit', () => {
    expect(quoteOf(`${'a'.repeat(499)}\u{1F600}b`)).toBe('a'.repeat(499));
    expect(quoteOf(`${'a'.repeat(498)}\u{1F600}b`)).toBe(`${'a'.repeat(498)}\u{1F600}`);
  });

  it('shows a quote whose original is not loaded as text, with no jump', async () => {
    const { chat } = await ready([{ id: 3, role: 'user', at: '2026-03-10T09:13:00.000Z', markdown: 'And for travel?', reply: { messageId: 2, quote: 'Your line manager' } }]);

    const blocks = withClass(view(chat.state, CTX).msgs.nodes, 'qblock');

    expect(blocks.map((node) => [node.tag, node.attrs?.['data-action'], textIn(node)])).toEqual([['div', undefined, 'RaisYour line manager']]);
  });

  it('drops a history reply whose quote is over 500 characters or untrimmed, or whose id is out of range', async () => {
    const row = (id: number, reply: unknown) => ({ id, role: 'user', at: '2026-03-10T09:13:00.000Z', markdown: `question ${id}`, reply });
    const { chat } = await ready([
      row(1, { messageId: 2, quote: 'a'.repeat(501) }),
      row(3, { messageId: 2, quote: ' padded ' }),
      row(5, { messageId: 2147483647, quote: 'kept text' }),
      row(7, { messageId: 2, quote: 'a'.repeat(500) }),
    ]);

    expect(chat.state.rows.map((item) => item.reply)).toEqual([undefined, undefined, undefined, { messageId: 2, quote: 'a'.repeat(500) }]);
  });

  it('quotes the selected text from an answer under the Quoting label', async () => {
    const { chat } = await ready();

    chat.startQuote(2, '  Anything longer needs the Director.  ');

    expect(chat.state.reply).toEqual({ messageId: 2, quote: 'Anything longer needs the Director.', label: 'Quoting', icon: 'quote' });
    const bar = view(chat.state, CTX).reply;
    if (bar === null) throw new Error('no reply bar');
    expect(allElements([bar]).filter((node) => node.attrs?.class === 'rb-l' || node.attrs?.class === 'rb-t').map(textIn)).toEqual(['Quoting', 'Anything longer needs the Director.']);
    expect(iconsIn([bar])).toEqual(['#i-quote', '#i-close']);
  });

  it('takes no quote from selected text at today’s limit', async () => {
    const { chat } = chatWith(fakeApi({ history: [reply(200, { rows: HISTORY, limit: true })] }).api);
    await chat.load();

    chat.startQuote(2, 'line manager');

    expect(chat.state.reply).toBeNull();
    expect(view(chat.state, CTX).reply).toBeNull();
  });

  it('sends the reply with the question and keeps the quote in the sent bubble', async () => {
    const fake = fakeApi({
      history: [reply(200, { rows: HISTORY })],
      send: [reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Done.' } })],
    });
    const { chat } = chatWith(fake.api);
    await chat.load();

    chat.startReply(2);
    const sending = chat.send('And for travel?');
    const whilePending = view(chat.state, CTX).msgs.nodes;
    const local = allElements(whilePending).find((node) => node.attrs?.class === 'me reply');
    expect(local === undefined ? null : textIn(local)).toBe('RaisYour line manager approves it.And for travel?');

    await sending;

    expect(fake.calls.send).toEqual([{ text: 'And for travel?', clientId: 'client-id-0001', reply: { messageId: 2, quote: 'Your line manager approves it.' } }]);
    expect(chat.state.reply).toBeNull();
    expect(chat.state.rows[3]).toMatchObject({ id: 20, markdown: 'And for travel?', reply: { messageId: 2, quote: 'Your line manager approves it.' } });
    const sent = allElements(view(chat.state, CTX).msgs.nodes).find((node) => node.attrs?.class === 'me reply');
    expect(sent === undefined ? null : textIn(sent)).toBe('RaisYour line manager approves it.And for travel?');
  });

  it('clears the reply bar on cancel', async () => {
    const { chat } = await ready();

    chat.startReply(2);
    chat.cancelReply();

    expect(chat.state.reply).toBeNull();
    expect(view(chat.state, CTX).reply).toBeNull();
  });

  it('retries a failed reply with the same quote', async () => {
    const fake = fakeApi({
      history: [reply(200, { rows: HISTORY })],
      send: [reply(500, null), reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Done.' } })],
    });
    const { chat } = chatWith(fake.api);
    await chat.load();
    chat.startReply(2);

    await chat.send('And for travel?');
    expect(chat.state.failed[0]?.reply).toEqual({ messageId: 2, quote: 'Your line manager approves it.' });
    await chat.retry('l-client-id-0001');

    expect(fake.calls.send).toEqual([
      { text: 'And for travel?', clientId: 'client-id-0001', reply: { messageId: 2, quote: 'Your line manager approves it.' } },
      { text: 'And for travel?', clientId: 'client-id-0001', reply: { messageId: 2, quote: 'Your line manager approves it.' } },
    ]);
    expect(chat.state.failed).toEqual([]);
  });
});

describe('chat screen: post to chat sheet', () => {
  async function opened(targets: ChatReply, extra: { post?: ChatReply[] } = {}) {
    const fake = fakeApi({ history: [reply(200, { rows: HISTORY })], targets: [targets], ...extra });
    const made = chatWith(fake.api);
    await made.chat.load();
    await made.chat.openSheet(2);
    return { chat: made.chat, calls: fake.calls };
  }

  it('says there are no groups and offers no Post button when the reader has no targets', async () => {
    const { chat } = await opened(reply(200, []));

    const sheet = view(chat.state, CTX).sheet ?? [];

    expect(textIn({ tag: 'div', children: sheet })).toContain('No groups to post to.');
    expect(allElements(sheet).filter((node) => node.attrs?.['data-action'] === 'post')).toEqual([]);
  });

  it('lists two groups unselected with Post disabled, then enables Post once one is picked', async () => {
    const { chat } = await opened(reply(200, [{ chatId: -1001, title: 'Berlin Team' }, { chatId: -1002, title: 'Leads' }]));

    const radios = () => allElements(view(chat.state, CTX).sheet ?? []).filter((node) => node.attrs?.role === 'radio');
    const postButton = () => allElements(view(chat.state, CTX).sheet ?? []).find((node) => node.attrs?.['data-action'] === 'post');
    expect(radios().map((node) => [textIn(node), node.attrs?.['aria-checked']])).toEqual([['BTBerlin Team', 'false'], ['LELeads', 'false']]);
    expect(postButton()?.attrs?.disabled).toBe('');

    chat.pick(-1002);

    expect(radios().map((node) => node.attrs?.['aria-checked'])).toEqual(['false', 'true']);
    expect(postButton()?.attrs?.disabled).toBeUndefined();
  });

  it('says under the list which groups it holds, and says nothing of it without a list', async () => {
    const lines = async (targets: ChatReply) => withClass(view((await opened(targets)).chat.state, CTX).sheet ?? [], 'sh-line').map(textIn);

    expect(await lines(reply(200, [{ chatId: -1001, title: 'Berlin Team' }]))).toEqual(['Only groups we share, where you may post.']);
    expect(await lines(reply(200, []))).toEqual(['No groups to post to.']);
  });

  it('posts the answer to the picked group, closes the sheet and confirms with the group name', async () => {
    const { chat, calls } = await opened(reply(200, [{ chatId: -1001, title: 'Berlin Team' }, { chatId: -1002, title: 'Leads' }]), { post: [reply(200, { messageId: 55 })] });

    chat.pick(-1002);
    await chat.post();

    expect(calls.post).toEqual([{ answerId: 2, chatId: -1002 }]);
    expect(chat.state.sheet).toBeNull();
    expect(chat.state.note).toEqual({ kind: 'ok', text: 'Posted to Leads' });
    chat.toggleMenu(2);
    expect(withClass(view(chat.state, CTX).msgs.nodes, 'moremenu').map(textIn)).toEqual(['Start threadPostedDelete']);
  });

  it('closes the sheet and notes “Posted in part.” when the server answers partial', async () => {
    const { chat } = await opened(reply(200, [{ chatId: -1001, title: 'Berlin Team' }]), { post: [reply(200, { state: 'partial' })] });

    chat.pick(-1001);
    await chat.post();

    expect(chat.state.sheet).toBeNull();
    expect(chat.state.note).toEqual({ kind: 'ok', text: 'Posted in part.' });
    expect(view(chat.state, CTX).note?.nodes.map(textIn)).toContain('Posted in part.');
    chat.toggleMenu(2);
    expect(withClass(view(chat.state, CTX).msgs.nodes, 'moremenu').map(textIn)).toEqual(['Start threadPostedDelete']);
  });

  it('keeps the sheet open with an error line when the post fails', async () => {
    const { chat } = await opened(reply(200, [{ chatId: -1001, title: 'Berlin Team' }]), { post: [reply(500, null)] });

    expect(chat.state.sheet?.chosen).toBe(-1001);
    await chat.post();
    const sheet = view(chat.state, CTX).sheet ?? [];

    expect(textIn({ tag: 'div', children: sheet })).toContain('Couldn’t post. Try again.');
    expect(chat.state.sheet?.busy).toBe(false);
  });

  it.each([
    ['the canonical 403 body', { state: 'not_available' }],
    ['an empty 403 body', null],
  ])('says the answer cannot go there, with no retry wording, when the post is refused with %s', async (_name, body) => {
    const { chat } = await opened(reply(200, [{ chatId: -1001, title: 'Berlin Team' }]), { post: [reply(403, body)] });

    await chat.post();
    const sheet = view(chat.state, CTX).sheet ?? [];

    expect(withClass(sheet, 'sh-msg').map(textIn)).toEqual(['You can’t post this answer there.']);
    expect(textIn({ tag: 'div', children: sheet })).not.toContain('Try again');
    expect(chat.state.sheet?.busy).toBe(false);
  });

  it('keeps the retry wording when the post fails on the server', async () => {
    const { chat } = await opened(reply(200, [{ chatId: -1001, title: 'Berlin Team' }]), { post: [reply(500, null)] });

    await chat.post();
    const text = textIn({ tag: 'div', children: view(chat.state, CTX).sheet ?? [] });

    expect(text).toContain('Couldn’t post. Try again.');
    expect(text).not.toContain('You can’t post this answer there.');
  });

  it('keeps the group list where it was scrolled when the sheet is drawn again', () => {
    const list = { scrollTop: 240 };
    const fresh = { scrollTop: 0 };
    let current: { scrollTop: number } | null = list;
    const layer = {
      querySelector: () => current,
      replaceChildren: () => {
        current = fresh;
      },
    };

    swapSheet(layer, [{}]);

    expect(fresh.scrollTop).toBe(240);
  });

  it('builds each target tile from letters and digits only, never punctuation or quotes', async () => {
    const titles = ['Superheroes (QA)', '“Quotes” & Co', 'Berlin', 'Zürich 2026'];
    const { chat } = await opened(reply(200, titles.map((title, at) => ({ chatId: -1001 - at, title }))));

    const tiles = withClass(view(chat.state, CTX).sheet ?? [], 'tile').map(textIn);

    expect(tiles).toEqual(['SQ', 'QC', 'BE', 'Z2']);
  });

  it('uses a neutral glyph for a target name without a letter or digit', () => {
    expect(initials('(!) &&')).toBe('#');
  });

  it('shows the limit text in the sheet when the post is refused by the rate limit', async () => {
    const { chat } = await opened(reply(200, [{ chatId: -1001, title: 'Berlin Team' }]), { post: [reply(429, { state: 'rate_limited', notice: 'limit' })] });

    await chat.post();
    const sheet = view(chat.state, CTX).sheet ?? [];

    expect(textIn({ tag: 'div', children: sheet })).toContain('Too many posts. Try again in a few minutes.');
    expect(textIn({ tag: 'div', children: sheet })).not.toContain('Couldn’t post');
    expect(chat.state.sheet?.busy).toBe(false);
  });

  it('renders the limit text for a sheet whose error is the limit value', async () => {
    const { chat } = await opened(reply(200, [{ chatId: -1001, title: 'Berlin Team' }]));
    const sheet: ChatSheet = { ...(chat.state.sheet as ChatSheet), chosen: -1001, error: 'limit' };

    const nodes = view({ ...chat.state, sheet }, CTX).sheet ?? [];

    expect(textIn({ tag: 'div', children: nodes })).toContain('Too many posts. Try again in a few minutes.');
  });
});

describe('chat screen: sending', () => {
  const ANSWER = { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Done.' };

  async function readyWith(send: ChatReply[]) {
    const fake = fakeApi({ history: [reply(200, { rows: [] })], send });
    const made = chatWith(fake.api);
    await made.chat.load();
    return { ...made, calls: fake.calls };
  }

  it('shows the thinking state while the answer is pending and the answer after it arrives', async () => {
    let finish: (value: ChatReply) => void = () => undefined;
    const pending = new Promise<ChatReply>((resolve) => (finish = resolve));
    const { api } = fakeApi({ history: [reply(200, { rows: [] })] });
    const { chat } = chatWith({ ...api, send: () => pending });
    await chat.load();

    const sending = chat.send('  Hello  ');
    const during = view(chat.state, CTX);
    expect(during.thinking).toBe(true);
    expect(withClass(during.msgs.nodes, 'think').map((node) => node.attrs?.['aria-label'])).toEqual(['Rais is thinking']);
    expect(during.msgs.nodes.map(textIn)).toContain('Hello');

    finish(reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: ANSWER }));
    await sending;

    expect(view(chat.state, CTX).thinking).toBe(false);
    expect(chat.state.rows.map((row) => [row.id, row.role])).toEqual([[20, 'user'], [21, 'rais']]);
  });

  it('keeps the failed message and retries it under the same clientId, once', async () => {
    const { chat, calls, issued } = await readyWith([reply(503, { state: 'busy' }), reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: ANSWER })]);

    await chat.send('Hello');
    const failed = view(chat.state, CTX);
    expect(withClass(failed.msgs.nodes, 'fl').map(textIn)).toEqual(['Hello']);
    expect(labels(failed.msgs.nodes)).toEqual(['Not sent. Try again', 'Remove unsent message']);

    await chat.retry('l-client-id-0001');

    expect(calls.send).toEqual([{ text: 'Hello', clientId: 'client-id-0001' }, { text: 'Hello', clientId: 'client-id-0001' }]);
    expect(issued()).toBe(1);
    expect(chat.state.failed).toEqual([]);
    expect(chat.state.rows.map((row) => [row.id, row.markdown])).toEqual([[20, 'Hello'], [21, 'Done.']]);
  });

  it('keeps a question that was not sent where it stood when the chat is loaded again', async () => {
    const elsewhere = { id: 20, role: 'user', at: '2026-03-10T10:05:00.000Z', markdown: 'Asked elsewhere' };
    const { api } = fakeApi({ history: [reply(200, { rows: HISTORY }), reply(200, { rows: [...HISTORY, elsewhere] })], send: [reply(503, null)] });
    const { chat } = chatWith(api);
    await chat.load();
    await chat.send('Hello');

    await chat.load();

    expect(withClass(view(chat.state, CTX).msgs.nodes, 'fl').map(textIn)).toEqual(['Hello']);
    expect(chat.state.rows.map((row) => row.markdown).slice(2)).toEqual(['Thanks', 'Hello', 'Asked elsewhere']);
  });

  it('keeps a question that was not sent below the one before it when a load finds that one answered', async () => {
    const found = [
      { id: 20, role: 'user', at: '2026-03-10T10:00:01.000Z', markdown: 'First', clientId: 'client-id-0001' },
      { id: 21, role: 'rais', at: '2026-03-10T10:00:02.000Z', markdown: 'Answer to the first', clientId: 'client-id-0001' },
    ];
    const { api } = fakeApi({ history: [reply(200, { rows: HISTORY }), reply(200, { rows: [...HISTORY, ...found] })], send: [reply(500, null), reply(500, null)] });
    const { chat } = chatWith(api);
    await chat.load();
    await chat.send('First');
    await chat.send('Second');

    await chat.load();

    expect(chat.state.rows.map((row) => row.markdown).slice(2)).toEqual(['Thanks', 'First', 'Answer to the first', 'Second']);
    expect(chat.state.failed.map((item) => item.text)).toEqual(['Second']);
  });

  it('keeps a recording with a quote as a question not sent at today’s limit while the composer holds another quote', async () => {
    const { api } = fakeApi({ history: [reply(200, { rows: [...HISTORY, { id: 4, role: 'rais', at: '2026-03-10T09:14:00.000Z', markdown: 'You are welcome.' }] })] });
    let limit!: (value: ChatReply) => void;
    api.voice = () => Promise.resolve(reply(200, { state: 'heard', transcript: 'When is it?' }));
    api.sendVoice = () => new Promise((resolve) => (limit = resolve));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:recording');
    onTestFinished(() => void vi.restoreAllMocks());
    const { chat } = chatWith(api);
    await chat.load();
    chat.startReply(2, 'line manager');
    const sending = chat.sendVoice({ blob: new Blob(['spoken']), type: 'audio/webm', seconds: 2, bars: [1, 2] });
    await vi.waitFor(() => expect(limit).toBeTypeOf('function'));
    chat.startReply(4, 'welcome');

    limit(reply(200, { answer: null, notice: 'limit' }));
    await sending;

    expect(chat.state.rows.slice(4).map((row) => [row.voice?.url, row.reply?.quote])).toEqual([['blob:recording', 'line manager']]);
    expect([chat.state.failed.length, chat.state.reply?.quote]).toEqual([1, 'welcome']);
  });

  it('shows a question that was not sent once when the chat is loaded again and the server holds it without an answer', async () => {
    const held = { id: 20, role: 'user', at: '2026-03-10T10:00:01.000Z', markdown: 'Hello', clientId: 'client-id-0001' };
    const { api } = fakeApi({ history: [reply(200, { rows: HISTORY }), reply(200, { rows: [...HISTORY, held] })], send: [reply(500, null)] });
    const { chat } = chatWith(api);
    await chat.load();
    await chat.send('Hello');

    await chat.load();

    expect(chat.state.rows.filter((row) => row.markdown === 'Hello').map((row) => row.id)).toEqual(['l-client-id-0001']);
  });

  it('counts a send whose result added a Rais row as answered', async () => {
    const { chat } = await readyWith([reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: ANSWER })]);

    await chat.send('Hello');

    expect(chat.state.answered).toBe(1);
  });

  it('counts no answer for a send the limit refused, even when the history ends in a Rais answer', async () => {
    const { api } = fakeApi({ history: [reply(200, { rows: HISTORY.slice(0, 2) })], send: [reply(200, { answer: null, notice: 'limit' })] });
    const { chat } = chatWith(api);
    await chat.load();
    expect(chat.state.rows[chat.state.rows.length - 1]?.role).toBe('rais');

    await chat.send('Hello');

    expect(chat.state.answered).toBe(0);
  });

  it('counts no answer for a send whose result carries the question and no Rais row', async () => {
    const { chat } = await readyWith([reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: null, notice: 'card_in_chat' })]);

    await chat.send('Hello');

    expect(chat.state.answered).toBe(0);
  });

  it('treats a network failure like a failed send', async () => {
    const { chat } = await readyWith([reply(0, null)]);

    await chat.send('Hello');

    expect(chat.state.failed[0]?.text).toBe('Hello');
    expect(chat.state.pending).toBeNull();
  });

  it('locks the composer with the limit note when the send answers the limit', async () => {
    const { chat } = await readyWith([reply(200, { answer: null, notice: 'limit' })]);

    await chat.send('Hello');
    const screen = view(chat.state, CTX);

    expect(screen.composer).toEqual({ locked: true, canSend: false });
    expect(screen.note?.nodes.map(textIn)).toContain('You’ve reached today’s question limit.');
  });

  it('removes the bubble of a question the limit refused, so no row remains to select', async () => {
    const { chat } = await readyWith([reply(200, { answer: null, notice: 'limit' })]);

    await chat.send('Hello');

    expect(chat.state.rows).toEqual([]);
    expect(chat.state.pending).toBeNull();
    expect(chat.state.failed).toEqual([]);
  });

  it('gives the refused question back as the draft of the field, ahead of what was typed since', async () => {
    const { chat } = await readyWith([reply(200, { answer: null, notice: 'limit' })]);

    await chat.send('Hello');
    const empty = { value: '' };
    const typed = { value: 'and one more thing' };

    expect(restoreDraft(empty, chat.state.draft)).toBe(true);
    expect(restoreDraft(typed, chat.state.draft)).toBe(true);
    expect(empty.value).toBe('Hello');
    expect(typed.value).toBe('Hello\nand one more thing');
  });

  it('puts the refused question back ahead of the typed text when the two together fill the field exactly', async () => {
    const { chat } = await readyWith([reply(200, { answer: null, notice: 'limit' })]);
    await chat.send('Hello');
    const typed = { value: 'a'.repeat(4000 - 'Hello\n'.length) };

    expect(restoreDraft(typed, chat.state.draft)).toBe(true);
    expect(typed.value).toHaveLength(4000);
    expect(typed.value.startsWith('Hello\na')).toBe(true);
  });

  it('leaves the field exactly as typed when the refused question and the typed text would be longer than the server takes', async () => {
    const { chat } = await readyWith([reply(200, { answer: null, notice: 'limit' })]);
    await chat.send('Hello');
    const typed = { value: 'a'.repeat(4000 - 'Hello\n'.length + 1) };

    expect(restoreDraft(typed, chat.state.draft)).toBe(false);
    expect(typed.value).toBe('a'.repeat(3995));
  });

  it('puts nothing in the field when there is no draft', () => {
    const field = { value: 'typed' };

    expect(restoreDraft(field, null)).toBe(false);
    expect(field.value).toBe('typed');
  });

  describe('the field of the composer', () => {
    async function pendingChat() {
      let finish: (value: ChatReply) => void = () => undefined;
      const answer = new Promise<ChatReply>((resolve) => (finish = resolve));
      const fake = fakeApi({ history: [reply(200, { rows: [] })] });
      const sends: string[] = [];
      const { chat } = chatWith({ ...fake.api, send: (text) => (sends.push(text), answer) });
      await chat.load();
      return { chat, sends, finish: () => finish(reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: ANSWER })) };
    }

    it('takes the typed follow-up out of the field while Rais is still answering, and does not send it yet', async () => {
      const { chat, sends } = await pendingChat();
      void chat.send('First question');
      const field = { value: 'Follow-up typed while thinking' };

      const sent = submitFrom(chat, field);

      expect(sent).toBe(true);
      expect(field.value).toBe('');
      expect(sends).toEqual(['First question']);
    });

    it('keeps a field of more than 4000 characters untouched and sends nothing', async () => {
      const { chat, sends } = await pendingChat();
      const field = { value: 'a'.repeat(4001) };

      const sent = submitFrom(chat, field);

      expect(sent).toBe(false);
      expect(field.value).toBe('a'.repeat(4001));
      expect(sends).toEqual([]);
    });

    it('sends a field of exactly 4000 characters and empties it', async () => {
      const { chat, sends } = await pendingChat();
      const field = { value: 'a'.repeat(4000) };

      const sent = submitFrom(chat, field);

      expect(sent).toBe(true);
      expect(field.value).toBe('');
      expect(sends).toEqual(['a'.repeat(4000)]);
    });

    it('measures the 4000 characters on the trimmed text', async () => {
      const { chat, sends } = await pendingChat();
      const field = { value: `  ${'a'.repeat(4000)}  ` };

      const sent = submitFrom(chat, field);

      expect(sent).toBe(true);
      expect(sends).toEqual(['a'.repeat(4000)]);
    });

    it('empties the field and sends once the answer has arrived', async () => {
      const { chat, sends, finish } = await pendingChat();
      const first = chat.send('First question');
      finish();
      await first;
      const field = { value: 'Follow-up' };

      const sent = submitFrom(chat, field);

      expect(sent).toBe(true);
      expect(field.value).toBe('');
      expect(sends).toEqual(['First question', 'Follow-up']);
    });
  });

  it('shows the not available screen when a send is refused', async () => {
    const { chat } = await readyWith([reply(403, { state: 'not_available' })]);

    await chat.send('Hello');

    expect(view(chat.state, CTX).msgs.nodes.map(textIn)).toEqual(['', 'This chat isn’t available to you.']);
  });

  it('does not send blank text', async () => {
    const { chat, calls } = await readyWith([]);

    await chat.send('   ');

    expect(calls.send).toEqual([]);
  });
});

describe('chat screen: stamps', () => {
  it('names today, yesterday and an older date in the reader’s zone', () => {
    expect(formatStamp('2026-03-10T09:12:00.000Z', CTX)).toBe('Today 9:12 AM');
    expect(formatStamp('2026-03-09T17:47:00.000Z', CTX)).toBe('Yesterday 5:47 PM');
    expect(formatStamp('2026-01-04T08:05:00.000Z', CTX)).toBe('Jan 4, 8:05 AM');
  });

  it('gives no stamp for an invalid time', () => {
    expect(formatStamp('not a date', CTX)).toBe('');
  });
});

describe('group start link', () => {
  const HASH = '#tgWebAppData=query_id%3DAAH%26user%3D%257B%2522id%2522%253A7006%257D&tgWebAppVersion=8.0';

  it('sends a start_param in the page id format to its page, keeping the hash', () => {
    expect(startTarget({ initDataUnsafe: { start_param: 'Abcd1234Efgh5678Ijkl_-' } }, HASH)).toBe(
      '/a/Abcd1234Efgh5678Ijkl_-#tgWebAppData=query_id%3DAAH%26user%3D%257B%2522id%2522%253A7006%257D&tgWebAppVersion=8.0',
    );
  });

  it('stays on the chat for a missing or malformed start_param', () => {
    const malformed = ['Abcd1234Efgh5678Ijkl_', 'Abcd1234Efgh5678Ijkl_-x', 'Abcd1234Efgh5678Ijk/..', '../../api/chat/post', 42];
    for (const param of malformed) expect(startTarget({ initDataUnsafe: { start_param: param } }, HASH)).toBeNull();
    expect(startTarget({ initDataUnsafe: {} }, HASH)).toBeNull();
    expect(startTarget(null, HASH)).toBeNull();
  });

  describe('when the page loads', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.resetModules();
    });

    it('replaces the location with the answer page for a start_param, keeping the launch hash', async () => {
      const replace = vi.fn();
      const storage = memoryStorage();
      vi.stubGlobal('document', { getElementById: () => ({}) });
      vi.stubGlobal('location', { hash: HASH, replace });
      vi.stubGlobal('sessionStorage', storage);
      vi.stubGlobal('Telegram', { WebApp: { initDataUnsafe: { start_param: 'Abcd1234Efgh5678Ijkl_-', auth_date: '1796000000' } } });
      vi.resetModules();

      await import('../../site/chat/assets/chat.js');

      expect(replace.mock.calls).toEqual([[`/a/Abcd1234Efgh5678Ijkl_-${HASH}`]]);
      expect(storage.items.get(STARTED_KEY)).toBe('Abcd1234Efgh5678Ijkl_-@1796000000');
    });

    it('stays on the chat when the launch redirect was already taken in this session', async () => {
      const replace = vi.fn();
      const storage = memoryStorage({ [STARTED_KEY]: 'Abcd1234Efgh5678Ijkl_-@1796000000' });
      vi.stubGlobal('document', { getElementById: (id: string) => (id === 'root' ? {} : null) });
      vi.stubGlobal('location', { hash: HASH, replace });
      vi.stubGlobal('sessionStorage', storage);
      vi.stubGlobal('Telegram', { WebApp: { initDataUnsafe: { start_param: 'Abcd1234Efgh5678Ijkl_-', auth_date: '1796000000' } } });
      vi.resetModules();

      await import('../../site/chat/assets/chat.js');

      expect(replace.mock.calls).toEqual([]);
    });

    it('sends a start_param page once per Mini App session and skips the same page afterwards', () => {
      const storage = memoryStorage();
      const webApp = { initDataUnsafe: { start_param: 'Abcd1234Efgh5678Ijkl_-', auth_date: '1796000000' } };

      expect(launchTarget(webApp, HASH, storage)).toBe(`/a/Abcd1234Efgh5678Ijkl_-${HASH}`);
      expect(launchTarget(webApp, HASH, storage)).toBeNull();
      expect(storage.items.get(STARTED_KEY)).toBe('Abcd1234Efgh5678Ijkl_-@1796000000');
    });

    it('follows a different start_param page in the same Mini App session', () => {
      const storage = memoryStorage({ [STARTED_KEY]: 'Abcd1234Efgh5678Ijkl_-@1796000000' });
      const other = { initDataUnsafe: { start_param: 'Zyxw9876Vuts5432Rqpo_-', auth_date: '1796000000' } };

      expect(launchTarget(other, HASH, storage)).toBe(`/a/Zyxw9876Vuts5432Rqpo_-${HASH}`);
      expect(storage.items.get(STARTED_KEY)).toBe('Zyxw9876Vuts5432Rqpo_-@1796000000');
    });

    it('treats absent storage as nothing stored', () => {
      const webApp = { initDataUnsafe: { start_param: 'Abcd1234Efgh5678Ijkl_-' } };

      expect(launchTarget(webApp, HASH, undefined)).toBeNull();
      expect(takeFollowUp(undefined)).toBeNull();
      expect(markFromChat(undefined, `/a/${PAGE_ID}`)).toBe(false);
    });

    it('runs a stored follow-up in the chat instead of redirecting to a start_param page', async () => {
      const replace = vi.fn();
      const storage = memoryStorage({
        [FOLLOWUP_KEY]: JSON.stringify({ pageId: 'Abcd1234Efgh5678Ijkl_-', text: 'Why?' }),
      });
      vi.stubGlobal('document', { getElementById: (id: string) => (id === 'root' ? {} : null) });
      vi.stubGlobal('location', { hash: HASH, replace });
      vi.stubGlobal('sessionStorage', storage);
      vi.stubGlobal('Telegram', { WebApp: { initDataUnsafe: { start_param: 'Zyxw9876Vuts5432Rqpo_-' } } });
      vi.resetModules();

      await import('../../site/chat/assets/chat.js');

      expect(replace.mock.calls).toEqual([]);
      expect(storage.items.has(FOLLOWUP_KEY)).toBe(false);
    });
  });
});

describe('answer page opened from the chat', () => {
  it('marks a real answer page id before the chat opens it and ignores other links or malformed ids', () => {
    const storage = memoryStorage();

    expect(markFromChat(storage, `/a/${PAGE_ID}`)).toBe(true);
    expect(storage.items.get(FROM_CHAT_KEY)).toBe(PAGE_ID);
    expect(markFromChat(storage, 'https://rais.example.org/a/' + PAGE_ID)).toBe(false);
    expect(markFromChat(storage, '/a/../admin')).toBe(false);
    expect(markFromChat(storage, '/a/Abcd1234Efgh5678')).toBe(false);
    expect(markFromChat(storage, `/a/${PAGE_ID}x`)).toBe(false);
    expect(storage.items.get(FROM_CHAT_KEY)).toBe(PAGE_ID);
    expect(markFromChat({ setItem: () => { throw new Error('quota'); } }, `/a/${PAGE_ID}`)).toBe(false);
  });

  it('hides the Back button again when the page returns from the bfcache', () => {
    const listeners: Record<string, () => void> = {};
    const target = { addEventListener: (type: string, listener: () => void) => void (listeners[type] = listener) };
    let hidden = 0;
    const webApp = { BackButton: { hide: () => void (hidden += 1) } };

    hideBackOnPageshow(webApp, target);
    expect(hidden).toBe(1);
    listeners.pageshow?.();

    expect(hidden).toBe(2);
  });
});

describe('follow-up from an answer page', () => {
  const FOLLOW_PAGE = 'Abcd1234Efgh5678Ijkl_-';

  it('reads and removes a stored follow-up once', () => {
    const storage = memoryStorage({ [FOLLOWUP_KEY]: JSON.stringify({ pageId: FOLLOW_PAGE, text: '  Why?  ' }) });

    const first = takeFollowUp(storage);
    const second = takeFollowUp(storage);

    expect(first).toEqual({ pageId: FOLLOW_PAGE, text: 'Why?' });
    expect(second).toBeNull();
    expect(storage.items.has(FOLLOWUP_KEY)).toBe(false);
  });

  it('drops and removes a stored follow-up whose page id or text is invalid', () => {
    const bad = [
      'not json',
      JSON.stringify({ pageId: 'short', text: 'Why?' }),
      JSON.stringify({ pageId: FOLLOW_PAGE, text: '' }),
      JSON.stringify({ pageId: FOLLOW_PAGE, text: '   ' }),
      JSON.stringify({ pageId: FOLLOW_PAGE, text: 'a'.repeat(4001) }),
      JSON.stringify({ pageId: 42, text: 'Why?' }),
    ];
    for (const raw of bad) {
      const storage = memoryStorage({ [FOLLOWUP_KEY]: raw });
      expect(takeFollowUp(storage)).toBeNull();
      expect(storage.items.has(FOLLOWUP_KEY)).toBe(false);
    }
  });

  it('takes a stored follow-up at the 1 and 4000 character boundaries', () => {
    for (const text of ['a', 'a'.repeat(4000)]) {
      const storage = memoryStorage({ [FOLLOWUP_KEY]: JSON.stringify({ pageId: FOLLOW_PAGE, text }) });
      expect(takeFollowUp(storage)).toEqual({ pageId: FOLLOW_PAGE, text });
    }
  });

  it('sends a stored follow-up once with its page id and removes it', async () => {
    const storage = memoryStorage({ [FOLLOWUP_KEY]: JSON.stringify({ pageId: FOLLOW_PAGE, text: 'Why?' }) });
    const fake = fakeApi({
      history: [reply(200, { rows: [] })],
      send: [reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Done.' } })],
    });
    const { chat } = chatWith(fake.api);
    await chat.load();
    await deliverFollowUp(chat, takeFollowUp(storage), { value: '' });

    expect(fake.calls.send).toEqual([{ text: 'Why?', clientId: 'client-id-0001', pageId: FOLLOW_PAGE }]);
    expect(storage.items.has(FOLLOWUP_KEY)).toBe(false);
    expect(chat.state.rows.map((row) => [row.id, row.role, row.markdown])).toEqual([[20, 'user', 'Why?'], [21, 'rais', 'Done.']]);
  });

  it('sends a follow-up with its page id and keeps the page id on retry', async () => {
    const fake = fakeApi({
      history: [reply(200, { rows: [] })],
      send: [reply(500, null), reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Done.' } })],
    });
    const { chat } = chatWith(fake.api);
    await chat.load();

    await chat.send('Why?', FOLLOW_PAGE);
    await chat.retry('l-client-id-0001');

    expect(fake.calls.send).toEqual([
      { text: 'Why?', clientId: 'client-id-0001', pageId: FOLLOW_PAGE },
      { text: 'Why?', clientId: 'client-id-0001', pageId: FOLLOW_PAGE },
    ]);
    expect(chat.state.failed).toEqual([]);
    expect(chat.state.rows.map((row) => [row.id, row.role, row.markdown])).toEqual([[20, 'user', 'Why?'], [21, 'rais', 'Done.']]);
  });

  it('keeps the chat usable and shows a refused follow-up as failed with no page context when history still answers', async () => {
    const fake = fakeApi({
      history: [reply(200, { rows: [] }), reply(200, { rows: [] })],
      send: [reply(403, { state: 'not_available' })],
    });
    const { chat } = chatWith(fake.api);
    await chat.load();

    await chat.send('Why?', FOLLOW_PAGE);
    const screen = view(chat.state, CTX);

    expect(chat.state.phase).toBe('ready');
    expect(screen.gate).toBe(false);
    expect(screen.composer).toEqual({ locked: false, canSend: true });
    expect(withClass(screen.msgs.nodes, 'fl').map(textIn)).toEqual(['Why?']);
    expect(labels(screen.msgs.nodes)).toEqual(['Not sent. Try again', 'Remove unsent message']);
    expect(chat.state.failed).toEqual([{ clientId: 'client-id-0002', text: 'Why?', localId: 'l-client-id-0001' }]);
    expect(fake.calls.history).toHaveLength(2);
  });

  it('retries a refused follow-up as a plain question without its page', async () => {
    const fake = fakeApi({
      history: [reply(200, { rows: [] }), reply(200, { rows: [] })],
      send: [reply(403, { state: 'not_available' }), reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Done.' } })],
    });
    const { chat } = chatWith(fake.api);
    await chat.load();

    await chat.send('Why?', FOLLOW_PAGE);
    await chat.retry('l-client-id-0001');

    expect(fake.calls.send).toEqual([
      { text: 'Why?', clientId: 'client-id-0001', pageId: FOLLOW_PAGE },
      { text: 'Why?', clientId: 'client-id-0002' },
    ]);
    expect(chat.state.rows.map((row) => [row.id, row.role, row.markdown])).toEqual([[20, 'user', 'Why?'], [21, 'rais', 'Done.']]);
  });

  it('goes blocked when a refused follow-up is followed by a refused history', async () => {
    const fake = fakeApi({
      history: [reply(200, { rows: [] }), reply(403, { state: 'not_available' })],
      send: [reply(403, { state: 'not_available' })],
    });
    const { chat } = chatWith(fake.api);
    await chat.load();

    await chat.send('Why?', FOLLOW_PAGE);
    const screen = view(chat.state, CTX);

    expect(screen.gate).toBe(true);
    expect(screen.composer).toEqual({ locked: true, canSend: false });
    expect(screen.msgs.nodes.map(textIn)).toEqual(['', 'This chat isn’t available to you.']);
  });

  it('keeps a follow-up through a failed load and sends it once the load is retried', async () => {
    const entry = { pageId: FOLLOW_PAGE, text: 'Why?' };
    const field = { value: '' };
    const fake = fakeApi({
      history: [reply(500, null), reply(200, { rows: [] })],
      send: [reply(200, { question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Done.' } })],
    });
    const { chat } = chatWith(fake.api);
    await chat.load();
    expect(chat.state.phase).toBe('failed');

    const kept = await deliverFollowUp(chat, entry, field);
    expect(kept).toEqual(entry);
    expect(fake.calls.send).toEqual([]);

    await chat.load();
    expect(await deliverFollowUp(chat, kept, field)).toBeNull();
    expect(fake.calls.send).toEqual([{ text: 'Why?', clientId: 'client-id-0001', pageId: FOLLOW_PAGE }]);
    expect(chat.state.rows.map((row) => [row.id, row.role, row.markdown])).toEqual([[20, 'user', 'Why?'], [21, 'rais', 'Done.']]);
  });

  it('puts a follow-up into the composer field instead of sending it when the chat is at today’s limit', async () => {
    const entry = { pageId: FOLLOW_PAGE, text: 'Why?' };
    const field = { value: '' };
    const fake = fakeApi({ history: [reply(200, { rows: [], limit: true })] });
    const { chat } = chatWith(fake.api);
    await chat.load();

    expect(await deliverFollowUp(chat, entry, field)).toBeNull();

    expect(field.value).toBe('Why?');
    expect(fake.calls.send).toEqual([]);
    expect(view(chat.state, CTX).composer).toEqual({ locked: true, canSend: false });
  });

  it('keeps a follow-up as a question not sent, for its page, when the limit is reached and the field has no room for it', async () => {
    const field = { value: 'm'.repeat(3996) };
    const fake = fakeApi({ history: [reply(200, { rows: [], limit: true })] });
    const { chat } = chatWith(fake.api);
    await chat.load();

    expect(await deliverFollowUp(chat, { pageId: FOLLOW_PAGE, text: 'Why?' }, field)).toBeNull();

    expect(field.value).toBe('m'.repeat(3996));
    expect(chat.state.rows.map((row) => row.markdown)).toEqual(['Why?']);
    expect(chat.state.failed.map((item) => [item.text, item.pageId])).toEqual([['Why?', FOLLOW_PAGE]]);
  });
});
