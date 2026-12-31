// What a team's board is made of, apart from how it is drawn: the tasks as they stand with what was changed since they were
// read, the columns they stand in, the words of a deadline and of the line under the team's name, and what the device
// keeps. The one thing kept of a board is its last answer, for one person and one team.

import { addDays, lateDays } from './taskParts.js?v=100ac097b8ad';

/** How many days without a change make a task in work a stuck one. */
const STUCK_DAYS = 7;

/** The mark of a column, from Linear's type of its state; a started one that waits on somebody else is a review. */
export const markOf = ({ type, name }) =>
  type === 'completed' ? 'done' : type === 'unstarted' ? 'todo' : type === 'started' ? (/review|testing|sent to/i.test(name) ? 'review' : 'progress') : 'backlog';

const dayWords = (day, options) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options }).format(new Date(`${day}T00:00:00Z`));
export const shortDay = (day) => dayWords(day, { day: 'numeric', month: 'short' });
export const longDay = (day) => `${dayWords(day, { weekday: 'long' })}, ${shortDay(day)}`;

/** A deadline in the words of today: what is near has a name, what is late says by how much. */
export function dueWords({ due, late }, now) {
  if (late) {
    const days = lateDays(due, now);
    return `${days} ${days === 1 ? 'day' : 'days'} late`;
  }
  if (due === now) return 'Today';
  if (due === addDays(now, 1)) return 'Tomorrow';
  return due > now && due < addDays(now, 7) ? dayWords(due, { weekday: 'long' }) : shortDay(due);
}

export const firstName = (assignee, me) => (assignee === null ? 'Nobody' : assignee.id === me ? 'You' : assignee.name.trim().split(/\s+/)[0]);

/**
 * The tasks of a board with what was changed here since they were read at `mark`; a deleted or canceled one is left out.
 * `extra` are tasks just made, which no read has yet. `now` is today and `at` the moment, for what is late and stuck.
 */
export function boardTasks(board, { overrides, mark, now, at = Date.now(), extra = [] }) {
  const columns = new Map(board.columns.map((column) => [column.id, column]));
  const seen = new Set(board.tasks.map((task) => task.id));
  return [...board.tasks, ...extra.filter((task) => !seen.has(task.id))].flatMap((task) => {
    const over = overrides(task.id, mark);
    if (over.deleted !== undefined || over.state?.key === 'canceled') return [];
    const stateId = over.state?.id ?? task.stateId;
    const column = columns.get(stateId);
    if (column === undefined) return [];
    const assignee = over.assignee === undefined ? task.assignee : over.assignee === null ? null : { id: over.assignee.id, name: over.assignee.name };
    const due = over.due === undefined ? task.due : over.due;
    const done = column.type === 'completed';
    const changed = Object.keys(over).length > 0;
    const idle = Math.floor((at - Date.parse(changed ? new Date(at).toISOString() : task.updatedAt)) / 86_400_000);
    return [
      {
        ...task,
        stateId,
        column,
        assignee,
        mine: assignee !== null && assignee.id === board.me,
        mark: markOf(column),
        due,
        done,
        late: !done && due !== null && due < now,
        priority: over.priority ?? task.priority,
        labels: over.labels ?? task.labels,
        title: over.title ?? task.title,
        stuck: column.type === 'started' && idle >= STUCK_DAYS ? idle : 0,
      },
    ];
  });
}

/** Linear counts 1 as the most urgent and 0 as none. */
const rank = (priority) => priority || 9;
export const byDue = (a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || rank(a.priority) - rank(b.priority);
const byChange = (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt));

/** Columns by status, or by person: the reader, nobody, then the others who have an open task, by name. */
export function groupsOf(board, tasks, by) {
  if (by !== 'person') {
    return board.columns.map((column) => ({
      id: column.id,
      name: column.name,
      type: column.type,
      mark: markOf(column),
      tasks: tasks.filter((task) => task.stateId === column.id).sort(column.type === 'completed' ? byChange : byDue),
    }));
  }
  const open = tasks.filter((task) => !task.done);
  const people = new Map();
  for (const { assignee } of [...board.tasks, ...tasks]) if (assignee !== null && assignee.id !== board.me) people.set(assignee.id, assignee);
  const group = (id, name, person) => ({ id: `person:${id}`, name, person, tasks: open.filter((task) => (task.assignee?.id ?? null) === (person?.id ?? null)).sort(byDue) });
  const own = open.find((task) => task.mine)?.assignee ?? board.tasks.find((task) => task.assignee?.id === board.me)?.assignee;
  return [
    ...(board.me === null ? [] : [group(board.me, 'You', { id: board.me, name: own?.name ?? 'You' })]),
    group('nobody', 'Nobody', null),
    ...[...people.values()].sort((a, b) => a.name.localeCompare(b.name)).map((person) => group(person.id, person.name, person)),
  ];
}

/** Without accents and the apostrophes Uzbek is written with, so that either way of typing finds. */
const plain = (words) =>
  words
    .replace(/['’‘ʻ]/g, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();

export const narrowedBy = ({ query, mine }) => mine || query.trim() !== '';
export const matching = ({ query, mine }) => {
  const sought = plain(query.trim());
  return (task) => (!mine || task.mine) && (sought === '' || plain([task.title, task.assignee?.name ?? '', ...task.labels.map((label) => label.name)].join(' ')).includes(sought));
};

/** The line under the team's name, over what the search and Mine leave. */
export function statusWords(tasks, choice, cut) {
  const open = tasks.filter((task) => !task.done);
  const all = `${open.length}${cut ? '+' : ''} open`;
  if (choice.query.trim() !== '') return `${open.filter(matching(choice)).length} found`;
  if (choice.mine) return `${open.filter(matching(choice)).length} of yours, ${all}`;
  const late = open.filter((task) => task.late).length;
  const nobody = open.filter((task) => task.assignee === null).length;
  return [all, ...(late > 0 ? [`${late} late`] : []), `${nobody} with nobody`].join(', ');
}

const COPY_KEY = 'rais.board';
const PLACE_KEY = 'rais.boardview';

/** The device's storage; a WebView may have none, or refuse. */
const storage = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};
const read = (key) => {
  try {
    return JSON.parse(storage()?.getItem(key) ?? 'null');
  } catch {
    return null;
  }
};
const write = (key, value) => {
  try {
    if (value === null) storage()?.removeItem(key);
    else storage()?.setItem(key, JSON.stringify(value));
  } catch {
    // Without storage the board is read anew each time.
  }
};

/**
 * The last board seen, for one person and one team. Asked for by somebody else it is deleted and not given; `keep(teams)`
 * deletes one whose team the server no longer names for this person.
 */
export function boardCopy(person) {
  const own = () => {
    const held = read(COPY_KEY);
    if (held === null) return null;
    if (person !== null && held.person === person) return held;
    write(COPY_KEY, null);
    return null;
  };
  return {
    of: (team) => {
      const held = own();
      return held?.team === team ? { board: held.board, seen: held.seen } : null;
    },
    save: (team, board, seen) => {
      if (person !== null) write(COPY_KEY, { person, team, board, seen });
    },
    keep: (teams) => {
      const held = own();
      if (held !== null && !teams.some((team) => team.id === held.team)) write(COPY_KEY, null);
    },
    drop: (team) => {
      if (team === undefined || own()?.team === team) write(COPY_KEY, null);
    },
  };
}

/** Where the person was: the last team and view, how the columns are grouped, what is folded and how wide a task is. */
export function boardPlace() {
  const held = { team: null, view: 'board', by: 'status', col: {}, fold: {}, width: null, ...read(PLACE_KEY) };
  return {
    ...held,
    save() {
      const { team, view, by, col, fold, width } = this;
      write(PLACE_KEY, { team, view, by, col, fold, width });
    },
  };
}
