// One task, on top of the My tasks list: its status and date, its text and its comments, read with the call `task`.
// The text and the comments are somebody's writing: they reach the page only through the app's own Markdown, without
// pictures, and their links follow the app's link rule. Its status is moved with `task_state` and a comment is written
// with `task_comment`. Nothing of it is stored or logged; a comment not sent yet is kept while the app is open.

import { el, icon } from './common.js?v=98a0073fd3a5';
import { dayOf, movement } from './feedbackShared.js?v=8a2ce4ac3ceb';
import { glyph, make, sheetFrame } from './formSheet.js?v=708d9439d35c';
import { linkOf, openLink } from './links.js?v=05b81d165018';
import { mount, parseInline, readBlocks } from './markdown.js?v=20ceb2654155';

export const STATUS_NAMES = { progress: 'In progress', review: 'In review', todo: 'To do', backlog: 'Backlog', done: 'Done' };

/** The mark of a status, as the list, the task and the choice of a status draw it. */
export function statusMark(status, size) {
  const mark = icon(`st-${status}`, size, '2.4');
  mark.attrs.class = `tkmark is-${status}`;
  return mark;
}

const PICTURE = /!\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/g;
const CHECK = /^\[([ xX])\](?:\s+|$)/;

/** A list item written `[ ] words` or `[x] words` with a box in place of the brackets; the box is not pressable. */
function withChecks(node) {
  if (typeof node === 'string' || node.children === undefined) return node;
  const children = node.children.map(withChecks);
  if (children.some((child) => child.attrs?.class === 'tdck')) return { ...node, attrs: { ...node.attrs, class: 'tdchecks' }, children };
  if (node.tag !== 'li' || typeof children[0] !== 'string') return { ...node, children };
  const found = CHECK.exec(children[0]);
  if (found === null) return { ...node, children };
  const done = found[1] !== ' ';
  const nested = children.filter((child) => child.tag === 'ul');
  const words = [children[0].slice(found[0].length), ...children.slice(1).filter((child) => child.tag !== 'ul')];
  const box = el('span', { class: 'tdbox', role: 'img', 'aria-label': done ? 'Done' : 'Not done' }, ...(done ? [icon('check', 13, '3')] : []));
  return el('li', { class: 'tdck' }, el('span', { class: 'tdckrow' }, box, el('span', { class: 'tdckwords' }, ...words)), ...nested);
}

const textTrees = (text) =>
  readBlocks(text.replace(PICTURE, '')).map((block) => (block.opener === undefined ? withChecks(block.node) : el('h3', null, ...parseInline(block.opener))));

/** The day of a moment as the reader's clock has it. */
const momentDay = (at) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '' : dayOf(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
};

const initials = (name) =>
  name
    .split(/\s+/)
    .filter((word) => word !== '')
    .slice(0, 2)
    .map((word) => [...word][0].toUpperCase())
    .join('');

const commentTree = ({ name, at, text }) =>
  el(
    'div',
    { class: 'tdcm' },
    el('span', { class: 'tdav', 'aria-hidden': 'true' }, name === null ? icon('person', 18, '2') : initials(name)),
    el('div', { class: 'tdbubble' }, el('div', { class: 'tdwho' }, ...(name === null ? [] : [el('b', null, name)]), el('span', null, momentDay(at))), el('div', { class: 'tdmd' }, ...textTrees(text))),
  );

const chips = (task) => {
  const state = task.states.find((one) => one.id === task.stateId);
  return el(
    'div',
    { class: 'tdchips' },
    el('button', { class: 'tdchip tdstate', type: 'button', 'data-action': 'td-move', 'aria-haspopup': 'dialog' }, statusMark(task.status, 18), el('span', null, state?.name ?? STATUS_NAMES[task.status]), icon('chevron-down', 15, '2.2')),
    // A finished task is never shown as late.
    ...(task.due === null ? [] : [el('span', { class: task.late && task.status !== 'done' ? 'tdchip warn' : 'tdchip' }, dayOf(task.due))]),
    ...(task.urgent ? [el('span', { class: 'tdchip warn' }, 'Urgent')] : []),
  );
};

const loadedTrees = (task) => [
  chips(task),
  ...((task.text ?? '').trim() === '' ? [] : [el('div', { class: 'tdcard tdmd' }, ...textTrees(task.text))]),
  ...(task.comments.length === 0 ? [] : [el('h2', { class: 'tkhead' }, 'Comments', el('span', null, String(task.comments.length))), el('div', { class: 'tdcomments' }, ...task.comments.map(commentTree))]),
];

const FAILURES = { down: 'Linear did not answer', failed: 'Couldn’t load the task' };
const NOT_MOVED = 'Couldn’t move the task';
const MOVE_UNSURE = 'Couldn’t confirm the move';
const NOT_SENT = 'Couldn’t send the comment';
const SEND_UNSURE = 'Couldn’t confirm the comment';
/** What a comment holds at most, in characters. */
const COMMENT_MAX = 4000;
/** Five lines of the comment field. */
const FIELD_MAX = 120;

/** What became of a write: `ok`, `failed` when nothing was changed, or `unsure` when it may have been. */
const outcomeOf = ({ status, body }) => {
  if (status === 200) return body?.state === 'ok' ? 'ok' : body?.state === 'down' ? 'failed' : 'unsure';
  return status >= 400 && status < 500 ? 'failed' : 'unsure';
};

const finePointer = () => globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches === true;

const nameOf = (user) => [user?.first_name, user?.last_name].filter((part) => typeof part === 'string' && part.trim() !== '').join(' ') || null;

/**
 * `api.routine` posts the calls, `back()` leaves the page and `behind` is what it slides over. `covered()` follows the
 * sheet opening or closing and `changed()` a write that reached Linear or may have. `ask(task)` puts Ask Rais beside
 * the comment field, with his picture at `avatar`; without it the field has the whole width.
 */
export function taskPage({ root, behind, api, reduced, webApp, back, toast, say, uuid, covered, changed, ask, avatar }) {
  const html = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = html(el('section', { class: 'rtpage tdpage', 'aria-labelledby': 'tdtitle' }));
  page.hidden = true;
  const external = html(el('button', { class: 'tdext', type: 'button', 'data-action': 'td-open', 'aria-label': 'Open in Linear' }, icon('external', 22, '2')));
  const title = html(el('h1', { class: 'tdtitle', id: 'tdtitle' }));
  title.setAttribute('tabindex', '-1');
  const team = html(el('p', { class: 'tdteam' }));
  const body = html(el('div', { class: 'mbody' }));
  body.append(title, team);

  const field = make('textarea', { class: 'tdtext', rows: '1', maxlength: String(COMMENT_MAX), placeholder: 'Comment', 'aria-label': 'Comment' });
  const sendButton = make('button', { type: 'button', class: 'go tdsend', 'data-action': 'td-send', 'aria-label': 'Send' }, glyph('send', 22));
  const dock = make('div', { class: 'tddock' });
  if (ask !== undefined) dock.append(make('button', { type: 'button', class: 'tdask', 'data-action': 'td-ask' }, ...(avatar === undefined ? [] : [make('img', { src: avatar, alt: '' })]), 'Ask Rais'));
  // A label, so that a tap beside the words lands in the field too.
  dock.append(make('label', { class: 'tdfield' }, field, sendButton));
  dock.hidden = true;

  page.append(html(el('header', { class: 'mhead' }, el('button', { class: 'mback', type: 'button', 'data-action': 'td-back' }, icon('back'), el('span', null, 'My tasks')))), body, dock);
  page.querySelector('.mhead').append(external);
  root.append(page);

  let open = false;
  /** The id of the task on the page. */
  let id = null;
  /** The answer about it, null while there is none. */
  let task = null;
  /** `down` or `failed` once a read got no task. */
  let failed = null;
  let reads = 0;
  /** What the list already knows of it, shown until the task is read. */
  let row = null;
  /** The sheet "Move to" while it is open. */
  let sheet = null;
  /** The state each task is being moved to, by its id. */
  const moving = new Map();
  /** A comment not sent yet, by task: its `text`, and the words last `sent` with their `key`, so a retry writes once. */
  const drafts = new Map();
  /** The tasks a comment is on its way to. */
  const sending = new Set();
  /** How much of the page the keyboard covers. */
  let kb = 0;

  /** The task with the state it is being moved to, as the page shows it. */
  const shown = () => {
    const stateId = moving.get(id) ?? task.stateId;
    return { ...task, stateId, status: task.states.find((one) => one.id === stateId)?.key ?? task.status };
  };

  /** A toast stands above the field while the task is on screen. */
  const seat = () => {
    const docked = open && !dock.hidden;
    root.classList.toggle('tkdock', docked);
    if (docked) root.style.setProperty?.('--dock', `${(dock.offsetHeight || 0) + kb}px`);
  };

  /** The field grows with its words, to five lines. */
  const size = () => {
    field.style.height = 'auto';
    const high = field.scrollHeight;
    field.style.height = high > 0 ? `${Math.min(high, FIELD_MAX)}px` : '';
    seat();
  };

  const paintSend = () => {
    sendButton.classList.toggle('on', field.value.trim() !== '');
    sendButton.disabled = sending.has(id);
  };

  const treesOf = () => {
    if (task !== null) return loadedTrees(shown());
    if (failed !== null) return [el('div', { class: 'mcenter', role: 'alert' }, el('p', null, FAILURES[failed]), el('button', { class: 'mb sec', type: 'button', 'data-action': 'td-retry' }, 'Try again'))];
    return [el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2, 3].map(() => el('span', { class: 'msk' })))];
  };

  const draw = () => {
    title.textContent = (task ?? row).title;
    team.textContent = (task ?? row).team;
    external.hidden = task === null;
    const top = body.scrollTop;
    const chip = body.querySelector('.tdstate');
    const onChip = chip !== null && document.activeElement === chip;
    // The title and the team stay where they are, so that the focus on the title stays too.
    while (body.children.length > 2) body.lastElementChild.remove();
    body.append(...treesOf().map(html));
    body.scrollTop = top;
    if (onChip) body.querySelector('.tdstate')?.focus({ preventScroll: true });
    const appears = dock.hidden && task !== null;
    dock.hidden = task === null;
    if (appears) size();
    else seat();
  };

  /** A sent comment leaves the field, unless other words stand there by now. */
  const landed = (at, words) => {
    toast.unsay([NOT_SENT, SEND_UNSURE]);
    if (drafts.get(at)?.text.trim() !== words) return;
    drafts.delete(at);
    if (at !== id) return;
    field.value = '';
    paintSend();
    size();
  };

  const read = async () => {
    reads += 1;
    const turn = reads;
    const at = id;
    const reply = await api.routine('task', { id: at });
    if (turn !== reads) return;
    const answer = reply.status === 200 ? reply.body : null;
    if (answer?.state === 'ok') {
      task = answer.task;
      // A comment whose answer was lost shows that it was written after all.
      const draft = drafts.get(at);
      if (draft?.key !== undefined && task.comments.some((one) => one.id.endsWith(draft.key))) landed(at, draft.sent);
    } else failed = answer?.state === 'down' ? 'down' : 'failed';
    draw();
  };

  const closeSheet = ({ exit } = {}) => {
    if (sheet === null) return;
    const frame = sheet;
    sheet = null;
    frame.leave(exit);
    page.inert = !open;
    covered();
    if (open) body.querySelector('.tdstate')?.focus({ preventScroll: true });
  };

  const move = async (stateId) => {
    const at = id;
    if (task === null || moving.has(at) || stateId === task.stateId) return;
    moving.set(at, stateId);
    draw();
    const outcome = outcomeOf(await api.routine('task_state', { id: at, stateId }));
    const here = () => open && at === id && task !== null;
    if (outcome === 'ok') {
      moving.delete(at);
      if (at === id && task !== null) Object.assign(task, { stateId, status: task.states.find((one) => one.id === stateId)?.key ?? task.status });
      toast.unsay([NOT_MOVED, MOVE_UNSURE]);
      say('Moved');
      changed();
    } else {
      toast.tell(outcome === 'unsure' ? MOVE_UNSURE : NOT_MOVED);
      if (outcome === 'unsure') {
        changed();
        if (here()) await read();
      }
      moving.delete(at);
    }
    if (here()) draw();
  };

  const openSheet = () => {
    if (sheet !== null || task === null || moving.has(id)) return;
    const current = task.stateId;
    const options = task.states.map((state) => {
      const on = state.id === current;
      const option = make('button', { type: 'button', class: on ? 'tdopt on' : 'tdopt', 'data-state': state.id, ...(on ? { 'aria-current': 'true' } : {}) }, html(statusMark(state.key, 26)), make('b', {}, state.name), ...(on ? [glyph('check', 20)] : []));
      return option;
    });
    const list = make('div', { class: 'tdmoves' }, ...options);
    list.addEventListener('click', (event) => {
      const chosen = event.target.closest('[data-state]');
      if (chosen === null || sheet === null) return;
      closeSheet();
      void move(chosen.getAttribute('data-state'));
    });
    sheet = sheetFrame({ root, title: 'Move to', content: list, reduced, webApp, cls: 'tdmove', close: (exit) => closeSheet({ exit }) });
    page.inert = true;
    covered();
    sheet.sheet.focus({ preventScroll: true });
  };

  const send = async () => {
    const at = id;
    const words = field.value.trim();
    if (task === null || words === '' || sending.has(at)) return;
    // With a mouse the keys stay in the field, as in the chat.
    if (finePointer()) field.focus({ preventScroll: true });
    const draft = drafts.get(at) ?? {};
    // The same words go out under the same key, so that a retry never writes them twice.
    if (draft.sent !== words) Object.assign(draft, { sent: words, key: uuid() });
    drafts.set(at, Object.assign(draft, { text: field.value }));
    const { key } = draft;
    sending.add(at);
    paintSend();
    const outcome = outcomeOf(await api.routine('task_comment', { id: at, key, text: words }));
    sending.delete(at);
    paintSend();
    if (outcome !== 'ok') {
      toast.tell(outcome === 'unsure' ? SEND_UNSURE : NOT_SENT);
      if (outcome === 'unsure') {
        changed();
        if (open && at === id) await read();
      }
      return;
    }
    landed(at, words);
    say('Comment sent');
    changed();
    if (!open || at !== id) return;
    // A read still under way may have left before the comment was written.
    if (task === null) return void read();
    if (task.comments.some((one) => one.id.endsWith(key))) return;
    task.comments = [...task.comments, { id: key, name: nameOf(webApp?.initDataUnsafe?.user), at: new Date().toISOString(), text: words }];
    draw();
    body.scrollTop = body.scrollHeight;
  };

  /** `known` is the task's row in the list. */
  const show = (known) => {
    row = known;
    id = known.id;
    task = null;
    failed = null;
    open = true;
    field.value = drafts.get(id)?.text ?? '';
    paintSend();
    draw();
    body.scrollTop = 0;
    page.classList.remove('scrolled');
    slide(page, true);
    title.focus({ preventScroll: true });
    void read();
  };

  /** `still` takes it away at once, for when the list under it goes too. */
  const close = ({ still = false } = {}) => {
    if (!open) return;
    open = false;
    reads += 1;
    closeSheet();
    seat();
    if (still) Object.assign(page, { hidden: true, inert: true });
    else slide(page, false);
  };

  page.addEventListener('click', (event) => {
    event.stopPropagation();
    // Enter on a link is followed by the chat's handler of the whole page.
    if (event.target.closest('a[href], a[data-url]') !== null) {
      event.preventDefault();
      void openLink(webApp, linkOf(event));
      return;
    }
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'td-back') back();
    else if (action === 'td-open') void openLink(webApp, task.url);
    else if (action === 'td-move') openSheet();
    else if (action === 'td-send') void send();
    else if (action === 'td-ask') ask(task);
    else if (action === 'td-retry') {
      failed = null;
      draw();
      title.focus({ preventScroll: true });
      void read();
    }
  });
  field.addEventListener('input', () => {
    drafts.set(id, Object.assign(drafts.get(id) ?? {}, { text: field.value }));
    paintSend();
    size();
  });
  // With a mouse Enter sends and Shift+Enter breaks the line, as in the chat.
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || !finePointer()) return;
    event.preventDefault();
    void send();
  });
  body.addEventListener('scroll', () => page.classList.toggle('scrolled', body.scrollTop > 0));

  // The field stands above the keyboard where that lies over the page.
  const port = globalThis.visualViewport;
  const fit = () => {
    kb = (port.scale ?? 1) > 1 ? 0 : Math.max(0, Math.round(globalThis.innerHeight - port.height - port.offsetTop)) || 0;
    page.style.setProperty?.('--kb', `${kb}px`);
    seat();
  };
  if (port !== undefined && port !== null) {
    for (const type of ['resize', 'scroll']) port.addEventListener(type, fit);
    fit();
  }

  return { open: show, close, isOpen: () => open, sheetOpen: () => sheet !== null, closeSheet: () => closeSheet(), stops: () => sheet?.stops() ?? null };
}
