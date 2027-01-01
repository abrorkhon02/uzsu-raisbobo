// The Routines page, the work Rais does at a set time, and the Reminders page, what Rais tells the person to do. Each
// row has a switch and opens a sheet. The pages slide over the chat like Memory. Names and texts reach them only as text
// nodes and labels, and nothing of them is stored or logged. All days and times are Berlin's.

import { el, icon, reloadButton, reloading } from './common.js?v=4c34d4c7f64a';
import { arrival } from './feedbackShared.js?v=d1b6d7fa44f7';
import { mount } from './markdown.js?v=2406815bce6b';
import { CALM_MS, CURVE } from './motion.js?v=ffc0f527e727';

const IN_MS = 320;
const OUT_MS = 240;
/** How far the chat underneath gives way, as a share of the width, and how much it darkens: as for a thread. */
const UNDER = 0.24;
const SHADED = 'brightness(.6)';

const NOT_SAVED = 'Couldn’t save. Try again.';
const PASSED = 'Its time has passed';
const DELETE_FAILED = 'Couldn’t delete. Try again.';

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const BERLIN = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** A time as a line says it: "9:00" for "09:00". */
export const clockOf = (time) => String(time).replace(/^0(?=\d:)/, '');

/** An instant as Berlin reads it; null for what is none. */
export function berlin(iso) {
  const date = new Date(typeof iso === 'string' ? iso : Number.NaN);
  if (Number.isNaN(date.getTime())) return null;
  const part = Object.fromEntries(BERLIN.formatToParts(date).map(({ type, value }) => [type, value]));
  return { day: `${part.day} ${part.month}`, weekday: part.weekday, time: clockOf(`${part.hour}:${part.minute}`) };
}

/** "Daily", "Weekdays", else the days by name; 1 is Monday. */
function daysOf(days) {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 7) return 'Daily';
  if (sorted.join() === '1,2,3,4,5') return 'Weekdays';
  return sorted.map((day) => DAY_NAMES[day - 1]).join(', ');
}

/** "Daily 9:00" */
export const whenOf = (days, time) => `${daysOf(days)} ${clockOf(time)}`;

/** When it comes, then when it comes next, or why it does not. */
function lineOf(when, next, on, still = 'off') {
  const due = berlin(next);
  const tail = on ? (due === null ? null : `next ${due.day}`) : still;
  return [when, tail].filter((part) => part !== null && part !== '').join(' · ');
}

function reminderWhen({ repeat, at }) {
  const due = berlin(at);
  if (due === null) return '';
  if (repeat === 'weekly') return `${due.weekday} ${due.time}`;
  return repeat === 'daily' ? `Daily ${due.time}` : `${due.day} ${due.time}`;
}

/** One that comes once has its day in front already. */
const reminderLine = (reminder, on) => lineOf(reminderWhen(reminder), reminder.repeat === 'none' ? null : reminder.next, on);

const routineName = ({ kind, title, skill }) => (kind === 'brief' ? 'Morning brief' : kind === 'skill' ? `/${skill.name}` : title);

const button = (cls, act, children, attrs = {}) => el('button', { class: cls, type: 'button', 'data-action': act, ...attrs }, ...children);

const contentsOf = (row) => [
  el('span', { class: 'rtile', 'aria-hidden': 'true' }, icon(row.glyph, 18, '2')),
  el(
    'span',
    { class: 'rtext' },
    el('span', { class: 'rname' }, row.name),
    el('span', { class: row.warn === true ? 'rline warn' : 'rline' }, ...(row.warn === true ? [icon('warn', 14, '2')] : []), el('span', null, row.line)),
  ),
];

const rowTree = (row) =>
  el(
    'div',
    { class: row.on ? 'rrow' : 'rrow off' },
    button('ropen', 'rt-open', contentsOf(row), { 'data-id': row.key }),
    button('swbtn', 'rt-switch', [el('span', { class: 'sw', 'aria-hidden': 'true' })], { 'data-id': row.key, role: 'switch', 'aria-checked': String(row.on), 'aria-label': row.name }),
  );

const skeleton = () =>
  el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2, 3].map(() => el('span', { class: 'msk' })));

/**
 * A page of switchable rows. `spec` says what it lists: its `read` call and the items `itemsOf` finds in the reply, the
 * `row` of one, the `flip` call of its switch, and its words. The rest is as for `routinesPage`.
 */
function listPage(spec, { root, behind, home, reduced, toast, write, opened, moved, focusElse }) {
  const make = (tree) => mount(document, tree);
  const page = make(el('section', { class: `rtpage ${spec.cls}`, 'aria-labelledby': `${spec.cls}-title` }));
  page.hidden = true;
  page.append(make(el('header', { class: 'mhead' }, button('mback', 'rt-back', [icon('back'), el('span', null, 'Chat')]), el('h2', { id: `${spec.cls}-title` }, spec.title))), make(el('div', { class: 'mbody' })));
  root.append(page);
  // Holds the focus while it slides in.
  page.setAttribute('tabindex', '-1');
  const title = page.querySelector('h2');
  // Focused when the page comes in, and left out of Tab's round.
  title.setAttribute('tabindex', '-1');
  const body = page.querySelector('.mbody');
  const back = page.querySelector('.mback span');

  const state = { open: false, load: 'loading', data: null, adds: true };
  /** Switches pressed and not yet answered: what each shows, and which press that was. */
  const wanted = new Map();
  /** Rows whose delete waits for its undo to run out. */
  const taken = new Set();
  let presses = 0;
  let reads = 0;
  /** Counts the openings, so that what an earlier one started does not land on a later one. */
  let visit = 0;
  /** Writes go one after the other, so that the last press is the one that stands; a read waits for them. */
  let writes = Promise.resolve();
  /** What is drawn: the rows are only drawn anew when others stand there, so that a switch keeps its motion. */
  let shape = '';
  /** The row whose sheet was opened. */
  let pressed = null;
  /** Whether the page has arrived. */
  let there = () => true;

  const control = (act, key) => [...body.querySelectorAll(`[data-action="${act}"]`)].find((node) => node.dataset.id === key);

  const patch = (row) => {
    const open = control('rt-open', row.key);
    const toggle = control('rt-switch', row.key);
    open.parentNode.setAttribute('class', row.on ? 'rrow' : 'rrow off');
    open.replaceChildren(...contentsOf(row).map(make));
    toggle.setAttribute('aria-checked', String(row.on));
    toggle.setAttribute('aria-label', row.name);
  };

  const newTree = (cls) => button(cls, 'rt-new', [icon('plus', 20, '2'), el('span', null, spec.add)]);

  const treesOf = (view, rows) => {
    const add = (cls) => (state.adds ? [newTree(cls)] : []);
    if (view === 'loading') return [skeleton()];
    if (view === 'failed') return [el('div', { class: 'mcenter' }, el('p', null, spec.failed), reloadButton({ 'data-action': 'rt-retry' }))];
    if (view === 'empty') return [el('div', { class: 'rempty' }, el('p', null, spec.none), ...add('mb sec'))];
    return [el('div', { class: 'rlist' }, ...rows.map(rowTree)), ...add('swrow rnew')];
  };

  const rowsNow = () =>
    state.load !== 'ready' ? [] : state.data.filter((item) => !taken.has(item.id)).map((item) => spec.row(item, wanted.get(item.id)?.on ?? item.on));

  const edges = () => {
    page.classList.toggle('scrolled', body.scrollTop > 0);
    body.classList.toggle('below', body.scrollHeight - body.scrollTop - body.clientHeight > 1);
  };

  const draw = () => {
    if (!state.open) return;
    const rows = rowsNow();
    const view = state.load !== 'ready' ? state.load : rows.length === 0 ? 'empty' : 'list';
    const next = JSON.stringify([view, rows.map((row) => row.key)]);
    if (next === shape) return rows.forEach(patch);
    shape = next;
    const active = document.activeElement;
    const held = body.contains(active) ? { act: active.dataset.action, key: active.dataset.id } : null;
    const top = body.scrollTop;
    body.replaceChildren(...treesOf(view, rows).map(make));
    body.scrollTop = top;
    if (held !== null) (control(held.act, held.key) ?? title).focus({ preventScroll: true });
    edges();
  };

  /** Reads the list; a quiet read leaves what is shown when it fails. */
  const load = async ({ quiet = false } = {}) => {
    const mine = visit;
    reads += 1;
    const turn = reads;
    const reply = await writes.then(() => spec.read());
    if (mine !== visit || turn !== reads) return;
    const items = reply.status === 200 ? spec.itemsOf(reply.body) : null;
    if (items !== null) Object.assign(state, { load: 'ready', data: items, adds: spec.adds?.(reply.body) ?? true });
    else if (!quiet || state.load !== 'ready') state.load = 'failed';
    draw();
  };

  const itemOf = (key) => state.data?.find((item) => item.id === key);

  const flip = async (key) => {
    const item = itemOf(key);
    if (item === undefined) return;
    const on = !(wanted.get(key)?.on ?? item.on);
    presses += 1;
    const press = presses;
    wanted.set(key, { on, press });
    draw();
    const sent = writes.then(() => spec.flip(key, on));
    writes = sent;
    const reply = await sent;
    const answer = reply.status === 200 ? reply.body?.state : undefined;
    // The newest read may be another object by now.
    const now = itemOf(key);
    if (answer === 'ok' && now !== undefined) Object.assign(now, { on }, on ? { paused: false } : {});
    // Deleted elsewhere: its row goes.
    if (answer === 'gone' && now !== undefined) state.data = state.data.filter((other) => other !== now);
    // A later press on the same switch decides what it shows. A page closed since then has forgotten the press.
    const latest = wanted.get(key);
    if (latest !== undefined && latest.press !== press) return;
    wanted.delete(key);
    draw();
    if (answer !== 'ok') toast.tell({ full: spec.full, gone: spec.gone, passed: PASSED }[answer] ?? NOT_SAVED);
    // What the server holds, also after a call whose answer never came.
    if (state.open) void load({ quiet: true });
  };

  /** Slides the page in or out over the chat, as a thread does; calm under reduced motion. */
  const slide = (coming) => {
    const turn = visit;
    const done = () => {
      if (turn === visit && !state.open) page.hidden = true;
    };
    if (typeof page.animate !== 'function') return done();
    page.getAnimations?.().forEach((running) => running.cancel());
    const calm = reduced();
    const timing = { duration: calm ? CALM_MS : coming ? IN_MS : OUT_MS, easing: CURVE };
    const away = calm ? { opacity: 0 } : { transform: 'translateX(100%)' };
    const here = calm ? { opacity: 1 } : { transform: 'none' };
    const running = page.animate(coming ? [away, here] : [here, away], { ...timing, fill: coming ? 'backwards' : 'forwards' });
    running.onfinish = () => {
      done();
      running.cancel();
    };
    if (calm) return running;
    const under = { transform: `translateX(-${UNDER * 100}%)`, filter: SHADED };
    const flat = { transform: 'none', filter: 'none' };
    for (const node of behind) node.animate(coming ? [flat, under] : [under, flat], timing);
    return running;
  };

  const open = () => {
    if (state.open) return;
    opened();
    visit += 1;
    wanted.clear();
    pressed = null;
    shape = '';
    Object.assign(state, { open: true, load: 'loading', data: null });
    back.textContent = home();
    page.hidden = false;
    page.inert = false;
    draw();
    body.scrollTop = 0;
    const run = slide(true);
    moved();
    there = arrival(page, run, title);
    void load();
  };

  const close = ({ refocus = true } = {}) => {
    if (!state.open) return;
    visit += 1;
    state.open = false;
    page.inert = true;
    slide(false);
    moved();
    if (refocus) focusElse();
  };

  /** Back to the row the sheet was opened from. */
  const refocus = () => (control('rt-open', pressed) ?? title).focus({ preventScroll: true });
  const reread = async (id) => {
    if (!state.open) return;
    await load({ quiet: true });
    if (typeof id === 'string' && state.open) (control('rt-open', id) ?? title).focus({ preventScroll: true });
  };

  page.addEventListener('click', (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    const name = target?.dataset.action;
    if (name === 'rt-back') close();
    else if (!there()) return;
    else if (name === 'rt-switch') void flip(target.dataset.id);
    else if (name === 'rt-open') {
      const item = itemOf(target.dataset.id);
      if (item === undefined) return;
      pressed = item.id;
      spec.press(item, { refocus, row: spec.row(item, item.on), taken, redraw: draw, reread });
    } else if (name === 'rt-new') spec.fresh({ refocus: () => body.querySelector('[data-action="rt-new"]')?.focus({ preventScroll: true }), close, write });
    else if (name === 'rt-retry') void reloading(target, () => load(), () => title.focus({ preventScroll: true }));
  });
  body.addEventListener('scroll', edges);

  return {
    open,
    close,
    isOpen: () => state.open,
    /** Reads the list again after something in it was changed or deleted elsewhere. */
    reread,
    /** A sheet lies over the page, which then takes no part. */
    cover: (covered) => {
      if (state.open) page.inert = covered;
    },
    /** For Telegram's Back and Escape. */
    layers: [{ open: () => state.open, close: () => close() }],
  };
}

/** A routine as its row shows it. */
function routineRow(item, on) {
  const warn = !on && item.paused === true;
  return {
    key: item.id,
    name: routineName(item),
    glyph: { brief: 'sun', skill: 'bolt' }[item.kind] ?? 'clock',
    on,
    warn,
    line: lineOf(whenOf(item.days, item.time), item.next, on, warn ? 'paused' : 'off'),
  };
}

const isRoutine = (item) => typeof item?.id === 'string' && typeof item.time === 'string' && Array.isArray(item.days) && (item.kind === 'skill' ? typeof item.skill?.name === 'string' : item.kind === 'brief' || typeof item.title === 'string');

/**
 * `api.routine(action, body)` is the call; `behind` what the pages slide over; `toast` the app's one toast, with its
 * `tell` and `offer`. `opened()` runs before the page comes in, `moved()` after it opened or closed, `focusElse()` after
 * it left. `sheet` is the routine's form, `fresh` what a new one starts from.
 */
export function routinesPage({ api, sheet, fresh, full, gone, planned, ...options }) {
  return listPage(
    {
      cls: 'rnpage',
      title: 'Routines',
      add: 'New routine',
      none: 'No routines yet',
      failed: 'Couldn’t load routines',
      full,
      gone,
      read: () => api.routine('routines', {}),
      itemsOf: (body) => (Array.isArray(body?.routines) ? body.routines.filter(isRoutine) : null),
      // Whoever plans no routines gets no way to add one.
      adds: (body) => {
        planned?.(body);
        return body.mayPlan !== false;
      },
      row: routineRow,
      flip: (id, on) => api.routine('routine_switch', { id, on }),
      press: (item, { refocus }) => sheet().open(item, { bin: item.kind !== 'brief', back: refocus }),
      fresh: ({ refocus }) => sheet().open(fresh, { back: refocus }),
    },
    options,
  );
}

/**
 * The person's private reminders. `write(words)` puts a sentence start into the field. A deleted one is only deleted
 * once the offer to undo it has run out.
 */
export function remindersPage({ api, sheet, gone, ...options }) {
  const { toast } = options;
  return listPage(
    {
      cls: 'rmpage',
      title: 'Reminders',
      add: 'New reminder',
      none: 'No reminders yet',
      failed: 'Couldn’t load reminders',
      full: 'Too many reminders are on',
      gone,
      read: () => api.routine('reminders', {}),
      itemsOf: (body) => (Array.isArray(body?.reminders) ? body.reminders.filter((item) => typeof item?.id === 'string' && typeof item.text === 'string') : null),
      row: (item, on) => ({ key: item.id, name: item.text, glyph: 'bell', on, line: reminderLine(item, on) }),
      flip: (id, on) => api.routine('reminder_switch', { id, on }),
      press: (item, { refocus, row, taken, redraw, reread }) =>
        sheet().openReminder(
          { text: item.text, line: row.line },
          {
            back: refocus,
            remove: (byKey) => {
              taken.add(item.id);
              redraw();
              const restore = () => {
                taken.delete(item.id);
                redraw();
              };
              const offer = {
                words: 'Reminder deleted',
                undo: (byKey) => {
                  restore();
                  if (byKey) refocus();
                },
                commit: async (keepalive) => {
                  const reply = await api.routine('reminder_delete', { id: item.id }, keepalive);
                  if (reply.status !== 200) {
                    restore();
                    return toast.tell(DELETE_FAILED);
                  }
                  reread();
                },
              };
              toast.offer(offer, byKey);
            },
          },
        ),
      fresh: ({ close, write }) => {
        close({ refocus: false });
        write('Remind me every ');
      },
    },
    options,
  );
}
