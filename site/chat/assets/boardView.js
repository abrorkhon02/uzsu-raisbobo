// How the parts of a board are drawn: a card, a row of the list, the head of a column and the places a held card can be
// let go on. Titles, names and labels are somebody's writing, so they reach the page as text nodes alone.

import { glyph, make } from './formSheet.js?v=8c4e6ea50aeb';
import { mount } from './markdown.js?v=aec4a23e30e5';
import { dueWords, firstName, longDay } from './boardData.js?v=4f5c1b34a055';
import { initials, PRIORITY_NAMES, priorityMark, statusMark } from './taskParts.js?v=28c61287d975';

const tree = (node) => mount(document, node);
export const mark = (name, size = 18) => tree(statusMark(name, size));
export const hidden = (words) => make('span', { class: 'vh' }, words);
/** A button of the board; `data-do` says what it does. */
export const press = (cls, action, attrs, ...children) => make('button', { type: 'button', class: cls, 'data-do': action, ...attrs }, ...children);

export function face(name, size, me = false) {
  const node = make('span', { class: me ? 'bd-face own' : 'bd-face', 'aria-hidden': 'true' }, initials(name));
  node.style.setProperty('--face', `${size}px`);
  return node;
}

export function free(size) {
  const node = make('span', { class: 'bd-free', 'aria-hidden': 'true' }, glyph('plus', Math.round(size * 0.6)));
  node.style.setProperty('--face', `${size}px`);
  return node;
}

const due = (task, now) =>
  task.due === null ? [] : [make('span', { class: task.late ? 'bd-fact bd-due late' : !task.done && task.due === now ? 'bd-fact bd-due today' : 'bd-fact bd-due', title: longDay(task.due) }, dueWords(task, now))];

/** Urgent and High only; the others carry no mark. */
const priority = ({ priority }) =>
  priority === 1 || priority === 2 ? [make('span', { class: `bd-prio p${priority}`, role: 'img', 'aria-label': PRIORITY_NAMES[priority], title: PRIORITY_NAMES[priority] }, tree(priorityMark(priority, 16)))] : [];

/** A label in its colour, on a card and in the look at one. */
export const label = ({ name, color }) => {
  const node = make('span', { class: 'bd-lab' }, name);
  if (/^#[0-9a-f]{3,8}$/i.test(color ?? '')) node.style.setProperty('--lab', color);
  return node;
};

const stuck = (task) => (task.stuck === 0 ? [] : [make('span', { class: 'bd-stuck', title: `No change for ${task.stuck} days` }, glyph('stuck', 16), `Stuck ${task.stuck} days`)]);

const talk = ({ comments }) => (comments ? [make('span', { class: 'bd-fact', title: 'Comments' }, glyph('chat', 16), hidden('Comments '), String(comments))] : []);

/** The status of a task as a button that moves it. */
const statusButton = (task) =>
  press('bd-st', 'status', { 'data-id': task.id, 'aria-haspopup': 'menu', 'aria-label': `Move ${task.title}, now in ${task.column.name}`, title: task.column.name }, mark(task.mark));

const openButton = (task) => press('bd-open', 'open', { 'data-id': task.id }, make('span', { class: 'bd-name' }, task.title));

/** On a task nobody has: opens the list of people. */
const assignButton = (task, cls, ...children) => press(cls, 'assign', { 'data-id': task.id, 'aria-label': `Assign ${task.title}`, 'aria-haspopup': 'menu', title: 'Assign' }, ...children);

/** A task made here that did not go through: it says so, with the two ways on. */
const unsent = (task) =>
  task.local === 'unsent'
    ? [make('div', { class: 'bd-unsent' }, make('span', { class: 'bd-notsent' }, glyph('alert', 16), 'Not sent'), press('bd-btn', 'again', { 'data-id': task.id }, 'Send again'), press('bd-btn', 'discard', { 'data-id': task.id }, 'Discard'))]
    : [];

const tick = (selected) => (selected ? [make('span', { class: 'bd-tick' }, glyph('tick', 14), hidden('Selected'))] : []);

const classes = (base, task, { selected, current }) => [base, task.mine ? 'mine' : '', selected ? 'picked' : '', current ? 'current' : ''].filter(Boolean).join(' ');

/** `flags` say whether it is `selected` or the task in the drawer (`current`); `marked` puts its status mark on it. */
export function card(task, { me, now, canTake, marked, flags }) {
  // Nothing of a task made here is changed before Linear has it.
  const local = task.local !== undefined;
  const who =
    task.assignee === null
      ? canTake && !local
        ? [assignButton(task, 'bd-take', free(28), make('span', {}, 'Assign'))]
        : [make('span', { class: 'bd-nm' }, 'Nobody')]
      : [face(task.assignee.name, 28, task.mine), make('span', { class: 'bd-nm' }, firstName(task.assignee, me))];
  const labs = [...stuck(task), ...task.labels.slice(0, 5).map(label), ...talk(task)];
  const parts = task.parts === undefined ? [] : [make('div', { class: 'bd-seg', title: 'Sub-tasks' }, ...Array.from({ length: Math.min(task.parts.total, 12) }, (_, at) => make('i', at < Math.round((task.parts.done / task.parts.total) * Math.min(task.parts.total, 12)) ? { class: 'on' } : {})), make('b', {}, hidden('Sub-tasks '), `${task.parts.done}/${task.parts.total}`))];
  return make(
    'div',
    { class: classes('bd-card', task, flags), 'data-card': task.id },
    ...tick(flags.selected),
    make('div', { class: 'bd-byl' }, ...who, make('span', { class: 'bd-end' }, ...due(task, now), ...priority(task), ...(marked && !local ? [statusButton(task)] : []))),
    openButton(task),
    ...(labs.length === 0 ? [] : [make('div', { class: 'bd-labs' }, ...labs)]),
    ...parts,
    ...unsent(task),
  );
}

export function row(task, { me, now, canTake, flags }) {
  const local = task.local !== undefined;
  const open = openButton(task);
  open.setAttribute('title', task.title);
  const who = flags.selected
    ? tick(true)
    : task.assignee !== null
      ? [face(task.assignee.name, 28, task.mine)]
      : canTake && !local
        ? [assignButton(task, 'bd-takefree', free(28))]
        : [];
  return make(
    'div',
    { class: classes('bd-row', task, flags), 'data-card': task.id },
    local ? make('span', { class: 'bd-st' }, mark(task.mark)) : statusButton(task),
    make(
      'div',
      { class: 'bd-rowtext' },
      open,
      make(
        'div',
        { class: 'bd-facts' },
        make('span', { class: 'bd-fact' }, firstName(task.assignee, me)),
        ...due(task, now),
        ...stuck(task),
        ...(task.parts === undefined ? [] : [make('span', { class: 'bd-fact' }, hidden('Sub-tasks '), `${task.parts.done}/${task.parts.total}`)]),
        ...talk(task),
      ),
      ...unsent(task),
    ),
    make('span', { class: 'bd-whos' }, ...who),
  );
}

export const groupMark = (group, size = 18) => (group.person === undefined ? mark(group.mark, size) : group.person === null ? free(size + 4) : face(group.person.name, size + 4, group.name === 'You'));

export const more = (key, total, shown) => (total > shown ? [press('bd-more', 'more', { 'data-key': key }, `Show ${Math.min(20, total - shown)} more`)] : []);

export const empty = (words, ...children) => make('div', { class: 'bd-empty' }, make('p', {}, words), ...children);

export const primary = (words, action, attrs = {}) => press('bd-btn pri', action, attrs, words);

/** The grey shapes a board shows while it is read for the first time. */
export function loading(desk) {
  const block = (height) => {
    const node = make('span', { class: 'bd-sk' });
    node.style.height = `${height}px`;
    return node;
  };
  const cards = (heights) => heights.map(block);
  if (desk)
    return make(
      'div',
      { class: 'bd-cols', 'aria-busy': 'true', 'aria-label': 'Loading' },
      ...[[96, 74, 116], [74, 96], [116, 74, 96, 74], [96, 74]].map((heights) => make('section', { class: 'bd-col' }, make('div', { class: 'bd-scroll' }, ...cards(heights)))),
    );
  // The strip of the columns has its place from the start.
  return make('div', { class: 'bd-wait', 'aria-busy': 'true', 'aria-label': 'Loading' }, make('div', { class: 'bd-pager' }, make('section', { class: 'bd-page' }, ...cards([118, 96, 118, 78, 96]))), make('div', { class: 'bd-stripw' }, make('div', { class: 'bd-strip' })));
}
