// A team's board in Tasks: its columns or its list, the line under its name, the search and Mine, and what is done from a
// card: opening, taking, moving, the menu, a new task, several at once. The calls are `board` and `task_create` beside
// those of one task. What is changed shows at once over the last answer (taskActions.js), and the task opens in a drawer
// (taskDrawer.js) with the app's own task page. The last board seen is kept on the device for one person (boardData.js).

import { el, icon, reloadButton, reloading } from './common.js?v=d2b1d9a14eb6';
import { movement } from './feedbackShared.js?v=7d29c4f79653';
import { glyph, make, sheetFrame } from './formSheet.js?v=7e57fb6cb4a6';
import { mount } from './markdown.js?v=f8b54a388319';
import { pressTaken } from './press.js?v=9c4bf0f99266';
import { boardDrag } from './boardDrag.js?v=e46647395dd3';
import { boardCopy, boardPlace, boardTasks, groupsOf, markOf, matching, named, narrowedBy, statusParts } from './boardData.js?v=2183b1942566';
import { boardNew } from './boardNew.js?v=f8b1c58812ef';
import { boardKeys } from './boardKeys.js?v=7dee306d6943';
import { card, empty, groupMark, loading, mark, more, press, primary, row } from './boardView.js?v=7f887551f6c8';
import { taskDrawer } from './taskDrawer.js?v=e2f5ae092f68';
import { GONE_LINE, LIMIT_LINE, today } from './taskParts.js?v=5cd4b6c25f2c';
import { MIXED } from './taskSurface.js?v=1da8dd90ed82';

/** A column shows this many cards and a group of the list this many rows, and as many more as this on each press. */
const IN_COLUMN = 20;
const IN_GROUP = 8;
const SHOWN_MORE = 20;
/** A window this wide shows the columns side by side. */
const DESK_PX = 600;
/** A card carries so many labels at most. */
const LABELS_ON_A_CARD = 5;
const NOT_LINKED = 'Tasks come from Linear, and your account is not linked to it yet.';
const LINK_ASK = 'Please link my Telegram to my Linear account.';
const DOWN = 'Linear did not answer';
/** A copy older than this is told its age; one read of the largest board serves under four minutes. */
const OLD_MS = 5 * 60_000;

/** When the board on screen was read, with the day when that was not today. */
const copyFrom = (at) => {
  const date = new Date(at);
  const two = (part) => String(part).padStart(2, '0');
  const day = date.toDateString() === new Date().toDateString() ? '' : `${date.getDate()} ${date.toLocaleString('en-GB', { month: 'short' })}, `;
  return `Copy from ${day}${two(date.getHours())}:${two(date.getMinutes())}`;
};

/** The box that asks Rais to link the account, the one step that helps somebody who has none. */
export function linkStep({ root, reduced, webApp, tellRais, moved }) {
  const box = make('div', { class: 'bd-empty bd-nolink' }, make('p', {}, NOT_LINKED), primary('Ask to be linked', 'link'));
  let sheet = null;
  const close = ({ exit } = {}) => {
    if (sheet === null) return;
    const was = sheet;
    sheet = null;
    was.under.inert = false;
    was.frame.leave(exit);
    moved();
  };
  box.addEventListener('click', (event) => {
    if (event.target.closest('[data-do="link"]') === null) return;
    event.stopPropagation();
    const send = make('button', { type: 'button', class: 'sk-save' }, 'Send to Rais');
    const form = make('div', { class: 'ta-form' }, make('p', { class: 'bd-said' }, LINK_ASK), make('div', { class: 'ta-actions' }, send));
    const frame = sheetFrame({ root, title: 'Ask to be linked', content: form, reduced, webApp, cls: 'choice ta-dialog', close: (exit) => close({ exit }) });
    const under = box.closest('.rtpage');
    under.inert = true;
    sheet = { frame, under };
    send.addEventListener('click', () => {
      close();
      tellRais(LINK_ASK);
    });
    moved();
    frame.sheet.focus({ preventScroll: true });
  });
  return { node: box, close, isOpen: () => sheet !== null, stops: () => sheet?.frame.stops() ?? null };
}

/**
 * `teams()` lists the teams a new task may be made in, `person` is the reader's Telegram id and `me()` their name.
 * `switcher(anchor)` offers the other teams, `leave()` goes back to the chat, `lost(team)` follows a team the server no
 * longer gives, `segments()` are the two buttons for somebody with one team, and `detail` is the app's task page.
 */
export function boardPage({ root, behind, api, reduced, webApp, person, me, actions, surface, forms, filtersOpen, toast, say, uuid, detail, teams, switcher, segments, leave, lost, moved }) {
  const html = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const { engine } = actions;
  const place = boardPlace();
  const copy = boardCopy(person);
  const desk = () => (globalThis.innerWidth ?? 0) >= DESK_PX;

  const page = make('section', { class: 'rtpage bdpage', 'aria-label': 'Team board' });
  page.hidden = true;
  const back = html(el('button', { class: 'mback', type: 'button', 'aria-label': 'Chat' }, icon('back'), el('span', null, 'Chat')));
  back.setAttribute('data-do', 'chat');
  /** A side of the switch between columns by status and by person: its word, or its sign where the head has no room. */
  const bySwitch = (value, words, sign) => press('w', 'by', { 'data-by': value, 'aria-label': words, title: words }, make('span', { class: 'sign' }, sign), make('span', { class: 'word' }, words));
  const views = make('div', { class: 'bd-views', role: 'group', 'aria-label': 'View' }, press('', 'view', { 'data-view': 'board', 'aria-label': 'Board', title: 'Board' }, glyph('board', 20)), press('', 'view', { 'data-view': 'list', 'aria-label': 'List', title: 'List' }, glyph('list', 20)));
  const by = make('div', { class: 'bd-views bd-by', role: 'group', 'aria-label': 'Group by' }, bySwitch('status', 'Status', mark('todo')), bySwitch('person', 'Person', glyph('team', 20)));
  const title = make('div', { class: 'bd-title' });
  const status = make('div', { class: 'bd-status', role: 'status' });
  const name = make('div', { class: 'bd-name-box' }, title, status);
  const field = document.createElement('input');
  for (const [key, value] of Object.entries({ type: 'search', placeholder: 'Search', 'aria-label': 'Search', maxlength: '100', autocomplete: 'off' })) field.setAttribute(key, value);
  const search = make('label', { class: 'bd-search' }, glyph('search', 18), field);
  const mineButton = press('bd-tool wide', 'mine', { 'aria-pressed': 'false' }, glyph('person', 20), make('span', {}, 'Mine'));
  const newButton = press('bd-tool', 'new', { 'aria-label': 'New task', title: 'New task', 'aria-haspopup': 'dialog' }, glyph('plus', 20));
  const tools = make('div', { class: 'bd-tools' }, search, mineButton, newButton);
  const top = make('div', { class: 'bd-top' }, back);
  const head = make('header', { class: 'bd-head' });
  const body = make('div', { class: 'bd-body' });
  page.append(top, head, body);
  root.append(page);

  /** Puts the parts of the head where the width of the window has them. */
  let arranged = null;
  const arrange = () => {
    if (arranged === desk()) return;
    arranged = desk();
    page.classList.toggle('desk', arranged);
    if (arranged) {
      top.hidden = true;
      head.replaceChildren(back, name, tools, by, views);
    } else {
      top.hidden = false;
      top.replaceChildren(back, views);
      head.replaceChildren(name, tools);
    }
  };

  let open = false;
  let team = null;
  /** The last answer about the team, the mark of its read and when it was read. */
  let data = null;
  let dataMark = 0;
  let seenAt = null;
  let failed = false;
  /** The server answered that it has no read, as when the boards took their share of the hour: said calmly. */
  let down = false;
  /** The server answered with a copy it read long before. */
  let old = false;
  /** The read under way, the last one asked for, and by team the number of the last one. */
  let pending = null;
  let turns = 0;
  const asked = new Map();
  const choice = { query: '', mine: false };
  const limits = new Map();
  /** The groups that held a task since the board was opened, which stay so that a change never reshuffles it. */
  const met = new Set();
  let showEmpty = false;
  const selected = new Set();
  let lastSelected = null;
  /** The address and the right to delete of a task, read as its menu opens. */
  const full = new Map();
  /** The card the last drawer or menu was opened from. */
  let from = null;
  /** The task whose card gets the focus as soon as it stands on the board. */
  let wanted = null;
  let drawn = '';

  const key = (group) => `${team.id}|${group.id}`;
  const rawOf = (id) => data?.tasks.find((task) => task.id === id) ?? making.cards().find((task) => task.id === id);
  const tasks = () => (data === null ? [] : boardTasks(data, { overrides: engine.overrides, mark: dataMark, meName: me(), now: today(), extra: making.cards() }));
  const taskOf = (id) => tasks().find((task) => task.id === id);
  /** Whether a read of the board no longer has the task. One that a change made here took away is still in the last read. */
  const left = (id) => data !== null && rawOf(id) === undefined;
  /** Of these tasks the ones that can be changed. One made here waits until Linear has it; where none is left, it is said. */
  const present = (ids) => {
    const all = tasks().filter((task) => ids.includes(task.id));
    if (ids.some((id) => !all.some((task) => task.id === id))) toast.tell(GONE_LINE);
    return ids.filter((id) => all.some((task) => task.id === id && task.local === undefined));
  };
  const groups = (all = tasks()) => {
    if (data === null) return [];
    const by_ = desk() ? place.by : 'status';
    return groupsOf(data, all, by_, me()).map((group) => ({ ...group, drop: group.person === undefined ? group.type !== 'triage' : group.person !== null }));
  };
  const shownGroups = () => {
    const all = groups();
    for (const group of all) if (group.tasks.length > 0) met.add(key(group));
    return all.map((group) => ({ ...group, all: group.tasks, tasks: shownIn(group) }));
  };
  /**
   * What the search and Mine leave of a group. What was made on this visit stands first, the newest on top, and one not
   * sent stays whatever is searched.
   */
  const shownIn = ({ tasks: own }) => {
    const rank = (task) => {
      const at = making.fresh(task.id);
      return at >= 0 ? at : task.local !== undefined ? own.length : Infinity;
    };
    const shown = own.filter((task) => task.local === 'unsent' || matching(choice)(task));
    return [...shown.filter((task) => rank(task) !== Infinity).sort((a, b) => rank(a) - rank(b)), ...shown.filter((task) => rank(task) === Infinity)];
  };
  /** A search or Mine would hide what was just made. */
  const unhide = (id) => {
    const task = taskOf(id);
    if (task === undefined || matching(choice)(task)) return false;
    choice.mine = false;
    choice.query = field.value = '';
    return true;
  };
  const folded = (group) => place.fold[key(group)] ?? !met.has(key(group));
  const bare = () => data === null || tasks().length === 0;
  const mayCreate = () => teams().some((each) => each.id === team?.id);
  const shownOf = (group, start) => limits.get(`${place.view}|${key(group)}`) ?? start;

  /* ---- what a card is drawn with ---- */
  const context = () => ({ me: data.me, now: today(), canTake: data.me !== null });
  const flags = (task) => ({ selected: selected.has(task.id), current: drawer.isOpen() && desk() && detail.current() === task.id });

  /* ---- the drawer ---- */
  const orderOf = (id) => {
    const lane = lanes().find((ids) => ids.includes(id)) ?? [];
    return { list: lane, at: lane.indexOf(id), of: lane.length };
  };
  const drawer = taskDrawer({
    root,
    reduced,
    webApp,
    place,
    close: () => closeTask(),
    step: (by_) => {
      const { list, at } = orderOf(detail.current());
      if (list[at + by_] !== undefined) openTask(list[at + by_]);
    },
    resized: () => {
      makeRoom();
    },
  });
  const labelDrawer = () => {
    const id = detail.current();
    if (!drawer.isOpen() || id === null) return;
    const one = rawOf(id);
    const { at, of } = orderOf(id);
    drawer.label({ words: one === undefined ? (data?.team.name ?? '') : `${data.team.name}, ${one.ref}`, at, of });
  };

  const openTask = (id, byKey = false) => {
    const one = taskOf(id);
    if (one === undefined) return void toast.tell(GONE_LINE);
    if (one.local !== undefined) return;
    from = id;
    detail.open({ id, title: one.title, team: data.team.name, ref: one.ref, board: true, meId: data.me, mine: one.mine, stuck: one.stuck, meName: me(), columns: stateList() }, 'Board', drawer);
    // Under the phone's drawer the board takes no tap; beside the wide one it stays in use.
    page.inert = !desk();
    labelDrawer();
    render();
    if (desk()) {
      reveal(id);
      if (!byKey) cardButton(id)?.focus({ preventScroll: true });
    }
    moved();
  };

  /** Takes off all that stands over the board: a held card, the look, the keys, a menu, a form and the open task. */
  const clearOver = ({ still = true } = {}) => {
    keys.shut();
    keys.closeSheet();
    drag.cancel();
    surface.close({ back: false });
    forms.close({ refocus: false });
    if (drawer.isOpen()) detail.close({ still });
    page.inert = false;
  };

  const closeTask = () => {
    if (!drawer.isOpen()) return;
    surface.close({ back: false });
    forms.close({ refocus: false });
    detail.close();
    page.inert = false;
    render();
    toCard(from);
    moved();
  };

  /* ---- changes ---- */
  const stateList = (columns = data.columns) => columns.map((column) => ({ id: column.id, name: column.name, key: markOf(column) }));
  /** A task as the app's menu and chips take it: the card as read, with what the menu has read about it. */
  const subjectOf = (id) => {
    // One that left the board since, or a board that is gone, leaves what was known of it.
    let known = rawOf(id);
    let from_ = { columns: data.columns, me: data.me, mark: dataMark };
    const read = () => {
      const now = rawOf(id);
      if (now !== undefined) {
        known = now;
        from_ = { columns: data.columns, me: data.me, mark: dataMark };
      }
      const { columns, me: reader, mark: mark_ } = from_;
      const column = columns.find((each) => each.id === known.stateId) ?? columns[0];
      return {
        id,
        title: known.title,
        status: markOf(column),
        stateId: known.stateId,
        due: known.due,
        priority: known.priority,
        urgent: known.priority === 1,
        labels: known.labels,
        // The choices know all of them.
        labelsCut: known.labels.length >= LABELS_ON_A_CARD,
        assignee: known.assignee?.name ?? null,
        assigneeId: known.assignee?.id ?? null,
        mine: known.assignee !== null && known.assignee?.id === reader,
        meId: reader,
        states: stateList(columns),
        columns: stateList(columns),
        mark: mark_,
        ...full.get(id),
      };
    };
    const subject = actions.subject(id, read);
    return {
      ...subject,
      keys: desk(),
      meId: data.me,
      meName: me(),
      first: () => {
        const one = taskOf(id);
        return one === undefined || one.mine || data.me === null ? [] : [{ icon: 'plus', name: 'Assign to me', key: 'M', run: () => take([id]) }];
      },
    };
  };

  /** Several tasks as one: what they share stands, and a pick goes to each. */
  const together = (ids) => {
    const subjects = ids.map(subjectOf);
    const value = (kind) => {
      const values = subjects.map((subject) => subject.value(kind));
      if (kind === 'labels') return (values[0] ?? []).filter((label) => values.every((each) => (each ?? []).some((one) => one.id === label.id)));
      const same = (a, b) => (a?.id !== undefined || b?.id !== undefined ? a?.id === b?.id : a === b);
      return values.every((each) => same(each, values[0])) ? values[0] : MIXED;
    };
    return {
      id: ids[0],
      ids,
      keys: desk(),
      meId: data.me,
      meName: me(),
      title: () => `${ids.length} tasks`,
      value,
      choices: subjects[0].choices,
      load: subjects[0].load,
      late: () => false,
      reminds: () => false,
      mayRemind: () => false,
      readOnly: () => false,
      first: () => (data.me === null ? [] : [{ icon: 'plus', name: 'Assign them to me', key: 'M', run: () => take(ids) }]),
      extras: () => [],
      pick: (kind, picked, keyboard) => {
        if (kind === 'assignee') return give(ids, subjects[0].choices().members.find((one) => one.id === picked));
        // Only the first task's choices are read: the status is taken from them for every task.
        const sent = kind === 'state' ? subjects[0].choices()?.states?.find((one) => one.id === picked) : picked;
        if (sent === undefined) return void toast.tell(GONE_LINE);
        // One that is not there any more is left out, and the others still change.
        const here = present(ids);
        if (here.length === 0) return undefined;
        const batch = actions.batchOf(here, ids.some(left));
        const still = subjects.filter((subject) => here.includes(subject.id));
        if (kind !== 'labels') return still.forEach((subject) => subject.pick(kind, sent, keyboard, batch));
        // The list picked is what all of them share; each task gets what was added to it and loses what was taken off.
        const before = value('labels').map((label) => label.id);
        const added_ = picked.filter((label) => !before.includes(label.id));
        const removed = before.filter((id) => !picked.some((label) => label.id === id));
        // Of a group that takes one label, each task loses its own for the one added.
        const known = subjects[0].choices()?.labels ?? [];
        const onlyOne = ({ id }) => {
          const group = known.find((label) => label.id === id)?.group;
          return group?.single === true ? group.id : undefined;
        };
        const filled = new Set(added_.map(onlyOne).filter((group) => group !== undefined));
        for (const subject of still) {
          const now = subject.value('labels') ?? [];
          subject.pick('labels', [...now.filter((label) => !removed.includes(label.id) && !filled.has(onlyOne(label)) && !added_.some((one) => one.id === label.id)), ...added_], keyboard, batch);
        }
        return undefined;
      },
    };
  };

  /** Gives tasks to a person of the team: the reader for Assign to me, the column's for a card let go there, or one picked for several. */
  const give = (given, to) => {
    const ids = present(given);
    // One who has it already is left out, so that the note counts what changed.
    const moving = ids.filter((id) => taskOf(id)?.assignee?.id !== to.id);
    const lost = given.some(left);
    const batch = moving.length > 1 || (lost && moving.length > 0) ? actions.batchOf(moving, lost) : undefined;
    for (const id of moving) {
      const subject = subjectOf(id);
      engine.pick(id, 'assignee', { id: to.id, name: to.name, me: to.id === data.me, mine: data.me }, subject.value('assignee'), batch);
    }
  };
  const take = (ids) => data.me !== null && give(ids, { id: data.me, name: me() });

  const moveTo = (given, groupId) => {
    const group = groups().find((each) => each.id === groupId);
    if (group === undefined) return render();
    selected.clear();
    place.fold[key(group)] = false;
    if (group.person !== undefined) {
      if (group.person !== null) give(given, { id: group.person.id, name: group.person.name });
      return render();
    }
    const moving = present(given).filter((id) => taskOf(id)?.stateId !== groupId);
    if (moving.length === 0) return render();
    const lost = given.some(left);
    const batch = moving.length > 1 || lost ? actions.batchOf(moving, lost) : undefined;
    for (const id of moving) subjectOf(id).pick('state', groupId, false, batch);
    return undefined;
  };

  /** Reads what a card does not carry, for the menu: where the task is in Linear and whether it may be deleted. */
  const readFull = async (id) => {
    const at = team.id;
    const reply = await api.routine('task', { id });
    if (reply.status !== 200 || reply.body?.state !== 'ok' || team.id !== at) return;
    const { url, mayDelete } = reply.body.task;
    full.set(id, { url, ...(mayDelete === true ? { mayDelete } : {}) });
    surface.redraw();
  };

  /* ---- menus ---- */
  const cardNode = (id) => [...body.querySelectorAll('[data-card]')].find((node) => node.dataset.card === id) ?? null;
  const cardButton = (id) => cardNode(id)?.querySelector('.bd-open') ?? null;
  const titleButton = () => title.querySelector('button');
  /** Gives the focus to the card of a task, also one that comes back with the next read; under the drawer of a phone to the open task. */
  const toCard = (id) => {
    if (drawer.isOpen() && !desk()) return detail.focus();
    const button = cardButton(id);
    wanted = button === null ? id : null;
    return (button ?? titleButton())?.focus({ preventScroll: true });
  };

  /**
   * Reads the choices of the task the list is made of. Of several, also those of a card that carries as many labels as
   * it can, so that one of a group is not missed beyond them.
   */
  const load = ({ id, ids }) => {
    actions.load(id);
    for (const each of ids ?? []) if (each !== id && rawOf(each).labels.length >= LABELS_ON_A_CARD) actions.load(each);
  };

  const openMenu = (given, point, keyboard = false, at = given[0]) => {
    const ids = present(given);
    if (ids.length === 0) return;
    const id = ids.includes(at) ? at : ids[0];
    const subject = ids.length > 1 ? together(ids) : subjectOf(id);
    load(subject);
    if (ids.length === 1) void readFull(id);
    surface.open({ subject, point, under: page, keyboard, back: () => toCard(id) });
    moved();
  };

  /** One choice of a task, at what was pressed for it. */
  const openChoice = (given, kind, anchor, keyboard = false) => {
    const ids = present(given);
    if (ids.length === 0) return;
    const subject = ids.length > 1 ? together(ids) : subjectOf(ids[0]);
    load(subject);
    surface.open({ subject, kind, anchor, keyboard, under: page, back: () => toCard(ids[0]) });
    moved();
  };

  /* ---- a new task ---- */
  /** What a task made in this group gets. Triage takes none. */
  const placeOf = (groupId) => {
    const group = groups().find((each) => each.id === groupId);
    if (group === undefined || group.type === 'triage') return undefined;
    if (group.person === undefined) return { column: group };
    return { person: group.person, column: data.columns.find((each) => each.type === 'unstarted') ?? data.columns.find((each) => each.type !== 'triage') ?? data.columns[0] };
  };
  const making = boardNew({
    api,
    uuid,
    toast,
    say,
    team: () => team,
    place: placeOf,
    changed: () => render(),
    reread: () => void reread({ fresh: true }),
    writing: (card) => unhide(card.id),
    closed: (group) => {
      render();
      [...body.querySelectorAll('[data-do="add"]')].find((node) => node.dataset.col === group)?.focus({ preventScroll: true });
      moved();
    },
  });

  const addIn = (groupId) => {
    if (placeOf(groupId) === undefined) return newSheet();
    making.open(groupId);
    place.fold[key(groups().find((each) => each.id === groupId))] = false;
    render();
    const scroller = making.field(groupId)?.parentNode;
    if (scroller) scroller.scrollTop = 0;
    making.focus();
    return moved();
  };

  const newSheet = () => {
    // A phone's board shows one column, which the new task is for.
    const current = !desk() && place.view === 'board' ? currentGroup(shownGroups()) : undefined;
    forms.create({ teams: teams(), under: page, preset: { team: team.id, state: current?.person === undefined && current?.type !== 'triage' ? current?.id : undefined }, back: () => (newButton.hidden ? title.querySelector('button') : newButton)?.focus({ preventScroll: true }) });
  };

  /* ---- drawing ---- */
  const lanes = () =>
    place.view === 'list'
      ? [[...body.querySelectorAll('.bd-row')].map((node) => node.dataset.card)]
      : [...body.querySelectorAll('.bd-col')].map((column) => [...column.querySelectorAll('[data-card]')].map((node) => node.dataset.card));

  const empties = (group) => (choice.query !== '' ? 'Nothing found here' : choice.mine ? 'Nothing of yours here' : group.person !== undefined ? 'No open tasks' : `Nothing in ${group.name}`);

  /** In one column of a phone, a search with no hit says where the hits are. */
  const elsewhere = (group, all) => {
    if (!narrowedBy(choice) || desk()) return [];
    const other = all.find((each) => each.id !== group.id && each.tasks.length > 0);
    return other === undefined ? [] : [press('bd-btn', 'go', { 'data-col': other.id }, `${other.tasks.length} in ${other.name}`)];
  };

  const columnBody = (group, all) => {
    const shown = shownOf(group, IN_COLUMN);
    const ctx = context();
    const nodes = [];
    const writing = making.field(group.id);
    if (writing !== null) nodes.push(writing);
    if (group.tasks.length > 0) {
      if (group.type === 'completed') nodes.push(make('p', { class: 'bd-since' }, 'Last two weeks'));
      nodes.push(...group.tasks.slice(0, shown).map((task) => card(task, { ...ctx, marked: !desk() || group.person !== undefined, flags: flags(task) })));
      nodes.push(...more(group.id, group.tasks.length, shown));
    } else if (writing === null) nodes.push(empty(empties(group), ...elsewhere(group, all)));
    return nodes;
  };

  const currentGroup = (all) => {
    const shown = all.filter((group) => showEmpty || met.has(key(group)));
    return shown.find((group) => group.id === place.col[team.id]) ?? shown.find((group) => group.mark === 'progress') ?? shown.find((group) => group.mark === 'review') ?? shown[0];
  };

  const phoneBoard = (all) => {
    const columns = all.filter((group) => showEmpty || met.has(key(group)));
    const now = currentGroup(all);
    const hidden_ = all.filter((group) => !met.has(key(group))).length;
    const pager = make(
      'div',
      { class: 'bd-pager', 'data-scroll': 'pager' },
      ...columns.map((group) => {
        const section = make('section', { class: 'bd-page', 'data-scroll': group.id, 'data-page': group.id, 'data-drop': group.id, 'aria-label': group.name }, ...columnBody(group, all));
        section.inert = group.id !== now?.id;
        return section;
      }),
    );
    const tabs = columns.map((group) => press('bd-tab', 'go', { role: 'tab', 'aria-selected': String(group.id === now?.id), 'data-col': group.id }, mark(group.mark), make('span', {}, group.name), make('b', {}, String(group.tasks.length))));
    const fold = hidden_ > 0 ? [press('bd-tab empties', 'empties', { 'aria-expanded': String(showEmpty) }, showEmpty ? 'Hide empty' : `${hidden_} empty`)] : [];
    const strip = make('div', { class: 'bd-strip', role: 'tablist', 'aria-label': 'Columns', 'data-scroll': 'strip' }, make('i', { class: 'bd-pill' }), ...tabs, ...fold);
    pager.addEventListener('scroll', onSwipe, { passive: true });
    return [pager, make('div', { class: 'bd-stripw' }, strip)];
  };

  const deskColumn = (group, all) =>
    make(
      'section',
      { class: 'bd-col', 'data-drop': group.id, 'aria-label': group.name },
      make(
        'h2',
        {},
        groupMark(group),
        make('span', { class: 't' }, group.name),
        make('span', { class: 'n' }, String(group.tasks.length)),
        ...(mayCreate() && group.type !== 'triage' ? [press('bd-ib', 'add', { 'data-col': group.id, 'aria-label': `New task in ${group.name}`, title: 'New task here' }, glyph('plus', 18))] : []),
        press('bd-ib', 'foldcol', { 'data-col': group.id, 'aria-label': `Fold ${group.name}`, title: 'Fold' }, glyph('fold', 18)),
      ),
      make('div', { class: 'bd-scroll', 'data-scroll': group.id }, ...columnBody(group, all)),
    );

  const deskBoard = (all) => {
    const columns = make(
      'div',
      { class: 'bd-cols', 'data-scroll': 'cols' },
      ...all.map((group) =>
        folded(group)
          ? press(
              'bd-strip-col',
              'unfold',
              { 'data-drop': group.id, 'data-col': group.id, 'aria-expanded': 'false', 'aria-label': `Open ${group.name}, ${group.tasks.length}`, title: group.name },
              groupMark(group),
              ...(group.tasks.length > 0 ? [make('span', { class: 'n' }, String(group.tasks.length))] : []),
              make('span', { class: 't' }, group.name),
            )
          : deskColumn(group, all),
      ),
    );
    columns.addEventListener('scroll', () => fade(columns), { passive: true });
    return [columns];
  };

  const listView = (all) => {
    const shownNow = all.filter((group) => group.tasks.length > 0);
    const inner = make('div', { class: 'bd-wrap' });
    if (shownNow.length === 0) inner.append(empty('Nothing found', press('bd-btn', 'clear', {}, 'Clear')));
    const ctx = context();
    for (const group of shownNow) {
      const shown = shownOf(group, IN_GROUP);
      inner.append(
        make('h2', { class: 'bd-lhead' }, groupMark(group), group.name, make('span', { class: 'n' }, String(group.tasks.length))),
        make('div', { class: 'bd-group' }, ...group.tasks.slice(0, shown).map((task) => row(task, { ...ctx, flags: flags(task) }))),
        ...more(group.id, group.tasks.length, shown),
      );
    }
    return [make('div', { class: 'bd-list', 'data-scroll': 'list' }, inner)];
  };

  const selectionBar = () => {
    if (!desk() || selected.size === 0) return [];
    const buttons = ['state', 'assignee', 'priority', 'due', 'labels'].map((kind) => press('', 'bulk', { 'data-kind': kind, 'aria-haspopup': 'menu' }, { state: 'Status', assignee: 'Person', priority: 'Priority', due: 'Deadline', labels: 'Labels' }[kind]));
    return [make('div', { class: 'bd-selbar', role: 'toolbar', 'aria-label': 'Selected tasks' }, make('span', { class: 'c' }, `${selected.size} selected`), ...buttons, press('bd-ib', 'nosel', { 'aria-label': 'Clear the selection' }, glyph('close', 18)))];
  };

  const fade = (node) => {
    node.classList.toggle('bd-fr', node.scrollLeft + node.clientWidth < node.scrollWidth - 2);
    node.classList.toggle('bd-fl', node.scrollLeft > 2);
  };

  const slidePill = () => {
    const pager = body.querySelector('.bd-pager');
    const pill = body.querySelector('.bd-pill');
    const tabs = [...body.querySelectorAll('.bd-tab')].filter((node) => node.dataset.col !== undefined);
    if (pager === null || pill === null || tabs.length === 0 || !pager.clientWidth) return;
    const at = Math.max(0, Math.min(tabs.length - 1, pager.scrollLeft / pager.clientWidth));
    const a = tabs[Math.floor(at)];
    const b = tabs[Math.ceil(at)];
    const part = at - Math.floor(at);
    pill.style.width = `${a.offsetWidth + (b.offsetWidth - a.offsetWidth) * part}px`;
    pill.style.transform = `translateX(${a.offsetLeft + (b.offsetLeft - a.offsetLeft) * part}px)`;
  };
  const showTab = () => {
    const strip = body.querySelector('.bd-strip');
    const tab = [...body.querySelectorAll('.bd-tab')].find((node) => node.getAttribute('aria-selected') === 'true');
    if (strip === null || tab === undefined) return;
    if (tab.offsetLeft - 44 < strip.scrollLeft) strip.scrollLeft = Math.max(0, tab.offsetLeft - 44);
    else if (tab.offsetLeft + tab.offsetWidth + 44 > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = tab.offsetLeft + tab.offsetWidth + 44 - strip.clientWidth;
    fade(strip);
  };
  const landOn = (id) => {
    place.col[team.id] = id;
    for (const node of body.querySelectorAll('.bd-page')) node.inert = node.dataset.page !== id;
    for (const node of body.querySelectorAll('.bd-tab')) if (node.dataset.col !== undefined) node.setAttribute('aria-selected', String(node.dataset.col === id));
    showTab();
    place.save();
  };
  let swipe = null;
  function onSwipe(event) {
    const pager = event.currentTarget ?? event.target;
    slidePill();
    window.clearTimeout(swipe);
    swipe = window.setTimeout(() => {
      const pages = [...pager.querySelectorAll('.bd-page')];
      const here = pager.isConnected && pager.clientWidth ? pages[Math.round(pager.scrollLeft / pager.clientWidth)] : null;
      if (here) landOn(here.dataset.page);
    }, 60);
  }

  /** Where the board has to be scrolled to for each column to stand whole at the left edge. */
  const columnStarts = (columns) => {
    const start = columns.getBoundingClientRect().left - columns.scrollLeft + 24;
    return [...columns.children].map((node) => node.getBoundingClientRect().left - start);
  };
  /** Room for the drawer behind the last column, so much that the end of the board is the start of a column too. */
  function makeRoom() {
    // The selection bar stands over what the drawer leaves of the board.
    body.style.setProperty('--covered', `${drawer.width()}px`);
    const columns = body.querySelector('.bd-cols');
    if (columns === null) {
      const list = body.querySelector('.bd-list');
      if (list !== null) list.style.paddingRight = drawer.width() > 0 ? `${drawer.width() + 24}px` : '';
      return;
    }
    const wide = drawer.width();
    if (wide === 0) return;
    const end = columns.scrollWidth - columns.clientWidth - (parseFloat(columns.style.getPropertyValue('--room')) || 0);
    const at = columnStarts(columns).find((start) => start >= end + wide);
    columns.style.setProperty('--room', `${at === undefined ? wide : at - end}px`);
  }
  /** Brings a card out whole: clear of the drawer, with a whole column at the left edge. */
  function reveal(id) {
    const node = cardNode(id);
    if (node === null) return;
    const box = node.closest('.bd-scroll');
    if (box) {
      const c = node.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      if (c.top < b.top + 4) box.scrollTop -= b.top + 4 - c.top;
      else if (c.bottom > b.bottom - 8) box.scrollTop += Math.min(c.bottom - b.bottom + 8, c.top - b.top - 4);
    }
    const columns = node.closest('.bd-cols');
    if (!columns) return;
    makeRoom();
    const all = columns.getBoundingClientRect();
    const c = node.getBoundingClientRect();
    const clear = all.width - drawer.width();
    if (c.left >= all.left && c.right <= all.left + clear - 8) return;
    const starts = columnStarts(columns);
    const left = c.left - all.left + columns.scrollLeft;
    const need = left + c.width + 8 - clear;
    columns.scrollLeft = c.left < all.left ? Math.max(0, ...starts.filter((at) => at <= left - 24)) : (starts.find((at) => at >= need) ?? need);
  }

  /** What is focused in the body, to give the keys back after it is drawn anew. */
  const focusMark = () => {
    const at = document.activeElement;
    if (at === null || !body.contains(at)) return null;
    const own = at.closest('[data-card]')?.dataset.card;
    const lane = lanes().find((ids) => ids.includes(own)) ?? [];
    const place_ = lane.indexOf(own);
    // Where its card leaves the board, the next one of the column takes the focus, else the one before.
    return { node: at, cards: [own, ...lane.slice(place_ + 1), ...lane.slice(0, Math.max(0, place_)).reverse()], act: at.dataset.do, id: at.dataset.id, col: at.dataset.col, key: at.dataset.key, kind: at.dataset.kind };
  };
  const focusBack = (held) => {
    if (held === null) return;
    const same = [...body.querySelectorAll('[data-do]')].find((each) => each.dataset.do === held.act && each.dataset.id === held.id && each.dataset.col === held.col && each.dataset.key === held.key && each.dataset.kind === held.kind);
    const cards = new Map([...body.querySelectorAll('.bd-open')].map((each) => [each.dataset.id, each]));
    const near = cards.get(held.cards.find((id) => cards.has(id)));
    keys.restore(() => (held.node.isConnected ? held.node : (same ?? near ?? titleButton()))?.focus({ preventScroll: true }));
  };

  const drawHead = (all, what) => {
    const one = segments();
    title.replaceChildren(
      ...(one === null
        ? [press('bd-titlebtn', 'teams', { 'aria-haspopup': 'menu', 'aria-label': `${team.name}, change team` }, make('h1', {}, team.name), glyph('chevron-down', 24))]
        : [make('h1', { class: 'vh' }, 'Tasks'), one]),
    );
    const usable = what === 'board';
    // While the first read is out their place is held, so that nothing jumps once they come.
    const waits = what === 'loading';
    for (const node of [tools, views, by]) {
      node.hidden = !usable && !waits;
      node.classList.toggle('held', waits);
    }
    mineButton.hidden = data?.me === null;
    newButton.hidden = !mayCreate();
    mineButton.setAttribute('aria-pressed', String(choice.mine));
    for (const node of views.children) node.setAttribute('aria-pressed', String(node.dataset.view === place.view));
    for (const node of by.children) node.setAttribute('aria-pressed', String(node.dataset.by === place.by));
    status.classList.toggle('down', failed !== false && !down && data !== null);
    if (what === 'loading') status.replaceChildren(make('span', { class: 'bd-sk bd-sk-line' }));
    else if (failed && data !== null) {
      status.replaceChildren(
        glyph('clock', 16),
        make('span', {}, failed === LIMIT_LINE ? LIMIT_LINE : down ? copyFrom(seenAt) : `Linear is silent. ${copyFrom(seenAt)}`),
        press('bd-retry', 'retry', {}, 'Try again'),
      );
    } else status.replaceChildren(...(usable ? [make('div', { class: 'bd-parts' }, ...statusParts(all, choice, data.cut === true).map((part, at, parts) => make('span', {}, at < parts.length - 1 ? `${part}, ` : part))), ...(old ? [make('span', { class: 'bd-age' }, glyph('clock', 16), copyFrom(seenAt))] : [])] : []));
  };

  /**
   * A chosen task stays chosen while it is in sight: what the search, Mine, another grouping or a folded column takes
   * away leaves the choice, and a phone, which shows none, keeps none. A card behind "Show more" stays.
   */
  const keepInSight = (shown) => {
    if (selected.size === 0) return;
    const sight = new Set(desk() ? shown.filter((group) => place.view === 'list' || !folded(group)).flatMap((group) => group.tasks.map((task) => task.id)) : []);
    for (const id of [...selected]) if (!sight.has(id)) selected.delete(id);
  };

  const view = () => (data === null ? (failed ? 'failed' : 'loading') : bare() && !making.isOpen() ? 'empty' : 'board');

  const render = () => {
    if (!open || team === null) return;
    // Under a held card nothing moves; it is drawn as the card is let go.
    if (drag.held()) return;
    arrange();
    const what = view();
    const all = tasks();
    const shown = what === 'board' ? shownGroups() : [];
    keepInSight(shown);
    drawHead(all, what);
    const listing = what === 'board' && place.view === 'list';
    const held = focusMark();
    const key_ = `${team.id}|${place.view}|${place.by}|${desk()}`;
    const scrolls = new Map();
    if (key_ === drawn) for (const node of body.querySelectorAll('[data-scroll]')) scrolls.set(node.dataset.scroll, [node.scrollLeft, node.scrollTop]);
    drawn = key_;
    const typing = making.typing();
    let nodes;
    if (what === 'loading') nodes = [loading(desk())];
    else if (what === 'failed') {
      const again = html(reloadButton());
      again.setAttribute('data-do', 'retry');
      nodes = [make('div', { class: 'mcenter', role: 'alert' }, make('p', {}, failed), again)];
    }
    else if (what === 'empty') nodes = [empty(`No tasks in ${team.name} yet`, ...(mayCreate() ? [primary('New task', 'new')] : []))];
    else if (listing) nodes = listView(shown);
    else nodes = desk() ? deskBoard(shown) : phoneBoard(shown);
    body.replaceChildren(...nodes, ...selectionBar());
    const pager = body.querySelector('.bd-pager');
    if (pager !== null && data !== null) {
      const pages = [...pager.querySelectorAll('.bd-page')];
      pager.scrollLeft = Math.max(0, pages.findIndex((node) => !node.inert)) * pager.clientWidth;
    }
    const room = scrolls.get('cols');
    const columns = body.querySelector('.bd-cols');
    if (columns !== null && room !== undefined && drawer.width() === 0) columns.style.setProperty('--room', `${Math.max(0, room[0] + columns.clientWidth - columns.scrollWidth)}px`);
    makeRoom();
    for (const node of body.querySelectorAll('[data-scroll]')) {
      const at = scrolls.get(node.dataset.scroll);
      if (at === undefined || node === pager) continue;
      [node.scrollLeft, node.scrollTop] = at;
    }
    if (columns !== null) fade(columns);
    slidePill();
    showTab();
    if (typing) making.focus();
    else focusBack(held);
    if (wanted !== null && cardNode(wanted) !== null) {
      // Not where the reader has gone elsewhere meanwhile.
      if ([document.body, titleButton()].includes(document.activeElement)) cardButton(wanted).focus({ preventScroll: true });
      wanted = null;
    }
    labelDrawer();
  };

  /* ---- reading ---- */
  const read = ({ fresh = false } = {}) => {
    const at = team;
    if (pending?.team === at.id) return pending.done;
    const since = engine.mark();
    const turn = (turns += 1);
    asked.set(at.id, turn);
    const own = { team: at.id, turn };
    // The open task is read with its card, so that both show what somebody else changed.
    if (drawer.isOpen()) detail.reread(detail.current());
    const answered = (reply) => {
      // Only its own answer ends the wait, and one older than the last read of the team changes nothing.
      if (pending === own) pending = null;
      if (asked.get(at.id) !== turn) return;
      // Refused says the team is not theirs, and nothing of it is kept.
      if (reply.status === 403) {
        copy.drop(at.id);
        if (team?.id === at.id) {
          if (open) clearOver();
          data = null;
          lost(at);
        }
        return;
      }
      if (team?.id !== at.id) return;
      if (reply.status === 200 && reply.body?.state === 'ok') {
        // The same copy once more knows nothing of what was changed since it was first read.
        if (data === null || reply.body.at !== data.at) dataMark = since;
        data = named(reply.body);
        seenAt = Date.parse(data.at);
        old = Date.now() - seenAt > OLD_MS;
        failed = false;
        making.read(at.id, data.tasks);
        copy.save(at.id, data, seenAt);
      } else {
        failed = reply.status === 429 ? LIMIT_LINE : DOWN;
        down = reply.status === 200 && reply.body?.state === 'down';
      }
      render();
      const about = open ? surface.about() : [];
      if (about.length > 0 && about.every(left)) {
        surface.close();
        toast.tell(GONE_LINE);
      }
      surface.redraw();
      moved();
    };
    own.done = api
      .routine('board', { teamId: at.id, ...(fresh ? { fresh: true } : {}) })
      .then((reply) => new Promise((settle) => drag.free(() => settle(reply))))
      .then((reply) => {
        answered(reply);
        const { next } = own;
        // Asked for again meanwhile: once more, unless another team is on screen by now.
        if (next !== undefined) void Promise.resolve(team?.id === at.id ? reread({ fresh: next.fresh }) : undefined).then(next.settle);
      });
    pending = own;
    return own.done;
  };
  /** Reads anew. While a read of the team is under way, one more follows it, and the promise is that one's. */
  const reread = (options) => {
    if (team === null || !open) return undefined;
    if (pending?.team !== team.id) return read(options);
    if (pending.next === undefined) {
      const next = { fresh: false };
      next.done = new Promise((settle) => (next.settle = settle));
      pending.next = next;
    }
    pending.next.fresh ||= options?.fresh === true;
    return pending.next.done;
  };

  const retry = (button) => {
    if (data === null) {
      failed = false;
      render();
    }
    return reloading(button, () => read({ fresh: true }), () => title.querySelector('button')?.focus({ preventScroll: true }));
  };

  /* ---- keys and the look inside ---- */
  const keys = boardKeys({
    root,
    page,
    reduced,
    webApp,
    api,
    enabled: () => open && desk() && !surface.isOpen() && !forms.isOpen() && !filtersOpen() && !drag.held() && view() === 'board',
    lanes,
    cardNode,
    cardButton,
    taskOf,
    me: () => data?.me ?? null,
    drawer: () => (drawer.isOpen() ? detail.current() : null),
    selected,
    reveal: (id) => reveal(id),
    moved,
    openTask: (id) => openTask(id, true),
    showTask: (id) => openTask(id),
    select: (id, range) => select(id, range),
    act: (name, ids) => {
      if (name === 'take') return take(ids);
      if (name === 'new') return mayCreate() ? (place.view === 'board' ? addIn(cardNode(ids[0])?.closest('.bd-col')?.dataset.drop ?? currentGroup(shownGroups())?.id) : newSheet()) : undefined;
      if (['state', 'assignee', 'priority', 'due', 'labels'].includes(name)) return openChoice(ids, name, cardNode(ids[0]) ?? title, true);
      const [id] = present(ids);
      if (ids.length > 1 || id === undefined) return undefined;
      const subject = subjectOf(id);
      const run = () => subject.extras().find((each) => each.icon === name)?.run();
      // The question before a delete says what goes with it.
      if (name === 'trash') void actions.load(id);
      if (name === 'edit' || name === 'chat' || full.has(id)) return run();
      // The address and the right to delete are read first; whatever is pressed meanwhile takes the place of this press.
      const turn = keys.turn();
      return void readFull(id).then(() => {
        if (!open || keys.turn() !== turn || taskOf(id) === undefined) return undefined;
        return full.has(id) ? run() : toast.tell(DOWN);
      });
    },
    search: () => {
      field.focus();
      field.select?.();
    },
    undo: () => toast.undo(),
  });

  const select = (id, range) => {
    if (taskOf(id)?.local !== undefined) return;
    const lane = lanes().find((ids) => ids.includes(id)) ?? [];
    if (range && lastSelected !== null && lane.includes(lastSelected)) {
      const [a, b] = [lane.indexOf(lastSelected), lane.indexOf(id)].sort((x, y) => x - y);
      for (const each of lane.slice(a, b + 1)) selected.add(each);
    } else if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    lastSelected = id;
    render();
    moved();
  };

  const drag = boardDrag({
    root,
    page,
    webApp,
    desk,
    task: taskOf,
    groups: () => shownGroups(),
    picked: (id) => (selected.has(id) ? [...selected] : [id]),
    drop: (ids, group) => moveTo(ids, group),
    // A row held long enough has its menu under the finger; a card has tapped already, as it lifted.
    menu: (ids, point, id) => {
      pressTaken();
      openMenu(ids, point, false, id);
    },
    lifted: () => {
      pressTaken(false);
      keys.shut();
    },
    redraw: () => render(),
    covered: () => drawer.width(),
    unfold: (id) => {
      const group = shownGroups().find((each) => each.id === id);
      const node = [...body.querySelectorAll('.bd-strip-col')].find((each) => each.dataset.drop === id);
      if (group === undefined || node === undefined) return null;
      const column = deskColumn(group, shownGroups());
      node.parentNode.insertBefore(column, node);
      node.remove();
      return column;
    },
    enabled: () => open && view() === 'board' && !surface.isOpen(),
  });

  /* ---- taps ---- */
  const pointOf = (node) => {
    const box = node.getBoundingClientRect();
    return { x: box.right - 256, y: box.bottom + 4 };
  };
  page.addEventListener('click', (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-do]');
    keys.clicked(event);
    if (target === null || target.disabled) {
      // A click on the bare board puts the drawer away.
      if (target === null && desk() && drawer.isOpen() && event.target.closest('.bd-cols, .bd-list') !== null && event.target.closest('[data-card], .bd-new') === null) closeTask();
      return;
    }
    const { do: action, id, col, kind } = target.dataset;
    const keyboard = event.detail === 0;
    if (action === 'chat') leave();
    else if (action === 'teams') switcher(target, page);
    else if (action === 'team') segments.press(target);
    else if (action === 'view') {
      place.view = target.dataset.view;
      // The list has no place for the field: an empty one goes, one with words waits for the columns.
      if (place.view === 'list' && making.isOpen() && making.words().trim() === '') making.close({ quiet: true });
      place.save();
      render();
    } else if (action === 'by') {
      place.by = target.dataset.by;
      making.close({ quiet: true, keep: true });
      place.save();
      render();
    } else if (action === 'mine') {
      choice.mine = !choice.mine;
      render();
    } else if (action === 'clear') {
      choice.mine = false;
      choice.query = field.value = '';
      render();
      field.focus({ preventScroll: true });
    } else if (action === 'new') newSheet();
    else if (action === 'retry') void retry(target);
    else if (action === 'open') {
      if (desk() && (event.shiftKey || event.metaKey || event.ctrlKey)) select(id, event.shiftKey);
      else openTask(id, keyboard);
    } else if (action === 'status') openChoice([id], 'state', target, keyboard);
    else if (action === 'assign') openChoice([id], 'assignee', target, keyboard);
    else if (action === 'bulk') openChoice([...selected], kind, target, keyboard);
    else if (action === 'nosel') {
      selected.clear();
      render();
      moved();
    } else if (action === 'more') {
      const group = shownGroups().find((each) => each.id === target.dataset.key);
      const at = `${place.view}|${key(group)}`;
      limits.set(at, (limits.get(at) ?? (place.view === 'list' ? IN_GROUP : IN_COLUMN)) + SHOWN_MORE);
      render();
    } else if (action === 'go') {
      const pager = body.querySelector('.bd-pager');
      const at = [...pager.querySelectorAll('.bd-page')].findIndex((node) => node.dataset.page === col);
      landOn(col);
      pager.scrollTo?.({ left: at * pager.clientWidth, behavior: reduced() ? 'auto' : 'smooth' });
    } else if (action === 'empties') {
      showEmpty = !showEmpty;
      render();
    } else if (action === 'add') addIn(col);
    else if (action === 'noadd') making.close();
    else if (action === 'again') making.again(id);
    else if (action === 'discard') making.discard(id);
    else if (action === 'foldcol' || action === 'unfold') {
      const group = groups().find((each) => each.id === col);
      place.fold[key(group)] = action === 'foldcol';
      if (making.field(col) !== null) making.close({ quiet: true });
      place.save();
      render();
      [...body.querySelectorAll(`[data-do="${action === 'foldcol' ? 'unfold' : 'foldcol'}"]`)].find((node) => node.dataset.col === col)?.focus({ preventScroll: true });
    }
  });
  page.addEventListener('contextmenu', (event) => {
    const node = event.target.closest('[data-card]');
    if (node === null) return;
    event.preventDefault();
    // A finger says so by its own long press.
    if (event.pointerType === 'touch' || drag.touching()) return;
    const id = node.dataset.card;
    keys.shut();
    if (!selected.has(id) && selected.size > 0) {
      selected.clear();
      render();
    }
    const box = node.getBoundingClientRect();
    const pointer = event.clientX || event.clientY;
    openMenu(selected.has(id) ? [...selected] : [id], pointer ? { x: event.clientX + 2, y: event.clientY + 2 } : { x: box.left + 24, y: box.top + 32 }, !pointer, id);
  });
  page.addEventListener('keydown', (event) => {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
    const node = event.target.closest('[data-card]');
    if (node === null) return;
    event.preventDefault();
    openMenu([node.dataset.card], pointOf(node), true);
  });
  field.addEventListener('input', (event) => {
    event.stopPropagation();
    choice.query = field.value;
    render();
  });

  // The app is back with the board on screen: what happened in Linear meanwhile is read. Nothing is read while hidden.
  const shownAgain = () => {
    if (open && document.visibilityState !== 'hidden' && webApp?.isActive !== false) void read();
  };
  document.addEventListener('visibilitychange', shownAgain);
  webApp?.onEvent?.('activated', shownAgain);
  globalThis.addEventListener?.('resize', () => {
    if (!open) return;
    // A keyboard shortens the window: the page is not drawn anew under the field being typed in.
    if (arranged === desk() && document.activeElement?.matches?.('textarea, input') === true) return;
    if (arranged !== desk()) {
      drag.cancel();
      closeTask();
    }
    render();
    if (desk() && drawer.isOpen()) reveal(detail.current());
  });

  const show = (next) => {
    const changed = team?.id !== next.id;
    if (changed) {
      wanted = null;
      if (open) clearOver();
      team = next;
      const held = copy.of(next.id);
      data = held === null || held === undefined ? null : named(held.board);
      dataMark = 0;
      seenAt = held?.seen ?? null;
      failed = false;
      old = false;
      making.close({ quiet: true });
      selected.clear();
      met.clear();
      limits.clear();
      full.clear();
      showEmpty = false;
      choice.mine = false;
      choice.query = field.value = '';
      drawn = '';
    }
    team = next;
    making.visit();
    open = true;
    page.hidden = false;
    page.inert = false;
    render();
    moved();
    title.querySelector('button')?.focus({ preventScroll: true });
    void read();
  };

  /** Takes the board away for My tasks (`still`), or slides it out with the whole of Tasks. */
  const hide = ({ still = true } = {}) => {
    if (!open) return;
    clearOver({ still });
    // A drawer already on its way out would hide the page opened next.
    if (still) drawer.finish();
    open = false;
    making.close({ quiet: true });
    selected.clear();
    if (still) Object.assign(page, { hidden: true, inert: true });
    else slide(page, false);
  };

  return {
    open: show,
    hide,
    isOpen: () => open,
    team: () => (open ? team : null),
    node: page,
    /** Draws anew with what was changed. */
    redraw: render,
    reread,
    closeTask,
    take: (id) => take([id]),
    toCard,
    /** What takes the focus of a note about this task as it leaves. */
    near: (id) => cardButton(id) ?? titleButton(),
    left,
    titleOf: (id) => taskOf(id)?.title,
    /** A task made in the sheet: it is read, and said where it went. */
    made: ({ id, state, assignee }) => {
      const column = data?.columns.find((each) => each.id === state?.id);
      toast.tell(assignee?.me === false && assignee !== null ? `Task created for ${assignee.name}` : column === undefined ? 'Task created' : `Created in ${column.name}`, { done: true });
      newButton.focus({ preventScroll: true });
      making.note(id);
      void reread({ fresh: true })?.then(() => {
        if (unhide(id)) render();
        // Its column may have been scrolled.
        const column = cardNode(id)?.closest('.bd-scroll, .bd-page');
        if (column) column.scrollTop = 0;
      });
    },
    /** For Telegram's Back and Escape, below the menu and the forms: the look inside, a new card, the selection. */
    layers: [
      { open: drag.held, close: drag.cancel },
      { open: keys.looking, close: keys.shut },
      { open: keys.sheetOpen, close: keys.closeSheet },
      { open: () => open && making.isOpen() && place.view === 'board', close: () => making.close() },
      { open: (byKey) => byKey === true && open && field.value !== '' && document.activeElement === field, close: () => { choice.query = field.value = ''; render(); } },
      { open: () => open && selected.size > 0, close: () => { selected.clear(); render(); moved(); } },
    ],
    stops: () => keys.stops(),
  };
}
