// The chat screen of the Telegram Mini App. Three parts: a controller (state and the four API calls), a pure view
// that turns the state into plain node trees, and the browser glue. Answer and history text is only ever put on the
// page through the shared Markdown module's mount (createElement and textContent), never through an HTML parser.

import { hostOf, link, mount as mountTree, readBlocks, textOf } from './markdown.js?v=3ca625fcdbb6';

export const AVATAR_SRC = '/app/assets/rais-avatar.png?v=5aefdc30220a';
const PAGE_SIZE = 50;
const SUGGESTIONS = ['Remind my team about Friday', 'Who approves leave requests?', 'Draft the weekly report'];
const PAGE_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** The id of a stored answer page: 128 random bits as 22 base64url characters. */
const START_PAGE_ID = /^[A-Za-z0-9_-]{22}$/;
const GAP_MS = 6 * 60 * 60 * 1000;
/** The longest question the server takes, as the composer's own limit. */
const MAX_TEXT_CHARS = 4000;
/** Where an answer page leaves the follow-up for the chat, in sessionStorage only. */
export const FOLLOWUP_KEY = 'rais.followup';
/** Marks that the chat opened an answer page, so the page's Back button returns through history. */
export const FROM_CHAT_KEY = 'rais.fromChat';
/** Marks that the launch redirect from a start_param was already taken in this Mini App session. */
export const STARTED_KEY = 'rais.started';

const LIMIT_NOTE = 'You’ve reached today’s question limit.';
const POST_LIMIT_NOTE = 'Too many posts. Try again in a few minutes.';
const POST_REFUSED_NOTE = 'You can’t post this answer there.';
const POST_FAILED_NOTE = 'Couldn’t post. Try again.';
const POST_PARTIAL_NOTE = 'Posted in part.';
const ANSWERED = 'Rais answered';
const CARD_NOTE = 'Rais sent the answer to your Telegram chat.';

// Controller

function isRow(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    Number.isSafeInteger(value.id) &&
    (value.role === 'rais' || value.role === 'user') &&
    typeof value.at === 'string' &&
    typeof value.markdown === 'string'
  );
}

function rowFrom(value) {
  const row = { id: value.id, role: value.role, at: value.at, markdown: value.markdown };
  if (typeof value.pageId === 'string' && PAGE_ID.test(value.pageId)) row.pageId = value.pageId;
  if (Array.isArray(value.sources)) {
    const sources = value.sources.filter((source) => source !== null && typeof source === 'object' && typeof source.url === 'string' && isHttps(source.url));
    if (sources.length > 0) row.sources = sources.map((source) => ({ title: typeof source.title === 'string' ? source.title : '', url: source.url }));
  }
  return row;
}

function isHttps(href) {
  if (/[\s\p{Cc}]/u.test(href)) return false;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hostname !== '';
  } catch {
    return false;
  }
}

/** The first line of an answer, shortened: the subtitle of the target sheet. */
export function titleOf(markdown) {
  const first = readBlocks(markdown).find((block) => block.opener !== undefined || ['p', 'h3', 'ul', 'ol'].includes(block.node.tag));
  let nodes = [];
  if (first !== undefined) {
    if (first.opener !== undefined) nodes = [first.opener];
    else if (first.node.tag === 'ul' || first.node.tag === 'ol') nodes = first.node.children[0]?.children ?? [];
    else nodes = first.node.children ?? [];
  }
  const text = textOf(nodes).replace(/\s+/g, ' ').trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/**
 * The chat's state and its four server calls. `api` has history(before), send(text, clientId), targets() and
 * post(answerId, chatId), each resolving to { status, body } (status 0 for a network failure).
 */
export function createChat({ api, newId, now }) {
  let state = {
    phase: 'loading',
    rows: [],
    hasMore: false,
    olderBusy: false,
    olderFailed: false,
    pending: null,
    failed: null,
    limit: false,
    draft: null,
    selected: null,
    copied: null,
    posted: {},
    sheet: null,
    note: null,
    anchor: 'end',
    answered: 0,
  };
  const listeners = new Set();
  const set = (patch, anchor = 'keep') => {
    state = { ...state, ...patch, anchor };
    for (const listener of listeners) listener(state);
  };
  const rowOf = (id) => state.rows.find((row) => String(row.id) === String(id));

  /**
   * Reads the newest rows and today's limit. Together with loadOlder and the result of the reader's own send, this is
   * the only thing that replaces rows: nothing refreshes a chat that is on screen, so a reader who wants a new day
   * reopens the chat or presses the reload button.
   */
  const load = async () => {
    set({ phase: 'loading' });
    const { status, body } = await api.history();
    if (status === 403) return set({ phase: 'blocked' });
    if (status !== 200 || body === null || !Array.isArray(body.rows)) return set({ phase: 'failed' });
    const rows = body.rows.filter(isRow).map(rowFrom);
    // The limit is set from every read, so a reload of a chat that was locked unlocks it once the day has a free request again.
    const limit = body.limit === true;
    const note = limit ? { kind: 'info', text: LIMIT_NOTE } : state.note !== null && state.note.text === LIMIT_NOTE ? null : state.note;
    const selected = rows.some((row) => row.id === state.selected) ? state.selected : null;
    return set({ phase: 'ready', rows, hasMore: body.rows.length >= PAGE_SIZE, limit, note, selected }, 'end');
  };

  const loadOlder = async () => {
    if (state.phase !== 'ready' || !state.hasMore || state.olderBusy) return;
    const oldest = state.rows.find((row) => row.local !== true);
    if (oldest === undefined) return;
    set({ olderBusy: true });
    const { status, body } = await api.history({ at: oldest.at, id: oldest.id });
    if (status !== 200 || body === null || !Array.isArray(body.rows)) return set({ olderBusy: false, olderFailed: true });
    const older = body.rows.filter(isRow).map(rowFrom);
    return set({ olderBusy: false, olderFailed: false, hasMore: body.rows.length >= PAGE_SIZE, rows: [...older, ...state.rows] }, 'top');
  };

  const dispatch = async (clientId, text, pageId, localId = `l-${clientId}`) => {
    const { status, body } = await api.send(text, clientId, pageId);
    if (status === 403) {
      if (pageId === undefined) return set({ phase: 'blocked', pending: null });
      // A refused follow-up loses its page context and stays as a failed message the reader can retry as a plain
      // question; only a history that refuses too locks the whole chat.
      const check = await api.history();
      if (check.status === 403) return set({ phase: 'blocked', pending: null });
      // A fresh client id: the server binds a retry to the page its first send named, and this retry names none.
      return set({ pending: null, failed: { clientId: newId(), text, localId } }, 'end');
    }
    // Over today's limit nothing was kept: the bubble goes, the text returns to the field and the chat locks.
    if (status === 200 && body !== null && typeof body === 'object' && body.notice === 'limit' && (body.question === undefined || body.question === null)) {
      return set({ rows: state.rows.filter((row) => row.id !== localId), pending: null, limit: true, draft: { text }, note: { kind: 'info', text: LIMIT_NOTE } }, 'end');
    }
    const ok = status === 200 && body !== null && typeof body === 'object' && body.question !== null && typeof body.question === 'object' && Number.isSafeInteger(body.question.id) && typeof body.question.at === 'string';
    if (!ok) return set({ pending: null, failed: { clientId, text, localId, ...(pageId === undefined ? {} : { pageId }) } }, 'end');
    const rows = state.rows.map((row) => (row.id === localId ? { id: body.question.id, role: 'user', at: body.question.at, markdown: text } : row));
    const answered = isRow({ ...body.answer, role: 'rais' });
    if (answered) rows.push(rowFrom({ ...body.answer, role: 'rais' }));
    // `answered` counts the sends whose result added a Rais row; the screen announces on each increase.
    const patch = { rows, pending: null, answered: state.answered + (answered ? 1 : 0) };
    if (body.notice === 'card_in_chat') Object.assign(patch, { note: { kind: 'info', text: CARD_NOTE } });
    return set(patch, 'end');
  };

  const send = async (raw, pageId) => {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text === '' || state.phase !== 'ready' || state.pending !== null || state.limit) return;
    const clientId = newId();
    const local = { id: `l-${clientId}`, role: 'user', at: now().toISOString(), markdown: text, local: true };
    const rows = state.rows.filter((row) => state.failed === null || row.id !== state.failed.localId);
    const followUp = typeof pageId === 'string' ? pageId : undefined;
    set({ rows: [...rows, local], pending: { clientId, text, ...(followUp === undefined ? {} : { pageId: followUp }) }, failed: null, draft: null, selected: null, sheet: null, note: null }, 'end');
    await dispatch(clientId, text, followUp);
  };

  const retry = async () => {
    const failed = state.failed;
    if (failed === null || state.pending !== null) return;
    set({ failed: null, pending: { clientId: failed.clientId, text: failed.text, ...(failed.pageId === undefined ? {} : { pageId: failed.pageId }) } }, 'end');
    await dispatch(failed.clientId, failed.text, failed.pageId, failed.localId);
  };

  const select = (id) => {
    const row = rowOf(id);
    if (row === undefined || row.local === true) return;
    set({ selected: state.selected === row.id ? null : row.id, copied: null });
  };

  const fetchTargets = async (answerId) => {
    const { status, body } = await api.targets();
    if (state.sheet === null || state.sheet.answerId !== answerId) return;
    const list = status === 200 && Array.isArray(body) ? body.filter((item) => item !== null && typeof item === 'object' && Number.isSafeInteger(item.chatId) && typeof item.title === 'string') : null;
    if (list === null) return set({ sheet: { ...state.sheet, stage: 'failed' } });
    const targets = list.map((item) => ({ chatId: item.chatId, title: item.title }));
    set({ sheet: { ...state.sheet, stage: targets.length === 0 ? 'empty' : 'ready', targets, chosen: targets.length === 1 ? targets[0].chatId : null } });
  };

  const openSheet = async (id) => {
    const row = rowOf(id);
    if (row === undefined || row.role !== 'rais') return;
    set({ sheet: { answerId: row.id, subtitle: titleOf(row.markdown), stage: 'loading', targets: [], chosen: null, busy: false, error: false } });
    await fetchTargets(row.id);
  };

  const retryTargets = async () => {
    if (state.sheet === null) return;
    set({ sheet: { ...state.sheet, stage: 'loading' } });
    await fetchTargets(state.sheet.answerId);
  };

  const pick = (chatId) => {
    if (state.sheet === null || state.sheet.stage !== 'ready' || state.sheet.busy) return;
    const target = state.sheet.targets.find((item) => String(item.chatId) === String(chatId));
    if (target !== undefined) set({ sheet: { ...state.sheet, chosen: target.chatId, error: false } });
  };

  const post = async () => {
    const sheet = state.sheet;
    if (sheet === null || sheet.stage !== 'ready' || sheet.busy || sheet.chosen === null) return;
    const target = sheet.targets.find((item) => item.chatId === sheet.chosen);
    set({ sheet: { ...sheet, busy: true, error: false } });
    const { status, body } = await api.post(sheet.answerId, sheet.chosen);
    if (state.sheet === null || state.sheet.answerId !== sheet.answerId) return;
    if (status === 429 && body !== null && typeof body === 'object' && body.notice === 'limit') return set({ sheet: { ...state.sheet, busy: false, error: 'limit' } });
    if (status === 403) return set({ sheet: { ...state.sheet, busy: false, error: 'refused' } });
    if (status !== 200) return set({ sheet: { ...state.sheet, busy: false, error: true } });
    if (body !== null && typeof body === 'object' && body.state === 'partial') return set({ sheet: null, posted: { ...state.posted, [sheet.answerId]: target.title }, note: { kind: 'ok', text: POST_PARTIAL_NOTE } });
    set({ sheet: null, posted: { ...state.posted, [sheet.answerId]: target.title }, note: { kind: 'ok', text: `Posted to ${target.title}` } });
  };

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    loadOlder,
    send,
    retry,
    select,
    openSheet,
    retryTargets,
    pick,
    post,
    closeSheet: () => state.sheet !== null && set({ sheet: null }),
    clearNote: () => !state.limit && state.note !== null && set({ note: null }),
    markCopied: (id) => set({ copied: id }),
    clearCopied: () => state.copied !== null && set({ copied: null }),
  };
}

/** Whether the chat takes a question now: loaded, under the limit and not waiting for an answer. */
const canSend = (state) => state.phase === 'ready' && !state.limit && state.pending === null;

/**
 * Hands the text of a field to the chat when the chat takes it, and empties the field only then. While an answer is
 * pending, or the limit is reached, or the text is longer than the server takes, nothing happens and the typed text
 * stays. Returns whether the text went out.
 */
export function submitFrom(chat, field) {
  const value = field.value;
  if (value.trim() === '' || value.trim().length > MAX_TEXT_CHARS || !canSend(chat.state)) return false;
  field.value = '';
  void chat.send(value);
  return true;
}

/**
 * Puts a text the chat gave back into the field of the composer, ahead of anything typed since, so neither is lost,
 * as long as the field then holds no more than the server takes. Otherwise the field stays exactly as typed.
 * Returns whether the draft was put.
 */
export function restoreDraft(field, draft) {
  if (draft === null) return false;
  const merged = field.value.trim() === '' ? draft.text : `${draft.text}\n${field.value}`;
  if (merged.length > MAX_TEXT_CHARS) return false;
  field.value = merged;
  return true;
}

/**
 * Replaces the content of the sheet layer and keeps the scroll position of the group list, so a pick in a scrolled
 * list does not send it back to the top.
 */
export function swapSheet(layer, nodes) {
  const top = layer.querySelector('.rg')?.scrollTop ?? 0;
  layer.replaceChildren(...nodes);
  const list = layer.querySelector('.rg');
  if (list !== null && top > 0) list.scrollTop = top;
}

// View

const el = (tag, attrs, ...children) => ({ tag, ...(attrs === null ? {} : { attrs }), children });

export function icon(name, size = 20, width = '1.75') {
  return {
    tag: 'svg',
    attrs: {
      width: String(size),
      height: String(size),
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': width,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    },
    children: [{ tag: 'use', attrs: { href: `#i-${name}` } }],
  };
}

function dayKey(date, timeZone) {
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  }
}

/** "Today 9:12 AM", "Yesterday 5:47 PM", or the date; empty for an invalid time. */
export function formatStamp(iso, ctx) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const zone = ctx.timeZone === undefined ? {} : { timeZone: ctx.timeZone };
  const clock = (options) => {
    try {
      return new Intl.DateTimeFormat(ctx.locale, { ...options, ...zone }).format(date);
    } catch {
      return new Intl.DateTimeFormat(undefined, options).format(date);
    }
  };
  const time = clock({ hour: 'numeric', minute: '2-digit' });
  const day = dayKey(date, ctx.timeZone);
  const today = new Date(ctx.now);
  if (day === dayKey(today, ctx.timeZone)) return `Today ${time}`;
  if (day === dayKey(new Date(today.getTime() - 24 * 60 * 60 * 1000), ctx.timeZone)) return `Yesterday ${time}`;
  const sameYear = day.slice(0, 4) === dayKey(today, ctx.timeZone).slice(0, 4);
  return clock(sameYear ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } : { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

const button = (label, action, id, iconName, extra = {}) =>
  el('button', { class: 'ib', type: 'button', 'aria-label': label, 'data-action': action, ...(id === undefined ? {} : { 'data-id': String(id) }), ...extra }, icon(iconName));

function toolbar(row, state) {
  const copied = state.copied === row.id;
  const buttons = [button('Copy', 'copy', row.id, copied ? 'check' : 'copy')];
  if (row.role === 'rais') {
    buttons.push(
      row.id in state.posted
        ? el('button', { class: 'ib posted', type: 'button', 'aria-label': 'Posted' }, icon('check'))
        : button('Post to chat', 'post-open', row.id, 'post'),
    );
  }
  return el('div', { class: 'pick', role: 'toolbar', 'aria-label': 'Message actions' }, ...buttons);
}

function userText(text) {
  const children = [];
  text.split('\n').forEach((line, at) => {
    if (at > 0) children.push({ tag: 'br' });
    if (line !== '') children.push(line);
  });
  return el('p', null, ...children);
}

function userBubble(row, state) {
  const selected = state.selected === row.id;
  return el('div', { class: 'me', 'data-id': String(row.id), 'data-action': 'select', tabindex: '0' }, userText(row.markdown), ...(selected ? [toolbar(row, state)] : []));
}

function answerBubble(row, state) {
  const blocks = readBlocks(row.markdown).map((block) => (block.opener === undefined ? block.node : el('p', null, el('b', null, block.opener))));
  const wide = blocks.some((node) => node.tag === 'div' && node.attrs?.class === 'tbl');
  const children = blocks.map((node) => (node.tag === 'div' && node.attrs?.class === 'tbl' ? { ...node, attrs: { ...node.attrs, role: 'region', 'aria-label': 'Table, scrolls sideways' } } : node));
  if (row.pageId !== undefined) children.push(el('a', { class: 'open', href: `/a/${row.pageId}` }, 'Open full answer', icon('chevron', 16, '2.25')));
  if (row.sources !== undefined) children.push(el('div', { class: 'src' }, ...row.sources.map((source) => link(source.url, [source.title === '' ? hostOf(source.url) : source.title]))));
  if (state.selected === row.id) children.push(toolbar(row, state));
  return el('div', { class: wide ? 'ai wide' : 'ai', 'data-id': String(row.id), 'data-action': 'select', tabindex: '0' }, ...children);
}

function failedBlock(row) {
  return el(
    'div',
    { class: 'mw' },
    el('div', { class: 'fl' }, el('span', { class: 'fi', role: 'img', 'aria-label': 'Not sent. Try again' }, icon('alert')), el('div', { class: 'me' }, userText(row.markdown))),
    el('button', { class: 'ib retry', type: 'button', 'aria-label': 'Not sent. Try again', 'data-action': 'retry' }, icon('retry')),
  );
}

const THINKING = () =>
  el('div', { class: 'ai think', role: 'status', 'aria-label': 'Rais is thinking' }, el('img', { class: 'av', src: AVATAR_SRC, width: '28', height: '28', alt: '' }), el('span', { class: 'td', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')));

function centered(glyph, title, more = []) {
  return [el('div', { class: 'bigtile', 'aria-hidden': 'true' }, glyph), el('h2', null, title), ...more];
}

function messageNodes(state, ctx) {
  const nodes = [];
  let previous = null;
  for (const row of state.rows) {
    if (previous === null || new Date(row.at).getTime() - new Date(previous.at).getTime() >= GAP_MS || dayKey(new Date(row.at), ctx.timeZone) !== dayKey(new Date(previous.at), ctx.timeZone)) {
      const stamp = formatStamp(row.at, ctx);
      if (stamp !== '') nodes.push(el('p', { class: 'ts' }, stamp));
    }
    previous = row;
    if (state.failed !== null && state.failed.localId === row.id) nodes.push(failedBlock(row));
    else nodes.push(row.role === 'user' ? userBubble(row, state) : answerBubble(row, state));
  }
  if (state.pending !== null) nodes.push(THINKING());
  return nodes;
}

/** The tile text of a group: the first letter or digit of its first two words, never punctuation or quotes; '#' when it has none. */
export function initials(title) {
  const words = title
    .split(/\s+/)
    .map((word) => Array.from(word).filter((char) => /[\p{L}\p{N}]/u.test(char)))
    .filter((chars) => chars.length > 0);
  if (words.length === 0) return '#';
  const letters = words.length > 1 ? `${words[0][0]}${words[1][0]}` : words[0].slice(0, 2).join('');
  return letters.toUpperCase();
}

const postError = (error) => (error === 'limit' ? POST_LIMIT_NOTE : error === 'refused' ? POST_REFUSED_NOTE : POST_FAILED_NOTE);

function sheetTree(sheet) {
  const body = [];
  if (sheet.stage === 'loading') {
    body.push(el('div', { class: 'rg', 'aria-busy': 'true' }, el('div', { class: 'gr sk' }, el('span', { class: 'tile g' })), el('div', { class: 'gr sk' }, el('span', { class: 'tile g' }))));
  } else if (sheet.stage === 'empty') {
    body.push(el('p', { class: 'sh-line' }, 'No groups to post to.'));
  } else if (sheet.stage === 'failed') {
    body.push(el('p', { class: 'sh-line err' }, icon('alert', 16), 'Couldn’t load your groups.'), el('button', { class: 'act', type: 'button', 'data-action': 'retry-targets' }, icon('retry', 18), 'Try again'));
  } else {
    body.push(
      el(
        'div',
        { class: 'rg', role: 'radiogroup', 'aria-labelledby': 'sh-t' },
        ...sheet.targets.map((target) =>
          el(
            'div',
            { class: sheet.chosen === target.chatId ? 'gr on' : 'gr', role: 'radio', 'aria-checked': String(sheet.chosen === target.chatId), tabindex: '0', 'data-action': 'pick', 'data-id': String(target.chatId) },
            el('span', { class: 'tile g', 'aria-hidden': 'true' }, initials(target.title)),
            el('span', { class: 'gn' }, target.title),
            el('span', { class: 'radio' }, ...(sheet.chosen === target.chatId ? [icon('check', 16)] : [])),
          ),
        ),
      ),
    );
    const busy = sheet.busy;
    // The footer stays put: the list is the one scroller, the error has its own slot and the rows never move when it appears.
    body.push(
      el(
        'div',
        { class: 'sh-f' },
        sheet.error ? el('p', { class: 'sh-msg', role: 'alert' }, icon('alert', 16), postError(sheet.error)) : el('p', { class: 'sh-msg' }),
        el(
          'button',
          { class: busy ? 'primary busy' : 'primary', type: 'button', 'data-action': 'post', ...(busy || sheet.chosen === null ? { disabled: '' } : {}) },
          el('span', { class: 'lab' }, 'Post'),
          ...(busy ? [{ tag: 'svg', attrs: { class: 'spin', width: '20', height: '20', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.5', 'stroke-linecap': 'round', 'aria-hidden': 'true' }, children: [{ tag: 'path', attrs: { d: 'M12 3a9 9 0 1 1-9 9' } }] }] : []),
        ),
      ),
    );
  }
  return [
    el('div', { class: 'scrim', 'data-action': 'close-sheet' }),
    el(
      'section',
      { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sh-t' },
      el('i', { class: 'grab' }),
      el('header', { class: 'sh-h' }, el('div', { class: 'sh-tt' }, el('h2', { id: 'sh-t' }, 'Post to chat'), ...(sheet.subtitle === '' ? [] : [el('p', null, sheet.subtitle)])), el('button', { class: 'sh-x', type: 'button', 'aria-label': 'Close', 'data-action': 'close-sheet' }, icon('close'))),
      ...body,
    ),
  ];
}

/**
 * What the screen shows for a state: the message list (class and nodes), the note line, the composer flags, the gate
 * flag (the chat is not available: no composer) and the target sheet. ctx is { now, locale, timeZone }.
 */
export function view(state, ctx) {
  let className = 'msgs';
  let nodes = [];
  if (state.phase === 'blocked') {
    className = 'msgs center';
    nodes = centered(icon('lock', 28), 'This chat isn’t available to you.');
  } else if (state.phase === 'failed') {
    className = 'msgs center';
    nodes = centered(icon('alert', 28), 'Couldn’t load the chat', [el('button', { class: 'act', type: 'button', 'data-action': 'reload' }, icon('retry', 18), 'Try again')]);
  } else if (state.phase === 'ready' && state.rows.length === 0 && state.pending === null) {
    className = 'msgs empty';
    nodes = [
      el('div', { class: 'hello' }, el('h2', null, 'What can I help with?')),
      el('div', { class: 'sugs' }, ...SUGGESTIONS.map((text, at) => el('button', { class: 'sug', type: 'button', 'data-action': 'suggest', 'data-id': String(at) }, text))),
    ];
  } else if (state.phase === 'ready') {
    nodes = messageNodes(state, ctx);
    const last = state.rows[state.rows.length - 1];
    if (state.selected !== null && last !== undefined && last.id === state.selected) className = 'msgs selend';
    // The limit note stays on the screen: the list keeps clear of it from the start, so the note never moves it.
    else if (state.limit) className = 'msgs lim';
  }
  const note =
    state.note === null ? null : { kind: state.note.kind, nodes: [icon(state.note.kind === 'ok' ? 'check' : 'alert', 16), el('span', null, state.note.text)] };
  return {
    thinking: state.pending !== null,
    gate: state.phase === 'blocked',
    msgs: { className, nodes, busy: state.phase === 'loading' },
    note,
    composer: { locked: state.limit || state.phase !== 'ready', canSend: canSend(state) },
    sheet: state.sheet === null ? null : sheetTree(state.sheet),
  };
}

// Browser

function makeApi(initData) {
  const call = async (path, fields) => {
    try {
      const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData, ...fields }) });
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      return { status: response.status, body };
    } catch {
      return { status: 0, body: null };
    }
  };
  return {
    history: (before) => call('/api/chat/history', before === undefined ? {} : { before }),
    send: (text, clientId, pageId) => call('/api/chat/send', { text, clientId, ...(pageId === undefined ? {} : { pageId }) }),
    targets: () => call('/api/chat/targets', {}),
    post: (answerId, targetChatId) => call('/api/chat/post', { answerId, targetChatId }),
  };
}

/**
 * Where /app goes when a group's "Open full answer" link opened it: the page named by Telegram's start_param, keeping
 * the hash that carries the launch data. Null when the start_param is absent or not a page id.
 */
export function startTarget(webApp, hash) {
  const param = webApp?.initDataUnsafe?.start_param;
  return typeof param === 'string' && START_PAGE_ID.test(param) ? `/a/${param}${hash}` : null;
}

/**
 * The launch redirect for this Mini App session: the start_param page once, never again after Back to /app. Null
 * when there is no page, the redirect was already taken, or storage refuses (so the reader cannot be sent in a loop).
 */
export function launchTarget(webApp, hash, storage) {
  const target = startTarget(webApp, hash);
  if (target === null) return null;
  try {
    if (storage.getItem(STARTED_KEY) !== null) return null;
    storage.setItem(STARTED_KEY, '1');
  } catch {
    return null;
  }
  return target;
}

/** Marks an answer page opened from the chat, so its Back button uses history; false for any other link. */
export function markFromChat(storage, href) {
  const id = typeof href === 'string' && href.startsWith('/a/') ? href.slice(3) : '';
  if (!PAGE_ID.test(id)) return false;
  try {
    storage.setItem(FROM_CHAT_KEY, id);
    return true;
  } catch {
    return false;
  }
}

/** Hides the chat's Back button now and again whenever the page returns from the bfcache. */
export function hideBackOnPageshow(webApp, target) {
  const hide = () => {
    try {
      webApp?.BackButton?.hide?.();
    } catch {
      // Older clients lack the call; the page has no Back button to hide then.
    }
  };
  hide();
  target?.addEventListener?.('pageshow', hide);
}

/**
 * Hands a follow-up kept from an answer page to the chat once it has loaded: sends it with its page, puts its text
 * into the composer field when today's limit is reached, or returns it to keep while the chat is not ready so a
 * retry after a failed load can deliver it. Returns the entry still waiting, or null when it is delivered.
 */
export async function deliverFollowUp(chat, entry, field) {
  if (entry === null) return null;
  if (chat.state.phase !== 'ready') return entry;
  if (chat.state.limit) {
    restoreDraft(field, { text: entry.text });
    return null;
  }
  if (chat.state.pending !== null) return entry;
  await chat.send(entry.text, entry.pageId);
  return null;
}

/**
 * Reads and clears the follow-up an answer page stored before sending the reader to the chat. The entry is removed
 * before it is parsed, so a reload never sends it twice. Null when it is missing, malformed or outside the limits.
 */
export function takeFollowUp(storage) {
  let raw;
  try {
    raw = storage.getItem(FOLLOWUP_KEY);
    storage.removeItem(FOLLOWUP_KEY);
  } catch {
    return null;
  }
  if (typeof raw !== 'string') return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  const { pageId, text } = value;
  if (typeof pageId !== 'string' || !START_PAGE_ID.test(pageId) || typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_TEXT_CHARS) return null;
  return { pageId, text: trimmed };
}

function newId() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function applyTheme(webApp) {
  const dark = typeof webApp?.colorScheme === 'string' ? webApp.colorScheme === 'dark' : globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches === true;
  document.documentElement.dataset.scheme = dark ? 'dark' : 'light';
  if (webApp === null) return;
  try {
    webApp.setHeaderColor(dark ? '#17212b' : '#ffffff');
    webApp.setBackgroundColor(dark ? '#0e1621' : '#ffffff');
  } catch {
    // Older clients lack the call or refuse the value; the page colors are already set.
  }
}

/** The session storage, or undefined where the WebView refuses it: every caller treats undefined as nothing stored. */
function sessionStore() {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

function boot() {
  const storage = sessionStore();
  // A follow-up waiting from an answer page runs in the chat even when the launch link also names a page to open.
  let followUp = takeFollowUp(storage);
  const target = launchTarget(globalThis.Telegram?.WebApp ?? null, location.hash, storage);
  if (target !== null && followUp === null) {
    location.replace(target);
    return;
  }
  const root = document.getElementById('root');
  const msgs = document.getElementById('msgs');
  const stage = document.getElementById('stage');
  const composer = document.getElementById('composer');
  const pill = document.getElementById('pill');
  const note = document.getElementById('note');
  const text = document.getElementById('text');
  const go = document.getElementById('go');
  const layer = document.getElementById('layer');
  const announce = document.getElementById('announce');
  if (root === null || msgs === null || stage === null || composer === null || pill === null || note === null || text === null || go === null || layer === null || announce === null) return;

  const webApp = globalThis.Telegram?.WebApp ?? null;
  if (webApp !== null) {
    webApp.ready();
    webApp.expand();
    hideBackOnPageshow(webApp, globalThis);
    webApp.onEvent?.('themeChanged', () => applyTheme(webApp));
  }
  applyTheme(webApp);

  const chat = createChat({ api: makeApi(webApp?.initData ?? ''), newId, now: () => new Date() });
  const ctx = () => ({ now: new Date().toISOString(), locale: navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const build = (nodes) => nodes.map((node) => mountTree(document, node, [AVATAR_SRC]));
  let noteTimer = 0;
  let copyTimer = 0;
  let opener = null;
  let announced = 0;
  let restored = null;

  const focusKey = () => {
    const active = document.activeElement;
    return active instanceof globalThis.HTMLElement && active.dataset.action !== undefined ? { action: active.dataset.action, id: active.dataset.id } : null;
  };
  const refocus = (key) => {
    if (key === null || document.activeElement !== document.body) return;
    const selector = `[data-action="${key.action}"]${key.id === undefined ? '' : `[data-id="${key.id}"]`}`;
    const target = layer.querySelector(selector) ?? msgs.querySelector(selector);
    if (target instanceof globalThis.HTMLElement) target.focus({ preventScroll: true });
  };
  const autosize = () => {
    text.style.height = 'auto';
    text.style.height = `${Math.min(text.scrollHeight, 144)}px`;
  };
  const syncSend = () => {
    go.hidden = !(text.value.trim() !== '' && canSend(chat.state));
  };

  const loadChat = async () => {
    await chat.load();
    if (followUp === null) return;
    const waiting = await deliverFollowUp(chat, followUp, text);
    followUp = waiting;
    if (waiting === null && chat.state.limit) {
      autosize();
      syncSend();
    }
  };

  const nearEnd = () => msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 80;
  let stuck = true;

  const render = (state) => {
    const screen = view(state, ctx());
    const key = focusKey();
    const before = { top: msgs.scrollTop, height: msgs.scrollHeight, atEnd: msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 80 };
    root.classList.toggle('thinking', screen.thinking);
    root.classList.toggle('gate', screen.gate);
    composer.hidden = screen.gate;
    msgs.className = screen.msgs.className;
    if (screen.msgs.busy) msgs.setAttribute('aria-busy', 'true');
    else msgs.removeAttribute('aria-busy');
    msgs.replaceChildren(...build(screen.msgs.nodes));

    swapSheet(layer, screen.sheet === null ? [] : build(screen.sheet));
    const modal = screen.sheet !== null;
    stage.inert = modal;
    composer.inert = modal;

    note.hidden = screen.note === null;
    note.className = screen.note === null ? 'note' : `note${screen.note.kind === 'ok' ? ' ok' : ''}`;
    note.replaceChildren(...(screen.note === null ? [] : build(screen.note.nodes)));
    if (state.anchor === 'end' || (state.anchor === 'keep' && before.atEnd)) msgs.scrollTop = msgs.scrollHeight;
    else if (state.anchor === 'top') msgs.scrollTop = before.top + (msgs.scrollHeight - before.height);
    else msgs.scrollTop = before.top;
    stuck = nearEnd();
    if (state.draft !== null && state.draft !== restored) {
      restored = state.draft;
      restoreDraft(text, state.draft);
      autosize();
    }
    text.disabled = screen.composer.locked;
    pill.classList.toggle('dis', state.limit);
    syncSend();
    if (state.answered > announced) announce.textContent = ANSWERED;
    announced = state.answered;

    if (modal && opener === null) {
      opener = String(state.sheet.answerId);
      layer.querySelector('.sh-x')?.focus({ preventScroll: true });
    } else if (!modal && opener !== null) {
      const back = msgs.querySelector(`[data-id="${opener}"]`);
      opener = null;
      if (back instanceof globalThis.HTMLElement) back.focus({ preventScroll: true });
    } else {
      refocus(key);
    }

    window.clearTimeout(noteTimer);
    if (state.note !== null && !state.limit) noteTimer = window.setTimeout(chat.clearNote, 4000);
    window.clearTimeout(copyTimer);
    if (state.copied !== null) copyTimer = window.setTimeout(chat.clearCopied, 1500);
    if (state.phase === 'ready' && state.hasMore && !state.olderBusy && !state.olderFailed && msgs.scrollHeight <= msgs.clientHeight) void chat.loadOlder();
  };
  chat.subscribe(render);

  const submit = () => {
    if (submitFrom(chat, text)) autosize();
  };
  composer.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });
  text.addEventListener('input', () => {
    autosize();
    syncSend();
  });
  text.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches === true) {
      event.preventDefault();
      submit();
    }
  });
  msgs.addEventListener('scroll', () => {
    stuck = nearEnd();
    if (msgs.scrollTop < 160) void chat.loadOlder();
  });
  if (typeof globalThis.ResizeObserver === 'function') {
    new globalThis.ResizeObserver(() => {
      if (stuck) msgs.scrollTop = msgs.scrollHeight;
    }).observe(msgs);
  }

  const act = async (target) => {
    const { action, id } = target.dataset;
    if (action === 'select') chat.select(id);
    else if (action === 'copy') {
      const row = chat.state.rows.find((item) => String(item.id) === id);
      if (row === undefined) return;
      try {
        await navigator.clipboard.writeText(row.markdown);
        chat.markCopied(row.id);
      } catch {
        // The clipboard may be refused inside the webview; the button simply does not confirm.
      }
    } else if (action === 'post-open') void chat.openSheet(id);
    else if (action === 'close-sheet') chat.closeSheet();
    else if (action === 'pick') chat.pick(id);
    else if (action === 'post') void chat.post();
    else if (action === 'retry') void chat.retry();
    else if (action === 'retry-targets') void chat.retryTargets();
    else if (action === 'reload') void loadChat();
    else if (action === 'suggest') void chat.send(SUGGESTIONS[Number(id)] ?? '');
  };
  root.addEventListener('click', (event) => {
    const origin = event.target instanceof Element ? event.target : null;
    if (origin === null) return;
    const anchor = origin.closest('a[href]');
    if (anchor instanceof globalThis.HTMLAnchorElement) {
      event.preventDefault();
      const href = anchor.getAttribute('href') ?? '';
      if (href.startsWith('/a/')) {
        markFromChat(storage, href);
        location.assign(href);
      }
      else if (typeof webApp?.openLink === 'function') webApp.openLink(anchor.href);
      else window.open(anchor.href, '_blank', 'noopener,noreferrer');
      return;
    }
    const target = origin.closest('[data-action]');
    if (target instanceof globalThis.HTMLElement && root.contains(target)) void act(target);
  });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && chat.state.sheet !== null) return chat.closeSheet();
    const target = event.target;
    if ((event.key === 'Enter' || event.key === ' ') && target instanceof globalThis.HTMLElement && target.dataset.action !== undefined && target.tagName !== 'BUTTON' && target.tagName !== 'A') {
      event.preventDefault();
      void act(target);
    }
  });

  void loadChat();
}

if (typeof document !== 'undefined' && document.getElementById('root') !== null) boot();
