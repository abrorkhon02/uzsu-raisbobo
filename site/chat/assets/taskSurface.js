// The menu of a task and the choices in it. With a mouse on a window with room the menu stands at the pointer and a
// choice beside it; else a sheet holds the menu, and a choice takes its place with a way back. The same choices open
// alone from a chip. It asks its `subject` what may be chosen and what stands now, and tells it what was picked.

import { reloadButton, reloading } from './common.js?v=4c34d4c7f64a';
import { dayOf } from './feedbackShared.js?v=301175e102a2';
import { glyph, make, sheetFrame } from './formSheet.js?v=c06c213cca98';
import { mount } from './markdown.js?v=2406815bce6b';
import { appear, spendTap, takeOff } from './motion.js?v=ffc0f527e727';
import { plain } from './taskFilter.js?v=a2648cde9937';
import { glide, menuAim } from './taskMotion.js?v=f3947cf0610c';
import { addDays, finePointer, GONE_LINE, initials, LIMIT_LINE, nextMonday, PRIORITY_NAMES, priorityMark, statusMark, today, weekday } from './taskParts.js?v=100ac097b8ad';

export const KINDS = ['state', 'priority', 'assignee', 'due', 'labels'];
const LETTER_OF = { state: 'S', priority: 'P', assignee: 'A', due: 'D', labels: 'L' };
const ICON_LETTER = { edit: 'R', chat: 'I', link: 'Y', external: 'O', trash: '⌫' };
export const KIND_NAMES = { state: 'Status', priority: 'Priority', assignee: 'Assignee', due: 'Deadline', labels: 'Labels', team: 'Team', people: 'People', remind: 'Remind' };
/** What several tasks picked together hold of a kind where they differ. */
export const MIXED = Symbol('mixed');
/** A list of people or labels has a search field from this many on. */
const FIND_FROM = 8;
/** What of the choices each kind lists. */
const LISTED = { state: 'states', assignee: 'members', labels: 'labels', team: 'teams', people: 'people' };
/** With less room than this for the menu and a choice beside it, a sheet takes them. */
const POP_ROOM = 560;
/** How long the window beside the menu and the sheet take to their new place or size, and a new list to show. */
const GLIDE_MS = 160;
const SHEET_MS = 200;
const LIST_MS = 100;
/** The rows a list is taken to have before one was seen. */
const ROWS = 5;
const EDGE = 8;
const GAP = 6;

const tree = (node) => mount(document, node);
const span = (cls, ...children) => make('span', { class: cls }, ...children);
const face = (name) => make('span', { class: 'ta-av', 'aria-hidden': 'true' }, initials(name));

/** The words and the mark of what a task has now, as the menu and the chips show it. */
export function presentOf(kind, subject) {
  const value = subject.value(kind);
  if (value === MIXED) return { words: 'Mixed', mark: () => glyph({ state: 'tasks', priority: 'flag', due: 'cal', assignee: 'person' }[kind] ?? 'tag', 17) };
  if (kind === 'state') return { words: value?.name ?? '', mark: () => tree(statusMark(value?.key ?? 'todo', 17)) };
  if (kind === 'remind') return { words: value === true ? 'Set' : '', mark: () => glyph('clock', 17) };
  if (kind === 'priority') return { words: PRIORITY_NAMES[value], unset: value === 0, mark: () => tree(priorityMark(value)) };
  if (kind === 'due') return { words: value === null ? 'None' : dayOf(value), unset: value === null, late: subject.late?.(value) === true, mark: () => glyph('cal', 17) };
  if (kind === 'assignee') return { words: value === null ? 'Nobody' : value.me ? 'Me' : value.name, unset: value === null, mark: () => (value === null ? glyph('person', 17) : face(value.name)) };
  if (kind === 'team') return { words: value?.name ?? 'Team', unset: !value, mark: () => glyph('team', 17) };
  const names = (value ?? []).map((label) => label.name);
  return { words: value === null ? '' : names.length === 0 ? 'None' : names.length === 1 ? names[0] : `${names[0]} +${names.length - 1}`, unset: names.length === 0, mark: () => glyph('tag', 17) };
}

/** A chip of a task or of a new one; `label` names one label of its own. */
export function chipNode(kind, subject, { label, cls = '' } = {}) {
  const { words, unset, late, mark } = presentOf(kind, subject);
  const shown = label ?? (unset && kind !== 'assignee' && kind !== 'team' ? KIND_NAMES[kind] : words);
  return make(
    'button',
    { type: 'button', class: ['ta-chip', cls, unset && label === undefined ? 'unset' : '', late ? 'late' : ''].filter(Boolean).join(' '), 'data-kind': kind, 'aria-haspopup': 'menu', 'aria-label': `${KIND_NAMES[kind]}: ${label ?? words}` },
    span('ta-ico', mark()),
    span('ta-grow', shown),
  );
}

const wait = (rows) => [make('div', { class: 'mloading rlist ta-wait', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...Array.from({ length: rows }, () => span('msk')))];
const retryButton = () => {
  const node = mount(document, reloadButton());
  node.setAttribute('data-retry', '');
  return node;
};
/** What stands in place of a choice: a read that failed can be asked again, a task that is gone only closed. */
const failure = ({ gone, limited, line }) => [
  make(
    'div',
    { class: 'ta-fail', role: 'alert' },
    make('p', {}, gone ? GONE_LINE : limited ? LIMIT_LINE : (line ?? 'Linear did not answer')),
    gone ? make('button', { type: 'button', class: 'mb sec', 'data-close': '' }, 'Close') : retryButton(),
  ),
];
const separator = () => make('div', { class: 'ta-sep', role: 'separator' });

/**
 * `moved()` follows every opening and closing. The sheet of a phone is one of the page's sheets, so Telegram's swipe
 * and the keyboard are seen to as for any of them.
 */
export function taskSurface({ root, reduced, webApp, moved }) {
  /** What is open, or null. */
  let open = null;
  const aim = menuAim({ panel: () => open?.panel, shown: () => open?.sub, exchange: (kind) => beside(kind) });
  /** How many rows the list of each kind had when last drawn, for the height of what stands in while one loads. */
  const rows = new Map();

  const room = () => finePointer() && (root.hasAttribute('data-side') || root.getBoundingClientRect().width >= POP_ROOM);

  /** One row of a choice: what it gives, its mark and whether it stands now. */
  const option = (value, { mark, name, second, on, late, box }) => {
    const sheet = open.mode === 'sheet';
    const role = box === 'check' ? 'menuitemcheckbox' : 'menuitemradio';
    const node = make(
      'button',
      { type: 'button', class: 'ta-item', role: sheet ? (role === 'menuitemradio' ? 'radio' : 'checkbox') : role, 'aria-checked': on ? 'true' : 'false', 'data-value': String(value), title: name },
      ...(box === undefined ? [span('ta-ico', mark)] : [span(`ta-box${box === 'radio' ? ' round' : ''}${on ? ' ticked' : ''}`, ...(on ? [glyph('tick', 14)] : []))]),
      span(second === undefined ? 'ta-grow' : 'ta-name', name),
      ...(second === undefined ? [] : [span(late ? 'ta-val late' : 'ta-val', second)]),
      ...(box === undefined ? [span('ta-tick', ...(on ? [glyph('tick', 15)] : []))] : []),
    );
    return node;
  };

  const dueOptions = (subject) => {
    const now = today();
    const held = subject.value('due');
    const due = held === MIXED ? undefined : held;
    const days = [
      ['sun', 'Today', now, `${weekday(now)} ${dayOf(now)}`],
      ['clock', 'Tomorrow', addDays(now, 1), `${weekday(addDays(now, 1))} ${dayOf(addDays(now, 1))}`],
      ['next-week', 'Next Monday', nextMonday(now), dayOf(nextMonday(now))],
    ];
    const own = Boolean(due) && !days.some(([, , day]) => day === due);
    const pick = option('pick', { mark: glyph('cal', 19), name: 'Pick a date', second: own ? dayOf(due) : '', on: own, late: own && subject.late?.(due) === true });
    // The field of the date lies over its row, so that a tap lands in the field and brings the phone's own calendar.
    const field = make('input', { type: 'date', class: 'ta-date', 'aria-label': 'Pick a date', ...(due ? { value: due } : {}) });
    const row = make('div', { class: 'ta-daterow', 'data-due': due ?? '' }, pick, field);
    pick.setAttribute('tabindex', '-1');
    field.addEventListener('click', () => {
      try {
        field.showPicker?.();
      } catch {
        // Older browsers open it by the tap itself.
      }
    });
    // A year half typed is no day.
    const take = () => field.value >= '2000-01-01' && choose('due', field.value);
    field.addEventListener('change', () => {
      if (!typed) take();
    });
    // A date typed by keys waits for Enter, so that a half typed day is never taken.
    let typed = false;
    field.addEventListener('keydown', (event) => {
      if (/^\d$/.test(event.key)) typed = true;
      else if (event.key === 'Enter') {
        event.preventDefault();
        take();
      }
    });
    field.addEventListener('pointerdown', () => (typed = false));
    return [
      ...days.map(([icon, name, day, words]) => option(day, { mark: glyph(icon, 19), name, second: words, on: due === day })),
      row,
      separator(),
      option('none', { mark: glyph('declined', 19), name: 'No deadline', on: due === null }),
    ];
  };

  /** When to remind: at once, tomorrow morning or a time of one's own, which goes only by its button. */
  const remindOptions = (subject) => {
    const own = [];
    if (subject.mayRemind()) {
      // The field stands open, so that the time is read before it is set; a phone's wheels change it as they turn.
      const field = make('input', { type: 'datetime-local', class: 'ta-date', 'aria-label': 'Pick a time' });
      const row = make('label', { class: 'ta-daterow ta-timerow', 'data-due': '' }, span('ta-ico', glyph('cal', 19)), field);
      const send = option('at', { mark: glyph('tick', 17), name: 'Set reminder' });
      const take = () => {
        if (field.value !== '') choose('remind', field.value);
      };
      field.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        take();
      });
      own.push(option('now', { mark: glyph('sun', 19), name: 'Now' }), option('tomorrow', { mark: glyph('clock', 19), name: 'Tomorrow 9:00' }), row, send);
    }
    if (subject.value('remind') === true) {
      if (own.length > 0) own.push(separator());
      own.push(option('takeback', { mark: glyph('declined', 19), name: 'Take back reminder' }));
    }
    return own;
  };

  /** The options of a kind for what is searched. */
  const optionsOf = (kind, subject, query) => {
    if (kind === 'priority') {
      const now = subject.value('priority');
      return [0, 1, 2, 3, 4].map((level) => option(level, { mark: tree(priorityMark(level, 17)), name: PRIORITY_NAMES[level], on: now === level }));
    }
    if (kind === 'due') return dueOptions(subject);
    if (kind === 'remind') return remindOptions(subject);
    const choices = subject.choices();
    const words = plain(query.trim()).split(/\s+/);
    const found = (name) => words.every((word) => plain(name).includes(word));
    if (kind === 'people') {
      const chosen = new Set(subject.value('people'));
      return choices.people.filter(({ name }) => found(name)).map((person) => option(person.id, { name: person.name, on: chosen.has(person.id), box: 'check' }));
    }
    if (kind === 'team') {
      const now = subject.value('team')?.id;
      return choices.teams.map((team) => option(team.id, { mark: glyph('team', 17), name: team.label, on: team.id === now }));
    }
    if (kind === 'state') {
      const now = subject.value('state');
      return choices.states.map((state) => option(state.id, { mark: tree(statusMark(state.key, 17)), name: state.name, on: state.id === now?.id }));
    }
    if (kind === 'assignee') {
      const now = subject.value('assignee');
      // Where the subject says who reads, as on a board, that person stands first.
      const me = (member) => member.id === subject.meId;
      const listed = choices.members.filter(({ name }) => found(name)).sort((a, b) => Number(me(b)) - Number(me(a)));
      return listed.map((member) => option(member.id, { mark: face(now?.me === true && now.id === member.id ? now.name : me(member) ? (subject.meName ?? member.name) : member.name), name: member.name, ...(me(member) ? { second: 'Me' } : {}), on: member.id === now?.id }));
    }
    const chosen = new Set((subject.value('labels') ?? []).map((label) => label.id));
    const shown = choices.labels.filter(({ name }) => found(name));
    const box = (label, how) => option(label.id, { name: label.name, on: chosen.has(label.id), box: how });
    const groups = new Map();
    for (const label of shown) if (label.group !== undefined) groups.set(label.group.id, [...(groups.get(label.group.id) ?? []), label]);
    return [
      ...shown.filter((label) => label.group === undefined).map((label) => box(label, 'check')),
      ...[...groups.values()].flatMap((labels) => [make('div', { class: 'ta-grouplabel' }, labels[0].group.name), ...labels.map((label) => box(label, labels[0].group.single === true ? 'radio' : 'check'))]),
    ];
  };

  /** How many a search would go through; only people and labels are searched. */
  const size = (kind, subject) => (['assignee', 'labels', 'people'].includes(kind) ? (subject.choices()?.[LISTED[kind]]?.length ?? 0) : 0);

  /** Draws one choice into `into`. The search field stays through a new drawing, so that typing goes on. */
  const fill = (into, kind) => {
    const { subject } = open;
    const choices = subject.choices();
    // Priority and deadline need nothing read; a new task knows its teams before the rest.
    const missing = kind in LISTED && choices?.[LISTED[kind]] === undefined;
    const searched = size(kind, subject) >= FIND_FROM;
    let find = into.querySelector('.ta-find');
    let list = into.querySelector('.ta-opts');
    // A list that takes the place of another, or of the grey lines, shows by a fade; what stands does not.
    const exchanged = into.firstElementChild !== null && (into.dataset.kind !== kind || (!missing && into.querySelector('.ta-wait') !== null));
    const show = () => exchanged && !reduced() && appear([...into.children], LIST_MS);
    if (list === null || into.dataset.kind !== kind || (find !== null) !== searched) {
      find = null;
      if (searched) {
        const field = make('input', { type: 'search', 'aria-label': kind === 'labels' ? 'Search labels' : 'Search people', placeholder: 'Search', maxlength: '100', autocomplete: 'off' });
        field.value = open.query;
        field.addEventListener('input', (event) => {
          event.stopPropagation();
          open.query = field.value;
          redraw();
        });
        find = make('label', { class: 'ta-find' }, glyph('search', 16), field);
      }
      list = make('div', { class: 'ta-opts' });
      into.dataset.kind = kind;
      into.setAttribute('data-kind', kind);
      into.replaceChildren(...(find === null ? [] : [find]), list);
      into.scrollTop = 0;
    }
    // Every choice of a task that is gone says so, the ones that need nothing read too.
    if (missing || choices?.gone === true) {
      list.replaceChildren(...(choices?.failed === true ? failure(choices) : wait(rows.get(kind) || ROWS)));
      return show();
    }
    const options = optionsOf(kind, subject, find === null ? '' : open.query);
    // The first that fits is what Enter takes.
    if (find !== null && open.query.trim() !== '') options.find((node) => node.dataset.value !== undefined)?.classList.add('on');
    const date = list.querySelector('.ta-daterow');
    if (date === null) list.replaceChildren(...(options.length === 0 ? [make('p', { class: 'ta-none' }, 'Nothing found')] : options));
    else redrawAround(list, date, options);
    if (open.query === '') rows.set(kind, options.length + (find === null ? 0 : 1));
    show();
  };

  /**
   * Draws the deadlines anew around the row of the date field, which stays in place as the search field does: a half
   * typed date lives in the field.
   */
  const redrawAround = (list, date, options) => {
    const at = options.findIndex((node) => node.classList.contains('ta-daterow'));
    for (const node of [...list.children]) if (node !== date) node.remove();
    for (const node of options.slice(0, at)) list.insertBefore(node, date);
    list.append(...options.slice(at + 1));
    date.firstElementChild.remove();
    date.insertBefore(options[at].firstElementChild, date.firstElementChild);
    // The field is written only for a deadline that changed meanwhile, as writing clears what is half typed.
    if (date.dataset.due === options[at].dataset.due) return;
    date.dataset.due = options[at].dataset.due;
    date.lastElementChild.value = date.dataset.due;
  };

  const entry = (kind) => {
    const { words, late, mark } = presentOf(kind, open.subject);
    return make(
      'button',
      { type: 'button', class: open.sub === kind ? 'ta-item on' : 'ta-item', role: 'menuitem', 'data-kind': kind, 'data-shows': JSON.stringify([open.subject.value(kind), late === true]), ...(open.mode === 'pop' ? { 'aria-haspopup': 'menu', 'aria-expanded': open.sub === kind ? 'true' : 'false' } : {}) },
      span('ta-ico', mark()),
      span('ta-name', KIND_NAMES[kind]),
      span(late ? 'ta-val late' : 'ta-val', words),
      ...hint(LETTER_OF[kind]),
      tree({ tag: 'svg', attrs: { class: 'ta-go', width: '14', height: '14', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, children: [{ tag: 'use', attrs: { href: '#i-chevron' } }] }),
    );
  };

  /** The letter that picks an entry, shown where the menu of a board stands beside its card. */
  const hint = (letter) => (open.subject.keys === true && open.mode === 'pop' && letter !== undefined ? [make('kbd', { class: 'ta-kbd', 'aria-hidden': 'true' }, letter)] : []);
  const extra = ({ icon, name, danger, key }, at) => make('button', { type: 'button', class: danger ? 'ta-item del' : 'ta-item', role: 'menuitem', 'data-run': String(at), 'data-shows': `${icon} ${name}` }, span('ta-ico', glyph(icon, 17)), span('ta-grow', name), ...hint(key ?? ICON_LETTER[icon]));

  // What cannot be taken for granted stands apart, behind a line of its own.
  const menuNodes = () => {
    // Beside a window the menu of a task that is gone says so itself, with nothing left to pick.
    if (open.mode === 'pop' && open.subject.choices()?.gone === true) return failure({ gone: true });
    const facts = [...(open.subject.readOnly?.() === true ? [] : [...KINDS.map(entry), separator()]), ...(open.subject.reminds?.() === true ? [entry('remind')] : [])];
    const before = (open.subject.first?.() ?? []).map((one, at) => extra(one, `first-${at}`));
    return [...before, ...facts, ...open.subject.extras().flatMap((one, at) => (one.danger && facts.length + at > 0 ? [separator(), extra(one, at)] : [extra(one, at)]))];
  };

  /** The menu beside a window keeps its entries: only one that shows something new takes the place of its old self. */
  const drawMenu = () => {
    const now = menuNodes();
    const was = [...open.menu.children];
    if (was.length !== now.length) return open.menu.replaceChildren(...now);
    now.forEach((node, at) => {
      if (node.getAttribute('data-shows') === was[at].getAttribute('data-shows')) return;
      open.menu.insertBefore(node, was[at]);
      was[at].remove();
    });
    for (const node of open.menu.children) {
      if (node.dataset.kind === undefined) continue;
      node.classList.toggle('on', node.dataset.kind === open.sub);
      node.setAttribute('aria-expanded', String(node.dataset.kind === open.sub));
    }
  };

  /** The control of the focus, to find its new node after a drawing. */
  const held = () => {
    const at = document.activeElement;
    if (open === null || at === null || !open.holder.contains(at)) return null;
    const { kind, value, run } = at.dataset;
    if (at.getAttribute('type') === 'search') return null;
    return { inSub: at.closest('.ta-sub') !== null, kind, value, run, date: at.classList.contains('ta-date'), retry: at.hasAttribute('data-retry') };
  };
  const refocus = (mark) => {
    if (mark === null) return;
    const within = mark.inSub && open.panel !== undefined ? open.panel : open.holder;
    // The reload button of a failed read has no kind or value of its own to be told by.
    const alone = mark.retry ? '[data-retry]' : mark.date ? '.ta-date' : null;
    const found = alone !== null ? within.querySelector(alone) : [...within.querySelectorAll('button')].find((node) => node.dataset.kind === mark.kind && node.dataset.value === mark.value && node.dataset.run === mark.run);
    // Focusing what has the focus already would end what is being typed into a date field.
    if (found !== document.activeElement) found?.focus({ preventScroll: true });
  };

  /** Puts the menu at the pointer and the choice beside its entry; both turn back from an edge they would cross. */
  const place = () => {
    if (open?.mode !== 'pop') return;
    const frame = root.getBoundingClientRect();
    const [width, height] = [frame.width, frame.height];
    const at = (node, left, top) => {
      node.style.left = `${Math.round(left)}px`;
      node.style.top = `${Math.round(top)}px`;
    };
    const within = (value, size, most) => Math.max(EDGE, Math.min(value, most - size - EDGE));
    const { menu, panel } = open;
    if (menu !== undefined) {
      const x = open.point.x - frame.left;
      const y = open.point.y - frame.top;
      const [w, h] = [menu.offsetWidth, menu.offsetHeight];
      at(menu, within(x + w + EDGE > width ? x - w : x, w, width), within(y + h + EDGE > height ? y - h : y, h, height));
    }
    if (panel === undefined) return;
    const [w, h] = [panel.offsetWidth, panel.offsetHeight];
    if (menu === undefined) {
      const { chip } = open;
      const under = chip.bottom - frame.top + GAP;
      // The side of the chip it opened on stays while it is open.
      open.above ??= under + h + EDGE > height;
      at(panel, within(chip.left - frame.left, w, width), within(open.above ? chip.top - frame.top - GAP - h : under, h, height));
      return;
    }
    const box = menu.getBoundingClientRect();
    const left = box.left - frame.left;
    const right = left + menu.offsetWidth + GAP;
    const row = [...menu.querySelectorAll('.ta-item')].find((node) => node.dataset.kind === open.sub);
    const leftward = right + w + EDGE > width;
    // It first comes in from the side of the menu.
    panel.style.setProperty('--from', leftward ? '4px' : '-4px');
    at(panel, leftward ? within(left - w - GAP, w, width) : right, within(row.getBoundingClientRect().top - frame.top - GAP, h, height));
  };

  const redraw = () => {
    if (open === null) return;
    const mark = held();
    if (open.mode === 'sheet') {
      // What is drawn for the first time comes in with the sheet.
      const turned = open.drawn !== undefined && open.drawn !== open.view;
      const land = glide(open.frame.sheet, ['height'], SHEET_MS, reduced() || open.drawn === undefined);
      open.drawn = open.view;
      const choice = open.view !== 'menu';
      const title = choice ? KIND_NAMES[open.view] : open.subject.title();
      const heading = open.frame.sheet.querySelector('h2');
      heading.textContent = title;
      open.frame.sheet.setAttribute('aria-label', title);
      open.frame.sheet.classList.toggle('taskhead', !choice);
      open.frame.sheet.classList.toggle('choice', choice);
      open.way.hidden = !choice || open.direct;
      if (choice) fill(open.body, open.view);
      else {
        open.body.dataset.kind = '';
        open.body.setAttribute('role', 'menu');
        open.body.replaceChildren(...menuNodes());
      }
      if (choice) open.body.removeAttribute('role');
      // A choice fades its own list in.
      if (turned && !reduced()) appear([heading, ...(choice ? [] : open.body.children)], LIST_MS);
      land();
    } else {
      const gone = open.menu !== undefined && open.subject.choices()?.gone === true;
      const inside = gone && open.holder.contains(document.activeElement);
      if (gone && open.panel !== undefined) {
        aim.drop();
        takeOff(open.panel);
        open.panel = undefined;
        open.sub = null;
      }
      if (open.menu !== undefined) drawMenu();
      if (inside) open.menu.querySelector('[data-close]')?.focus({ preventScroll: true });
      const land = glide(open.panel, ['left', 'top', 'height'], GLIDE_MS, reduced());
      if (open.panel !== undefined) {
        open.panel.setAttribute('aria-label', KIND_NAMES[open.sub]);
        fill(open.panel, open.sub);
      }
      place();
      land();
    }
    refocus(mark);
  };

  /** Shows the choice of `kind` beside the menu, or none. The window that stands takes the next one in its place. */
  const beside = (kind) => {
    aim.drop();
    if (open === null || open.sub === kind) return;
    // The keys stay in the menu as what held them goes.
    if (open.panel?.contains(document.activeElement)) open.menu.focus({ preventScroll: true });
    open.sub = kind;
    open.query = '';
    if (kind === null) {
      takeOff(open.panel);
      open.panel = undefined;
    } else if (open.panel === undefined) {
      open.panel = make('div', { class: 'ta-sub', role: 'menu', tabindex: '-1' });
      open.holder.append(open.panel);
    }
    redraw();
  };

  /** Where the focus goes in a choice that opens by the keyboard: the search, else what stands now, else the first. */
  const enter = (within) => {
    const options = [...within.querySelectorAll('button, input')].filter((node) => node.getAttribute('tabindex') !== '-1');
    (within.querySelector('.ta-find input') ?? options.find((node) => node.getAttribute('aria-checked') === 'true') ?? options[0] ?? within).focus({ preventScroll: true });
  };

  const close = ({ exit, back = true } = {}) => {
    if (open === null) return;
    const was = open;
    open = null;
    aim.drop();
    if (was.mode === 'sheet') was.frame.leave(exit);
    else {
      takeOff(was.holder);
      spendTap(root);
    }
    was.under.inert = false;
    moved();
    if (back) was.back();
  };

  /** Takes what was picked; labels and people stay open for the next tick, everything else is done with it. */
  function choose(kind, value, keyboard) {
    if (open === null) return;
    const { subject } = open;
    if (kind === 'people') {
      subject.pick('people', value);
      redraw();
      return;
    }
    if (kind === 'labels') {
      const available = subject.choices().labels;
      const label = available.find((one) => one.id === value);
      const now = subject.value('labels') ?? [];
      const others = now.filter((one) => one.id !== value);
      const next =
        others.length < now.length
          ? others
          : [...others.filter((one) => label.group?.single !== true || available.find((found) => found.id === one.id)?.group?.id !== label.group.id), { id: label.id, name: label.name }];
      subject.pick('labels', next);
      redraw();
      return;
    }
    close();
    subject.pick(kind, value, keyboard);
  }

  const press = (event) => {
    const button = event.target.closest('button, input');
    if (button === null) return;
    if (button.hasAttribute('data-retry')) {
      const { subject } = open;
      void reloading(button, () => subject.load({ again: true }), () => (open?.holder ?? open?.frame?.sheet)?.querySelector('[data-retry], [data-value], input')?.focus({ preventScroll: true }));
      return;
    }
    if (button === open.way) {
      back();
      return;
    }
    if (button.hasAttribute('data-close')) {
      close();
      return;
    }
    const { kind, value, run } = button.dataset;
    if (run !== undefined) {
      const chosen = run.startsWith('first-') ? open.subject.first()[Number(run.slice(6))] : open.subject.extras()[Number(run)];
      close({ back: chosen.returns !== false });
      chosen.run();
      return;
    }
    if (kind !== undefined) {
      if (open.mode === 'sheet') {
        open.view = kind;
        open.query = '';
        redraw();
        open.frame.sheet.focus({ preventScroll: true });
        return;
      }
      beside(kind);
      if (event.detail === 0) enter(open.panel);
      return;
    }
    if (value === undefined) return;
    const at = button.closest('.ta-sub')?.dataset.kind ?? (open.mode === 'sheet' ? open.view : open.sub);
    // The date is picked in its own field.
    if (at === 'due' && value === 'pick') return;
    if (at === 'remind' && value === 'at') {
      const field = button.closest('.ta-opts').querySelector('.ta-date');
      if (field.value !== '') choose('remind', field.value, event.detail === 0);
      return;
    }
    choose(at, at === 'priority' ? Number(value) : value === 'none' ? null : value, event.detail === 0);
  };

  /** One step back: from a choice to the menu, else away. */
  function back() {
    if (open === null) return;
    if (open.mode === 'sheet') {
      if (open.view === 'menu' || open.direct) return close();
      const from = open.view;
      open.view = 'menu';
      redraw();
      open.body.querySelector(`[data-kind="${from}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (open.sub === null || open.direct) return close();
    const from = open.sub;
    beside(null);
    open.menu.querySelector(`[data-kind="${from}"]`)?.focus({ preventScroll: true });
  }

  /** While the search field has the keys, the first match is marked as what Enter takes; else the focus says where one is. */
  const markMatch = (panel, typing) => {
    for (const node of panel.querySelectorAll('.ta-item')) if (node.dataset.value !== undefined) node.classList.remove('on');
    if (typing && open.query.trim() !== '') panel.querySelector('[data-value]')?.classList.add('on');
  };

  /** Arrows, Home, End and Enter inside the menu and the choice beside it, or in the sheet. */
  const keys = (event) => {
    // Escape, taken on its way down, has closed the menu already.
    if (open === null) return;
    const sheet = open.mode === 'sheet';
    const at = document.activeElement;
    // The page holds Tab inside a sheet.
    if (event.key === 'Tab') {
      if (sheet) return;
      event.preventDefault();
      close();
      return;
    }
    const inSub = open.panel !== undefined && open.panel.contains(at);
    const panel = sheet ? open.body : inSub ? open.panel : (open.menu ?? open.panel);
    const items = [...panel.querySelectorAll('button, input')].filter((node) => node.getAttribute('tabindex') !== '-1');
    const typing = at?.getAttribute?.('type') === 'search';
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      // In a date field the arrows count the date up and down.
      if (at?.getAttribute?.('type') === 'date' && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && event.altKey) return;
      if (typing && (event.key === 'Home' || event.key === 'End')) return;
      event.preventDefault();
      const from = items.indexOf(at);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : from < 0 ? (step > 0 ? 0 : items.length - 1) : (from + step + items.length) % items.length;
      items[next]?.focus({ preventScroll: true });
      if (items[next] !== undefined) markMatch(panel, items[next].getAttribute('type') === 'search');
    } else if (open.subject.keys === true && !sheet && !inSub && !typing && !event.metaKey && !event.ctrlKey) {
      // In the menu of a board a letter picks its entry, as on the card under the menu.
      const letter = event.key === 'Backspace' || event.key === 'Delete' ? '⌫' : /^[a-z]$/i.test(event.key) ? event.key.toUpperCase() : /^Key[A-Z]$/.test(event.code ?? '') ? event.code.slice(3) : null;
      const entry_ = letter === null ? undefined : [...panel.querySelectorAll('.ta-item')].find((node) => node.querySelector('.ta-kbd')?.textContent === letter);
      if (entry_ !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        entry_.click();
        return;
      }
      if (event.key === 'ArrowRight' && at?.dataset?.kind !== undefined) {
        event.preventDefault();
        beside(at.dataset.kind);
        enter(open.panel);
      }
    } else if (event.key === 'ArrowRight' && !sheet && !inSub && at?.dataset?.kind !== undefined) {
      event.preventDefault();
      beside(at.dataset.kind);
      enter(open.panel);
    } else if (event.key === 'ArrowLeft' && inSub && !open.direct && (!typing || at.selectionStart === 0)) {
      event.preventDefault();
      back();
    } else if (event.key === 'Enter' && typing) {
      event.preventDefault();
      const first = panel.querySelector('[data-value]');
      if (first !== null) choose(panel.dataset.kind, first.dataset.value, true);
    }
  };

  /**
   * `subject` is the task or the draft of a new one. `kind` opens that choice alone, from the chip `anchor`; else the
   * whole menu, at `point` where there is room. `under` is taken out of reach meanwhile and `back()` gives the focus
   * back. `keyboard` puts the focus on the first entry.
   */
  const show = ({ subject, kind = null, point = null, anchor = null, under, back: returns, keyboard = false }) => {
    close({ back: false });
    const mode = room() ? 'pop' : 'sheet';
    // The chips are drawn anew while the window stands under one, so where that one was is kept.
    open = { subject, mode, under, back: returns, direct: kind !== null, view: kind ?? 'menu', sub: null, query: '', point, chip: anchor?.getBoundingClientRect() };
    under.inert = true;
    if (mode === 'sheet') {
      const body = make('div', { class: 'ta-list' });
      const way = make('button', { type: 'button', class: 'ta-way', 'aria-label': 'Back' }, glyph('back', 20));
      const frame = sheetFrame({ root, title: '', content: body, reduced, webApp, cls: 'ta-sheet', close: (exit) => close({ exit }) });
      const head = frame.sheet.querySelector('.sh-h');
      head.insertBefore(way, head.firstElementChild);
      frame.sheet.addEventListener('click', press);
      frame.sheet.addEventListener('keydown', keys);
      Object.assign(open, { frame, body, way, holder: frame.sheet });
      redraw();
      moved();
      frame.sheet.focus({ preventScroll: true });
      return;
    }
    const layer = make('div', { class: 'ta-layer' });
    layer.addEventListener('pointerdown', (event) => event.stopPropagation());
    layer.addEventListener('click', (event) => {
      event.stopPropagation();
      if (event.target === layer) close();
      else press(event);
    });
    layer.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (event.target === layer) close();
    });
    layer.addEventListener('keydown', keys);
    layer.addEventListener('pointermove', aim.move);
    open.holder = layer;
    if (kind === null) {
      open.menu = make('div', { class: 'ta-menu', role: 'menu', 'aria-label': subject.label?.() ?? 'Task', tabindex: '-1' });
      layer.append(open.menu);
    } else {
      open.sub = kind;
      open.panel = make('div', { class: 'ta-sub', role: 'menu', tabindex: '-1' });
      layer.append(open.panel);
    }
    root.append(layer);
    redraw();
    moved();
    if (kind !== null) enter(open.panel);
    else if (keyboard) open.menu.querySelector('.ta-item')?.focus({ preventScroll: true });
    else open.menu.focus({ preventScroll: true });
  };

  // What stood at the pointer has no place in a window of another size.
  globalThis.addEventListener?.('resize', () => {
    if (open?.mode === 'pop') close();
  });

  return {
    /** The ids of the tasks the menu or the choice that is up is about; none while nothing is up. */
    about: () => (open === null ? [] : (open.subject.ids ?? [open.subject.id]).filter((id) => id !== undefined)),
    open: show,
    close,
    back,
    redraw,
    isOpen: () => open !== null,
    /** What the open menu or choice is about. */
    subject: () => open?.subject ?? null,
    /** How high the sheet covers the page from below; 0 for the menu at the pointer and while nothing is open. */
    covers: () => (open?.mode === 'sheet' ? open.frame.sheet.offsetHeight : 0),
    /** The controls of the sheet, for the page to hold Tab inside; the menu at the pointer sees to Tab itself. */
    stops: () => (open?.mode === 'sheet' ? open.frame.stops() : null),
  };
}
