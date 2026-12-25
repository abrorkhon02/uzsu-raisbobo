// The Settings page: a row for each thing Rais keeps or does for the person, with its state at the end. The page a row
// opens lies on top of this one, which stays underneath. It holds counts and states only, stored and logged nowhere.

import { el, icon } from './common.js?v=98a0073fd3a5';
import { movement } from './feedbackShared.js?v=9c915ac8c0db';
import { mount } from './markdown.js?v=4a4feb8aeece';
import { whenOf } from './routines.js?v=81f18df06898';

/** Each group with its rows as [name, glyph, label]; the first is a card of its own without a heading. */
const GROUPS = [
  [null, [['tasks', 'tasks', 'My tasks']]],
  ['Runs by itself', [['brief', 'sun', 'Morning brief'], ['routines', 'clock', 'Routines'], ['reminders', 'bell', 'Reminders']]],
  ['About you', [['memory', 'page', 'Memory'], ['details', 'person', 'My details']]],
  ['More', [['skills', 'bolt', 'Skills'], ['cando', 'spark', 'What Rais can do'], ['cases', 'inbox', 'My feedback'], ['feedback', 'flag', 'Give feedback']]],
];

/** What the row says of itself, from the answer of the call `settings`; a row without one says nothing. */
const VALUES = {
  brief: ({ brief }) => (brief.on ? whenOf(brief.days, brief.time) : 'Off'),
  routines: ({ routines }) => `${routines} on`,
  reminders: ({ reminders }) => String(reminders),
  skills: ({ skills }) => String(skills),
  memory: ({ notes }) => (notes.enabled ? `${notes.count} ${notes.count === 1 ? 'note' : 'notes'}` : 'Off'),
};

/** The late tasks when there are any, else the open ones; nothing while the answer is not there or Linear is silent. */
const tasksValue = (answer) => {
  if (answer?.state !== 'ok') return '';
  const open = answer.groups.flatMap((group) => (group.key === 'done' ? [] : group.tasks));
  const late = open.filter((task) => task.late).length;
  return late > 0 ? `${late} late` : String(open.length);
};

const rowTree = ([name, glyph, label], waiting) => {
  const tile = el('span', { class: 'rtile', 'aria-hidden': 'true' }, ...(waiting ? [] : [icon(glyph, 18, '2')]));
  if (waiting) return el('span', { class: 'strow stwait', 'aria-hidden': 'true' }, tile, el('span', { class: 'stbar' }));
  return el('button', { class: 'strow', type: 'button', 'data-action': 'st-open', 'data-id': name }, tile, el('span', { class: 'stname' }, label), el('span', { class: 'stval' }), icon('chevron', 16, '2'));
};

/**
 * `api.routine('settings')` is the call; `behind` what the page slides over; `feedback()` whether feedback is on;
 * `plans()` what the server last said of this person planning routines, null while it has not; `tasks()` the My tasks
 * page, which holds what its row says; `go(name, row)` opens the page of a row. `opened`, `moved` and `focusElse` are
 * as for the other pages.
 */
export function settingsPage({ root, behind, api, reduced, feedback, plans, tasks, go, opened, moved, focusElse }) {
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = make(el('section', { class: 'rtpage stpage', 'aria-labelledby': 'sttitle' }));
  page.hidden = true;
  page.append(
    make(el('header', { class: 'mhead' }, el('button', { class: 'mback', type: 'button', 'data-action': 'st-back' }, icon('back'), el('span', null, 'Chat')), el('h2', { id: 'sttitle' }, 'Settings'))),
    make(el('div', { class: 'mbody' })),
  );
  root.append(page);
  const title = page.querySelector('h2');
  title.setAttribute('tabindex', '-1');
  const body = page.querySelector('.mbody');

  const state = { open: false, covered: false, failed: false };
  /** The last answer, shown at once on the next opening while it is read anew. */
  let kept = null;
  let reads = 0;
  /** The read of `settings` under way. */
  let pending = null;
  /** What is drawn: rows are only built anew when others stand there, so that the pressed one stays the same node. */
  let shape = '';
  let opener = null;
  /** The row whose page was opened. */
  let pressed = null;

  const rowOf = (name) => [...body.querySelectorAll('[data-action="st-open"]')].find((node) => node.dataset.id === name);

  /** 'row', 'wait' while it is not known whether this person has it, or null. */
  const standing = (name) => {
    if (name === 'tasks') return tasks().answer()?.state === 'none' ? null : 'row';
    if (name === 'cases' || name === 'feedback') return feedback() ? 'row' : null;
    if (name !== 'brief' && name !== 'routines') return 'row';
    if (kept !== null) return kept[name] === undefined ? null : 'row';
    if (state.failed) return name === 'routines' && plans() === true ? 'row' : null;
    return plans() === false ? null : 'wait';
  };

  const groupTrees = () =>
    GROUPS.flatMap(([head, rows]) => {
      const shown = rows.map((row) => [row, standing(row[0])]).filter(([, as]) => as !== null);
      if (shown.length === 0) return [];
      const waits = shown.some(([, as]) => as === 'wait');
      return [
        ...(head === null ? [] : [el('h3', { class: 'sthead' }, head)]),
        el('div', { class: waits ? 'stcard mloading' : 'stcard', ...(waits ? { 'aria-busy': 'true' } : {}) }, ...shown.map(([row, as]) => rowTree(row, as === 'wait'))),
      ];
    });

  const draw = () => {
    if (!state.open) return;
    const next = JSON.stringify(GROUPS.flatMap(([, rows]) => rows.map(([name]) => standing(name))));
    if (next !== shape) {
      shape = next;
      const held = body.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      const top = body.scrollTop;
      body.replaceChildren(...groupTrees().map(make));
      body.scrollTop = top;
      if (held !== null) (rowOf(held) ?? title).focus({ preventScroll: true });
    }
    for (const row of body.querySelectorAll('[data-action="st-open"]')) row.querySelector('.stval').textContent = valueOf(row.dataset.id);
  };

  const valueOf = (name) => {
    if (name === 'tasks') return tasksValue(tasks().answer());
    return kept === null ? '' : (VALUES[name]?.(kept) ?? '');
  };

  /** `join` waits for a read already under way instead of asking again. */
  const load = ({ join = false } = {}) => {
    if (join && pending !== null) return pending;
    reads += 1;
    const turn = reads;
    pending = api.routine('settings', {}).then((reply) => {
      if (turn !== reads) return;
      pending = null;
      if (reply.status === 200 && typeof reply.body?.reminders === 'number') kept = reply.body;
      else state.failed = true;
      draw();
    });
    return pending;
  };

  /** Reads what has no answer yet, so that the first opening does not show rows that go away. */
  const ahead = () => {
    if (state.open) return;
    if (kept === null) void load({ join: true });
    if (tasks().answer() === null) void tasks().read();
  };

  /** `still` shows the page at once, for a launch that names it. */
  const open = (from = null, { still = false } = {}) => {
    if (state.open) return;
    opened();
    // Opened by a typed command, the focus goes back to the field only with a mouse: a phone would bring its keyboard up.
    opener = from?.matches?.('textarea') && globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches !== true ? null : from;
    Object.assign(state, { open: true, covered: false, failed: false });
    pressed = null;
    draw();
    body.scrollTop = 0;
    if (still) Object.assign(page, { hidden: false, inert: false });
    else slide(page, true);
    moved();
    title.focus({ preventScroll: true });
    void load({ join: true });
    void tasks().read();
  };

  const close = ({ refocus = true } = {}) => {
    if (!state.open) return true;
    state.open = false;
    slide(page, false);
    moved();
    if (!refocus) return true;
    if (opener?.isConnected === true) opener.focus({ preventScroll: true });
    if (opener === null || document.activeElement !== opener) focusElse();
    return true;
  };

  page.addEventListener('click', (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    if (target?.dataset.action === 'st-back') close();
    else if (target?.dataset.action === 'st-open') {
      pressed = target.dataset.id;
      go(pressed, target);
    }
  });

  return {
    node: page,
    open,
    close,
    isOpen: () => state.open,
    ahead,
    /** For what a row says that arrives from elsewhere. */
    draw,
    /** A page lies on top, and this one takes no part; once it has gone, what it may have changed is read again. */
    cover: (covered) => {
      if (!state.open || covered === state.covered) return;
      state.covered = covered;
      page.inert = covered;
      // Later, since a way out of both pages closes this one right after.
      if (!covered)
        globalThis.queueMicrotask(() => {
          if (!state.open || state.covered) return;
          draw();
          void load();
        });
    },
    /** Back to the row whose page was open. */
    refocus: () => (rowOf(pressed) ?? title).focus({ preventScroll: true }),
    /** For Telegram's Back and Escape. */
    layers: [{ open: () => state.open, close: () => close() }],
  };
}
