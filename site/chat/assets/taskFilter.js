// The search, the filters and the order of the My tasks page, and the sheet or panel they are chosen in. All of it works
// on the answer the page holds: nothing is asked of the server or stored.

import { make, sheetFrame } from './formSheet.js?v=7e57fb6cb4a6';
import { takeOff } from './motion.js?v=3b9f05f6c709';
import { addDays, PRIORITY_NAMES, STATUS_NAMES } from './taskParts.js?v=5cd4b6c25f2c';

const DUE_NAMES = { late: 'Late', today: 'Today', week: 'This week', later: 'Later', none: 'No date' };
const SORT_NAMES = { due: 'Due date', priority: 'Priority', changed: 'Last changed' };
/** The groups of choices that narrow the list, in the order they stand. */
const FILTERS = ['due', 'workspace', 'team', 'status', 'priority'];
const GROUP_NAMES = { due: 'Due', workspace: 'Workspace', team: 'Team', status: 'Status', priority: 'Priority', sort: 'Sort' };
const VALUE_NAMES = { due: (value) => DUE_NAMES[value], status: (value) => STATUS_NAMES[value], priority: (value) => PRIORITY_NAMES[value], sort: (value) => SORT_NAMES[value] };
const nameOf = (group, value) => VALUE_NAMES[group]?.(value) ?? value;

/** Apostrophes people write inside Uzbek words, taken out before comparing. */
const APOSTROPHES = /['\u2018\u2019\u02B9\u02BB\u02BC\u00B4`]/gu;
/** A text for comparing: small letters without accents and apostrophes. */
export const plain = (text) => text.replace(APOSTROPHES, '').normalize('NFKD').replace(/\p{M}/gu, '').replace(APOSTROPHES, '').toLowerCase().replace(/ß/gu, 'ss');
const wordsOf = (query) => plain(query).split(/\s+/).filter((word) => word !== '');

/** Nothing searched for and nothing chosen; the order is by due date. */
export const newChoice = () => ({ query: '', sort: 'due', ...Object.fromEntries(FILTERS.map((group) => [group, new Set()])) });
export const hasFilter = (choice) => FILTERS.some((group) => choice[group].size > 0);
export const isNarrowed = (choice) => hasFilter(choice) || wordsOf(choice.query).length > 0;
export const clearFilters = (choice) => FILTERS.forEach((group) => choice[group].clear());

/** The chosen filters, each as its group, its value and the words for it. */
export const chosenOf = (choice) => FILTERS.flatMap((group) => [...choice[group]].map((value) => ({ group, value, name: nameOf(group, value) })));

/** The Sunday that ends the week of this day. */
const sundayOf = (day) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + ((7 - date.getUTCDay()) % 7));
  return date.toISOString().slice(0, 10);
};
/** Whether a task falls under a choice of Due. */
const DUE_TESTS = {
  late: ({ late }) => late > 0,
  today: ({ due }, today) => due === today,
  week: ({ due }, today) => due !== null && due >= today && due <= sundayOf(today),
  later: ({ due }, today) => due !== null && due > sundayOf(today),
  none: ({ due }) => due === null,
};

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const ORDERS = {
  due: (a, b) => compare(a.due ?? '9999', b.due ?? '9999'),
  priority: (a, b) => (a.priority || 5) - (b.priority || 5),
  changed: (a, b) => compare(b.updatedAt, a.updatedAt),
};

/** The groups with the tasks that pass, in the chosen order. The finished ones stay newest first. */
export function narrowed(groups, choice, today) {
  const words = wordsOf(choice.query);
  const passes = (task) => {
    const text = plain([task.title, task.team, task.identifier ?? ''].join('\n'));
    return (
      words.every((word) => text.includes(word)) &&
      (choice.due.size === 0 || [...choice.due].some((value) => DUE_TESTS[value](task, today))) &&
      ['workspace', 'team', 'status', 'priority'].every((group) => choice[group].size === 0 || choice[group].has(String(task[group])))
    );
  };
  return groups.map(({ key, tasks }) => {
    const left = tasks.filter(passes);
    return { key, tasks: key === 'done' ? left : left.sort(ORDERS[choice.sort]) };
  });
}

/** The task to do first: a late one before the next date, then by priority; one without a date comes after every date. */
export const mostUrgent = (tasks) => [...tasks].sort((a, b) => ORDERS.due(a, b) || ORDERS.priority(a, b))[0];

/**
 * The tasks of these status groups as the list shows them: the open ones late, within the next seven days and later, each
 * in the chosen order with those without a date last, then the finished ones. `late` is what taskParts.js counted.
 */
export function byDue(groups, sort, today) {
  const week = addDays(today, 7);
  const keyOf = ({ late, due }) => (late > 0 ? 'late' : due !== null && due <= week ? 'week' : 'later');
  const open = groups
    .filter(({ key }) => key !== 'done')
    .flatMap(({ tasks }) => tasks)
    .sort((a, b) => (a.due === null) - (b.due === null) || ORDERS[sort](a, b) || ORDERS.priority(a, b));
  const done = groups.find(({ key }) => key === 'done')?.tasks ?? [];
  return [...['late', 'week', 'later'].map((key) => ({ key, tasks: open.filter((task) => keyOf(task) === key) })), { key: 'done', tasks: done }];
}

const distinct = (values) => [...new Set(values.filter((value) => value !== undefined && value !== ''))];
const byName = (values) => distinct(values).sort((a, b) => a.localeCompare(b));

/** The teams of the tasks in these workspaces, of all of them when none is chosen. */
const teamsIn = (tasks, workspaces) => byName(tasks.filter((task) => workspaces.size === 0 || workspaces.has(task.workspace)).map((task) => task.team));

/** What the sheet offers for these tasks: each group with its values. */
function offered(groups, choice) {
  const tasks = groups.flatMap((group) => group.tasks);
  const priorities = new Set(tasks.map((task) => task.priority));
  return [
    ['due', Object.keys(DUE_NAMES)],
    ['workspace', distinct(tasks.map((task) => task.workspace)).length > 1 ? byName(tasks.map((task) => task.workspace)) : []],
    ['team', distinct(tasks.map((task) => task.team)).length > 1 ? teamsIn(tasks, choice.workspace) : []],
    ['status', groups.filter((group) => group.tasks.length > 0).map((group) => group.key)],
    // A task without a priority is not filtered for.
    ['priority', Object.keys(PRIORITY_NAMES).filter((value) => value !== '0' && priorities.has(Number(value)))],
    ['sort', Object.keys(SORT_NAMES)],
  ].filter(([, values]) => values.length > 0);
}

/** Takes one choice in or out. A workspace that leaves takes its chosen teams along. */
export function press(choice, groups, group, value) {
  if (group === 'sort') {
    choice.sort = value;
    return;
  }
  const chosen = choice[group];
  const added = !chosen.delete(value);
  if (added) chosen.add(value);
  if (group !== 'workspace') return;
  const tasks = groups.flatMap((one) => one.tasks);
  const kept = added || chosen.size > 0 ? new Set(teamsIn(tasks, chosen)) : null;
  const gone = added ? null : new Set(teamsIn(tasks, new Set([value])));
  for (const team of [...choice.team]) if (kept === null ? gone.has(team) : !kept.has(team)) choice.team.delete(team);
}

const option = (group, value, on) => make('button', { type: 'button', class: 'tkopt', 'data-group': group, 'data-value': value, 'aria-pressed': on ? 'true' : 'false' }, nameOf(group, value));

/**
 * The sheet with the choices on a phone, and the panel at `anchor` on a wide window. Each press applies at once and
 * `changed()` draws the list anew. `groups()` gives the tasks by status, `shown()` how many the list holds now, and
 * `moved()` runs when the sheet comes and goes. The rest is as for the sheets with a form.
 */
export function filterSheet({ root, anchor, page, choice, groups, shown, changed, moved, reduced, webApp }) {
  /** What is open: its frame, or null. */
  let open = null;

  const close = ({ exit, refocus = true } = {}) => {
    if (open === null) return;
    const frame = open;
    open = null;
    frame.leave(exit);
    page.inert = false;
    anchor.setAttribute('aria-expanded', 'false');
    moved();
    if (refocus) anchor.focus({ preventScroll: true });
  };

  /** The panel with a sheet's face: what closes it is a press beside it. */
  const panelFrame = (clear, body) => {
    const panel = make(
      'div',
      { class: 'tkpop', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Filter', tabindex: '-1' },
      make('header', { class: 'tkpophead' }, make('h2', {}, 'Filter'), clear),
      body,
    );
    const layer = make('div', { class: 'tkpoplayer' }, panel);
    layer.addEventListener('pointerdown', (event) => event.stopPropagation());
    layer.addEventListener('click', (event) => {
      event.stopPropagation();
      if (event.target === layer) close();
    });
    root.append(layer);
    const box = anchor.getBoundingClientRect();
    const frame = root.getBoundingClientRect();
    panel.style.setProperty('--top', `${Math.max(12, Math.min(box.bottom - frame.top + 8, frame.height - 320))}px`);
    panel.style.setProperty('--right', `${Math.max(12, frame.right - box.right)}px`);
    return { sheet: panel, leave: () => takeOff(layer), stops: () => [...panel.querySelectorAll('button')].filter((node) => !node.disabled) };
  };

  const show = () => {
    if (open !== null) return;
    const clear = make('button', { type: 'button', class: 'tkclear' }, 'Clear');
    const body = make('div', { class: 'sk-body tkfbody' });
    const wide = root.hasAttribute('data-side');
    const done = wide ? null : make('button', { type: 'button', class: 'tkshow' });

    const draw = () => {
      const top = body.scrollTop;
      body.replaceChildren(
        ...offered(groups(), choice).map(([group, values]) =>
          make(
            'div',
            { class: 'tkfgroup', role: 'group', 'aria-label': GROUP_NAMES[group] },
            make('h3', { 'aria-hidden': 'true' }, GROUP_NAMES[group]),
            make('div', { class: 'tkopts' }, ...values.map((value) => option(group, value, group === 'sort' ? choice.sort === value : choice[group].has(value)))),
          ),
        ),
      );
      body.scrollTop = top;
      // Nothing to clear leaves the button's room and takes the button.
      clear.disabled = !hasFilter(choice);
      if (done !== null) done.textContent = `Show ${shown()} ${shown() === 1 ? 'task' : 'tasks'}`;
    };

    body.addEventListener('click', (event) => {
      const pressed = event.target.closest('.tkopt');
      if (pressed === null) return;
      const { group, value } = pressed.dataset;
      press(choice, groups(), group, value);
      changed();
      draw();
      [...body.querySelectorAll('.tkopt')].find((node) => node.dataset.group === group && node.dataset.value === value)?.focus({ preventScroll: true });
    });
    clear.addEventListener('click', () => {
      clearFilters(choice);
      changed();
      draw();
      // The button that was pressed is gone, so the focus goes back to the sheet.
      open.sheet.focus({ preventScroll: true });
    });

    if (wide) open = panelFrame(clear, body);
    else {
      open = sheetFrame({ root, title: 'Filter', content: body, corner: clear, reduced, webApp, cls: 'tkfilter', close: (exit) => close({ exit }) });
      done.addEventListener('click', () => close());
      open.sheet.append(make('div', { class: 'tkfoot' }, done));
    }
    draw();
    page.inert = true;
    anchor.setAttribute('aria-expanded', 'true');
    moved();
    open.sheet.focus({ preventScroll: true });
  };

  // The panel stands where the button was; a window of another size has it elsewhere.
  globalThis.addEventListener?.('resize', () => {
    if (open !== null && open.sheet.className === 'tkpop') close();
  });

  return {
    open: show,
    close,
    isOpen: () => open !== null,
    stops: () => open?.stops() ?? null,
  };
}
