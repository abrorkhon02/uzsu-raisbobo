// The My tasks page, opened from the side menu: how far the person's tasks in Linear are, the one to do first and the
// others by status, with a search and filters (taskFilter.js). A tap opens one on top of the list (task.js). It also
// holds the answer of the call `tasks` for the count on its row in the menu. Nothing of it is stored or logged.

import { el, icon } from './common.js?v=98a0073fd3a5';
import { dayOf, movement } from './feedbackShared.js?v=8a2ce4ac3ceb';
import { mount } from './markdown.js?v=20ceb2654155';
import { STATUS_NAMES, statusMark, taskPage } from './task.js?v=666da65041d8';
import { chosenOf, clearFilters, filterSheet, hasFilter, isNarrowed, narrowed, newChoice, press } from './taskFilter.js?v=6b41c963152f';

/** What the call answers about tasks; anything else, such as the answer over the limit, is a failed read. */
const STATES = new Set(['ok', 'none', 'down']);
const DAY_MS = 86_400_000;
/** A long group shows this many, and as many more as this on each press. */
const SHOWN_FIRST = 5;
const SHOWN_MORE = 20;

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

/** The bar and the count over everything the person has, whatever is searched for. */
const progressTrees = (answer) => [
  el('div', { class: 'tkbar', 'aria-hidden': 'true' }, ...partsOf(answer).map(([name]) => el('i', { class: `is-${name}` }))),
  el('p', { class: 'tkcount' }, `${answer.done} of ${answer.total} done`),
];

/** `at` is the chip's place among the chosen ones. */
const chipTree = ({ name }, at) =>
  el('button', { class: 'tkchip', type: 'button', 'data-action': 'tk-drop', 'data-id': String(at), 'aria-label': `Remove ${name}` }, el('span', null, name), icon('close', 14));

/**
 * The first task and the others by status. `groups` holds what passes the search and the filters, `top` the task that
 * stands apart, and `limit(key)` how many of a group are shown.
 */
const listTrees = (groups, top, limit) => [
  ...(top === undefined ? [] : [firstTree(top)]),
  ...groups.flatMap(({ key, tasks }) => {
    // The first task stands in its card only.
    const own = tasks.filter((task) => task !== top);
    const left = own.length - limit(key);
    return own.length === 0
      ? []
      : [
          el('h2', { class: 'tkhead' }, STATUS_NAMES[key], el('span', null, String(own.length))),
          el('div', { class: 'tkgroup', 'data-id': key }, ...own.slice(0, limit(key)).map((task) => rowTree(task, key))),
          ...(left > 0 ? [el('button', { class: 'tkmore', type: 'button', 'data-action': 'tk-more', 'data-id': key }, `Show ${left} more`)] : []),
        ];
  }),
];

const failure = (words) => el('div', { class: 'mcenter', role: 'alert' }, el('p', null, words), el('button', { class: 'mb sec', type: 'button', 'data-action': 'tk-retry' }, 'Try again'));
const nothing = (words) => el('div', { class: 'rempty' }, el('p', null, words));
const noMatch = () => el('div', { class: 'rempty' }, el('p', null, 'Nothing found'), el('button', { class: 'mb sec', type: 'button', 'data-action': 'tk-clear' }, 'Clear'));

/**
 * `api.routine` posts the calls, and `changed()` follows every answer of `tasks`. The rest is as for the other pages.
 */
export function tasksPage({ root, behind, api, reduced, webApp, changed, opened, moved, focusElse, toast, say, uuid, ask, avatar }) {
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = make(el('section', { class: 'rtpage tkpage', 'aria-labelledby': 'tktitle' }));
  page.hidden = true;
  const title = make(el('h1', { class: 'tktitle', id: 'tktitle' }, 'My tasks'));
  title.setAttribute('tabindex', '-1');
  const body = make(el('div', { class: 'mbody' }));
  page.append(make(el('header', { class: 'mhead' }, el('button', { class: 'mback', type: 'button', 'data-action': 'tk-back' }, icon('back'), el('span', null, 'Chat')))), body);
  root.append(page);
  // The search field and the filter button keep their nodes, so that typing and the focus survive a new drawing.
  const field = document.createElement('input');
  field.setAttribute('type', 'search');
  field.setAttribute('placeholder', 'Search');
  field.setAttribute('aria-label', 'Search');
  field.setAttribute('maxlength', '100');
  const search = document.createElement('label');
  search.setAttribute('class', 'pgsearch tksearch');
  search.append(make(icon('search', 18)), field);
  const filterButton = make(el('button', { class: 'tkfilterbtn', type: 'button', 'data-action': 'tk-filter', 'aria-label': 'Filter', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, icon('filter', 20)));
  const progress = make(el('div', { class: 'tkprog' }));
  const tools = make(el('div', { class: 'tktools' }));
  tools.append(search, filterButton);
  const chips = make(el('div', { class: 'tkchips' }));
  const slot = make(el('div', { class: 'tkslot' }));
  body.append(title, progress, tools, chips, slot);
  /** What is searched for and chosen, and how many of each group were opened: kept while the app is open. */
  const choice = newChoice();
  const limits = new Map();
  const limit = (key) => limits.get(key) ?? SHOWN_FIRST;
  const passing = () => narrowed(kept.groups, choice, today());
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

  const waiting = (what) => {
    if (what === 'loading') return [el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2, 3].map(() => el('span', { class: 'msk' })))];
    if (what === 'failed') return [failure('Couldn’t load your tasks')];
    if (what === 'down') return [failure('Linear did not answer')];
    if (what === 'none') return [nothing('Not in Linear')];
    return [nothing('No open tasks')];
  };

  const draw = () => {
    if (!open) return;
    const what = view();
    const listing = what === 'list';
    const groups = listing ? passing() : [];
    const searching = isNarrowed(choice);
    const chosen = listing ? chosenOf(choice) : [];
    const next = JSON.stringify([what, listing ? [kept.first, groups, partsOf(kept), kept.done, kept.total, today(), searching, chosen, [...limits]] : null]);
    if (next === shape) return;
    shape = next;
    const active = slot.contains(document.activeElement) ? document.activeElement : null;
    const top = body.scrollTop;
    // With a search or a filter on, the first task stands in its group.
    const first = listing && !searching ? groups.flatMap((group) => group.tasks).find((task) => task.id === kept.first) : undefined;
    const empty = groups.every((group) => group.tasks.length === 0);
    progress.replaceChildren(...(listing ? progressTrees(kept).map(make) : []));
    tools.hidden = !listing;
    chips.hidden = chosen.length === 0;
    chips.replaceChildren(...chosen.map((one, at) => make(chipTree(one, at))));
    filterButton.classList.toggle('on', listing && hasFilter(choice));
    slot.replaceChildren(...(listing ? (searching && empty ? [noMatch()] : listTrees(groups, first, limit)) : waiting(what)).map(make));
    if (listing) {
      const bar = progress.querySelector('.tkbar');
      partsOf(kept).forEach(([, size], at) => {
        bar.children[at].style.flexGrow = String(size);
      });
    }
    body.scrollTop = top;
    // Back to the same task, wherever it stands now.
    if (active !== null) {
      const more = active.dataset.action === 'tk-more' ? [...slot.querySelectorAll('.tkmore')].find((node) => node.dataset.id === active.dataset.id) : rowOf(active.dataset.id);
      (more ?? title).focus({ preventScroll: true });
    }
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
    draw();
    body.scrollTop = 0;
    page.classList.remove('scrolled');
    slide(page, true);
    moved();
    title.focus({ preventScroll: true });
    void read();
  };

  const filters = filterSheet({
    root,
    anchor: filterButton,
    page,
    choice,
    groups: () => kept?.groups ?? [],
    shown: () => (kept?.state === 'ok' ? passing().reduce((sum, group) => sum + group.tasks.length, 0) : 0),
    changed: () => draw(),
    moved: () => moved(),
    reduced,
    webApp,
  });

  const showMore = (key) => {
    const before = limit(key);
    limits.set(key, before + SHOWN_MORE);
    draw();
    const group = [...slot.querySelectorAll('.tkgroup')].find((node) => node.dataset.id === key);
    group?.querySelectorAll('.tkrow')[before]?.focus({ preventScroll: true });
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
    filters.close({ refocus: false });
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
    else if (target?.dataset.action === 'tk-filter') filters.open();
    else if (target?.dataset.action === 'tk-more') showMore(target.dataset.id);
    else if (target?.dataset.action === 'tk-drop') {
      const at = Number(target.dataset.id);
      const { group, value } = chosenOf(choice)[at];
      press(choice, kept.groups, group, value);
      draw();
      (chips.children[at] ?? chips.children[at - 1] ?? filterButton).focus({ preventScroll: true });
    } else if (target?.dataset.action === 'tk-clear') {
      clearFilters(choice);
      choice.query = field.value = '';
      draw();
      title.focus({ preventScroll: true });
    } else if (target?.dataset.action === 'tk-retry') {
      anew();
      draw();
      title.focus({ preventScroll: true });
      void read();
    }
  });
  body.addEventListener('scroll', () => page.classList.toggle('scrolled', body.scrollTop > 0));
  // The side menu takes every search field's words for its own list.
  field.addEventListener('input', (event) => {
    event.stopPropagation();
    choice.query = field.value;
    draw();
  });

  return {
    open: show,
    close,
    isOpen: () => open,
    read,
    /** The last answer about this person's tasks; null before the first one. */
    answer: () => kept,
    /** The controls of the filters, or of the sheet over a task, while one is open, for the page to hold Tab inside. */
    stops: () => filters.stops() ?? detail.stops(),
    /** For Telegram's Back and Escape: the filters or the sheet, then the task, then the list. */
    layers: [
      { open: filters.isOpen, close: () => filters.close() },
      { open: detail.sheetOpen, close: detail.closeSheet },
      { open: detail.isOpen, close: closeTask },
      { open: () => open, close: () => close() },
    ],
  };
}
