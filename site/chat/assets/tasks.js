// The My tasks page, opened from the side menu: how far the person's tasks in Linear are, the one to do first and the
// others by when they are due, with a search and filters (taskFilter.js). A tap opens one on top of the list (task.js), and for a member of a Linear team
// the title leads to that team's board (board.js). Its dots,
// a right click, a long press or the context menu key open its menu (taskSurface.js), and the plus makes a new one
// (taskForms.js). What is changed shows at once over the answer (taskActions.js). It also holds the answer of the call
// `tasks` for the count on its row in the menu. Nothing of it is stored or logged.

import { art, el, icon, placeTile, placeWait, reloadButton, reloading } from './common.js?v=7b3fe16f990a';
import { dayOf, movement } from './feedbackShared.js?v=84eb0643f0ab';
import { mount } from './markdown.js?v=aec4a23e30e5';
import { pressTaken } from './press.js?v=9c4bf0f99266';
import { boardPage, linkStep } from './board.js?v=d1c92c5bcca1';
import { boardCopy } from './boardData.js?v=eb7f2df42d38';
import { boardMenu } from './boardMenu.js?v=1679913a2fc7';
import { taskPage } from './task.js?v=387c6c6b770a';
import { taskActions } from './taskActions.js?v=b45bebe9a0fe';
import { byDue, chosenOf, clearFilters, filterSheet, hasFilter, isNarrowed, mostUrgent, narrowed, newChoice, press } from './taskFilter.js?v=65149704f100';
import { taskForms } from './taskForms.js?v=18dee5883a41';
import { addDays, isClosed, isFinished, lateDays, mergedTask, PRIORITY_NAMES, priorityMark, STATUS_NAMES, statusMark, today, weekday } from './taskParts.js?v=321a80cb7f9b';
import { taskSurface } from './taskSurface.js?v=d3df32adf31a';

/** What the call answers about tasks; anything else, such as the answer over the limit, is a failed read. */
const STATES = new Set(['ok', 'none', 'down']);
/** The groups of the answer, by status, in its order. */
const GROUPS = ['progress', 'review', 'todo', 'backlog', 'done'];
/** What the groups of the list are called: by when a task is due, then the finished ones. */
const DUE_GROUPS = { late: 'Late', week: 'Next 7 days', later: 'Later', done: 'Done' };
/** A finger held this long on a row opens its menu; one that moves further than the slack scrolls instead. */
const HOLD_MS = 450;
const HOLD_SLACK_PX = 8;
/** A long group shows this many, and as many more as this on each press. */
const SHOWN_FIRST = 5;
const SHOWN_MORE = 20;

/** A day as its date, without the year where it is this one or the day lies in the last twelve months. */
const dated = (day, now) => {
  const words = dayOf(day);
  const recent = day < now && day >= `${Number(now.slice(0, 4)) - 1}${now.slice(4)}`;
  return recent || day.startsWith(now.slice(0, 4)) ? words.replace(/ \d{4}$/, '') : words;
};

/** A day as a row says it: the coming ones by name, as far as a weekday still says which one it is. */
const dayWords = (due, now) => (due === now ? 'Today' : due === addDays(now, 1) ? 'Tomorrow' : due > now && due < addDays(now, 7) ? weekday(due) : dated(due, now));

/** When the first task presses: how long it is late, that it is due today or urgent, else the day it is due. */
const pillTrees = ({ late, due, urgent }) => {
  const now = today();
  const words =
    late > 0 ? `${late} ${late === 1 ? 'day' : 'days'} late` : due === now ? 'Due today' : urgent ? 'Urgent' : due === null ? null : due === addDays(now, 1) ? 'Due tomorrow' : `Due ${dayWords(due, now)}`;
  return words === null ? [] : [el('span', { class: late || urgent ? 'tkpill warn' : 'tkpill' }, words)];
};

/** The id as an attribute may hold it: Linear's comes with its workspace before a colon. */
const tokenOf = ({ id }) => id.replace(/[^\w-]/g, '_');
/** The button that opens a task, and beside it the dots that open its menu: a button cannot hold a button. */
const opens = (cls, task, ...children) =>
  el(
    'div',
    { class: 'tkit' },
    el('button', { class: cls, type: 'button', 'data-action': 'tk-open', 'data-id': tokenOf(task) }, ...children),
    el('button', { class: 'tkdots', type: 'button', 'data-action': 'tk-menu', 'data-id': tokenOf(task), 'aria-label': `More for ${task.title}`, 'aria-haspopup': 'menu' }, icon('dots', 20, '2')),
  );

/** A small grey mark, for Urgent and High only. */
const priorityTrees = ({ priority }) => (priority === 1 || priority === 2 ? [el('span', { class: 'tkprio', role: 'img', 'aria-label': PRIORITY_NAMES[priority] }, priorityMark(priority, 14))] : []);

/** For a part of a task for several people, how many of them are done: the others as read, the reader as the row stands. */
const sharedTrees = ({ shared, status }) =>
  shared === undefined ? [] : [el('span', { class: 'tkparts' }, `${shared.others + (shared.rest && isFinished(status) ? 1 : 0)} of ${shared.total} done`)];

const firstTree = (task) => {
  const pill = pillTrees(task);
  // A card that says Urgent needs no mark for it too.
  const marks = pill.some((tree) => tree.children[0] === 'Urgent') ? [] : priorityTrees(task);
  return opens(
    'tkfirst pltile pl-tasks',
    task,
    el('span', { class: 'plarch', 'aria-hidden': 'true' }),
    el(
      'span',
      { class: 'tkfirsttext' },
      ...pill,
      el('span', { class: 'tkbig' }, task.title),
      el('span', { class: 'tkmeta' }, el('span', { class: 'tkstatus' }, STATUS_NAMES[task.status]), ...marks, el('span', { class: 'tkteam' }, task.team), ...sharedTrees(task)),
    ),
    art('tasks'),
  );
};

/**
 * A row: the title, and under it the day, the priority mark and what several people share, where there are any. A wide
 * window has them on the title's line, the day in a slot at the end, which stays also when it is empty.
 */
const rowTree = (task) => {
  const due = task.due === null ? '' : dayWords(task.due, today());
  const more = [...priorityTrees(task), ...sharedTrees(task)];
  return opens(
    'tkrow',
    task,
    statusMark(task.status, 20),
    el(
      'span',
      { class: 'tktext' },
      el('span', { class: 'tkname' }, task.title),
      el('span', { class: due === '' && more.length === 0 ? 'tksub bare' : 'tksub' }, el('span', { class: task.late > 0 ? 'tkdue warn' : 'tkdue' }, due), ...more),
    ),
    // The mark says the status to the eye, this to a screen reader.
    el('span', { class: 'vh' }, STATUS_NAMES[task.status]),
  );
};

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
 * The first task and the others by when they are due. `groups` holds what passes the search and the filters, `top` the
 * task that stands apart, and `limit(key)` how many of a group are shown.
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
          el('h2', { class: 'tkhead' }, DUE_GROUPS[key], el('span', null, String(own.length))),
          el('div', { class: 'tkgroup', 'data-id': key }, ...own.slice(0, limit(key)).map(rowTree)),
          ...(left > 0 ? [el('button', { class: 'tkmore', type: 'button', 'data-action': 'tk-more', 'data-id': key }, `Show ${left} more`)] : []),
        ];
  }),
];

/** What stands in the list's place, on the place's tile. */
const failure = (words) =>
  placeTile('tasks', 'div', { class: 'plhead mcenter', role: 'alert' }, el('div', { class: 'pltext' }, el('p', { class: 'plbig' }, words), reloadButton({ 'data-action': 'tk-retry' })));
const nothing = (words, ...more) => placeTile('tasks', 'div', { class: 'plhead rempty' }, el('div', { class: 'pltext' }, el('p', { class: 'plbig' }, words), ...more));
const newTask = () => el('button', { class: 'plbtn', type: 'button', 'data-action': 'tk-new' }, icon('plus', 18, '2.4'), el('span', null, 'New task'));
const noMatch = () => el('div', { class: 'rempty' }, el('p', null, 'Nothing found'), el('button', { class: 'mb sec', type: 'button', 'data-action': 'tk-clear' }, 'Clear'));

/**
 * `api.routine` posts the calls, and `changed()` follows every answer of `tasks` and every change of a task. `toast`
 * also offers Undo. `follow(task)` opens a task just made from the chat. The rest is as for the other pages.
 */
export function tasksPage({ root, behind, home, api, reduced, webApp, changed, opened, moved: told, focusElse, toast, say, uuid, ask, avatar, tellRais, follow }) {
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = make(el('section', { class: 'rtpage tkpage', 'aria-labelledby': 'tktitle' }));
  page.hidden = true;
  const title = make(el('h1', { class: 'tktitle', id: 'tktitle' }, 'My tasks'));
  title.setAttribute('tabindex', '-1');
  const body = make(el('div', { class: 'mbody' }));
  const head = make(el('header', { class: 'mhead' }, el('button', { class: 'mback', type: 'button', 'data-action': 'tk-back', 'aria-label': 'Chat' }, icon('back'), el('span', null, 'Chat'))));
  page.append(head, body);
  root.append(page);
  // The search field and the filter button keep their nodes, so that typing and the focus survive a new drawing.
  const field = document.createElement('input');
  field.setAttribute('type', 'search');
  field.setAttribute('placeholder', 'Search');
  field.setAttribute('aria-label', 'Search');
  field.setAttribute('maxlength', '100');
  const search = document.createElement('div');
  search.setAttribute('class', 'pgsearch tksearch');
  search.append(make(icon('search', 18)), field, make(el('button', { class: 'tkx', type: 'button', 'data-action': 'tk-unsearch', 'aria-label': 'Close search' }, icon('close', 18))));
  const searchButton = make(el('button', { class: 'tksearchbtn', type: 'button', 'data-action': 'tk-search', 'aria-label': 'Search' }, icon('search', 22, '2')));
  const filterButton = make(el('button', { class: 'tkfilterbtn', type: 'button', 'data-action': 'tk-filter', 'aria-label': 'Filter', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, icon('filter', 22, '2')));
  const addButton = make(el('button', { class: 'tkaddbtn', type: 'button', 'data-action': 'tk-new', 'aria-label': 'New task', 'aria-haspopup': 'dialog' }, icon('plus', 22, '2')));
  addButton.hidden = true;
  const progress = make(el('div', { class: 'tkprog' }));
  const tools = make(el('div', { class: 'tktools' }));
  tools.append(search, searchButton, filterButton, addButton);
  // Until an answer lists tasks there is nothing to search or filter.
  tools.hidden = true;
  head.append(tools);
  const chips = make(el('div', { class: 'tkchips' }));
  const slot = make(el('div', { class: 'tkslot' }));
  const petSlot = make(el('div', { class: 'tkpet' }));
  // Holds the title, and for a member of a team the way to its board.
  const heading = make(el('div', { class: 'bd-title' }));
  heading.append(title);
  body.append(heading, progress, chips, petSlot, slot);
  /** The teams of the person whose boards they may see, null before the answer; and whether no account is linked. */
  let boardTeams = null;
  let unlinked = false;
  const person = webApp?.initDataUnsafe?.user?.id ?? null;
  /** What is searched for and chosen, and how many of each group were opened: kept while the app is open. */
  const choice = newChoice();
  const limits = new Map();
  const limit = (key) => limits.get(key) ?? SHOWN_FIRST;

  let open = false;
  /** What was pressed in the chat to open one task there, without the list; null when the list itself was opened. */
  let alone = null;
  /** What the task lies over: the list, or the chat when it was opened from there. */
  const beneath = [page];
  /** The last answer of the server with the `mark` of its read, shown at once while it is read anew. */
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
  /** The row whose menu is open. */
  let held = null;
  /** The search field stands in the header; it stays while it holds words. */
  let finding = false;
  /** Where a row stood that may come back although a read lacks it: after Undo, and a new task. */
  const places = new Map();
  /** Where its row stood among all that are shown, for the focus once the note with Undo leaves. */
  const spots = new Map();
  /** The teams a new task may be made in; none for somebody who may not. */
  let teams = [];
  /** The read of them for the chat, kept once it was answered. */
  let teamsAsked = null;
  /** What the New task sheet of the chat was opened from, which gets the focus back. */
  let fromChat = null;
  /** Mosh while he is there (petMosh.js). */
  let pet = null;
  const moved = () => {
    told();
    pet?.look();
  };
  /** Takes Mosh away, also while he still loads; null while he is not asked for. */
  let dropPet = null;
  /** His pictures came once, so his space can be kept from the start. */
  let petCame = false;
  /** The list as last drawn held an open task, so that he now arrives after a change in it. */
  let busy = false;

  /**
   * Mosh sleeps above the words of an own list with no open task (petMosh.js), which is loaded for that alone. `later`
   * opens his room only once a change of the list that brings him is over.
   */
  const petting = (wanted, later) => {
    if (wanted === (dropPet !== null)) return;
    if (!wanted) {
      dropPet();
      dropPet = null;
      return;
    }
    let dropped = false;
    const atOnce = petCame && !later;
    petSlot.className = atOnce ? 'tkpet kept' : 'tkpet';
    dropPet = () => {
      dropped = true;
      pet?.stop();
      pet = null;
      petSlot.className = 'tkpet';
    };
    const came = (there) => {
      // The words make room by gliding, once; after that the room is there from the start.
      petSlot.className = !there ? 'tkpet' : atOnce ? 'tkpet kept' : `tkpet kept glide${later ? ' later' : ''}`;
      petCame = there;
    };
    import('./petMosh.js?v=ca80e378a0dc').then(
      ({ petMosh }) => {
        if (!dropped) pet = petMosh({ host: petSlot, reduced, webApp, came, covered: () => detail.isOpen() || board.isOpen() });
      },
      () => {
        if (!dropped) came(false);
      },
    );
  };

  const myName = () => {
    const user = webApp?.initDataUnsafe?.user;
    return [user?.first_name, user?.last_name].filter((part) => typeof part === 'string' && part.trim() !== '').join(' ') || 'Me';
  };

  const surface = taskSurface({
    root,
    reduced,
    webApp,
    moved: () => {
      if (!surface.isOpen()) held = null;
      paintHeld();
      moved();
    },
  });
  const actions = taskActions({
    api,
    uuid,
    webApp,
    toast,
    say,
    ask,
    me: myName,
    gone: (id) => board.isOpen() && board.left(id),
    changed: () => redrawAll(),
    reread: (id) => {
      const list = reread();
      board.reread();
      // A board reads the open task with itself.
      if (id !== undefined && !board.isOpen()) detail.reread(id);
      return list;
    },
    returned: (id, keyboard) => {
      // On a board the card gets it after a click too, unless somebody is typing.
      if (board.isOpen()) return void (document.activeElement?.matches?.('input, textarea') !== true && board.toCard(id));
      if (keyboard && open && alone === null && !detail.isOpen() && !board.isOpen()) (rowOf(tokenOf({ id })) ?? title).focus({ preventScroll: true });
    },
    instead: (id) => {
      if (board.isOpen()) return board.near(id);
      const here = open && alone === null && !board.isOpen() ? rowButtons() : [];
      return here[Math.min(spots.get(id) ?? 0, here.length - 1)];
    },
    leaving: (id, kind) => {
      if (!board.isOpen()) return leave(id);
      remember(id);
      // On a board a task that is given away stays on it; only a canceled one leaves.
      if (kind === 'state' && detail.current() === id) board.closeTask();
      return undefined;
    },
    edit: (id) => openEdit(id),
    remove: (id, name) => openDelete(id, name),
    deleted: (id) => {
      if (board.isOpen() && detail.current() === id) board.closeTask();
      // A task opened from the chat has no list to fall back to.
      if (alone !== null && detail.current() === id) close();
    },
    askAgain: (id, asked) => {
      // Only where it was asked before: over the list, or over the task opened from the chat.
      const there = open && alone === asked.from && detail.current() === (alone === null ? null : id);
      const free = there && !surface.isOpen() && !forms.isOpen() && !filters.isOpen();
      if (free) openDelete(id, asked.title);
      return free;
    },
    redraw: () => {
      surface.redraw();
      detail.redraw();
      forms.redraw();
    },
  });
  const { engine } = actions;

  /** A row as it stands with what was changed since the read it came with. */
  const patched = (task, mark, day) => ({ ...mergedTask(task, engine.overrides(task.id, mark), day), mark });
  const countOf = (groups, done) => groups.reduce((sum, group) => sum + ((group.key === 'done') === done ? group.tasks.length : 0), 0);

  /** The last answer with what was changed since lying over it: rows moved, gone or held, and the counts to match. */
  const adjusted = () => {
    if (kept?.state !== 'ok') return kept;
    const day = today();
    const buckets = new Map(GROUPS.map((key) => [key, []]));
    const seen = new Set();
    for (const { key, tasks } of kept.groups) {
      for (const task of tasks) {
        seen.add(task.id);
        if (engine.hidden(task.id, kept.mark)) continue;
        const row = patched(task, kept.mark, day);
        const to = engine.overrides(task.id, kept.mark).state?.key ?? key;
        // The newest finished one stands first.
        if (to === 'done' && key !== 'done') buckets.get(to).unshift(row);
        else buckets.get(to).push(row);
      }
    }
    for (const [id, place] of places) {
      if (!seen.has(id) && engine.kept(id, kept.mark) && !engine.hidden(id, kept.mark)) buckets.get(place.group).splice(place.at, 0, patched(place.row, kept.mark, day));
    }
    const groups = GROUPS.map((key) => ({ key, tasks: buckets.get(key) })).filter(({ tasks }) => tasks.length > 0);
    const open = kept.open + countOf(groups, false) - countOf(kept.groups, false);
    const done = kept.done + countOf(groups, true) - countOf(kept.groups, true);
    // The server's most pressing one, unless it was finished or has left since.
    const first = groups.some((group) => group.tasks.some((task) => task.id === kept.first && !isClosed(task.status))) ? kept.first : null;
    return { ...kept, groups, first, open, done, total: open + done };
  };
  const rows = () => adjusted()?.groups?.flatMap((group) => group.tasks) ?? [];
  const passing = () => narrowed(adjusted().groups, choice, today());

  // Lies over the list, which keeps its place.
  const detail = taskPage({
    root,
    behind: beneath,
    api,
    reduced,
    webApp,
    back: () => closeTask(),
    toast,
    say,
    uuid,
    ask,
    avatar,
    covered: () => moved(),
    unsure: () => {
      reread();
      board.reread();
    },
    actions,
    surface,
    take: (id) => board.take(id),
  });
  const forms = taskForms({
    root,
    reduced,
    webApp,
    api,
    uuid,
    engine,
    surface,
    toast,
    say,
    me: myName,
    moved: () => moved(),
    saved: (id) => detail.reread(id),
    created: (id, made) => added(id, made),
    missed: () => reread(),
  });

  const nodeOf = (action, id) => [...body.querySelectorAll(`[data-action="${action}"]`)].find((node) => node.dataset.id === id);
  const rowOf = (id) => nodeOf('tk-open', id);
  const rowButtons = () => [...slot.querySelectorAll('[data-action="tk-open"]')];
  const paintHeld = () => {
    for (const node of body.querySelectorAll('.held')) node.classList.remove('held');
    if (held !== null) rowOf(held)?.classList.add('held');
  };

  /** Keeps the place of a row that is about to leave the list, for Undo. */
  const remember = (id) => {
    spots.set(id, Math.max(0, rowButtons().findIndex((node) => node.dataset.id === tokenOf({ id }))));
    for (const { key, tasks } of adjusted()?.groups ?? []) {
      const at = tasks.findIndex((task) => task.id === id);
      if (at >= 0) places.set(id, { row: tasks[at], group: key, at });
    }
  };

  /** A task that is about to leave the list: its place is kept, and its page goes. */
  const leave = (id) => {
    remember(id);
    if (detail.isOpen() && detail.current() === id) closeTask();
  };

  const view = () => {
    if (kept === null) return failed ? 'failed' : 'loading';
    if (kept.state !== 'ok') return kept.state;
    return adjusted().groups.length > 0 ? 'list' : 'empty';
  };

  const waiting = (what) => {
    if (what === 'loading') return [el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, placeWait('tasks'), ...[0, 1, 2, 3].map(() => el('span', { class: 'msk' })))];
    if (what === 'failed') return [failure('Couldn’t load your tasks')];
    if (what === 'down') return [failure('Linear did not answer')];
    if (what === 'none') return unlinked ? [link.node] : [nothing('Not in Linear')];
    return [nothing('No open tasks', ...(teams.length === 0 ? [] : [newTask()]))];
  };

  const searchShown = () => finding || choice.query !== '';

  const draw = () => {
    if (!open || alone !== null) return;
    const what = view();
    const listing = what === 'list';
    const now = adjusted();
    const passed = listing ? passing() : [];
    const groups = listing ? byDue(passed, choice.sort, today()) : [];
    const searching = isNarrowed(choice);
    page.classList.toggle('tkfinding', listing && searchShown());
    const chosen = listing ? chosenOf(choice) : [];
    // The mark of a read changes with every read, and says nothing that is drawn.
    const next = JSON.stringify([unlinked, what, listing ? [groups, partsOf(now), now.done, now.total, today(), searching, chosen, [...limits]] : null, teams.length > 0], (key, value) => (key === 'mark' ? undefined : value));
    if (next === shape) return;
    shape = next;
    // No task is open: Mosh and the words stand first, above what is finished.
    const rested = !searching && (what === 'empty' || (listing && passed.every(({ key }) => key === 'done')));
    // Before the words are drawn, so that a room kept for him is there with them.
    petting(rested, busy);
    busy = listing && adjusted().groups.some(({ key }) => key !== 'done');
    const active = slot.contains(document.activeElement) ? document.activeElement : null;
    const top = body.scrollTop;
    // The first task is the most urgent open one of what is shown, also under a search or a filter.
    const first = mostUrgent(groups.filter(({ key }) => key !== 'done').flatMap((group) => group.tasks));
    const empty = groups.every((group) => group.tasks.length === 0);
    progress.replaceChildren(...(listing ? progressTrees(now).map(make) : []));
    tools.hidden = !listing;
    addButton.hidden = teams.length === 0;
    chips.hidden = chosen.length === 0;
    chips.replaceChildren(...chosen.map((one, at) => make(chipTree(one, at))));
    filterButton.classList.toggle('on', listing && hasFilter(choice));
    const trees = listing ? (searching && empty ? [noMatch()] : [...(rested ? waiting('empty') : []), ...listTrees(groups, first, limit)]) : waiting(what);
    slot.replaceChildren(...trees.map((tree) => (tree.nodeType === 1 ? tree : make(tree))));
    if (listing) {
      const bar = progress.querySelector('.tkbar');
      partsOf(now).forEach(([, size], at) => {
        bar.children[at].style.flexGrow = String(size);
      });
    }
    body.scrollTop = top;
    paintHeld();
    // Back to the same task, wherever it stands now.
    if (active !== null) {
      const same = active.dataset.id === undefined ? undefined : nodeOf(active.dataset.action, active.dataset.id);
      (same ?? title).focus({ preventScroll: true });
    }
  };

  /** After a change: the list or the board, the task over it, an open menu and the count in the side menu. */
  const redrawAll = () => {
    draw();
    board.redraw();
    detail.redraw();
    surface.redraw();
    changed();
  };

  const read = () => {
    if (pending !== null) return pending;
    const mark = engine.mark();
    pending = api.routine('tasks', {}).then((reply) => {
      pending = null;
      failed = !(reply.status === 200 && STATES.has(reply.body?.state));
      if (!failed) kept = { ...reply.body, mark };
      draw();
      changed();
      if (stale) {
        stale = false;
        void read();
      }
    });
    return pending;
  };

  /** Brings the list in line with a task that was changed; resolves once the read under way is in. */
  const reread = () => {
    if (pending === null) return read();
    stale = true;
    return pending;
  };

  /** False when no answer came. */
  const readTeams = async () => {
    const reply = await api.routine('task_teams', {});
    if (reply.status !== 200 || reply.body?.state !== 'ok') return false;
    teams = reply.body.teams;
    draw();
    return true;
  };

  const askTeams = () =>
    (teamsAsked ??= readTeams().then((answered) => {
      if (!answered) teamsAsked = null;
    }));

  /** The New task sheet over the chat, with the pages closed. */
  const create = (from) => {
    if (teams.length === 0) return;
    fromChat = from;
    forms.create({ teams, under: root.querySelector('.pane'), back: () => from.focus({ preventScroll: true }) });
  };

  /** Forgets an answer that listed nothing to keep on screen, so that the wait for the next one shows. */
  const anew = () => {
    failed = false;
    if (kept?.state === 'down') kept = null;
  };

  /* ---- the boards ---- */

  /** Back from a board to the list. */
  const toMine = () => {
    board.hide();
    menus.close({ refocus: false });
    Object.assign(page, { hidden: false, inert: false });
    shape = '';
    draw();
    moved();
    (heading.querySelector('.bd-titlebtn') ?? heading.querySelector('[data-team="mine"]') ?? title).focus({ preventScroll: true });
    void read();
  };

  const toBoard = (team) => {
    surface.close({ back: false });
    filters.close({ refocus: false });
    board.open(team);
    Object.assign(page, { hidden: true, inert: true });
    moved();
  };

  /** The list of teams at a title, My tasks first. */
  const switcher = (anchor, under) => {
    const at = board.team()?.id;
    const count = adjusted()?.state === 'ok' ? adjusted().open : undefined;
    menus.open({
      title: 'Tasks',
      anchor,
      under,
      items: [{ name: 'My tasks', value: count, on: at === undefined, run: () => (at === undefined ? undefined : toMine()) }, ...boardTeams.map((team) => ({ name: team.name, on: team.id === at, run: () => (team.id === at ? undefined : toBoard(team)) }))],
    });
  };

  /** For a member of one team, the two buttons in the place of a title; null for more teams or none. */
  const segments = () => {
    if (boardTeams?.length !== 1) return null;
    const [team] = boardTeams;
    const at = board.team()?.id;
    const button = (id, name, on) => {
      const node = make(el('button', { class: 'w', type: 'button', 'data-action': 'tk-team', 'aria-pressed': String(on) }, name));
      // The board tells its buttons by this, the list by the action.
      node.setAttribute('data-do', 'team');
      node.setAttribute('data-team', id);
      return node;
    };
    const node = make(el('div', { class: 'bd-views bd-whose', role: 'group', 'aria-label': 'Whose tasks' }));
    node.append(button('mine', 'My tasks', at === undefined), button(team.id, team.name, at === team.id));
    return node;
  };
  segments.press = (target) => {
    if (target.dataset.team === 'mine') {
      if (board.isOpen()) toMine();
    } else if (!board.isOpen()) toBoard(boardTeams[0]);
  };

  const drawTitle = () => {
    const several = (boardTeams?.length ?? 0) > 1;
    const one = segments();
    title.classList.toggle('vh', one !== null);
    title.textContent = one !== null ? 'Tasks' : 'My tasks';
    heading.replaceChildren(
      ...(several ? [make(el('button', { class: 'bd-titlebtn', type: 'button', 'data-action': 'tk-teams', 'aria-haspopup': 'menu', 'aria-label': 'My tasks, change team' }))] : [title]),
      ...(one === null ? [] : [one]),
    );
    if (several) heading.firstElementChild.append(title, make(icon('chevron-down', 24, '2')));
  };

  /** A team the server no longer gives: nothing of it stays, and the list takes its place. */
  const lost = (team) => {
    copy.drop(team.id);
    boardTeams = boardTeams?.filter((each) => each.id !== team.id) ?? null;
    drawTitle();
    if (board.team()?.id === team.id) toMine();
  };

  const readBoards = async () => {
    const reply = await api.routine('board_teams', {});
    const state = reply.status === 200 ? reply.body?.state : null;
    if (state !== 'ok' && state !== 'nolink') return;
    unlinked = state === 'nolink';
    boardTeams = unlinked ? [] : reply.body.teams;
    copy.keep(boardTeams);
    const at = board.team();
    if (at !== null && !boardTeams.some((team) => team.id === at.id)) lost(at);
    drawTitle();
    board.redraw();
    shape = '';
    draw();
  };

  const show = () => {
    if (open) return;
    opened();
    open = true;
    beneath.splice(0, beneath.length, page);
    anew();
    shape = '';
    busy = false;
    draw();
    body.scrollTop = 0;
    page.classList.remove('scrolled');
    slide(page, true);
    moved();
    title.focus({ preventScroll: true });
    void read();
    void readTeams();
    void readBoards();
  };

  // The app is back with My tasks on screen: what happened in Linear meanwhile is read.
  const shownAgain = () => {
    if (open && document.visibilityState !== 'hidden' && webApp?.isActive !== false) void read();
  };
  document.addEventListener('visibilitychange', shownAgain);
  webApp?.onEvent?.('activated', shownAgain);

  const filters = filterSheet({
    root,
    anchor: filterButton,
    page,
    choice,
    groups: () => adjusted()?.groups ?? [],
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
    const known = rows().find((task) => tokenOf(task) === id);
    if (known === undefined) return;
    last = id;
    detail.open(known);
    page.inert = true;
    moved();
  };

  const closeTask = () => {
    if (board.isOpen()) return void board.closeTask();
    if (alone !== null) return void close();
    surface.close({ back: false });
    forms.close({ refocus: false });
    detail.close();
    page.inert = false;
    moved();
    (rowOf(last) ?? title).focus({ preventScroll: true });
  };

  /** The menu of a row, at `point` where there is room for it there. `from` is the action of what gets the focus back. */
  const openMenu = (token, { point, keyboard = false, from = 'tk-open' }) => {
    let known = rows().find((task) => tokenOf(task) === token);
    if (known === undefined) return;
    const { id } = known;
    // A task given away meanwhile keeps what the menu last knew of it.
    const subject = actions.subject(id, () => (known = rows().find((task) => task.id === id) ?? known));
    actions.load(id);
    surface.open({ subject, point, under: page, keyboard, back: () => (nodeOf(from, token) ?? title).focus({ preventScroll: true }) });
    held = token;
    paintHeld();
  };

  /** The focus after a form over a task: the open task, its card or its row. */
  const toTask = (id, over) => {
    if (over) detail.focus();
    else if (board.isOpen()) board.toCard(id);
    else (rowOf(tokenOf({ id })) ?? title).focus({ preventScroll: true });
  };

  const openEdit = (id) => {
    const over = detail.isOpen() && detail.current() === id;
    const name = over ? detail.titled() : board.isOpen() ? board.titleOf(id) : rows().find((task) => task.id === id)?.title;
    forms.edit({ id, title: name ?? '', under: over ? detail.node : board.isOpen() ? board.node : page, back: () => toTask(id, over) });
  };

  const openDelete = (id, name) => {
    const over = detail.isOpen() && detail.current() === id;
    forms.remove({
      title: name,
      under: detail.isOpen() ? detail.node : board.isOpen() ? board.node : page,
      back: () => toTask(id, over),
      count: () => actions.subTasks(id),
      parts: () => actions.parts(id),
      load: (options) => actions.load(id, options),
      run: (subTasks, keyboard) => {
        // From the list the row goes at once. Over the chat the task stays until the answer, so that it can ask again.
        if (board.isOpen()) {
          remember(id);
          if (detail.current() === id) board.closeTask();
        } else if (alone === null) leave(id);
        // `at` is the press, from which the time of Undo runs.
        engine.pick(id, 'deleted', { subTasks, title: name, from: alone, at: Date.now(), keyboard });
      },
    });
  };

  const openNew = () => {
    if (teams.length === 0) return;
    fromChat = null;
    forms.create({ teams, under: page, back: () => (addButton.hidden || tools.hidden ? title : addButton).focus({ preventScroll: true }) });
  };

  /** Shows a task just made: its row, or for one given to somebody else a line that says so. */
  const added = (id, made) => {
    const { title: name, team, workspace, state, priority, due, assignee } = made;
    if (board.isOpen()) {
      board.made({ ...made, id });
      return void reread();
    }
    // Made from the chat, or left before the answer: the person stays where they are, with a way to the task.
    if (!open) {
      reread();
      const words = assignee === null || assignee.me === true ? 'Task created' : `Task created for ${assignee.name}`;
      toast.tell(words, { done: true, act: { label: 'Open', run: () => follow({ id, title: name }) } });
      // Back to the plus, but not out of the field the person went on to.
      const at = document.activeElement;
      if (at === null || at === document.body || at.closest?.('.sk-layer')) fromChat?.focus({ preventScroll: true });
      fromChat = null;
      return;
    }
    if (assignee?.me !== true) {
      reread();
      toast.tell(assignee === null ? 'Task created' : `Task created for ${assignee.name}`, { done: true });
      (addButton.hidden ? title : addButton).focus({ preventScroll: true });
      return;
    }
    const row = { id, title: name, team, workspace, due, late: lateDays(due, today()), status: state.key, urgent: priority === 1, priority, updatedAt: new Date().toISOString(), identifier: '' };
    places.set(id, { row, group: state.key, at: 0 });
    engine.show(id);
    // Read after the row is shown, so that the read takes its place.
    reread();
    /** The group of the new task and its place in it, beside the first task, which has none. */
    const findIn = () => {
      const groups = byDue(passing(), choice.sort, today());
      const group = groups.find(({ tasks }) => tasks.some((task) => task.id === id));
      if (group === undefined) return undefined;
      const top = mostUrgent(groups.filter(({ key }) => key !== 'done').flatMap(({ tasks }) => tasks));
      return { key: group.key, at: group.tasks.filter((task) => task !== top).findIndex((task) => task.id === id) };
    };
    // A search or a filter would hide what was just made.
    if (findIn() === undefined) {
      clearFilters(choice);
      choice.query = field.value = '';
    }
    const found = findIn();
    if (found !== undefined && found.at >= limit(found.key)) limits.set(found.key, found.at + 1);
    draw();
    const node = rowOf(tokenOf({ id }));
    node?.focus({ preventScroll: true });
    node?.scrollIntoView?.({ block: 'nearest' });
  };

  /** One task over the chat, named as in the chat until it is read; the pages are closed when this is asked. */
  const openOne = ({ id, title: name }, from) => {
    board.hide();
    open = true;
    alone = from;
    Object.assign(page, { hidden: true, inert: true });
    beneath.splice(0, beneath.length, ...behind);
    detail.open({ id, title: name, team: '' }, home());
    moved();
  };

  const close = ({ refocus = true } = {}) => {
    if (!open) return true;
    surface.close({ back: false });
    forms.close({ refocus: false });
    filters.close({ refocus: false });
    menus.close({ refocus: false });
    link.close();
    const onBoard = board.isOpen();
    if (onBoard) board.hide({ still: false });
    open = false;
    const from = alone;
    alone = null;
    // Left from the task, the task slides away and the list under it goes at once.
    if (onBoard) Object.assign(page, { hidden: true, inert: true });
    else if (detail.isOpen()) {
      detail.close();
      Object.assign(page, { hidden: true, inert: true });
    } else slide(page, false);
    finding = false;
    // What was changed on a board is not in the list, whose number the menu still shows.
    if (onBoard) void reread();
    // He stays while the page slides away, unless it is back before that.
    const left = () => {
      if (!open || alone !== null) petting(false);
    };
    const [leaving] = page.getAnimations?.() ?? [];
    if (leaving === undefined) left();
    else leaving.finished.then(left, left);
    moved();
    if (refocus) {
      if (from?.isConnected) from.focus({ preventScroll: true });
      else focusElse();
    }
    return true;
  };

  const openSearch = () => {
    finding = true;
    page.classList.add('tkfinding');
    field.focus({ preventScroll: true });
    moved();
  };

  /** Puts the field away with its words, and gives the header back its way back and icons. */
  const closeSearch = () => {
    finding = false;
    choice.query = field.value = '';
    page.classList.remove('tkfinding');
    draw();
    searchButton.focus({ preventScroll: true });
    moved();
  };

  page.addEventListener('click', (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    if (target?.dataset.action === 'tk-back') close();
    else if (target?.dataset.action === 'tk-open') openTask(target.dataset.id);
    else if (target?.dataset.action === 'tk-menu') {
      const box = target.getBoundingClientRect();
      openMenu(target.dataset.id, { point: { x: box.right - 256, y: box.bottom + 4 }, keyboard: event.detail === 0, from: 'tk-menu' });
    } else if (target?.dataset.action === 'tk-search') openSearch();
    else if (target?.dataset.action === 'tk-unsearch') closeSearch();
    else if (target?.dataset.action === 'tk-filter') filters.open();
    else if (target?.dataset.action === 'tk-teams') switcher(target, page);
    else if (target?.dataset.action === 'tk-team') segments.press(target);
    else if (target?.dataset.action === 'tk-new') openNew();
    else if (target?.dataset.action === 'tk-more') showMore(target.dataset.id);
    else if (target?.dataset.action === 'tk-drop') {
      const at = Number(target.dataset.id);
      const { group, value } = chosenOf(choice)[at];
      press(choice, adjusted().groups, group, value);
      draw();
      (chips.children[at] ?? chips.children[at - 1] ?? filterButton).focus({ preventScroll: true });
    } else if (target?.dataset.action === 'tk-clear') {
      clearFilters(choice);
      finding = false;
      choice.query = field.value = '';
      draw();
      title.focus({ preventScroll: true });
    } else if (target?.dataset.action === 'tk-retry') void reloading(target, read, () => title.focus({ preventScroll: true }));
  });
  body.addEventListener('scroll', () => page.classList.toggle('scrolled', body.scrollTop > 0));

  // A long press with a finger opens the menu of a row. Scrolling, lifting early or moving away is no long press.
  let hold = null;
  /** The click that may end a long press does nothing. */
  let swallow = false;
  const release = () => {
    window.clearTimeout(hold?.timer);
    hold = null;
  };
  // The dots are held, right clicked and asked by the keyboard as their row is.
  const rowAt = (event) => event.target.closest?.('[data-action="tk-open"], [data-action="tk-menu"]') ?? null;
  page.addEventListener('pointerdown', (event) => {
    const row = rowAt(event);
    release();
    if (row === null || event.pointerType === 'mouse' || event.isPrimary === false) return;
    const point = { x: event.clientX, y: event.clientY };
    hold = {
      ...point,
      timer: window.setTimeout(() => {
        hold = null;
        swallow = true;
        pressTaken();
        openMenu(row.dataset.id, { point, from: row.dataset.action });
      }, HOLD_MS),
    };
  });
  page.addEventListener('pointermove', (event) => {
    if (hold !== null && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > HOLD_SLACK_PX) release();
  });
  for (const type of ['pointerup', 'pointercancel']) page.addEventListener(type, release);
  body.addEventListener('scroll', release);
  root.addEventListener('pointerdown', () => (swallow = false), true);
  root.addEventListener(
    'click',
    (event) => {
      if (!swallow || event.detail === 0) return;
      swallow = false;
      event.stopPropagation();
      event.preventDefault();
    },
    true,
  );
  page.addEventListener('contextmenu', (event) => {
    const row = rowAt(event);
    if (row === null) return;
    event.preventDefault();
    // A phone says so by its own long press.
    if (hold !== null) {
      release();
      swallow = true;
      pressTaken();
    }
    if (!surface.isOpen()) openMenu(row.dataset.id, { point: { x: event.clientX, y: event.clientY }, from: row.dataset.action });
  });
  page.addEventListener('keydown', (event) => {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
    const row = rowAt(event);
    if (row === null) return;
    event.preventDefault();
    const box = rowOf(row.dataset.id).getBoundingClientRect();
    openMenu(row.dataset.id, { point: { x: box.left + 48, y: box.bottom - 12 }, keyboard: true, from: row.dataset.action });
  });
  // The side menu takes every search field's words for its own list.
  field.addEventListener('input', (event) => {
    event.stopPropagation();
    choice.query = field.value;
    draw();
  });

  const copy = boardCopy(person);
  const menus = boardMenu({ root, reduced, webApp, moved: () => moved() });
  const link = linkStep({ root, reduced, webApp, tellRais, moved: () => moved() });
  const board = boardPage({
    root,
    behind,
    api,
    reduced,
    webApp,
    person,
    me: myName,
    actions,
    surface,
    forms,
    filtersOpen: () => menus.isOpen() || link.isOpen(),
    toast,
    say,
    uuid,
    detail,
    teams: () => teams,
    switcher: (anchor, under) => switcher(anchor, under),
    segments,
    leave: () => close(),
    lost: (team) => lost(team),
    moved: () => moved(),
  });

  return {
    open: show,
    openOne,
    close,
    isOpen: () => open,
    read,
    /** Reads again, also when a read is under way that may not know of a change. */
    reread: () => reread(),
    /** Reads the teams for the New task of the chat, where no answer came yet. */
    askTeams,
    mayCreate: () => teams.length > 0,
    create,
    /** The last answer about this person's tasks, with what was changed since; null before the first one. */
    answer: () => adjusted(),
    /** The controls of the sheet that is open over the list or a task, for the page to hold Tab inside. */
    stops: () => surface.stops() ?? forms.stops() ?? filters.stops() ?? menus.stops() ?? link.stops() ?? board.stops(),
    /**
     * For Telegram's Back and Escape: a choice, the menu or a form, the filters, the note with Undo, then the task, then the
     * list. `arrival` marks what a link opens.
     */
    layers: [
      { open: surface.isOpen, close: () => surface.back() },
      { open: forms.isOpen, close: () => forms.close() },
      { open: filters.isOpen, close: () => filters.close() },
      { open: menus.isOpen, close: () => menus.close() },
      { open: link.isOpen, close: () => link.close() },
      ...board.layers,
      { open: (byKey) => (open || detail.isOpen()) && toast.layer.open(byKey), close: toast.layer.close },
      { arrival: true, open: detail.isOpen, close: closeTask },
      { open: () => open && alone === null && !board.isOpen() && searchShown(), close: closeSearch },
      { open: () => open, close: () => close() },
    ],
  };
}
