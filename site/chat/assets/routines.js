// The Routines page: what comes to the person by itself, each with a switch. The daily brief, the skills that run at
// set times and the reminders. It slides over the chat like Memory. Names and texts reach the page only as text nodes
// and labels, and nothing of them is stored or logged. All days and times are Berlin's.

import { el, icon } from './common.js?v=98a0073fd3a5';
import { mount } from './markdown.js?v=4a4feb8aeece';
import { CALM_MS, CURVE } from './motion.js?v=22ceab49f190';

const IN_MS = 320;
const OUT_MS = 240;
/** How far the chat underneath gives way, as a share of the width, and how much it darkens: as for a thread. */
const UNDER = 0.24;
const SHADED = 'brightness(.6)';

const NOT_SAVED = 'Couldn’t save. Try again.';
const GONE = 'Already deleted';
const PASSED = 'Its time has passed';
const FAILED = 'That did not work. Try again.';
const FULL = { skill: 'Three routines can run at once', reminder: 'Too many reminders are on' };

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const BERLIN = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** An instant as Berlin reads it; null for what is none. */
function berlin(iso) {
  const date = new Date(typeof iso === 'string' ? iso : Number.NaN);
  if (Number.isNaN(date.getTime())) return null;
  const part = Object.fromEntries(BERLIN.formatToParts(date).map(({ type, value }) => [type, value]));
  return { day: `${part.day} ${part.month}`, weekday: part.weekday, time: `${part.hour}:${part.minute}` };
}

/** "Daily", "Weekdays", else the days by name; 1 is Monday. */
function daysOf(days) {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 7) return 'Daily';
  if (sorted.join() === '1,2,3,4,5') return 'Weekdays';
  return sorted.map((day) => DAY_NAMES[day - 1]).join(', ');
}

/** When it comes, then when it comes next, or that it is off. */
function lineOf(when, next, on) {
  const due = berlin(next);
  const tail = on ? (due === null ? null : `next ${due.day}`) : 'off';
  return [when, tail].filter((part) => part !== null && part !== '').join(' · ');
}

function reminderWhen({ repeat, at }) {
  const due = berlin(at);
  if (due === null) return '';
  if (repeat === 'weekly') return `${due.weekday} ${due.time}`;
  return repeat === 'daily' ? `Daily ${due.time}` : `${due.day} ${due.time}`;
}

const kindOf = (key) => key.split('_', 1)[0];
const idOf = (key) => key.slice(kindOf(key).length + 1);

/** The rows of the three kinds, each as it is shown; `on` is what a switch says, which a press answers first. */
function sectionsOf({ brief, skills, reminders }, wanted) {
  const onOf = (key, item) => wanted.get(key)?.on ?? item.on;
  const briefRow = () => {
    const on = onOf('brief', brief);
    return { key: 'brief', name: 'Daily brief', glyph: 'sun', on, line: lineOf(`Daily ${brief.hour}:00`, brief.next, on) };
  };
  const skillRow = (skill) => {
    const key = `skill_${skill.id}`;
    const on = onOf(key, skill);
    const row = { key, name: `/${skill.name}`, glyph: 'bolt', on };
    if (!on && skill.paused) return { ...row, line: 'Paused after 3 failed runs', warn: true };
    return { ...row, line: lineOf(`${daysOf(skill.days)} ${skill.time}`, skill.next, on) };
  };
  const reminderRow = (reminder) => {
    const key = `reminder_${reminder.id}`;
    const on = onOf(key, reminder);
    // One that comes once has its day in front already.
    return { key, name: reminder.text, glyph: 'bell', on, line: lineOf(reminderWhen(reminder), reminder.repeat === 'none' ? null : reminder.next, on) };
  };
  return [
    { title: null, rows: brief === null ? [] : [briefRow()] },
    { title: 'Skills', rows: skills.map(skillRow) },
    { title: 'Reminders', rows: reminders.map(reminderRow) },
  ].filter((section) => section.rows.length > 0);
}

/** What a reply holds; null when it is not the page's lists. */
function dataOf({ status, body }) {
  if (status !== 200 || !Array.isArray(body?.skills) || !Array.isArray(body.reminders)) return null;
  return {
    brief: body.brief ?? null,
    skills: body.skills.filter((skill) => typeof skill?.id === 'string' && typeof skill.name === 'string' && Array.isArray(skill.days)),
    reminders: body.reminders.filter((reminder) => typeof reminder?.id === 'string' && typeof reminder.text === 'string'),
  };
}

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

const newTree = (cls) => button(cls, 'rt-new', [icon('plus', 20, '2'), el('span', null, 'New routine')]);

const skeleton = () =>
  el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2, 3].map(() => el('span', { class: 'msk' })));

/**
 * `api.routine(action, body)` is the call; `behind` what the page slides over; `toast(words)` the app's one toast.
 * `edit(id, still)` opens the sheet of a skill, `stand(name)` puts a command in the field, `drafted()` says whether a message stands there and `write(words)` a sentence
 * start. `opened()` runs before the page comes in, `moved()` after it opened or closed, `focusElse()` after it left.
 */
export function routinesPage({ root, behind, api, reduced, toast, edit, stand, write, drafted, opened, moved, focusElse }) {
  const make = (tree) => mount(document, tree);
  const page = make(el('section', { class: 'rtpage', 'aria-labelledby': 'rttitle' }));
  page.hidden = true;
  page.append(make(el('header', { class: 'mhead' }, button('mback', 'rt-back', [icon('back'), 'Chat']), el('h2', { id: 'rttitle' }, 'Routines'))), make(el('div', { class: 'mbody' })));
  root.append(page);
  const title = page.querySelector('h2');
  // Focused when the page comes in, and left out of Tab's round.
  title.setAttribute('tabindex', '-1');
  const body = page.querySelector('.mbody');

  const state = { open: false, load: 'loading', data: null };
  /** Switches pressed and not yet answered: what each shows, and which press that was. */
  const wanted = new Map();
  let presses = 0;
  let reads = 0;
  /** Counts the openings, so that what an earlier one started does not land on a later one. */
  let visit = 0;
  /** Writes go one after the other, so that the last press is the one that stands; a read waits for them. */
  let writes = Promise.resolve();
  /** What is drawn: the rows are only drawn anew when others stand there, so that a switch keeps its motion. */
  let shape = '';
  /** The card whose skill was opened. */
  let pressed = null;

  const control = (act, key) => [...body.querySelectorAll(`[data-action="${act}"]`)].find((node) => node.dataset.id === key);

  const patch = (row) => {
    const open = control('rt-open', row.key);
    const toggle = control('rt-switch', row.key);
    open.parentNode.setAttribute('class', row.on ? 'rrow' : 'rrow off');
    open.replaceChildren(...contentsOf(row).map(make));
    toggle.setAttribute('aria-checked', String(row.on));
    toggle.setAttribute('aria-label', row.name);
  };

  const treesOf = (view, sections) => {
    if (view === 'loading') return [skeleton()];
    if (view === 'failed') return [el('div', { class: 'mcenter' }, el('p', null, 'Couldn’t load routines'), button('mb sec', 'rt-retry', ['Try again']))];
    if (view === 'empty') return [el('div', { class: 'rempty' }, el('p', null, 'No routines yet'), newTree('mb sec'))];
    return [
      ...sections.flatMap(({ title: heading, rows }) => [...(heading === null ? [] : [el('h3', { class: 'dg' }, heading)]), el('div', { class: 'rlist' }, ...rows.map(rowTree))]),
      newTree('swrow rnew'),
    ];
  };

  const draw = () => {
    if (!state.open) return;
    const sections = state.load === 'ready' ? sectionsOf(state.data, wanted) : [];
    const view = state.load !== 'ready' ? state.load : sections.length === 0 ? 'empty' : 'list';
    const next = JSON.stringify([view, sections.map((section) => section.rows.map((row) => row.key))]);
    if (next === shape) {
      for (const section of sections) section.rows.forEach(patch);
      return;
    }
    shape = next;
    const active = document.activeElement;
    const held = body.contains(active) ? { act: active.dataset.action, key: active.dataset.id } : null;
    const top = body.scrollTop;
    body.replaceChildren(...treesOf(view, sections).map(make));
    body.scrollTop = top;
    if (held !== null) (control(held.act, held.key) ?? title).focus({ preventScroll: true });
    edges();
  };

  const edges = () => {
    page.classList.toggle('scrolled', body.scrollTop > 0);
    body.classList.toggle('below', body.scrollHeight - body.scrollTop - body.clientHeight > 1);
  };

  /** Reads the lists; a quiet read leaves what is shown when it fails. */
  const load = async ({ quiet = false } = {}) => {
    const mine = visit;
    reads += 1;
    const turn = reads;
    const reply = await writes.then(() => api.routine('routines', {}));
    if (mine !== visit || turn !== reads) return;
    const data = dataOf(reply);
    if (data !== null) Object.assign(state, { load: 'ready', data });
    else if (!quiet || state.load !== 'ready') state.load = 'failed';
    draw();
  };

  const itemOf = (key) => {
    if (state.data === null) return undefined;
    if (key === 'brief') return state.data.brief ?? undefined;
    return state.data[kindOf(key) === 'skill' ? 'skills' : 'reminders'].find((item) => item.id === idOf(key));
  };

  const flip = async (key) => {
    const item = itemOf(key);
    if (item === undefined) return;
    const on = !(wanted.get(key)?.on ?? item.on);
    const kind = kindOf(key);
    presses += 1;
    const press = presses;
    wanted.set(key, { on, press });
    draw();
    const sent = writes.then(() => api.routine('routine_switch', { kind, ...(kind === 'brief' ? {} : { id: idOf(key) }), on }));
    writes = sent;
    const reply = await sent;
    const answer = reply.status === 200 ? reply.body?.state : undefined;
    // The newest read may be another object by now.
    const now = itemOf(key);
    if (answer === 'ok' && now !== undefined) Object.assign(now, { on }, on ? { paused: false } : {});
    // Deleted elsewhere: its row goes.
    if (answer === 'gone' && now !== undefined && kind !== 'brief') {
      const list = kind === 'skill' ? 'skills' : 'reminders';
      state.data[list] = state.data[list].filter((other) => other !== now);
    }
    // A later press on the same switch decides what it shows. A page closed since then has forgotten the press.
    const latest = wanted.get(key);
    if (latest !== undefined && latest.press !== press) return;
    wanted.delete(key);
    draw();
    if (answer !== 'ok') toast({ full: FULL[kind], gone: GONE, passed: PASSED }[answer] ?? NOT_SAVED);
    // What the server holds, also after a call whose answer never came.
    if (state.open) void load({ quiet: true });
  };

  const press = async (key) => {
    const item = itemOf(key);
    if (item === undefined) return;
    // The brief goes only into an empty field, so the page stays and says why.
    if (key === 'brief' && drafted()) return toast('Send or clear your message first');
    if (kindOf(key) !== 'skill') {
      close({ refocus: false });
      return key === 'brief' ? stand('brief') : write(`Change my reminder "${item.text}" `);
    }
    pressed = key;
    const mine = visit;
    const found = await edit(item.id, () => mine === visit);
    if (mine !== visit) return;
    if (found === null) toast(FAILED);
    else if (found === false) void load({ quiet: true });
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
    if (calm) return;
    const under = { transform: `translateX(-${UNDER * 100}%)`, filter: SHADED };
    const flat = { transform: 'none', filter: 'none' };
    for (const node of behind) node.animate(coming ? [flat, under] : [under, flat], timing);
  };

  const open = () => {
    if (state.open) return;
    opened();
    visit += 1;
    wanted.clear();
    pressed = null;
    shape = '';
    Object.assign(state, { open: true, load: 'loading', data: null });
    page.hidden = false;
    page.inert = false;
    draw();
    body.scrollTop = 0;
    slide(true);
    moved();
    title.focus({ preventScroll: true });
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

  page.addEventListener('click', (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    const name = target?.dataset.action;
    if (name === 'rt-back') close();
    else if (name === 'rt-switch') void flip(target.dataset.id);
    else if (name === 'rt-open') void press(target.dataset.id);
    else if (name === 'rt-new') {
      close({ refocus: false });
      write('Remind me every ');
    } else if (name === 'rt-retry') {
      state.load = 'loading';
      draw();
      title.focus({ preventScroll: true });
      void load();
    }
  });
  body.addEventListener('scroll', edges);

  return {
    open,
    close,
    isOpen: () => state.open,
    /** Reads the lists again after a skill was changed or deleted. */
    reread: () => {
      if (state.open) void load({ quiet: true });
    },
    /** The sheet of a skill lies over the page, which then takes no part. */
    cover: (covered) => {
      if (state.open) page.inert = covered;
    },
    /** Back to the card the sheet was opened from. */
    refocus: () => (control('rt-open', pressed) ?? title).focus({ preventScroll: true }),
    /** For Telegram's Back and Escape. */
    layers: [{ open: () => state.open, close: () => close() }],
  };
}
