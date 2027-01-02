// The Memory page: what Rais noted about the person, to read, change and delete. It slides over the chat like a
// thread. Trees are mounted by the Markdown module and the edit field is created here, so the text of a note reaches
// the page only as a text node or a field value. Nothing of a note is stored or logged.

import { el, icon, reloadButton, reloading } from './common.js?v=7b3fe16f990a';
import { arrival } from './feedbackShared.js?v=84eb0643f0ab';
import { mount } from './markdown.js?v=aec4a23e30e5';
import { CALM_MS, CURVE, travel } from './motion.js?v=3b9f05f6c709';
import { NOTE_CHANGED, NOTE_FULL } from './memory.js?v=7418b04f45f1';

/** How long a row takes to its new place in the list. */
const MOVE_MS = 240;
/** How far the chat underneath gives way, as a share of the width, and how much it darkens: as for a thread. */
const UNDER = 0.24;
const SHADED = 'brightness(.6)';
const MAX_CHARS = 160;
const COUNT_FROM = 140;

const NOT_SAVED = 'Not saved. Try again.';
const FAILED = 'That did not work. Try again.';
const REFUSED = {
  link: 'Links aren’t kept',
  email: 'E-mail addresses aren’t kept',
  phone: 'Phone numbers aren’t kept',
  secret: 'Passwords and keys aren’t kept',
  long: 'Too long',
};

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** The notes of a reply that can be drawn; null when the reply holds no list. */
function notesOf(reply) {
  if (reply.status !== 200 || !Array.isArray(reply.body?.notes)) return null;
  return reply.body.notes.filter((note) => typeof note?.id === 'string' && typeof note.text === 'string' && typeof note.at === 'string');
}

/** "Today", else the day and month, with the year when it is another one. */
function dayOf(iso, { now, locale, timeZone }) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const here = day.format(date);
  const today = day.format(new Date(now));
  if (here === today) return 'Today';
  return new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'short', ...(here.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) }).format(date);
}

const button = (cls, act, children, attrs = {}) => el('button', { class: cls, type: 'button', 'data-action': act, ...attrs }, ...children);

/**
 * `api.note(action, body)` is the call; `behind` what the page slides over; `toast` the app's one toast, with
 * `offer(toast, keyboard)`, `tell(words)` and `drop(toast)`. `source(conversation)` opens the chat a note came from,
 * `changed()` reads the chat again, `opened()` runs before the page comes in, `moved()` after anything opened or
 * closed, and `focusElse()` when what the page was opened from is gone. `tell()` opens the main chat with the start of a
 * sentence to remember.
 */
export function memoryPage({ root, behind, home, api, ctx, reduced, toast, source, tell, changed, opened, moved, focusElse }) {
  const make = (tree) => mount(document, tree);
  const page = make(el('section', { class: 'mempage', 'aria-labelledby': 'memtitle' }));
  const popw = make(el('div', { class: 'mempop' }));
  const dlgw = make(el('div', { class: 'memdlg' }));
  for (const node of [page, popw, dlgw]) node.hidden = true;
  page.append(
    make(
      el(
        'header',
        { class: 'mhead' },
        button('mback', 'mem-back', [icon('back'), el('span', null, 'Chat')]),
        el('h2', { id: 'memtitle' }, 'Memory'),
        button('mmore', 'mem-pop', [icon('dots')], { 'aria-label': 'Memory options', 'aria-haspopup': 'menu' }),
      ),
    ),
    make(el('div', { class: 'mbody' })),
  );
  // Holds the focus while it slides in.
  page.setAttribute('tabindex', '-1');
  root.append(page, popw, dlgw);
  const title = page.querySelector('h2');
  // Focused when the page comes in, and left out of Tab's round.
  title.setAttribute('tabindex', '-1');
  const more = page.querySelector('.mmore');
  const body = page.querySelector('.mbody');

  const state = { open: false, load: 'loading', enabled: true, notes: [], edit: null, draft: '', saving: false, error: null, newer: null, pop: false, asking: false, clearing: false };
  /** The edit field of the open note; one node for as long as it is open. */
  let area = null;
  let opener = null;
  /** Whether the page has arrived. */
  let there = () => true;
  /** Counts the openings, so that what an earlier one started does not land on a later one. */
  let visit = 0;
  /** The notes the standing toast can bring back, and that toast. */
  let gone = [];
  let offered = null;

  /** Writes go one after the other, so that a note is not brought back before its delete has run. */
  let writes = Promise.resolve();
  const write = (action, fields) => {
    const reply = writes.then(() => api.note(action, fields));
    writes = reply;
    return reply;
  };

  const noteOf = (id) => state.notes.find((note) => note.id === id);
  const rowFor = (id) => [...body.querySelectorAll('li[data-id]')].find((node) => node.dataset.id === id);

  const skeleton = () =>
    el(
      'div',
      { class: 'mloading', 'aria-busy': 'true', 'aria-label': 'Loading' },
      el('span', { class: 'msk big' }),
      el('ul', { class: 'notes' }, ...[0, 1, 2, 3].map(() => el('li', { class: 'msk' }))),
    );

  const editTree = (note) => {
    const from = note.source;
    const name = from === undefined || from === null ? null : (from.title ?? (from.conversation === null ? 'Main chat' : 'Chat'));
    return el(
      'div',
      { class: 'ed' },
      el(
        'div',
        { class: 'ed-meta' },
        ...(name === null ? [el('span', null)] : [button('msrc', 'mem-source', [icon('chat', 16), el('span', null, name)], { 'aria-label': `Open chat: ${name}` })]),
        el('span', { class: 'count' }),
      ),
      ...(state.newer === null ? [] : [el('p', { class: 'newer', role: 'status' }, state.newer)]),
      ...(state.error === null ? [] : [el('p', { class: 'err', role: 'alert' }, state.error)]),
      el(
        'div',
        { class: 'ed-acts' },
        button('mb del', 'mem-delete', [icon('trash', 18), 'Delete']),
        el('span', { class: 'gap' }),
        button('mb sec', 'mem-cancel', ['Cancel']),
        button(
          state.saving ? 'mb pri busy' : 'mb pri',
          'mem-save',
          [el('span', { class: 'lb' }, 'Save'), ...(state.saving ? [el('span', { class: 'spin', 'aria-hidden': 'true' })] : [])],
          { 'aria-label': 'Save', ...(state.saving ? { 'aria-busy': 'true', 'aria-disabled': 'true' } : {}) },
        ),
      ),
    );
  };

  const noteTree = (note) =>
    el(
      'li',
      { class: 'mnote', 'data-id': note.id },
      state.edit === note.id ? editTree(note) : button('nb', 'mem-edit', [el('span', { class: 'tx' }, capital(note.text)), el('span', { class: 'when' }, dayOf(note.at, ctx()))], { 'data-id': note.id }),
    );

  const trees = () => {
    if (state.load === 'loading') return [skeleton()];
    if (state.load === 'failed') return [el('div', { class: 'mcenter', role: 'alert' }, el('p', null, 'Couldn’t load memory'), reloadButton({ 'data-action': 'mem-retry' }))];
    return [
      button('swrow', 'mem-switch', [el('span', null, 'Use memory'), el('span', { class: 'sw', 'aria-hidden': 'true' })], { role: 'switch', 'aria-checked': String(state.enabled) }),
      state.notes.length === 0
        ? el('div', { class: 'rempty' }, el('p', null, 'Nothing remembered yet'), ...(state.enabled ? [button('mb sec', 'mem-tell', [icon('plus', 20, '2'), el('span', null, 'Tell Rais something')])] : []))
        : el('ul', { class: state.enabled ? 'notes' : 'notes off' }, ...state.notes.map(noteTree)),
    ];
  };

  /** The fade at the foot while there is more under it, and the line under the header once the list has moved. */
  const edges = () => {
    body.classList.toggle('below', body.scrollHeight - body.scrollTop - body.clientHeight > 4);
    page.classList.toggle('scrolled', body.scrollTop > 4);
  };

  /** Keeps the open note above the keyboard, and above a toast, for which the list has more room at its foot. */
  const reveal = () => {
    const row = body.querySelector('.ed');
    if (row === null) return;
    const box = body.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    const room = Math.max(40, Number.parseFloat(globalThis.getComputedStyle?.(body).paddingBottom) || 0);
    if (at.bottom > box.bottom - room + 8) body.scrollTop += at.bottom - box.bottom + room;
    else if (at.top < box.top) body.scrollTop -= box.top - at.top + 8;
  };

  /** The field is as high as its text, and the count shows near the end of what a note may hold. */
  const grow = () => {
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight}px`;
    const count = body.querySelector('.count');
    count.textContent = `${area.value.length}/${MAX_CHARS}`;
    count.hidden = area.value.length < COUNT_FROM;
  };

  /** Draws the list again; with `animate` each row goes from where it stood to where it stands now. */
  const draw = (animate = false) => {
    if (!state.open) return;
    const before = new Map([...body.querySelectorAll('li[data-id]')].map((node) => [node.dataset.id, node.getBoundingClientRect().top]));
    const wasEditing = body.querySelector('.ed')?.closest('li').dataset.id;
    const active = document.activeElement;
    const held = body.contains(active) ? { field: active === area, act: active.dataset.action, id: active.dataset.id } : null;
    const top = body.scrollTop;
    body.replaceChildren(...trees().map(make));
    body.scrollTop = top;
    more.classList.toggle('ghost', !(state.load === 'ok' && state.notes.length > 0));
    const editor = body.querySelector('.ed');
    if (editor !== null) {
      area.readOnly = state.saving;
      editor.prepend(area);
      grow();
    }
    if (held?.field === true) area?.focus({ preventScroll: true });
    else if (held !== null) [...body.querySelectorAll('[data-action]')].find((node) => node.dataset.action === held.act && node.dataset.id === held.id)?.focus({ preventScroll: true });
    edges();
    if (!animate) return;
    for (const node of body.querySelectorAll('li[data-id]')) {
      const was = before.get(node.dataset.id);
      if (was === undefined) {
        node.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: reduced() ? CALM_MS : 200, easing: 'linear' });
        continue;
      }
      const moved = was - node.getBoundingClientRect().top;
      if (!reduced() && Math.abs(moved) > 1) node.animate?.([{ transform: `translateY(${moved}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: CURVE });
      if (node.dataset.id === state.edit && wasEditing !== state.edit) node.querySelector('.ed').animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: reduced() ? CALM_MS : 200, easing: 'linear' });
    }
  };

  /** A copy of a row that leaves fades where it stood. */
  const ghost = (id) => {
    const row = rowFor(id);
    if (row === undefined || typeof row.animate !== 'function') return () => {};
    const copy = row.cloneNode(true);
    delete copy.dataset.id;
    copy.inert = true;
    copy.setAttribute('aria-hidden', 'true');
    copy.style.cssText = `position:absolute;top:${row.offsetTop}px;left:${row.offsetLeft}px;width:${row.offsetWidth}px;list-style:none;pointer-events:none`;
    return () => {
      body.append(copy);
      copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: reduced() ? CALM_MS : 160, fill: 'forwards' }).onfinish = () => copy.remove();
    };
  };

  const load = async () => {
    const turn = visit;
    await writes;
    const reply = await api.note('notes', {});
    if (turn !== visit || !state.open) return;
    const notes = notesOf(reply);
    state.load = notes === null ? 'failed' : 'ok';
    if (notes !== null) {
      state.notes = notes;
      state.enabled = reply.body.enabled === true;
    }
    draw();
  };

  const stopEdit = (refocus = true) => {
    const id = state.edit;
    Object.assign(state, { edit: null, saving: false, error: null, newer: null });
    area = null;
    draw(true);
    moved();
    if (refocus) rowFor(id)?.querySelector('button')?.focus({ preventScroll: true });
  };

  const startEdit = (id) => {
    const note = noteOf(id);
    if (note === undefined) return;
    Object.assign(state, { edit: id, draft: capital(note.text), saving: false, error: null, newer: null });
    area = document.createElement('textarea');
    area.maxLength = MAX_CHARS;
    area.rows = 1;
    area.setAttribute('aria-label', 'Note');
    area.value = state.draft;
    area.addEventListener('input', () => {
      state.draft = area.value;
      grow();
      reveal();
      edges();
    });
    area.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      void save();
    });
    draw(true);
    moved();
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
    reveal();
  };

  /** What the server holds now, after it said the note is not the one that was opened. */
  const lookAgain = async (id, turn) => {
    const notes = notesOf(await api.note('notes', {}));
    if (turn !== visit || !state.open) return;
    if (notes === null) {
      if (state.edit === id) Object.assign(state, { saving: false, error: NOT_SAVED });
      return draw();
    }
    state.notes = notes;
    const note = noteOf(id);
    if (note === undefined) {
      toast.tell(NOTE_CHANGED);
      if (state.edit === id) return stopEdit(false);
    } else if (state.edit === id) Object.assign(state, { saving: false, newer: capital(note.text) });
    draw(true);
    // Its row may have moved with the newer text.
    reveal();
    changed();
  };

  const save = async () => {
    const id = state.edit;
    const note = noteOf(id);
    if (note === undefined || state.saving) return;
    const text = state.draft.trim();
    if (text === '' || text === capital(note.text)) return stopEdit();
    Object.assign(state, { saving: true, error: null });
    draw();
    const turn = visit;
    const reply = await write('noteedit', { id, version: note.version, text });
    const saved = reply.status === 200 && reply.body?.state === 'saved' && typeof reply.body.note?.text === 'string' ? reply.body.note : null;
    if (saved !== null) {
      // A note that was deleted while its change was on the way stays off the list.
      if (noteOf(id) !== undefined) state.notes = [saved, ...state.notes.filter((item) => item.id !== id)];
      changed();
      if (turn === visit && state.edit === id) return stopEdit();
      return draw(true);
    }
    if (turn !== visit || state.edit !== id) return;
    if ((reply.status === 200 && reply.body?.state === 'changed') || reply.status === 403) return lookAgain(id, turn);
    Object.assign(state, { saving: false, error: reply.status === 422 ? (REFUSED[reply.body?.reason] ?? NOT_SAVED) : NOT_SAVED });
    draw();
    reveal();
  };

  const forget = () => {
    gone = [];
    if (offered !== null) toast.drop(offered);
    offered = null;
  };

  /** Brings back what the toast offered, the last deleted first. */
  const restore = async (list, keyboard) => {
    let first;
    let lost = false;
    let failed;
    for (const [index, { id }] of [...list].reverse().entries()) {
      const reply = await write('noterestore', { id });
      if (reply.status !== 200 || reply.body?.state !== 'restored' || typeof reply.body.note?.text !== 'string') {
        // A note that is gone for good does not keep the others from coming back.
        if (reply.status === 403) {
          lost = true;
          continue;
        }
        // What is still deleted stays on offer, so that the arrow can be pressed again.
        gone = [...list.slice(0, list.length - index), ...gone];
        failed = reply.status === 200 && reply.body?.state === 'full' ? NOTE_FULL : FAILED;
        break;
      }
      const note = reply.body.note;
      first ??= note.id;
      state.notes = [...state.notes.filter((item) => item.id !== note.id), note].sort((a, b) => b.at.localeCompare(a.at));
    }
    const words = failed ?? (lost ? NOTE_CHANGED : null);
    if (words !== null) {
      if (gone.length > 0) offer(keyboard, words);
      else toast.tell(words);
    }
    if (first !== undefined) changed();
    if (state.open && (lost || state.load === 'loading')) await load();
    else if (first !== undefined) draw(true);
    if (keyboard) rowFor(first)?.querySelector('button')?.focus({ preventScroll: true });
  };

  const offer = (keyboard, words) => {
    const list = [...gone];
    const mine = {
      words: words ?? (list.length > 1 ? `${list.length} notes deleted` : 'Note deleted'),
      stays: true,
      undo: (byKey) => void restore(list, byKey),
      // Dismissed, taken back or replaced: what it held is no longer offered.
      closed: () => {
        if (offered !== mine) return;
        offered = null;
        gone = [];
      },
    };
    offered = mine;
    toast.offer(mine, keyboard);
  };

  const remove = async (keyboard) => {
    const note = noteOf(state.edit);
    if (note === undefined) return;
    const fade = ghost(note.id);
    state.notes = state.notes.filter((item) => item !== note);
    Object.assign(state, { edit: null, saving: false, error: null, newer: null });
    area = null;
    draw(true);
    fade();
    moved();
    gone.push(note);
    offer(keyboard);
    if (!keyboard) title.focus({ preventScroll: true });
    const reply = await write('notedelete', { id: note.id });
    if (reply.status === 200 && reply.body?.state === 'deleted') return changed();
    gone = gone.filter((item) => item !== note);
    // The arrow beside these words brings back what was deleted, not the note that stayed.
    if (gone.length > 0) offer(false, `Only ${gone.length} ${gone.length === 1 ? 'note' : 'notes'} deleted`);
    else {
      forget();
      toast.tell(FAILED);
    }
    if (state.open) await load();
  };

  const flip = async () => {
    const wanted = !state.enabled;
    const paint = (enabled) => {
      state.enabled = enabled;
      body.querySelector('[role="switch"]')?.setAttribute('aria-checked', String(enabled));
      body.querySelector('.notes')?.classList.toggle('off', !enabled);
    };
    paint(wanted);
    const reply = await write('noteswitch', { enabled: wanted });
    if (reply.status === 200 && reply.body?.enabled === wanted) return;
    if (state.enabled === wanted) paint(!wanted);
    toast.tell(FAILED);
  };

  /** Takes an overlay off with a short fade; what is on its way out takes no tap. */
  const fadeOut = (node) => {
    if (node.hidden || node.inert) return;
    const done = () => {
      if (!node.inert) return;
      node.hidden = true;
      node.replaceChildren();
    };
    node.inert = true;
    if (typeof node.animate !== 'function') return done();
    const running = node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: CALM_MS, fill: 'forwards' });
    running.onfinish = () => {
      done();
      running.cancel();
    };
  };
  const overlay = (node, ...children) => {
    node.getAnimations?.().forEach((running) => running.cancel());
    node.replaceChildren(...children.map(make));
    node.hidden = false;
    node.inert = false;
  };

  const closePop = (refocus = true) => {
    if (!state.pop) return;
    state.pop = false;
    more.setAttribute('aria-expanded', 'false');
    fadeOut(popw);
    if (refocus) more.focus({ preventScroll: true });
    moved();
  };
  const openPop = () => {
    if (state.load !== 'ok' || state.notes.length === 0) return;
    state.pop = true;
    more.setAttribute('aria-expanded', 'true');
    overlay(popw, el('div', { class: 'popm', role: 'menu' }, button('mem-all', 'mem-ask', [icon('trash'), 'Delete all'], { role: 'menuitem' })));
    popw.querySelector('button').focus({ preventScroll: true });
    moved();
  };

  const question = () => (state.notes.length === 1 ? 'Delete 1 note?' : `Delete all ${state.notes.length} notes?`);
  const drawDialog = () =>
    overlay(
      dlgw,
      el('div', { class: 'memscrim', 'data-action': 'mem-no' }),
      el(
        'div',
        { class: 'dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'memask' },
        el('h2', { id: 'memask' }, question()),
        el(
          'div',
          { class: 'row2' },
          button('mb sec', 'mem-no', ['Cancel']),
          button(
            state.clearing ? 'mb dang busy' : 'mb dang',
            'mem-yes',
            [el('span', { class: 'lb' }, 'Delete all'), ...(state.clearing ? [el('span', { class: 'spin', 'aria-hidden': 'true' })] : [])],
            { 'aria-label': 'Delete all', ...(state.clearing ? { 'aria-busy': 'true', 'aria-disabled': 'true' } : {}) },
          ),
        ),
      ),
    );
  const closeAsk = (refocus = true) => {
    if (!state.asking) return;
    state.asking = false;
    page.inert = false;
    fadeOut(dlgw);
    moved();
    if (refocus) (state.notes.length > 0 ? more : title).focus({ preventScroll: true });
  };
  const ask = () => {
    closePop(false);
    state.asking = true;
    drawDialog();
    page.inert = true;
    moved();
    dlgw.querySelector('button').focus({ preventScroll: true });
  };

  const clearAll = async () => {
    if (state.clearing) return;
    state.clearing = true;
    drawDialog();
    const reply = await write('notesclear', {});
    state.clearing = false;
    if (reply.status !== 200 || reply.body?.state !== 'cleared') {
      closeAsk();
      return toast.tell(FAILED);
    }
    Object.assign(state, { notes: [], edit: null, saving: false, error: null, newer: null });
    area = null;
    forget();
    changed();
    closeAsk();
    draw(true);
    moved();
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
    const timing = calm ? { duration: CALM_MS, easing: 'linear' } : {};
    const away = calm ? { opacity: 0 } : { transform: 'translateX(100%)' };
    const here = calm ? { opacity: 1 } : { transform: 'none' };
    const running = travel(coming, page, coming ? [away, here] : [here, away], { ...timing, fill: coming ? 'backwards' : 'forwards' });
    running.onfinish = () => {
      done();
      running.cancel();
    };
    if (calm) return running;
    const under = { transform: `translateX(-${UNDER * 100}%)`, filter: SHADED };
    const flat = { transform: 'none', filter: 'none' };
    for (const node of behind) travel(coming, node, coming ? [flat, under] : [under, flat]);
    return running;
  };

  const open = (from = document.activeElement) => {
    if (state.open) return;
    opened();
    visit += 1;
    opener = from instanceof Element ? { node: from, act: from.dataset.action, id: from.dataset.id } : null;
    Object.assign(state, { open: true, load: 'loading', notes: [], edit: null, saving: false, error: null, newer: null });
    area = null;
    page.querySelector('.mback span').textContent = home();
    page.hidden = false;
    page.inert = false;
    root.classList.add('memoryon');
    draw();
    body.scrollTop = 0;
    const run = slide(true);
    moved();
    there = arrival(page, run, title);
    void load();
  };

  const close = ({ refocus = true } = {}) => {
    if (!state.open) return;
    closePop(false);
    closeAsk(false);
    // The offer to bring a note back belongs to the page.
    forget();
    visit += 1;
    state.open = false;
    state.edit = null;
    area = null;
    page.inert = true;
    root.classList.remove('memoryon');
    slide(false);
    moved();
    if (!refocus) return;
    const back = opener?.node.isConnected === true ? opener.node : [...document.querySelectorAll('[data-action="memory-open"]')].find((node) => node.dataset.id === opener?.id);
    back?.focus({ preventScroll: true });
    if (back === undefined || document.activeElement !== back) focusElse();
  };

  const act = (target, keyboard) => {
    const name = target.dataset.action;
    if (name === 'mem-back') close();
    else if (name === 'mem-pop') (state.pop ? closePop : openPop)();
    else if (name === 'mem-ask') ask();
    else if (name === 'mem-no') {
      if (!state.clearing) closeAsk();
    } else if (name === 'mem-yes') void clearAll();
    else if (name === 'mem-switch') void flip();
    else if (name === 'mem-tell') tell();
    else if (name === 'mem-edit') startEdit(target.dataset.id);
    else if (name === 'mem-cancel') stopEdit();
    else if (name === 'mem-save') void save();
    else if (name === 'mem-delete') void remove(keyboard);
    else if (name === 'mem-retry') void reloading(target, load, () => title.focus({ preventScroll: true }));
    else if (name === 'mem-source') {
      const from = noteOf(state.edit)?.source;
      close({ refocus: false });
      if (from !== undefined && from !== null) source(from.conversation);
    }
  };
  for (const node of [page, popw, dlgw]) {
    node.addEventListener('click', (event) => {
      event.stopPropagation();
      const target = event.target.closest('[data-action]');
      // A page still sliding in takes no press but Back.
      if (node === page && target?.dataset.action !== 'mem-back' && !there()) return;
      if (target !== null) act(target, event.detail === 0);
      else if (node === popw) closePop();
    });
  }
  // Tab goes on from the button the menu hangs on.
  popw.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') closePop();
  });
  body.addEventListener('scroll', edges);
  globalThis.visualViewport?.addEventListener?.('resize', () => {
    if (state.open) reveal();
  });

  return {
    open,
    close,
    isOpen: () => state.open,
    /** The controls of the question while it is asked, which holds Tab and the page behind it. */
    stops: () => (state.asking ? [...dlgw.querySelectorAll('button')] : null),
    /** What can be open, the topmost first, for Telegram's Back and Escape. */
    layers: [
      { open: () => state.asking, close: () => void (state.clearing || closeAsk()) },
      { open: () => state.pop, close: () => closePop() },
      { open: () => state.open && state.edit !== null, close: () => stopEdit() },
      { open: () => state.open, close: () => close() },
    ],
  };
}
