// How the reader moves between conversations: the title at the top, the menu at the side, the two actions of a chat or
// a thread, and the one Undo after a delete. It draws what the store holds; showing a conversation is chat.js's work.

import { icon } from './common.js?v=591fdc922a10';
import { isUsed, titleFor, whenLabel } from './conversations.js?v=bd3c77483202';
import { mount } from './markdown.js?v=363430f8be31';

const SEARCH_ABOVE = 8;
const HOLD_MS = 450;
const HOLD_SLACK_PX = 8;
const OUT = 'cubic-bezier(.2,.8,.2,1)';
const IN = 'cubic-bezier(.4,0,1,1)';
const DELETE_FAILED = 'Couldn’t delete. Try again.';
const UNDO_FAILED = 'Couldn’t undo. Try again.';
const RENAME_FAILED = 'Couldn’t rename. Try again.';

function make(tag, attrs, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) if (value !== undefined && value !== false) element.setAttribute(name, value === true ? '' : String(value));
  for (const child of children) if (child) element.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  return element;
}

const glyph = (name, size, width) => mount(document, icon(name, size, width));

/**
 * `current` is the entry on screen, `show` and `showThread` put another one there, `fresh` opens an empty chat and
 * `notify` writes a passing line above the composer. `avatar` is Rais's picture.
 */
export function navigation({ root, store, webApp, avatar, ctx, reduced, current, show, showThread, fresh, notify, opened }) {
  const byId = (id) => document.getElementById(id);
  const parts = { menubtn: byId('menubtn'), who: byId('who'), chattl: byId('chattl'), newchat: byId('newchat'), renok: byId('renok'), scrim: byId('navscrim'), drawer: byId('drawer'), popslot: byId('navpop'), toastslot: byId('toastw'), stage: byId('stage'), composer: byId('composer') };
  if (Object.values(parts).includes(null)) return null;
  const { menubtn, who, chattl, newchat, renok, scrim, drawer, popslot, toastslot, stage, composer } = parts;

  let open = false;
  let closing = false;
  let query = '';
  /** The popover: the entry it acts on and where it hangs, `title` or `row`. */
  let pop = null;
  /** The name being changed: the entry and where its field stands. */
  let renaming = null;
  /** What was just deleted and how to bring it back. */
  let toast = null;
  let printedTitle = '';
  let printedList = '';
  let hadRows = false;

  const entryAt = (key) => store.all().find((entry) => entry.key === key);
  const find = (within, nav, key) => [...within.querySelectorAll(`[data-nav="${nav}"]`)].find((node) => key === undefined || node.dataset.key === key) ?? null;
  const focus = (node) => node?.focus({ preventScroll: true });

  const animate = (node, frames, duration, easing = OUT, delay = 0) => {
    if (typeof node?.animate !== 'function') return Promise.resolve();
    const shown = reduced() ? frames.map((frame) => ({ opacity: frame.opacity ?? 1 })) : frames;
    return node.animate(shown, { duration: reduced() ? 120 : duration, easing: reduced() ? 'linear' : easing, delay: reduced() ? 0 : delay, fill: 'backwards' }).finished.catch(() => {});
  };
  /** An exit: the element keeps its last frame until the caller takes it away. */
  const leave = (node, frames, duration, easing = IN) => {
    if (typeof node?.animate !== 'function') return Promise.resolve();
    const shown = reduced() ? frames.map((frame) => ({ opacity: frame.opacity ?? 1 })) : frames;
    return node.animate(shown, { duration: reduced() ? 120 : duration, easing: reduced() ? 'linear' : easing, fill: 'forwards' }).finished.catch(() => {});
  };
  const restored = (node) => {
    for (const running of node.getAnimations?.() ?? []) running.cancel();
  };

  /** Telegram's Back button stands while there is something of the menu to close. */
  const syncBack = () => {
    try {
      if (open || pop !== null) webApp?.BackButton?.show?.();
      else webApp?.BackButton?.hide?.();
    } catch {
      // Older clients lack the calls; Escape and the scrim close it there.
    }
  };

  const renameField = (entry) => make('input', { class: 'rin', maxlength: 60, 'aria-label': entry.kind === 'thread' ? 'Thread name' : 'Chat name', 'data-key': entry.key, value: titleFor(entry), enterkeyhint: 'done' });

  const drawTitle = () => {
    const entry = current();
    const title = entry.main ? '' : entry.id === null && !isUsed(entry) ? 'New chat' : titleFor(entry);
    const editing = renaming !== null && renaming.where === 'title' && renaming.entry === entry;
    const unread = store.unread(entry);
    const print = JSON.stringify([entry.key, entry.main, entry.id, title, editing, unread, pop?.entry === entry && pop.where === 'title']);
    if (print === printedTitle) return;
    printedTitle = print;

    menubtn.setAttribute('aria-label', unread ? 'Open history, new reply' : 'Open history');
    menubtn.querySelector('.nd')?.remove();
    if (unread) menubtn.appendChild(make('span', { class: 'nd', 'aria-hidden': 'true' }));

    const heldHere = chattl.contains(document.activeElement);
    who.hidden = !entry.main;
    chattl.hidden = entry.main;
    newchat.hidden = editing;
    renok.hidden = !editing;
    if (entry.main) chattl.replaceChildren();
    else if (editing) {
      // A field that is being typed in is left alone.
      if (chattl.querySelector('.rin') === null) chattl.replaceChildren(renameField(entry));
    } else if (entry.id === null) chattl.replaceChildren(make('div', { class: 'who chattl plain' }, make('span', { class: 'nm' }, make('span', {}, title))));
    else {
      const button = make(
        'button',
        { class: 'who chattl', type: 'button', title, 'aria-label': `${title}, rename or delete ${entry.kind}`, 'aria-haspopup': 'menu', 'aria-expanded': pop?.entry === entry && pop.where === 'title' ? 'true' : 'false', 'data-nav': 'titlemenu', 'data-key': entry.key },
        make('span', { class: 'nm' }, make('span', {}, title), glyph('chevron', 14, '2.5')),
      );
      chattl.replaceChildren(button);
      if (heldHere) focus(button);
    }
  };

  const row = (entry, here, thread) => {
    if (renaming !== null && renaming.where === 'menu' && renaming.entry === entry) {
      return make('li', { class: 'trow', 'data-row': entry.key }, make('div', { class: 'ren' }, renameField(entry), make('button', { class: 'ib', type: 'button', 'aria-label': 'Save name', 'data-nav': 'save' }, glyph('check', 20))));
    }
    const on = entry === here;
    const title = titleFor(entry);
    const classes = ['trow', thread ? 'th' : '', on ? 'on' : '', pop?.entry === entry && pop.where === 'row' ? 'held' : '', entry.unread ? 'new' : ''].filter(Boolean).join(' ');
    return make(
      'li',
      { class: classes, 'data-row': entry.key },
      make(
        'button',
        { class: 'row', type: 'button', title, 'aria-current': on ? 'page' : undefined, 'data-nav': 'open', 'data-key': entry.key },
        thread ? glyph('thread', 18) : null,
        make('span', { class: 'rt' }, title),
        entry.unread ? make('span', { class: 'nd', role: 'img', 'aria-label': 'New reply' }) : null,
        make('span', { class: 'rm2' }, whenLabel(entry.at, ctx())),
      ),
      entry.id === null ? null : make('button', { class: 'rowx', type: 'button', 'aria-label': `Rename or delete ${title}`, 'aria-haspopup': 'menu', 'data-nav': 'rowmenu', 'data-key': entry.key }, glyph('dots', 20)),
    );
  };

  /** Where the rows of the list stand, to slide them to their new places. */
  const rowTops = (list) => new Map([...list.querySelectorAll('.trow')].map((node) => [node.dataset.row, node.getBoundingClientRect().top]));

  const drawList = () => {
    const here = current();
    const list = drawer.querySelector('.dlist');
    const chats = store.listed('chat', query);
    const threads = store.listed('thread', query);
    const print = JSON.stringify([
      here.key,
      query,
      pop?.where === 'row' ? pop.entry.key : null,
      renaming?.where === 'menu' ? renaming.entry.key : null,
      [...chats, ...threads].map((entry) => [entry.key, entry.kind, entry.id, titleFor(entry), whenLabel(entry.at, ctx()), entry.unread]),
    ]);
    const main = drawer.querySelector('.mainrow');
    if (here.main) main.setAttribute('aria-current', 'page');
    else main.removeAttribute('aria-current');
    main.classList.toggle('on', here.main);
    if (print === printedList) return;
    printedList = print;

    const held = document.activeElement;
    const heldAs = held instanceof globalThis.HTMLElement && list.contains(held) ? { nav: held.dataset.nav, key: held.dataset.key, field: held.classList.contains('rin') } : null;
    const typed = list.querySelector('.rin')?.value;
    const tops = hadRows ? rowTops(list) : new Map();
    const at = list.scrollTop;
    const sections = [
      ['Chats', chats, false],
      ['Threads', threads, true],
    ].flatMap(([name, entries, thread]) => (entries.length === 0 ? [] : [make('h2', { class: 'dg' }, name), make('ul', {}, ...entries.map((entry) => row(entry, here, thread)))]));
    if (sections.length === 0 && query !== '') sections.push(make('p', { class: 'none' }, 'Nothing found'));
    list.replaceChildren(...sections);
    list.scrollTop = at;
    hadRows = true;
    const field = list.querySelector('.rin');
    if (field !== null && typed !== undefined) field.value = typed;
    if (heldAs?.field) focus(field);
    else if (heldAs !== null) focus(find(list, heldAs.nav, heldAs.key) ?? find(drawer, 'main'));
    for (const node of list.querySelectorAll('.trow')) {
      const before = tops.get(node.dataset.row);
      const by = before === undefined ? 0 : before - node.getBoundingClientRect().top;
      if (by !== 0) animate(node, [{ transform: `translateY(${by}px)` }, { transform: 'none' }], 200);
    }
  };

  const drawSearch = () => {
    const slot = drawer.querySelector('.searchslot');
    const wanted = query !== '' || store.count() > SEARCH_ABOVE;
    let field = slot.querySelector('.search');
    if (!wanted) return slot.replaceChildren();
    if (field === null) {
      field = make('label', { class: 'search' }, glyph('search', 20), make('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search chats and threads' }));
      slot.replaceChildren(field);
    }
    const clear = field.querySelector('.sx');
    if (query !== '' && clear === null) field.appendChild(make('button', { class: 'sx', type: 'button', 'aria-label': 'Clear search', 'data-nav': 'clear' }, glyph('close', 18)));
    else if (query === '') clear?.remove();
  };

  const drawDrawer = () => {
    if (drawer.firstElementChild === null) {
      drawer.replaceChildren(
        make('div', { class: 'searchslot' }),
        make('button', { class: 'mainrow', type: 'button', 'data-nav': 'main' }, make('img', { class: 'av', src: avatar, width: 28, height: 28, alt: '' }), make('span', {}, 'RaisBobo')),
        make('div', { class: 'dlist' }),
      );
    }
    drawSearch();
    drawList();
  };

  const anchorOf = () => (pop.where === 'title' ? find(chattl, 'titlemenu') : find(drawer, 'rowmenu', pop.entry.key));

  const placePop = () => {
    const menu = popslot.firstElementChild;
    const anchor = pop === null ? null : anchorOf();
    if (menu === null || anchor === null) return;
    const frame = root.getBoundingClientRect();
    const box = anchor.getBoundingClientRect();
    const up = box.top - frame.top - menu.offsetHeight - 6 > 8;
    const right = box.right - frame.left;
    // The title's menu hangs from its middle, a row's from the right edge of its button.
    const left = pop.where === 'title' ? box.left - frame.left + box.width / 2 - menu.offsetWidth / 2 : Math.max(8, Math.min(root.offsetWidth - menu.offsetWidth - 8, right - menu.offsetWidth));
    menu.style.left = `${left}px`;
    menu.style.top = `${up ? box.top - frame.top - menu.offsetHeight - 6 : box.bottom - frame.top + 6}px`;
    menu.style.transformOrigin = `${pop.where === 'title' ? '50%' : `${Math.round(right - left - 20)}px`} ${up ? '100%' : '0'}`;
  };

  const openPop = (entry, where) => {
    pop = { entry, where };
    const thread = entry.kind === 'thread';
    popslot.replaceChildren(
      make(
        'div',
        { class: 'moremenu', role: 'menu', 'aria-label': thread ? 'Thread' : 'Chat' },
        make('button', { role: 'menuitem', type: 'button', 'data-nav': 'rename' }, glyph('edit', 18), make('span', {}, 'Rename')),
        make('button', { class: 'del', role: 'menuitem', type: 'button', 'data-nav': 'delete' }, glyph('trash', 18), make('span', {}, thread ? 'Delete thread' : 'Delete chat')),
      ),
    );
    draw();
    placePop();
    focus(popslot.querySelector('button'));
    syncBack();
  };

  const closePop = (refocus = false) => {
    if (pop === null) return;
    const anchor = refocus ? anchorOf() : null;
    const menu = popslot.firstElementChild;
    pop = null;
    if (menu !== null) {
      menu.inert = true;
      void leave(menu, [{ opacity: 1 }, { opacity: 0 }], 100).then(() => menu.remove());
    }
    draw();
    focus(anchor);
    syncBack();
  };

  const openMenu = () => {
    if (open) return;
    open = true;
    closing = false;
    query = '';
    printedList = '';
    hadRows = false;
    restored(drawer);
    restored(scrim);
    scrim.hidden = false;
    drawer.hidden = false;
    menubtn.setAttribute('aria-expanded', 'true');
    draw();
    void animate(scrim, [{ opacity: 0 }, { opacity: 1 }], 240);
    void animate(drawer, [{ transform: 'translateX(-100%)', opacity: 1 }, { transform: 'none', opacity: 1 }], 280);
    focus(find(drawer, 'main'));
    syncBack();
    opened();
  };

  const closeMenu = async (refocus = true) => {
    if (!open) return;
    open = false;
    closing = true;
    pop = null;
    popslot.replaceChildren();
    if (renaming?.where === 'menu') renaming = null;
    menubtn.setAttribute('aria-expanded', 'false');
    stage.inert = composer.inert = false;
    draw();
    if (refocus) focus(menubtn);
    syncBack();
    await Promise.all([leave(drawer, [{ transform: 'none', opacity: 1 }, { transform: 'translateX(-100%)', opacity: reduced() ? 0 : 1 }], 200), leave(scrim, [{ opacity: 1 }, { opacity: 0 }], 160)]);
    if (!closing) return;
    closing = false;
    drawer.hidden = true;
    scrim.hidden = true;
    restored(drawer);
    restored(scrim);
  };

  const startRename = () => {
    const { entry, where } = pop;
    closePop();
    renaming = { entry, where: where === 'title' ? 'title' : 'menu' };
    draw();
    const field = (where === 'title' ? chattl : drawer).querySelector('.rin');
    focus(field);
    field?.select?.();
  };

  const saveRename = async () => {
    if (renaming === null) return;
    const { entry, where } = renaming;
    const value = (where === 'title' ? chattl : drawer).querySelector('.rin')?.value ?? '';
    renaming = null;
    const saved = store.rename(entry, value);
    draw();
    focus(where === 'title' ? find(chattl, 'titlemenu') : find(drawer, 'open', entry.key));
    if (!(await saved)) notify(RENAME_FAILED);
    draw();
  };

  const cancelRename = () => {
    const { entry, where } = renaming;
    renaming = null;
    draw();
    focus(where === 'title' ? find(chattl, 'titlemenu') : find(drawer, 'open', entry.key));
  };

  const drawToast = () => {
    const shown = toastslot.firstElementChild;
    root.classList.toggle('toasted', toast !== null);
    if (toast === null) {
      if (shown !== null && !shown.classList.contains('leaving')) shown.remove();
      return;
    }
    // One place on screen, the top edge of the composer, whether or not the menu is open.
    toastslot.style.bottom = `${composer.offsetHeight || 60}px`;
    if (shown?.toast === toast) return;
    const node = make(
      'div',
      { class: 'toast', role: 'status' },
      glyph('check', 18),
      make('span', {}, toast.words),
      make('button', { type: 'button', class: 'undo', 'data-nav': 'undo' }, 'Undo'),
      make('button', { type: 'button', class: 'tx2', 'aria-label': 'Dismiss', 'data-nav': 'dismiss' }, glyph('close', 18)),
    );
    node.toast = toast;
    toastslot.replaceChildren(node);
    void animate(node, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], 200);
  };

  const destroy = async (keyboard) => {
    const { entry, where } = pop;
    closePop();
    const here = current();
    const goes = [entry, ...store.under(entry)];
    const inside = goes.includes(here);
    if (where === 'row') await leave([...drawer.querySelectorAll('.trow')].find((node) => node.dataset.row === entry.key), [{ opacity: 1 }, { opacity: 0 }], 120);
    const gone = store.remove(entry);
    if (inside) show(store.main);
    const mine = {
      words: entry.kind === 'thread' ? 'Thread deleted' : gone.taken.length > 1 ? 'Chat and threads deleted' : 'Chat deleted',
      undo: async () => {
        const back = gone.undo();
        if (inside) show(here);
        draw();
        if (await back) return;
        if (inside && current() === here) show(store.main);
        toast = mine;
        notify(UNDO_FAILED);
        draw();
      },
    };
    toast = mine;
    draw();
    if (keyboard) focus(toastslot.querySelector('.undo'));
    if (await gone.done) return;
    if (toast === mine) toast = null;
    notify(DELETE_FAILED);
    draw();
  };

  const undo = () => {
    const mine = toast;
    if (mine === null) return;
    toast = null;
    void mine.undo();
    draw();
    focus(open ? find(drawer, 'main') : menubtn);
  };

  const dismiss = async () => {
    const node = toastslot.firstElementChild;
    if (node === null) return;
    toast = null;
    node.classList.add('leaving');
    root.classList.remove('toasted');
    await leave(node, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(8px)' }], 160);
    node.remove();
  };

  /** Brings the title, the menu and the toast in line with the store; safe to call after every draw of the chat. */
  function draw() {
    if (renaming !== null && renaming.entry.removed) renaming = null;
    drawTitle();
    if (open) drawDrawer();
    drawToast();
    // While the menu is open the rest of the page takes neither taps nor focus.
    for (const node of [menubtn, who, chattl, newchat, renok]) node.inert = open;
    // The list and the composer belong to the chat, which closes them for its own sheet; `closeMenu` gives them back.
    if (open) stage.inert = composer.inert = true;
  }

  const leaveForAnother = () => {
    renaming = null;
    closePop();
  };

  const choose = async (entry) => {
    leaveForAnother();
    await closeMenu(false);
    if (entry === current()) return focus(menubtn);
    if (entry.kind === 'thread') showThread(entry);
    else show(entry);
  };

  const act = (target, keyboard) => {
    const { nav, key } = target.dataset;
    if (nav === 'menu') openMenu();
    else if (nav === 'close') void closeMenu();
    else if (nav === 'new') {
      leaveForAnother();
      fresh();
    } else if (nav === 'main') void choose(store.main);
    else if (nav === 'open') void choose(entryAt(key));
    else if (nav === 'titlemenu' || nav === 'rowmenu') {
      if (pop !== null && pop.entry.key === key) closePop();
      else openPop(entryAt(key), nav === 'titlemenu' ? 'title' : 'row');
    } else if (nav === 'rename' && pop !== null) startRename();
    else if (nav === 'delete' && pop !== null) void destroy(keyboard);
    else if (nav === 'save') void saveRename();
    else if (nav === 'undo') undo();
    else if (nav === 'dismiss') void dismiss();
    else if (nav === 'clear') {
      query = '';
      const field = drawer.querySelector('input');
      field.value = '';
      draw();
      focus(field);
    }
  };

  let press = 0;
  let held = false;
  const release = () => {
    window.clearTimeout(press);
    press = 0;
  };
  const rowOf = (event) => (event.target instanceof Element ? event.target.closest('[data-nav="open"]') : null);
  const hold = (button) => {
    const entry = entryAt(button.dataset.key);
    if (entry !== undefined && entry.id !== null) openPop(entry, 'row');
  };
  let from = null;
  root.addEventListener('pointerdown', (event) => {
    held = false;
    const button = rowOf(event);
    if (button === null || (event.button ?? 0) !== 0) return;
    from = { x: event.clientX, y: event.clientY };
    release();
    press = window.setTimeout(() => {
      held = true;
      hold(button);
    }, HOLD_MS);
  });
  root.addEventListener('pointermove', (event) => {
    if (press !== 0 && Math.hypot(event.clientX - from.x, event.clientY - from.y) > HOLD_SLACK_PX) release();
  });
  for (const type of ['pointerup', 'pointercancel']) root.addEventListener(type, release);
  root.addEventListener('contextmenu', (event) => {
    const button = rowOf(event);
    if (button === null) return;
    event.preventDefault();
    release();
    if (pop === null) hold(button);
  });

  root.addEventListener('click', (event) => {
    const origin = event.target instanceof Element ? event.target : null;
    if (origin === null) return;
    // The click that ends a long press has done its work already.
    if (held) {
      held = false;
      if (origin.closest('[data-nav="open"]') !== null) return;
    }
    const target = origin.closest('[data-nav]');
    if (pop !== null && origin.closest('.moremenu') === null && !['titlemenu', 'rowmenu'].includes(target?.dataset.nav)) {
      closePop();
      // A tap beside the menu of a row only closes it.
      if (target === null || target.dataset.nav === 'open') return;
    }
    // A click the keyboard made carries no pointer position.
    if (target !== null) act(target, event.detail === 0);
  });
  root.addEventListener('input', (event) => {
    if (!open || !(event.target instanceof Element) || event.target.getAttribute('type') !== 'search') return;
    query = event.target.value;
    draw();
  });
  document.addEventListener(
    'keydown',
    (event) => {
      const taken = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      const typing = event.target instanceof Element && event.target.classList.contains('rin');
      if (event.key === 'Escape' && (open || pop !== null || renaming !== null)) {
        taken();
        if (pop !== null) closePop(true);
        else if (renaming !== null) cancelRename();
        else void closeMenu();
        return;
      }
      if (event.key === 'Enter' && typing && !event.isComposing) {
        taken();
        void saveRename();
        return;
      }
      if (pop !== null && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        const items = [...popslot.querySelectorAll('button')];
        const at = items.indexOf(event.target);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        taken();
        focus(items[next]);
        return;
      }
      if (event.key !== 'Tab') return;
      if (pop !== null) return closePop(true);
      if (!open) return;
      // Focus goes round inside the menu.
      const stops = [...drawer.querySelectorAll('button, input')];
      const toasted = [...toastslot.querySelectorAll('button')];
      const all = [...stops, ...toasted];
      const at = all.indexOf(document.activeElement);
      taken();
      focus(all[(at + (event.shiftKey ? -1 : 1) + all.length) % all.length]);
    },
    true,
  );
  try {
    webApp?.BackButton?.onClick?.(() => {
      if (pop !== null) closePop();
      else if (open) void closeMenu();
    });
  } catch {
    // Older clients lack the call.
  }

  return { draw, isOpen: () => open };
}
