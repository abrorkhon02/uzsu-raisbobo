// The sheets of somebody who leaves: their card, opened from their page among the people, and the hand-over of their
// open tasks, opened from the card there or in the chat. The server words the card and every outcome and asks every
// right itself; a name and a title reach the page as text only, and nothing is stored here.

import { el, reloadButton, reloading } from './common.js?v=4c34d4c7f64a';
import { dayOf } from './feedbackShared.js?v=301175e102a2';
import { glyph, make, sheetFrame } from './formSheet.js?v=c06c213cca98';
import { actAnswered, leavingsBusy, leavingView, nextLeavings, readCard } from './leavingCard.js?v=55d294cac42f';
import { mount } from './markdown.js?v=2406815bce6b';
import { pickList } from './pickList.js?v=86348f596858';
import { LIMIT_LINE, statusMark } from './taskParts.js?v=100ac097b8ad';

/** How often a card that is at work is read again. */
export const CARD_POLL_MS = 2000;
const NOBODY = [['', 'Nobody']];

const html = (tree) => mount(document, tree);
const skeleton = () => html(el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2].map(() => el('span', { class: 'msk' }))));
const failed = (action) => html(el('div', { class: 'mcenter', role: 'alert' }, el('p', null, 'Couldn’t load'), reloadButton({ 'data-action': action })));
const said = (words) => make('p', { class: 'lvsaid', role: 'alert' }, words);
const ok = ({ status, body }) => status === 200 && body?.state === 'ok';

/**
 * `say` tells a screen reader, `moved()` that a sheet opened or closed and `changed()` that somebody left, came back or
 * has other tasks, so that what stands behind is read again. The rest is as for the other pages.
 */
export function leavingSheet({ root, api, reduced, webApp, say, moved, changed }) {
  /** The open sheet of a card, null while there is none. */
  let card = null;
  /** The open hand-over, which stands over the card when it was opened from there. */
  let hand = null;

  const frameOf = (title, content, cls, close) => sheetFrame({ root, title, content, reduced, webApp, cls: `ta-dialog leaver ${cls}`, close });

  /* The card */

  const closeCard = ({ exit, refocus = true } = {}) => {
    if (card === null) return;
    const was = card;
    card = null;
    window.clearTimeout(was.timer);
    was.frame.leave(exit);
    moved();
    if (refocus) was.from()?.focus({ preventScroll: true });
  };

  const paintCard = (v) => {
    const id = `leave-${v.held.id}`;
    const held = v.body.contains(document.activeElement);
    let row = v.body.querySelector('.leaverow');
    if (row?.dataset.id !== id) {
      row = make('div', { class: 'turn deckrow leaverow', 'data-id': id });
      v.body.replaceChildren(row);
    }
    v.paint(v.body, [v.held]);
    // The button that was pressed is gone or off; the card keeps the keyboard inside the sheet.
    if (held && !v.body.contains(document.activeElement)) row.querySelector('.kard').focus({ preventScroll: true });
  };

  /** Reads a card that is at work until it stands still. */
  const follow = (v) => {
    window.clearTimeout(v.timer);
    if (card !== v || !leavingsBusy([v.held])) return;
    v.timer = window.setTimeout(async () => {
      const reply = await api.routine('leaving_view', { id: v.held.id });
      if (card !== v) return;
      const next = ok(reply) ? readCard(reply.body.card) : null;
      if (next !== null) {
        v.held = nextLeavings([v.held], [next])[0];
        paintCard(v);
        if (!leavingsBusy([v.held])) changed();
      }
      follow(v);
    }, CARD_POLL_MS);
  };

  /** Reads the card again, as after its tasks were handed over. */
  const reread = async (v) => {
    const reply = await api.routine('leaving_view', { id: v.held.id });
    const next = ok(reply) ? readCard(reply.body.card) : null;
    if (card !== v || next === null) return;
    v.held = next;
    paintCard(v);
  };

  const remove = async (v) => {
    const draft = v.held;
    v.held = { ...draft, said: undefined, pending: 'remove' };
    paintCard(v);
    const reply = await api.routine('leaving_press', { person: v.person, country: v.country, does: draft.view.does });
    const next = ok(reply) ? readCard(reply.body.card) : null;
    if (reply.status === 200) changed();
    if (card !== v) return;
    if (next !== null) v.held = next;
    else if (reply.status === 200 && reply.body?.state === 'refused') v.held = { ...draft, view: { ...draft.view, buttons: draft.view.buttons.filter(({ press }) => press === 'cancel') }, said: String(reply.body.text) };
    else v.held = { ...draft, said: reply.status === 429 ? LIMIT_LINE : reply.status === 403 ? 'You can’t do this' : 'Try again' };
    paintCard(v);
    follow(v);
  };

  const press = async (v, id, which) => {
    if (card !== v || v.held.id !== id || v.held.pending !== undefined) return;
    if (which === 'cancel') return closeCard();
    if (which === 'remove') return remove(v);
    if (which === 'hand') return openTasks(id, () => v.body.querySelector('[data-action="leave-hand"]') ?? v.frame.sheet);
    v.held = { ...v.held, said: undefined, pending: which, calling: true };
    paintCard(v);
    const reply = await api.routine('leaving_act', { id, choice: which });
    changed();
    if (card !== v) return;
    v.held = actAnswered(v.held, reply);
    paintCard(v);
    // The answer words the card without its tasks.
    await reread(v);
    follow(v);
  };

  const load = async (v, country) => {
    v.country = country;
    // The pressed branch goes; the sheet keeps the keyboard.
    if (v.body.contains(document.activeElement)) v.frame.sheet.focus({ preventScroll: true });
    v.body.replaceChildren(skeleton());
    const reply = await api.routine('leaving_card', { person: v.person, country });
    if (card !== v) return;
    const view = ok(reply) ? readCard({ id: 'draft', messageId: 0, state: 'waiting', view: reply.body.leaving }) : null;
    if (view?.view !== undefined) {
      v.held = view;
      return paintCard(v);
    }
    // Somebody else decided meanwhile, so the page behind is old.
    if (reply.status === 200) changed();
    v.body.replaceChildren(reply.status === 200 && reply.body?.state === 'refused' ? said(String(reply.body.text)) : reply.status === 403 ? said('You can’t do this') : failed('lv-retry'));
  };

  /** `places` are the branches the reader may end, each `{ country, label }`; with more than one, one is asked first. */
  const openLeave = ({ person, places, from }) => {
    if (card !== null || places.length === 0) return;
    const body = make('div', { class: 'sk-body' });
    const frame = frameOf('Leaving', body, 'leavesheet', (exit) => closeCard({ exit }));
    const v = { frame, body, person, from, country: null, held: null, timer: undefined };
    v.paint = leavingView({ say, press: (id, which) => void press(v, id, which) });
    card = v;
    body.addEventListener('click', (event) => {
      const target = event.target.closest('[data-action]');
      if (target?.dataset.action === 'lv-place') void load(v, target.dataset.id);
      else if (target?.dataset.action === 'lv-retry') void reloading(target, () => load(v, v.country), () => frame.sheet.focus({ preventScroll: true }));
    });
    moved();
    frame.sheet.focus({ preventScroll: true });
    if (places.length === 1) return void load(v, places[0].country);
    body.replaceChildren(make('div', { class: 'lvplaces' }, ...places.map(({ country, label }) => make('button', { class: 'mb sec', type: 'button', 'data-action': 'lv-place', 'data-id': country }, label))));
  };

  /* The hand-over */

  const closeHand = ({ exit, refocus = true } = {}) => {
    if (hand === null) return;
    const was = hand;
    hand = null;
    was.list?.close();
    was.menu.remove();
    was.frame.leave(exit);
    moved();
    if (refocus) was.from()?.focus({ preventScroll: true });
  };

  const finished = (h, task) => ['done', 'gone'].includes(h.results.get(task.id)?.state);
  const open = (h) => h.tasks.filter((task) => !finished(h, task));
  const picked = (h) => open(h).flatMap((task) => (h.choice.get(task.id) ? [{ task: task.id, to: h.choice.get(task.id) }] : []));
  const nameOf = (h, key) => h.people.find((person) => person.key === key)?.name;
  /** The one choice every task that is still open has, else none. */
  const common = (h) => {
    const all = new Set(open(h).map((task) => h.choice.get(task.id) ?? ''));
    return all.size === 1 ? [...all][0] : '';
  };
  const chosen = (h, key) => (key === 'all' ? common(h) : (h.choice.get(key) ?? ''));

  const paintHand = (h) => {
    for (const [key, button] of Object.entries(h.fields)) {
      button.querySelector('span').textContent = nameOf(h, chosen(h, key)) ?? 'Choose';
      button.setAttribute('aria-disabled', String(h.busy));
    }
    for (const task of h.tasks) {
      const row = h.rows.get(task.id);
      const result = h.results.get(task.id);
      row.pick.hidden = finished(h, task);
      row.result.hidden = result === undefined;
      row.result.className = result?.state === 'done' ? 'lvres done' : 'lvres';
      row.result.replaceChildren(...(result === undefined ? [] : [...(result.state === 'done' ? [glyph('check', 14)] : [glyph('alert', 14)]), make('span', {}, result.words)]));
    }
    if (h.all !== null) h.all.hidden = open(h).length < 2;
    const count = picked(h).length;
    const again = open(h).some((task) => h.results.has(task.id));
    h.button.querySelector('span').textContent = open(h).length === 0 ? 'Done' : again ? 'Try again' : count === 0 ? 'Hand over' : `Hand over ${count} ${count === 1 ? 'task' : 'tasks'}`;
    h.button.disabled = h.busy;
    if (h.busy) h.button.setAttribute('aria-busy', 'true');
    else h.button.removeAttribute('aria-busy');
  };

  const send = async (h) => {
    if (h.busy) return;
    if (open(h).length === 0) return closeHand();
    const picks = picked(h);
    h.line.textContent = '';
    if (picks.length === 0) {
      h.line.textContent = 'Choose who gets them';
      return void h.fields[h.all !== null && !h.all.hidden ? 'all' : open(h)[0].id].focus();
    }
    h.busy = true;
    paintHand(h);
    const reply = await api.routine('leaving_hand', { id: h.id, picks });
    changed();
    if (card !== null && card.held?.id === h.id) void reread(card);
    if (hand !== h) return;
    h.busy = false;
    if (ok(reply) && Array.isArray(reply.body.results)) {
      for (const { id, state, words } of reply.body.results) h.results.set(id, { state, words: String(words) });
      const left = new Set(reply.body.results.filter(({ state }) => state !== 'done').map(({ words }) => String(words)));
      say([`${reply.body.results.filter(({ state }) => state === 'done').length} of ${reply.body.results.length} handed over`, ...left].join('. '));
    } else h.line.textContent = reply.status === 429 ? LIMIT_LINE : reply.status === 403 ? 'You can’t do this' : 'Not done. Try again';
    paintHand(h);
    // Disabling the button for the call took the keyboard focus from it.
    if (document.activeElement === document.body) h.button.focus({ preventScroll: true });
  };

  const pickButton = (id, labelledBy) =>
    make('button', { class: 'pick', type: 'button', role: 'combobox', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-controls': 'lv-menu', 'aria-labelledby': labelledBy, id }, make('span', {}), glyph('chevron-down', 18));

  const build = (h) => {
    h.fields = {};
    h.rows = new Map();
    const several = h.tasks.length > 1;
    if (several) h.fields.all = pickButton('lv-all', 'lv-all-l');
    h.all = several ? make('div', { class: 'f lvall' }, make('label', { id: 'lv-all-l', for: 'lv-all' }, 'All to'), h.fields.all) : null;
    const rows = h.tasks.map((task, at) => {
      const pick = pickButton(`lv-${at}`, `lv-t-${at}`);
      h.fields[task.id] = pick;
      const result = make('p', { class: 'lvres' });
      h.rows.set(task.id, { pick, result });
      const due = task.due === null ? [] : [make('span', { class: task.late > 0 ? 'tkdue warn' : 'tkdue' }, dayOf(task.due))];
      return make('li', { class: 'lvtask' }, html(statusMark(task.status, 22)), make('div', { class: 'tktext' }, make('span', { class: 'tkname', id: `lv-t-${at}` }, task.title), make('span', { class: 'tkline' }, ...due), pick, result));
    });
    h.body.replaceChildren(...(h.all === null ? [] : [h.all]), make('ul', { class: 'lvtasks' }, ...rows));
    h.foot.hidden = false;
    h.list = pickList({
      box: h.frame.layer,
      menu: h.menu,
      fields: h.fields,
      choices: (key) => {
        const can = key === 'all' ? null : h.tasks.find((task) => task.id === key).can;
        return [...NOBODY, ...h.people.filter((person) => can === null || can.includes(person.key)).map((person) => [person.key, person.name])];
      },
      chosen: (key) => chosen(h, key),
      may: () => hand === h && !h.busy,
      opening: (control) => control.scrollIntoView?.({ block: 'nearest' }),
      take: (key, value) => {
        const tasks = key === 'all' ? open(h) : h.tasks.filter((task) => task.id === key);
        // One who is not offered for a task leaves it without anybody.
        for (const task of tasks) h.choice.set(task.id, task.can.includes(value) ? value : '');
        h.line.textContent = '';
        paintHand(h);
      },
      changed: moved,
    });
    h.body.addEventListener('scroll', h.list.place);
    paintHand(h);
  };

  const loadTasks = async (h) => {
    h.body.replaceChildren(skeleton());
    const reply = await api.routine('leaving_tasks', { id: h.id });
    if (hand !== h) return;
    if (!ok(reply) || !Array.isArray(reply.body.tasks)) return void h.body.replaceChildren(reply.status === 403 ? said('Not available') : reply.status === 429 ? said(LIMIT_LINE) : failed('lv-retry'));
    h.tasks = reply.body.tasks;
    h.people = reply.body.people;
    if (h.tasks.length === 0) {
      // The card behind may still count tasks that somebody took meanwhile.
      changed();
      if (card !== null && card.held?.id === h.id) void reread(card);
      return void h.body.replaceChildren(html(el('div', { class: 'rempty' }, el('p', null, 'No open tasks'))));
    }
    build(h);
  };

  /** The open tasks of the person behind the card `id`; `from()` gives the control the focus returns to. */
  function openTasks(id, from) {
    if (hand !== null) return;
    const body = make('div', { class: 'sk-body flds' });
    const line = make('p', { class: 'iv-line', role: 'alert' });
    const button = make('button', { type: 'submit', class: 'primary' }, make('span', {}, 'Hand over'));
    const foot = make('div', { class: 'iv-foot' }, line, button);
    foot.hidden = true;
    const form = make('form', { class: 'iv-form', novalidate: '' }, body, foot);
    const frame = frameOf('Hand over tasks', form, 'handsheet', (exit) => closeHand({ exit }));
    const menu = make('div', { class: 'pkm', id: 'lv-menu', role: 'listbox' });
    menu.hidden = true;
    frame.layer.append(menu);
    const h = { id, from, frame, menu, body, foot, line, button, list: null, fields: {}, rows: new Map(), all: null, tasks: [], people: [], choice: new Map(), results: new Map(), busy: false };
    hand = h;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void send(h);
    });
    frame.layer.addEventListener('click', (event) => {
      const target = event.target.closest('[data-action="lv-retry"]');
      if (target !== null) return void reloading(target, () => loadTasks(h), () => frame.sheet.focus({ preventScroll: true }));
      h.list?.pressed(event);
    });
    frame.layer.addEventListener('focusin', (event) => h.list?.focused(event.target));
    form.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      const key = Object.keys(h.fields).find((one) => h.fields[one] === event.target);
      if (key !== undefined) h.list.key(key, event);
    });
    moved();
    frame.sheet.focus({ preventScroll: true });
    void loadTasks(h);
  }

  const stopsOf = ({ frame }) => [...frame.sheet.querySelectorAll('button')].filter((node) => !node.disabled && node.closest('[hidden]') === null);

  return {
    openLeave,
    openTasks,
    close: (options) => {
      closeHand(options);
      closeCard(options);
    },
    isOpen: () => card !== null || hand !== null,
    /** The controls Tab goes round in the upper sheet. */
    stops: () => (hand !== null ? stopsOf(hand) : card !== null ? stopsOf(card) : null),
    /** For Telegram's Back and Escape, the upper first. */
    layers: [
      { open: () => hand?.list?.isOpen() === true, close: () => hand.list.close() },
      { open: () => hand !== null, close: () => closeHand() },
      { open: () => card !== null, close: () => closeCard() },
    ],
  };
}
