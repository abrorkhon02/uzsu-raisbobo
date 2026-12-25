// The My tasks page, on top of Settings: how far the person's tasks in Linear are, the one to do first and the others
// by status. A tap opens one on top of the list (task.js). It also holds the answer of the call `tasks` for the row in
// Settings. Nothing of it is stored or logged.

import { el, icon } from './common.js?v=98a0073fd3a5';
import { dayOf, movement } from './feedbackShared.js?v=9c915ac8c0db';
import { mount } from './markdown.js?v=4a4feb8aeece';
import { STATUS_NAMES, statusMark, taskPage } from './task.js?v=70f5db329a26';

/** What the call answers about tasks; anything else, such as the answer over the limit, is a failed read. */
const STATES = new Set(['ok', 'none', 'down']);
const DAY_MS = 86_400_000;

/** Today as the server counts what is late. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());

/** What presses on the first task: how long it is late, else that it is due today or urgent. */
const pillTrees = ({ late, due, urgent }) => {
  const day = today();
  const days = late ? Math.round((Date.parse(day) - Date.parse(due)) / DAY_MS) : 0;
  const words = late ? (days > 0 ? `${days} ${days === 1 ? 'day' : 'days'} late` : 'Late') : due === day ? 'Due today' : urgent ? 'Urgent' : null;
  return words === null ? [] : [el('span', { class: late || urgent ? 'tkpill warn' : 'tkpill' }, words)];
};

/** The id as an attribute may hold it: Linear's comes with its workspace before a colon. */
const tokenOf = ({ id }) => id.replace(/[^\w-]/g, '_');
const opens = (cls, task, ...children) => el('button', { class: cls, type: 'button', 'data-action': 'tk-open', 'data-id': tokenOf(task) }, ...children);

const firstTree = (task) =>
  opens(
    'tkfirst',
    task,
    el('span', { class: 'tktop' }, el('span', { class: 'tklabel' }, 'First today'), ...pillTrees(task)),
    el('span', { class: 'tkbig' }, task.title),
    el('span', { class: 'tkmeta' }, statusMark(task.status, 18), el('span', { class: 'tkstatus' }, STATUS_NAMES[task.status]), el('span', { class: 'tkteam' }, task.team)),
  );

/** `key` is the group's: a finished task is never shown as late. */
const rowTree = (task, key) =>
  opens(
    'tkrow',
    task,
    statusMark(task.status, 22),
    el(
      'span',
      { class: 'tktext' },
      el('span', { class: 'tkname' }, task.title),
      // A long team name gives way, so that the day stays.
      el('span', { class: 'tkline' }, el('span', { class: 'tkteam' }, task.team), ...(task.due === null ? [] : [el('span', { class: task.late && key !== 'done' ? 'tkdue warn' : 'tkdue' }, dayOf(task.due))])),
    ),
  );

/** The parts of the progress line: finished, in review, in progress and the rest, as far as they hold a task. */
const partsOf = ({ groups, done, total }) => {
  const count = (key) => groups.find((group) => group.key === key)?.tasks.length ?? 0;
  const parts = { done, review: count('review'), progress: count('progress') };
  parts.rest = Math.max(0, total - parts.done - parts.review - parts.progress);
  return Object.entries(parts).filter(([, size]) => size > 0);
};

const listTrees = (answer) => {
  const { first, groups, done, total } = answer;
  const top = groups.flatMap((group) => group.tasks).find((task) => task.id === first);
  return [
    el('div', { class: 'tkbar', 'aria-hidden': 'true' }, ...partsOf(answer).map(([name]) => el('i', { class: `is-${name}` }))),
    el('p', { class: 'tkcount' }, `${done} of ${total} done`),
    ...(top === undefined ? [] : [firstTree(top)]),
    ...groups.flatMap(({ key, tasks }) => {
      // The first task stands in its card only.
      const own = tasks.filter((task) => task !== top);
      return own.length === 0 ? [] : [el('h2', { class: 'tkhead' }, STATUS_NAMES[key], el('span', null, String(own.length))), el('div', { class: 'tkgroup' }, ...own.map((task) => rowTree(task, key)))];
    }),
  ];
};

const failure = (words) => el('div', { class: 'mcenter', role: 'alert' }, el('p', null, words), el('button', { class: 'mb sec', type: 'button', 'data-action': 'tk-retry' }, 'Try again'));
const nothing = (words) => el('div', { class: 'rempty' }, el('p', null, words));

/**
 * `api.routine` posts the calls, and `changed()` follows every answer of `tasks`. The rest is as for the other pages.
 */
export function tasksPage({ root, behind, home, api, reduced, webApp, changed, opened, moved, focusElse, toast, say, uuid, ask, avatar }) {
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = make(el('section', { class: 'rtpage tkpage', 'aria-labelledby': 'tktitle' }));
  page.hidden = true;
  const title = make(el('h1', { class: 'tktitle', id: 'tktitle' }, 'My tasks'));
  title.setAttribute('tabindex', '-1');
  const body = make(el('div', { class: 'mbody' }));
  page.append(make(el('header', { class: 'mhead' }, el('button', { class: 'mback', type: 'button', 'data-action': 'tk-back' }, icon('back'), el('span', null, 'Settings')))), body);
  root.append(page);
  const back = page.querySelector('.mback span');
  // Lies over the list, which keeps its place.
  const detail = taskPage({ root, behind: [page], api, reduced, webApp, back: () => closeTask(), toast, say, uuid, ask, avatar, covered: () => moved(), changed: () => reread() });

  let open = false;
  /** The last answer of the server, shown at once while it is read anew. */
  let kept = null;
  /** The last read got no answer about tasks. */
  let failed = false;
  /** The read under way; whoever asks meanwhile waits for the same one. */
  let pending = null;
  /** A task changed while a read was under way, which may not know of it. */
  let stale = false;
  /** What is drawn, so that an answer that says the same leaves the rows alone. */
  let shape = '';
  /** The id of the task last opened, whose row gets the focus back. */
  let last = null;

  const rowOf = (id) => [...body.querySelectorAll('[data-action="tk-open"]')].find((node) => node.dataset.id === id);

  const view = () => {
    if (kept === null) return failed ? 'failed' : 'loading';
    if (kept.state !== 'ok') return kept.state;
    return kept.groups.length > 0 ? 'list' : 'empty';
  };

  const treesOf = (what) => {
    if (what === 'loading') return [el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2, 3].map(() => el('span', { class: 'msk' })))];
    if (what === 'failed') return [failure('Couldn’t load your tasks')];
    if (what === 'down') return [failure('Linear did not answer')];
    if (what === 'none') return [nothing('Not in Linear')];
    if (what === 'empty') return [nothing('No open tasks')];
    return listTrees(kept);
  };

  const draw = () => {
    if (!open) return;
    const what = view();
    const next = JSON.stringify([what, what === 'list' ? [kept.first, kept.groups, kept.done, kept.total, today()] : null]);
    if (next === shape) return;
    shape = next;
    const active = body.contains(document.activeElement) ? document.activeElement : null;
    const top = body.scrollTop;
    body.replaceChildren(title, ...treesOf(what).map(make));
    if (what === 'list') {
      const bar = body.querySelector('.tkbar');
      partsOf(kept).forEach(([, size], at) => {
        bar.children[at].style.flexGrow = String(size);
      });
    }
    body.scrollTop = top;
    // Back to the same task, wherever it stands now.
    if (active !== null) (rowOf(active.dataset.id) ?? title).focus({ preventScroll: true });
  };

  const read = () => {
    pending ??= api.routine('tasks', {}).then((reply) => {
      pending = null;
      failed = !(reply.status === 200 && STATES.has(reply.body?.state));
      if (!failed) kept = reply.body;
      draw();
      changed();
      if (stale) {
        stale = false;
        void read();
      }
    });
    return pending;
  };

  /** Brings the list in line with a task that was moved or commented on. */
  const reread = () => {
    if (pending === null) void read();
    else stale = true;
  };

  /** Forgets an answer that listed nothing to keep on screen, so that the wait for the next one shows. */
  const anew = () => {
    failed = false;
    if (kept?.state === 'down') kept = null;
  };

  const show = () => {
    if (open) return;
    opened();
    open = true;
    anew();
    shape = '';
    back.textContent = home();
    draw();
    body.scrollTop = 0;
    page.classList.remove('scrolled');
    slide(page, true);
    moved();
    title.focus({ preventScroll: true });
    void read();
  };

  const openTask = (id) => {
    const known = kept.groups.flatMap((group) => group.tasks).find((task) => tokenOf(task) === id);
    if (known === undefined) return;
    last = id;
    detail.open(known);
    page.inert = true;
    moved();
  };

  const closeTask = () => {
    detail.close();
    page.inert = false;
    moved();
    (rowOf(last) ?? title).focus({ preventScroll: true });
  };

  const close = ({ refocus = true } = {}) => {
    if (!open) return true;
    open = false;
    // Left from the task, the task slides away and the list under it goes at once.
    if (detail.isOpen()) {
      detail.close();
      Object.assign(page, { hidden: true, inert: true });
    } else slide(page, false);
    moved();
    if (refocus) focusElse();
    return true;
  };

  page.addEventListener('click', (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    if (target?.dataset.action === 'tk-back') close();
    else if (target?.dataset.action === 'tk-open') openTask(target.dataset.id);
    else if (target?.dataset.action === 'tk-retry') {
      anew();
      draw();
      title.focus({ preventScroll: true });
      void read();
    }
  });
  body.addEventListener('scroll', () => page.classList.toggle('scrolled', body.scrollTop > 0));

  return {
    open: show,
    close,
    isOpen: () => open,
    read,
    /** The last answer about this person's tasks; null before the first one. */
    answer: () => kept,
    /** The controls of the sheet over a task while it is open, for the page to hold Tab inside. */
    stops: detail.stops,
    /** For Telegram's Back and Escape: the sheet, then the task, then the list. */
    layers: [
      { open: detail.sheetOpen, close: detail.closeSheet },
      { open: detail.isOpen, close: closeTask },
      { open: () => open, close: () => close() },
    ],
  };
}
