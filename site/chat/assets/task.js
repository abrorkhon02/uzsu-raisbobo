// One task, on top of the My tasks list: its status and date, its text and its comments, read with the call `task`.
// The text and the comments are somebody's writing: they reach the page only through the app's own Markdown, without
// pictures, and their links follow the app's link rule. Nothing of it is stored or logged.

import { el, icon } from './common.js?v=98a0073fd3a5';
import { dayOf, movement } from './feedbackShared.js?v=9c915ac8c0db';
import { linkOf, openLink } from './links.js?v=05b81d165018';
import { mount, parseInline, readBlocks } from './markdown.js?v=4a4feb8aeece';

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
    el('span', { class: 'tdchip tdstate' }, statusMark(task.status, 18), el('span', null, state?.name ?? STATUS_NAMES[task.status])),
    ...(task.due === null ? [] : [el('span', { class: task.late ? 'tdchip warn' : 'tdchip' }, dayOf(task.due))]),
    ...(task.urgent ? [el('span', { class: 'tdchip warn' }, 'Urgent')] : []),
  );
};

const loadedTrees = (task) => [
  chips(task),
  ...((task.text ?? '').trim() === '' ? [] : [el('div', { class: 'tdcard tdmd' }, ...textTrees(task.text))]),
  ...(task.comments.length === 0 ? [] : [el('h2', { class: 'tkhead' }, 'Comments', el('span', null, String(task.comments.length))), el('div', { class: 'tdcomments' }, ...task.comments.map(commentTree))]),
];

const FAILURES = { down: 'Linear did not answer', failed: 'Couldn’t load the task' };

/**
 * `api.routine('task', {id})` is the call, `back()` leaves the page and `behind` is what it slides over. `dock` is the
 * place under the text for what is written about the task.
 */
export function taskPage({ root, behind, api, reduced, webApp, back }) {
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = make(el('section', { class: 'rtpage tdpage', 'aria-labelledby': 'tdtitle' }));
  page.hidden = true;
  const external = make(el('button', { class: 'tdext', type: 'button', 'data-action': 'td-open', 'aria-label': 'Open in Linear' }, icon('external', 22, '2')));
  const title = make(el('h1', { class: 'tdtitle', id: 'tdtitle' }));
  title.setAttribute('tabindex', '-1');
  const team = make(el('p', { class: 'tdteam' }));
  const body = make(el('div', { class: 'mbody' }));
  body.append(title, team);
  const dock = make(el('div', { class: 'tddock' }));
  page.append(make(el('header', { class: 'mhead' }, el('button', { class: 'mback', type: 'button', 'data-action': 'td-back' }, icon('back'), el('span', null, 'My tasks')))), body, dock);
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

  const treesOf = () => {
    if (task !== null) return loadedTrees(task);
    if (failed !== null) return [el('div', { class: 'mcenter', role: 'alert' }, el('p', null, FAILURES[failed]), el('button', { class: 'mb sec', type: 'button', 'data-action': 'td-retry' }, 'Try again'))];
    return [el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2, 3].map(() => el('span', { class: 'msk' })))];
  };

  const draw = () => {
    title.textContent = (task ?? row).title;
    team.textContent = (task ?? row).team;
    external.hidden = task === null;
    // The title and the team stay where they are, so that the focus on the title stays too.
    while (body.children.length > 2) body.lastElementChild.remove();
    body.append(...treesOf().map(make));
  };

  const read = async () => {
    reads += 1;
    const turn = reads;
    const reply = await api.routine('task', { id });
    if (turn !== reads) return;
    const answer = reply.status === 200 ? reply.body : null;
    if (answer?.state === 'ok') task = answer.task;
    else failed = answer?.state === 'down' ? 'down' : 'failed';
    draw();
  };

  /** `known` is the task's row in the list. */
  const show = (known) => {
    row = known;
    id = known.id;
    task = null;
    failed = null;
    open = true;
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
    else if (action === 'td-retry') {
      failed = null;
      draw();
      title.focus({ preventScroll: true });
      void read();
    }
  });
  body.addEventListener('scroll', () => page.classList.toggle('scrolled', body.scrollTop > 0));

  return { open: show, close, isOpen: () => open, dock };
}
