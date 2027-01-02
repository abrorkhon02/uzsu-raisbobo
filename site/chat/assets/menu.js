// How the reader moves between conversations: the title at the top, the menu at the side, the two actions of a chat or
// a thread, and the one Undo after a delete. It draws what the store holds; showing a conversation is chat.js's work.

import { el, icon, placeTile } from './common.js?v=d2b1d9a14eb6';
import { isUsed, titleFor, whenLabel } from './conversations.js?v=8ea0f6bc2e33';
import { mount } from './markdown.js?v=f8b54a388319';
import { appear, CALM_MS, comeIn, CURVE as OUT, ENTER, farewell, fingerSpeed, FLICK_PX_PER_MS, LEAVE, SWIPE_SLOP_PX, wayOut } from './motion.js?v=3b9f05f6c709';
import { pressTaken } from './press.js?v=9c4bf0f99266';

const SEARCH_ABOVE = 8;
const NAME_MS = 140;
const HEAD_MS = 120;
const HOLD_MS = 450;
const HOLD_SLACK_PX = 8;
/** How near the left edge a finger starts that pulls the menu in. */
const EDGE_PX = 24;
/** What takes a finger at the edge itself: the field, and what scrolls sideways. */
const OWN_FINGER = '.composer, pre, .tbl, .sugs, input';
/** Where the drawer and its scrim come from when the menu opens. */
const AWAY = { drawer: { transform: 'translateX(-100%)', opacity: 1 }, scrim: { opacity: 0 } };
const IN = 'cubic-bezier(.4,0,1,1)';
/** The width of the drawer on all but the narrowest phones. */
const DRAWER_PX = 312;
/** The menu stands beside the chat in a window this wide and this tall; in any other it is the drawer. */
const WIDE_ENOUGH = '(min-width: 872px)';
const ROOM_BESIDE = `${WIDE_ENOUGH} and (min-height: 600px)`;
/** Where the device keeps that the menu beside the chat is hidden. */
const SIDE_KEY = 'rais.menu';
/** How long a keyboard takes to leave the window after its field lost the focus. */
const KEYBOARD_MS = 400;
const fits = (query) => globalThis.matchMedia?.(query).matches === true;
const typing = () => document.activeElement?.matches?.('input, textarea') === true;
/**
 * The one rule for where the menu is. A tablet's keyboard shortens the window, so a menu that already stands beside the
 * chat stays while a field is typed in.
 */
const roomBeside = (standing) => fits(ROOM_BESIDE) || (standing && typing() && fits(WIDE_ENOUGH));
const keptHidden = () => {
  try {
    return globalThis.localStorage?.getItem(SIDE_KEY) === 'closed';
  } catch {
    return false;
  }
};
const keepHidden = (hidden) => {
  try {
    if (hidden) globalThis.localStorage?.setItem(SIDE_KEY, 'closed');
    else globalThis.localStorage?.removeItem(SIDE_KEY);
  } catch {
    // A webview that refuses storage forgets the choice with the page.
  }
};
export const DELETE_FAILED = 'Couldn’t delete. Try again.';
/** How long a delete can be undone. */
const UNDO_MS = 6000;
const UNDO_FAILED = 'That did not work. Try again.';
const RENAME_FAILED = 'Couldn’t rename. Try again.';

function make(tag, attrs, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) if (value !== undefined && value !== false) element.setAttribute(name, value === true ? '' : String(value));
  for (const child of children) if (child) element.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  return element;
}

const glyph = (name, size, width) => mount(document, icon(name, size, width));

/**
 * `current` is the entry on screen, `show` and `showThread` put another one there, `back` leaves the thread on screen
 * for the view `home` names, `fresh` opens an empty chat and `notify` writes a passing line above the composer.
 * `avatar` is Rais's picture. `free` says whether a finger at the edge may pull the menu in; `closeSmall`
 * closes the popovers and menus of the page as it does. `keepingPlace` makes a change that re-wraps the chat and leaves
 * the reader where they were.
 */
export function navigation({ root, store, avatar, ctx, reduced, current, show, showThread, back, home, fresh, notify, free, closeSmall, opened, reread, listChanged, say, holdPage, syncBack, person, settings, peopleList, library, taskList, questionList, keepingPlace }) {
  const byId = (id) => document.getElementById(id);
  const parts = { menubtn: byId('menubtn'), who: byId('who'), chattl: byId('chattl'), newchat: byId('newchat'), thdots: byId('thdots'), renok: byId('renok'), scrim: byId('navscrim'), drawer: byId('drawer'), popslot: byId('navpop'), toastslot: byId('toastw'), composer: byId('composer'), text: byId('text') };
  if (Object.values(parts).includes(null)) return null;
  const { menubtn, who, chattl, newchat, thdots, renok, scrim, drawer, popslot, toastslot, composer, text } = parts;

  let open = false;
  /** The menu has just come into view and may still take its rows. */
  let unveiled = false;
  /** Whether the window has room beside the chat; the menu then stands there unless it was hidden. */
  let wide = false;
  let tucked = keptHidden();
  const beside = () => wide && !tucked;
  /** Whether the list of conversations is on screen, as the drawer or beside the chat. */
  const onScreen = () => open || beside();
  const header = menubtn.parentElement;
  /** Counts the openings and closings: a close that another one followed hides nothing. */
  let turn = 0;
  let query = '';
  /** The popover: the entry it acts on and where it hangs, `title` or `row`. */
  let pop = null;
  /** The name being changed: the entry and where its field stands. */
  let renaming = null;
  /** What was just deleted and how to bring it back. One with `commit` is not deleted on the server yet. */
  let toast = null;
  /** Offers with a `key` whose place another note took while their time ran, the newest last; each comes back after it. */
  const waiting = [];
  let toastTimer = 0;
  /** Ends an offer at its `until`, also one that a pointer or the focus holds. */
  let untilTimer = 0;
  /** What is left of the toast's time, when it last started to run, and what stands on the toast and stops it. */
  let toastLeft = UNDO_MS;
  let toastSince = 0;
  const toastHeld = new Set();
  /** Where the focus stood before the toast took it. */
  let cameFrom = null;
  let printedTitle = '';
  /** The conversation whose name the header shows. */
  let titled = null;
  let printedList = '';
  /** The search the list was last drawn for. */
  let listedFor = '';
  let hadRows = false;
  /** Conversations seen with nothing new in them, so that a reply is told once, when it comes. */
  const wasRead = new WeakSet();

  const entryAt = (key) => store.all().find((entry) => entry.key === key);
  const find = (within, nav, key) => [...within.querySelectorAll(`[data-nav="${nav}"]`)].find((node) => key === undefined || node.dataset.key === key) ?? null;
  const focus = (node) => node?.focus({ preventScroll: true });
  const usable = (node) => {
    if (!node || !root.contains(node) || node.disabled) return false;
    for (let at = node; at; at = at.parentElement) if (at.inert || at.hidden) return false;
    return true;
  };

  const animate = (node, frames, duration, easing = OUT, delay = 0) => {
    if (typeof node?.animate !== 'function') return Promise.resolve();
    const shown = reduced() ? frames.map((frame) => ({ opacity: frame.opacity ?? 1 })) : frames;
    return node.animate(shown, { duration: reduced() ? CALM_MS : duration, easing: reduced() ? 'linear' : easing, delay: reduced() ? 0 : delay, fill: 'backwards' }).finished.catch(() => {});
  };
  /** An exit: the element keeps its last frame until the caller takes it away. */
  const leave = (node, frames, duration, easing = IN) => {
    if (typeof node?.animate !== 'function') return Promise.resolve();
    const shown = reduced() ? frames.map((frame) => ({ opacity: frame.opacity ?? 1 })) : frames;
    return node.animate(shown, { duration: reduced() ? CALM_MS : duration, easing: reduced() ? 'linear' : easing, fill: 'forwards' }).finished.catch(() => {});
  };
  const restored = (node) => {
    for (const running of node.getAnimations?.() ?? []) running.cancel();
  };
  /** The side menu, what dims for it and what makes room for it as it comes; `held` waits until it has been drawn. */
  const arrive = (node, frames, held) => {
    if (!held) return animate(node, frames, ENTER.duration, ENTER.easing);
    if (typeof node?.animate !== 'function') return Promise.resolve();
    const shown = reduced() ? frames.map((frame) => ({ opacity: frame.opacity ?? 1 })) : frames;
    return comeIn(node, shown, reduced() ? { duration: CALM_MS, easing: 'linear' } : {}).finished.catch(() => {});
  };

  /** Where the drawer and the scrim stand now, in a move or under a finger: what moves them next starts there. */
  const stands = () => {
    const at = (node) => {
      const { transform, opacity } = globalThis.getComputedStyle(node);
      return { transform, opacity };
    };
    return { drawer: at(drawer), scrim: { opacity: at(scrim).opacity } };
  };
  const settle = () => {
    for (const node of [drawer, scrim]) {
      restored(node);
      node.style.transform = node.style.opacity = '';
    }
  };
  /** Brings the drawer and the scrim to their open places. One under a finger goes on at once. */
  const rise = (from) => {
    settle();
    const held = from === AWAY;
    void arrive(scrim, [from.scrim, { opacity: 1 }], held);
    void arrive(drawer, [from.drawer, { transform: 'none', opacity: 1 }], held);
  };

  const renameField = (entry) => make('input', { class: 'rin', maxlength: 60, 'aria-label': entry.kind === 'thread' ? 'Thread name' : 'Chat name', 'data-key': entry.key, value: titleFor(entry), enterkeyhint: 'done' });

  /** A chat opened by its id alone, after a reload, has no name until the server gives it. */
  const nameless = (entry) => entry.id !== null && entry.title === '' && entry.chat?.state.phase === 'loading';
  /** What shows the name of the conversation on screen; null while it is being changed, or while a thread keeps it back. */
  const nameNode = () => {
    if (!who.hidden) return who;
    const shown = chattl.querySelector('.rin') === null ? chattl.firstElementChild : null;
    if (shown === null || !shown.classList.contains('way')) return shown;
    return chattl.parentElement.classList.contains('titled') ? shown.querySelector('.ttl') : null;
  };
  /**
   * Notes the name in the header before it is drawn anew; called after that, what this returns lets another name fade in
   * as the one before it fades out. Into a thread and back the whole header moves instead.
   */
  const titleSwap = (entry) => {
    const old = nameNode();
    const unnamed = who.hidden && chattl.firstElementChild === null;
    const apart = titled === null || (titled.kind === 'thread') !== (entry.kind === 'thread');
    titled = entry;
    if (apart || (old === null && !unnamed)) return () => {};
    const words = old?.textContent.trim();
    const go = old === null ? null : farewell(old, { reduced, host: chattl.parentElement, to: 'none', ms: NAME_MS });
    return () => {
      const name = nameNode();
      if (name === null || name.textContent.trim() === words) return;
      go?.();
      appear([name], reduced() ? undefined : NAME_MS);
    };
  };
  const drawTitle = () => {
    const entry = current();
    const thread = entry.kind === 'thread';
    const gone = entry.removed || entry.chat?.state.phase === 'removed';
    // A thread is named by the server, or until then by the question of the answer it follows.
    const title = entry.main ? '' : thread ? (gone ? '' : entry.title || entry.heading || '') : nameless(entry) ? '' : entry.id === null && !isUsed(entry) ? 'New chat' : titleFor(entry);
    const editing = renaming !== null && renaming.where === 'title' && renaming.entry === entry;
    const unread = store.unread(entry);
    const from = thread ? home(entry) : null;
    const backTo = from === null ? '' : from.main ? 'Rais' : titleFor(from);
    const held = gone || entry.id === null;
    const print = JSON.stringify([entry.key, entry.main, entry.id, title, editing, unread, pop?.entry === entry && pop.where === 'title', thread, backTo, held, wide, tucked]);
    if (print === printedTitle) return;
    printedTitle = print;
    const swapped = titleSwap(entry);

    // Beside the chat the list shows its own dots.
    const dot = unread && !beside();
    const name = wide ? (tucked ? 'Show menu' : 'Hide menu') : 'Open history';
    menubtn.setAttribute('aria-label', dot ? `${name}, new reply` : name);
    menubtn.setAttribute('aria-expanded', String(onScreen()));
    menubtn.querySelector('.nd')?.remove();
    if (dot) menubtn.appendChild(make('span', { class: 'nd', 'aria-hidden': 'true' }));

    const heldHere = chattl.contains(document.activeElement);
    who.hidden = !entry.main;
    chattl.hidden = entry.main;
    // In the header its place is taken by what a thread or a rename needs; at the menu's corner it always has one.
    newchat.hidden = !wide && (editing || thread);
    renok.hidden = !editing;
    thdots.hidden = editing || !thread || held;
    thdots.setAttribute('data-key', entry.key);
    thdots.setAttribute('aria-expanded', pop?.entry === entry && pop.where === 'title' ? 'true' : 'false');
    if (entry.main || (title === '' && !thread)) chattl.replaceChildren();
    else if (editing) {
      // A field that is being typed in is left alone.
      if (chattl.querySelector('.rin') === null) chattl.replaceChildren(renameField(entry));
    } else if (thread) {
      const way = make(
        'button',
        { class: 'way', type: 'button', 'aria-label': ['Thread', title, `back to ${backTo}`].filter(Boolean).join(', '), 'data-nav': 'back' },
        make('span', { class: 'kk' }, glyph('back', 14, '2.5'), 'Thread'),
        make('span', { class: 'ttl', title: title === '' ? undefined : title }, title),
      );
      chattl.replaceChildren(way);
      if (heldHere) focus(way);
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
    swapped();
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
        thread ? make('span', { class: 'vh' }, 'Thread: ') : null,
        make('span', { class: 'rt' }, title),
        entry.unread ? make('span', { class: 'nd', role: 'img', 'aria-label': 'New reply' }) : null,
        make('span', { class: 'rm2' }, whenLabel(entry.at, ctx())),
      ),
      entry.id === null ? null : make('button', { class: 'rowx', type: 'button', 'aria-label': `Rename or delete ${thread ? 'Thread: ' : ''}${title}`, 'aria-haspopup': 'menu', 'data-nav': 'rowmenu', 'data-key': entry.key }, glyph('dots', 20)),
    );
  };

  /** What stands in the list by name: its rows, and the headings of its sections. */
  const lineOf = (node) => node.dataset.row ?? node.textContent;
  const listLines = (list) => [...list.querySelectorAll('.trow, .dg')].filter((node) => !node.classList.contains('leaving'));

  /** The main chat's row: the mark of the chat on screen, the dot of a new reply and when it was last written to. */
  const drawMain = (node, here) => {
    const { unread, chat } = store.main;
    if (here.main) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
    node.classList.toggle('on', here.main);
    node.classList.toggle('new', unread);
    node.setAttribute('aria-label', unread ? 'Main chat with RaisBobo, new reply' : 'Main chat with RaisBobo');
    const time = node.querySelector('.rm2');
    const dot = node.querySelector('.nd');
    if (unread && dot === null) node.insertBefore(make('span', { class: 'nd', role: 'img', 'aria-label': 'New reply' }), time);
    else if (!unread) dot?.remove();
    time.textContent = whenLabel(chat?.state.rows.findLast((item) => item.at)?.at ?? '', ctx());
  };

  const drawList = () => {
    const here = current();
    const list = drawer.querySelector('.dlist');
    const chats = store.listed('chat', query);
    const threads = store.listed('thread', query);
    // Beside the chat, a thread the list does not hold yet marks the chat it belongs to.
    const marked = beside() && here.kind === 'thread' && !isUsed(here) ? home(here) : here;
    const print = JSON.stringify([
      marked.key,
      query,
      pop?.where === 'row' ? pop.entry.key : null,
      renaming?.where === 'menu' ? renaming.entry.key : null,
      [...chats, ...threads].map((entry) => [entry.key, entry.kind, entry.id, titleFor(entry), whenLabel(entry.at, ctx()), entry.unread]),
    ]);
    drawMain(drawer.querySelector('.mainrow'), marked);
    if (print === printedList) return;
    printedList = print;

    const held = document.activeElement;
    const heldAs = held instanceof globalThis.HTMLElement && list.contains(held) ? { nav: held.dataset.nav, key: held.dataset.key, field: held.classList.contains('rin') } : null;
    const typed = list.querySelector('.rin')?.value;
    // What a search takes in and out just changes; anything else is seen to come and go.
    const seen = hadRows && listedFor === query;
    listedFor = query;
    const lines = hadRows ? listLines(list) : [];
    const tops = new Map(lines.map((node) => [lineOf(node), node.getBoundingClientRect().top]));
    const goodbyes = seen ? lines.filter((node) => node.matches('.dg')).map((node) => [node.textContent, farewell(node, { reduced, host: list, to: 'none', ms: HEAD_MS })]) : [];
    const at = list.scrollTop;
    const sections = [
      ['Chats', chats, false],
      ['Threads', threads, true],
    ].flatMap(([name, entries, thread]) => (entries.length === 0 ? [] : [make('h2', { class: 'dg' }, name), make('ul', {}, ...entries.map((entry) => row(entry, marked, thread)))]));
    if (sections.length === 0 && query !== '') sections.push(make('p', { class: 'none' }, 'Nothing found'));
    list.replaceChildren(...sections);
    list.scrollTop = at;
    hadRows = true;
    const field = list.querySelector('.rin');
    if (field !== null && typed !== undefined) field.value = typed;
    if (heldAs?.field) focus(field);
    else if (heldAs !== null) focus(find(list, heldAs.nav, heldAs.key) ?? find(drawer, 'main'));
    const now = listLines(list);
    for (const node of now) {
      const before = tops.get(lineOf(node));
      const by = before === undefined ? 0 : before - node.getBoundingClientRect().top;
      if (by !== 0) animate(node, [{ transform: `translateY(${by}px)` }, { transform: 'none' }], 200);
      else if (before === undefined && seen) {
        if (node.matches('.dg')) appear([node], HEAD_MS);
        else animate(node, [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], 200);
      }
    }
    for (const [name, go] of goodbyes) if (!now.some((node) => lineOf(node) === name)) go();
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

  /**
   * The tiles above the chats, in their order, each for a person whom the server said has it. Two of them carry a number,
   * with the word a screen reader hears after it.
   */
  const ROWS = [
    { cls: 'peoplerow', nav: 'people', place: 'people', words: 'People', has: () => settings.hasPeople() },
    { cls: 'tasksrow', nav: 'tasks', place: 'tasks', words: 'My tasks', has: () => store.hasTasks(), count: () => taskList.count(), unit: 'open' },
    { cls: 'pagesrow', nav: 'pages', place: 'pages', words: 'Notion pages', has: () => store.hasPages() },
    { cls: 'questionsrow', nav: 'questions', place: 'questions', words: 'Questions', has: () => store.hasQuestions(), count: () => questionList.count(), unit: 'to answer' },
  ];

  const addRows = () => {
    // From the lowest up, each in front of the one already below it.
    let below = drawer.querySelector('.mainrow');
    for (const { cls, nav, place, words, has, count } of [...ROWS].reverse()) {
      let node = drawer.querySelector(`.${cls}`);
      if (node === null && has()) {
        node = mount(document, placeTile(place, 'button', { class: cls, type: 'button' }, el('span', { class: 'plwords' }, el('span', null, words), ...(count ? [el('span', { class: 'count' })] : []))));
        node.setAttribute('data-nav', nav);
        drawer.insertBefore(node, below);
      }
      below = node ?? below;
    }
  };

  /** A number that is not known yet, and none at all, show nothing. */
  const drawCounts = () => {
    for (const { cls, words, count, unit } of ROWS) {
      const node = count === undefined ? null : drawer.querySelector(`.${cls}`);
      if (node === null) continue;
      const known = count();
      const shown = known > 0 ? String(known) : '';
      node.querySelector('.count').textContent = shown;
      if (shown === '') node.removeAttribute('aria-label');
      else node.setAttribute('aria-label', `${words}, ${shown} ${unit}`);
    }
  };

  const drawDrawer = () => {
    if (drawer.firstElementChild === null) {
      drawer.replaceChildren(
        make('div', { class: 'searchslot' }),
        make(
          'button',
          { class: 'mainrow', type: 'button', 'data-nav': 'main', 'aria-describedby': 'mainsub maintime' },
          make('img', { class: 'av', src: avatar, width: 36, height: 36, alt: '' }),
          make('span', { class: 'mt' }, 'Main chat'),
          make('span', { class: 'ms', id: 'mainsub' }, 'Same as in Telegram'),
          make('span', { class: 'rm2', id: 'maintime' }),
        ),
        make('div', { class: 'dlist' }),
      );
      // The person's row opens My profile.
      if (person !== null) {
        drawer.appendChild(
          make(
            'button',
            { class: 'merow', type: 'button', 'data-nav': 'settings' },
            make('span', { class: 'pic', 'aria-hidden': 'true' }, person.initials),
            make('span', { class: 't' }, make('b', {}, person.name), make('small', {}, 'My profile')),
            glyph('chevron', 18),
          ),
        );
      }
    }
    // No row comes into a menu that is open under a finger, nor into one on its way out. Beside the chat the menu always
    // stands, and takes them as they are known.
    if (unveiled || beside()) addRows();
    unveiled = false;
    drawer.querySelector('.peoplerow')?.classList.toggle('on', beside() && peopleList.isOpen());
    drawer.querySelector('.pagesrow')?.classList.toggle('on', beside() && library.isOpen());
    drawer.querySelector('.tasksrow')?.classList.toggle('on', beside() && taskList.isOpen());
    drawer.querySelector('.questionsrow')?.classList.toggle('on', beside() && questionList.isOpen());
    drawCounts();
    drawer.querySelector('.merow')?.classList.toggle('on', beside() && settings.isOpen());
    drawSearch();
    drawList();
  };

  /** What opens the actions of the conversation on screen: its title, on a thread the button beside it. */
  const titleButton = (entry) => (entry.kind === 'thread' ? thdots : find(chattl, 'titlemenu'));
  const anchorOf = ({ entry, where }) => (where === 'title' ? titleButton(entry) : find(drawer, 'rowmenu', entry.key));

  const placePop = () => {
    const menu = popslot.firstElementChild;
    const anchor = pop === null ? null : anchorOf(pop);
    if (menu === null || anchor === null) return;
    const frame = root.getBoundingClientRect();
    const box = anchor.getBoundingClientRect();
    const up = box.top - frame.top - menu.offsetHeight - 6 > 8;
    const right = box.right - frame.left;
    // The title's menu hangs from its middle; a row's, and a thread's, from the right edge of its button.
    const middle = pop.where === 'title' && pop.entry.kind !== 'thread';
    const left = middle ? box.left - frame.left + box.width / 2 - menu.offsetWidth / 2 : Math.max(8, Math.min(root.offsetWidth - menu.offsetWidth - 8, right - menu.offsetWidth));
    menu.classList.toggle('below', !up);
    menu.style.left = `${left}px`;
    menu.style.top = `${up ? box.top - frame.top - menu.offsetHeight - 6 : box.bottom - frame.top + 6}px`;
    menu.style.transformOrigin = `${middle ? '50%' : `${Math.round(right - left - 20)}px`} ${up ? '100%' : '0'}`;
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
    const was = pop;
    const menu = popslot.firstElementChild;
    pop = null;
    if (menu !== null) {
      menu.inert = true;
      void leave(menu, [{ opacity: 1 }, { opacity: 0 }], 100).then(() => menu.remove());
    }
    draw();
    // Drawing builds the button anew.
    if (refocus) focus(anchorOf(was));
    syncBack();
  };

  /** On its way out the menu takes no tap and no focus. */
  const reach = (on) => {
    for (const node of [drawer, scrim]) {
      node.classList.toggle('leaving', !on);
      node.inert = !on;
    }
  };

  /** The list starts afresh each time it comes into view. */
  const startList = () => {
    query = '';
    const words = drawer.querySelector('.search input');
    if (words !== null) words.value = '';
    printedList = '';
    hadRows = false;
  };

  /** Puts the drawer and its scrim on the page, on their way in or under a finger. */
  const unveil = () => {
    turn += 1;
    unveiled = true;
    startList();
    scrim.hidden = false;
    drawer.hidden = false;
    reach(true);
  };
  /** Takes them off again; `speed` is that of the finger that let go, in px per ms. */
  const withdraw = async (speed) => {
    const mine = (turn += 1);
    const from = stands();
    const { duration, easing } = wayOut(drawer.getBoundingClientRect().right - root.getBoundingClientRect().left, speed);
    settle();
    await Promise.all([leave(drawer, [from.drawer, { transform: 'translateX(-100%)', opacity: reduced() ? 0 : 1 }], duration, easing), leave(scrim, [from.scrim, { opacity: 0 }], duration, easing)]);
    if (mine !== turn) return;
    drawer.hidden = true;
    scrim.hidden = true;
    settle();
  };

  /** What the styles of a wide window go by, and nothing else does. */
  const dress = () => {
    if (wide) root.setAttribute('data-side', tucked ? 'closed' : 'open');
    else root.removeAttribute('data-side');
  };

  /**
   * Follows the window across the limit. The two buttons move between the header and the window's corner, an open drawer
   * stays as the menu beside the chat, and on the way back the drawer is closed. Beside the chat the buttons and the menu
   * stand before it in the document, so that Tab goes through them in the order they are seen. A blocked page has no menu
   * to stand.
   */
  const judge = () => {
    const next = !root.classList.contains('blocked') && roomBeside(wide);
    if (next === wide) return;
    wide = next;
    const held = document.activeElement;
    const inMenu = drawer.contains(held);
    const stayed = open;
    if (wide && open) tucked = false;
    open = false;
    turn += 1;
    if (pop?.where === 'row') {
      pop = null;
      popslot.replaceChildren();
    }
    if (renaming?.where === 'menu') renaming = null;
    if (!stayed) startList();
    keepingPlace(() => {
      dress();
      // A list that is moved in the document starts again at its top.
      const list = drawer.querySelector('.dlist');
      const at = list?.scrollTop;
      if (wide) {
        const pane = byId('pane');
        for (const node of [menubtn, newchat, drawer]) root.insertBefore(node, pane);
      } else {
        header.insertBefore(menubtn, who);
        header.insertBefore(newchat, thdots);
        root.insertBefore(drawer, popslot);
      }
      if (list) list.scrollTop = at;
      settle();
      reach(true);
      scrim.hidden = true;
      drawer.hidden = !beside();
    });
    // What is moved in the document loses the focus.
    if (held === menubtn || held === newchat) focus(held);
    else if (inMenu) focus(wide ? held : menubtn);
    placePop();
    // Only laid out anew, as at the start: nobody opened it.
    if (beside()) opened(false);
  };

  /** Hides or shows the menu beside the chat: it slides, and the chat takes or gives up the room. */
  const turnSide = async () => {
    const mine = (turn += 1);
    const pane = byId('pane');
    const pill = byId('pill');
    // With reduced motion only the opacity of these frames is played.
    const away = { transform: 'translateX(-100%)', opacity: reduced() ? 0 : 1 };
    const here = { transform: 'none', opacity: 1 };
    // Read before the moves under way are stopped: a button pressed again halfway turns round where things stand.
    const from = pill.getBoundingClientRect();
    const cornerWas = newchat.getBoundingClientRect().left;
    const drawerWas = drawer.hidden ? away : reduced() ? here : stands().drawer;
    for (const node of [drawer, pane, newchat]) restored(node);
    tucked = !tucked;
    keepHidden(tucked);
    if (tucked && renaming?.where === 'menu') renaming = null;
    if (!tucked) startList();
    drawer.hidden = false;
    reach(!tucked);
    keepingPlace(() => {
      dress();
      draw();
    });
    if (!tucked) opened(true);
    const to = pill.getBoundingClientRect();
    const moved = from.left + from.width / 2 - (to.left + to.width / 2);
    // What makes room, or takes it, moves in the menu's own time.
    const along = (node, frames) => (tucked ? animate(node, frames, LEAVE.duration, LEAVE.easing) : arrive(node, frames, true));
    void along(pane, [{ transform: `translateX(${moved}px)`, opacity: reduced() ? 0 : 1 }, here]);
    void along(newchat, [{ transform: `translateX(${cornerWas - newchat.getBoundingClientRect().left}px)` }, { transform: 'none' }]);
    if (Math.abs(from.width - to.width) > 1) void animate(byId('msgs'), [{ opacity: 0 }, { opacity: 1 }], 160, 'linear');
    await (tucked ? leave(drawer, [drawerWas, away], LEAVE.duration, LEAVE.easing) : arrive(drawer, [drawerWas, here], true));
    if (mine !== turn) return;
    drawer.hidden = tucked;
    restored(drawer);
    reach(true);
  };

  const openMenu = () => {
    if (open) return;
    open = true;
    const from = drawer.hidden ? AWAY : stands();
    unveil();
    menubtn.setAttribute('aria-expanded', 'true');
    draw();
    rise(from);
    focus(find(drawer, 'main'));
    syncBack();
    opened(true);
  };

  /** `speed` is that of the finger that flicked the menu away, in px per ms. */
  const closeMenu = async (refocus = true, speed = 0) => {
    if (!open) return;
    open = false;
    pop = null;
    popslot.replaceChildren();
    if (renaming?.where === 'menu') renaming = null;
    menubtn.setAttribute('aria-expanded', 'false');
    reach(false);
    draw();
    if (refocus) focus(menubtn);
    syncBack();
    await withdraw(speed);
  };

  /** The rename field of a row stays in view, also when the phone keyboard takes half the window. */
  const keepInView = () => {
    const list = drawer.querySelector('.dlist');
    const line = list?.querySelector('.ren');
    if (!line) return;
    const frame = list.getBoundingClientRect();
    const box = line.getBoundingClientRect();
    // The section heading sticks to the top of the list and covers what is under it.
    const top = frame.top + (list.querySelector('.dg')?.offsetHeight ?? 0);
    if (box.top < top || box.bottom > frame.bottom) list.scrollTop += (box.top + box.bottom - top - frame.bottom) / 2;
  };

  const startRename = () => {
    const { entry, where } = pop;
    closePop();
    renaming = { entry, where: where === 'title' ? 'title' : 'menu' };
    draw();
    const field = (where === 'title' ? chattl : drawer).querySelector('.rin');
    focus(field);
    field?.select?.();
    keepInView();
  };

  const saveRename = async () => {
    if (renaming === null) return;
    const { entry, where } = renaming;
    const value = (where === 'title' ? chattl : drawer).querySelector('.rin')?.value ?? '';
    renaming = null;
    const saved = store.rename(entry, value);
    draw();
    focus(where === 'title' ? titleButton(entry) : find(drawer, 'open', entry.key));
    if (!(await saved)) notify(RENAME_FAILED);
    draw();
  };

  /** Back on the button the rename was asked at. */
  const cancelRename = () => {
    const { entry, where } = renaming;
    renaming = null;
    draw();
    focus(anchorOf({ entry, where: where === 'title' ? 'title' : 'row' }));
  };

  /** One place on screen, the top edge of the composer, whether or not the menu is open. */
  const seatToast = () => {
    toastslot.style.bottom = `${composer.offsetHeight || 60}px`;
  };

  /** Takes a toast off with its exit; a node on its way out takes no tap and is never used again. */
  const retire = async (node) => {
    if (node === null || node.classList.contains('leaving')) return;
    node.classList.add('leaving');
    node.inert = true;
    await leave(node, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(8px)' }], 160);
    node.remove();
  };

  /** Takes the toast that goes, or is drawn anew, off the page; a focus on it is then the offer's to place, by `left`. */
  const giveWay = (node, away) => {
    const { left } = node?.contains(document.activeElement) === true ? node.toast : {};
    // Let go here: a browser drops the focus of an inert node only later.
    if (left !== undefined) document.activeElement.blur();
    away();
    left?.();
  };

  const drawToast = () => {
    const shown = toastslot.firstElementChild;
    root.classList.toggle('toasted', toast !== null);
    if (toast === null) return void giveWay(shown, () => retire(shown));
    seatToast();
    const stays = shown !== null && !shown.classList.contains('leaving') && shown.toast.plain === toast.plain && shown.toast.done === toast.done && shown.toast.alert === toast.alert && shown.toast.stays === toast.stays && shown.toast.act?.label === toast.act?.label;
    if (stays && shown.toast === toast) return;
    if (toast.quiet !== true) say(toast.words);
    // The next offer takes over the toast that stands: only the words change.
    if (stays) {
      const words = shown.querySelector('span');
      const go = farewell(words, { reduced, host: shown, to: 'none' });
      shown.toast = toast;
      words.textContent = toast.words;
      go();
      appear([words]);
      return;
    }
    const node = make(
      'div',
      { class: 'toast' },
      ...(toast.stays === true ? [] : [glyph(toast.alert === true || (toast.plain === true && toast.done !== true) ? 'alert' : 'check', 18)]),
      make('span', {}, toast.words),
      ...(toast.plain === true ? [] : [make('button', { type: 'button', class: 'undo', 'data-nav': 'undo', 'aria-label': 'Undo' }, glyph('undo', 20))]),
      ...(toast.act === undefined ? [] : [make('button', { type: 'button', class: 'onward', 'data-nav': 'go' }, toast.act.label)]),
      make('button', { type: 'button', class: 'tx2', 'aria-label': 'Dismiss', 'data-nav': 'dismiss' }, glyph('close', 18)),
    );
    node.classList.toggle('plain', toast.plain === true);
    node.classList.toggle('stays', toast.stays === true);
    node.toast = toast;
    node.addEventListener('pointerenter', () => holdToast('pointer'));
    node.addEventListener('pointerleave', () => freeToast('pointer'));
    node.addEventListener('focusin', () => holdToast('focus'));
    node.addEventListener('focusout', (event) => {
      if (!node.contains(event.relatedTarget)) freeToast('focus');
    });
    giveWay(shown, () => toastslot.replaceChildren(node));
    void animate(node, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], 200);
  };

  /** The newest offer that waits for the place and can still be taken up `until` its end, or null. */
  const comeBack = () => {
    let next = waiting.pop();
    while (next !== undefined && Date.now() >= next.until) next = waiting.pop();
    return next === undefined ? null : { ...next, ms: Math.min(next.ms, next.until - Date.now()) };
  };

  /**
   * Every change of the toast: the offer it replaces is over, so what that one held back is deleted now, and the new one
   * stands for its `ms`, else UNDO_MS, of time that no pointer and no focus is on it, and never past its `until`. One with
   * a `key` is not over: it waits with the time it has left, unless the new one has the same key.
   */
  const setToast = (given, keepalive = false) => {
    const over = toast;
    window.clearTimeout(toastTimer);
    window.clearTimeout(untilTimer);
    if (given?.key !== undefined) waiting.splice(0, waiting.length, ...waiting.filter((one) => one.key !== given.key));
    if (given !== null && over?.key !== undefined && over.key !== given.key) {
      const left = toastLeft - (toastHeld.size === 0 ? Date.now() - toastSince : 0);
      if (left > 0) waiting.push({ ...over, ms: left });
    }
    const next = given ?? comeBack();
    toast = next;
    // A pointer or the focus on the toast stays on it when the next offer takes it over.
    if (over === null || next === null) toastHeld.clear();
    toastLeft = next?.ms ?? UNDO_MS;
    if (next !== null && toastHeld.size === 0) runToast();
    if (next?.until !== undefined) untilTimer = window.setTimeout(() => dismiss(true), next.until - Date.now());
    if (over === next) return;
    over?.commit?.(keepalive);
    over?.closed?.();
  };

  const runToast = () => {
    // One that stays waits for a tap.
    if (toast?.stays === true) return;
    toastSince = Date.now();
    toastTimer = window.setTimeout(() => dismiss(true), toastLeft);
  };
  const holdToast = (by) => {
    if (toast === null) return;
    if (toastHeld.size === 0) {
      window.clearTimeout(toastTimer);
      toastLeft -= Date.now() - toastSince;
    }
    toastHeld.add(by);
  };
  const freeToast = (by) => {
    if (toast !== null && toastHeld.delete(by) && toastHeld.size === 0) runToast();
  };

  /** Offers to undo a delete; with the keyboard the focus goes to Undo, as what it stood on is gone. */
  const offer = (next, keyboard) => {
    setToast(next);
    draw();
    if (!keyboard) return;
    cameFrom = null;
    focus(toastslot.querySelector('.undo'));
  };

  /** Ends the offer for a delete that still waits, before anything that must not see what was deleted. */
  const endOffer = (keepalive) => {
    if (toast?.commit === undefined) return;
    setToast(null, keepalive);
    draw();
  };

  const destroy = async (keyboard) => {
    endOffer();
    const { entry, where } = pop;
    closePop();
    const here = current();
    const goes = [entry, ...store.under(entry)];
    const inside = goes.includes(here);
    if (where === 'row') await leave([...drawer.querySelectorAll('.trow')].find((node) => node.dataset.row === entry.key), [{ opacity: 1 }, { opacity: 0 }], 120);
    const gone = store.remove(entry);
    // A thread gives way to what it came from, a chat to the main one.
    const rest = !inside ? null : here.kind === 'thread' ? home(here, goes) : store.main;
    if (inside) show(rest);
    else listChanged();
    const mine = {
      words: entry.kind === 'thread' ? 'Thread deleted' : gone.taken.length > 1 ? 'Chat and threads deleted' : 'Chat deleted',
      // Read out once the server has it, so that a delete it refuses is not first told as done.
      quiet: true,
      undo: async (keyboard) => {
        const back = gone.undo();
        listChanged();
        draw();
        // With the keyboard the focus goes to what came back: its row in the menu, or else its title button.
        const toRow = keyboard && onScreen() ? find(drawer, 'open', entry.key) : null;
        focus(toRow);
        if (await back) {
          // Back into what was open, unless the reader has gone elsewhere since. A read refused on the way is done again.
          const at = current();
          if (inside && !here.removed && at === rest) show(here);
          else if (goes.includes(at) && at.chat.state.phase === 'failed') void at.chat.load();
          if (keyboard && toRow === null && goes.includes(current()) && [menubtn, document.body].includes(document.activeElement)) focus(titleButton(current()));
          say('Restored');
          return;
        }
        if (goes.includes(current())) show(rest ?? store.main);
        listChanged();
        setToast(mine);
        notify(UNDO_FAILED);
        draw();
      },
    };
    // The row or title the delete was asked at is gone, so there is nothing to go back to.
    offer(mine, keyboard);
    if (await gone.done) {
      if (toast === mine) say(mine.words);
      return;
    }
    if (toast === mine) setToast(null);
    listChanged();
    // The reader goes back to what stayed, unless they have gone elsewhere since.
    const returns = inside && current() === rest && !here.removed;
    if (returns) show(here);
    draw();
    if (returns) focus(onScreen() ? find(drawer, 'open', here.key) : titleButton(here));
    notify(DELETE_FAILED);
    // A delete whose reply was lost may have happened.
    reread();
  };

  const undo = (keyboard) => {
    const mine = toast;
    if (mine === null) return;
    // Taken back, so nothing is committed.
    window.clearTimeout(toastTimer);
    window.clearTimeout(untilTimer);
    toast = null;
    mine.closed?.();
    const next = comeBack();
    if (next !== null) setToast(next);
    draw();
    // Only for the keyboard: by finger or mouse the focus stays where it is.
    if (keyboard) focus(onScreen() ? find(drawer, 'main') : menubtn);
    void mine.undo(keyboard);
  };

  const dismiss = (keyboard) => {
    const held = toastslot.contains(document.activeElement);
    const mine = toast;
    setToast(null);
    draw();
    // Only for the keyboard: a tap must not call up the phone keyboard. An offer may name where the focus goes `after` it.
    // One that names it by `left` has placed it already, as its toast gave way.
    if (keyboard && held && mine?.left === undefined) focus([mine?.after?.(), cameFrom, onScreen() ? find(drawer, 'main') : text, menubtn].find(usable));
  };

  /** Brings the title, the menu and the toast in line with the store; safe to call after every draw of the chat. */
  function draw() {
    judge();
    if (renaming !== null && renaming.entry.removed) renaming = null;
    drawTitle();
    // A menu that is closing still shows what was chosen in it.
    if (onScreen() || !drawer.hidden) drawDrawer();
    // Also while the menu is away, so that it holds the picture when it comes.
    const own = drawer.querySelector('.merow .pic');
    if (own !== null) settings.fill(own);
    drawToast();
    syncBack();
    holdPage();
    for (const entry of store.all()) {
      if (entry.removed) continue;
      if (!entry.unread) wasRead.add(entry);
      else if (wasRead.delete(entry)) say(`New reply in ${entry.main ? 'RaisBobo' : titleFor(entry)}`);
    }
  }

  /** Leaves what is on screen for another; false while a page over the chat asks first, after which `then` is done. */
  const leaveForAnother = (then) => {
    if (settings.close({ refocus: false, then }) === false) {
      // The menu gives way to the question.
      void closeMenu(false);
      return false;
    }
    const renamed = renaming !== null;
    renaming = null;
    closePop();
    if (renamed) draw();
    return true;
  };

  const choose = async (entry, keyboard) => {
    if (!leaveForAnother(() => void choose(entry, keyboard))) return;
    void closeMenu(false);
    const same = entry === current();
    // It is there under the scrim at once, so all that moves is the menu.
    const shown = same ? null : (entry.kind === 'thread' ? showThread : show)(entry, { still: true });
    // Beside the chat nothing covers the change, so the list of messages fades in.
    if (!same && beside()) void animate(byId('msgs'), [{ opacity: 0 }, { opacity: 1 }], 160, 'linear');
    if (!keyboard) return same && !beside() ? focus(menubtn) : undefined;
    focus(text);
    // A chat read for the first time takes no text until it is there.
    await shown;
    if (!open && !usable(document.activeElement)) focus(usable(text) ? text : menubtn);
  };

  const act = (target, keyboard) => {
    const { nav, key } = target.dataset;
    if (nav === 'settings') {
      const from = wide ? target : menubtn;
      if (!wide) void closeMenu(false);
      settings.open(from);
    } else if (nav === 'people' || nav === 'pages' || nav === 'tasks' || nav === 'questions') {
      if (!wide) void closeMenu(false);
      ({ people: peopleList, pages: library, tasks: taskList, questions: questionList })[nav].open();
    } else if (nav === 'menu' && wide) void turnSide();
    else if (nav === 'menu') openMenu();
    else if (nav === 'close') void closeMenu();
    else if (nav === 'back') {
      if (leaveForAnother(() => act(target, keyboard))) back();
    }
    else if (nav === 'new') {
      if (leaveForAnother(() => act(target, keyboard))) fresh();
    } else if (nav === 'main') void choose(store.main, keyboard);
    else if (nav === 'open') void choose(entryAt(key), keyboard);
    else if (nav === 'titlemenu' || nav === 'rowmenu') {
      if (pop !== null && pop.entry.key === key) closePop();
      else openPop(entryAt(key), nav === 'titlemenu' ? 'title' : 'row');
    } else if (nav === 'rename' && pop !== null) startRename();
    else if (nav === 'delete' && pop !== null) void destroy(keyboard);
    else if (nav === 'save') void saveRename();
    else if (nav === 'undo') undo(keyboard);
    else if (nav === 'dismiss') dismiss(keyboard);
    else if (nav === 'go') {
      const { act } = toast ?? {};
      dismiss(keyboard);
      act?.run();
    }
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
    if (entry === undefined || entry.id === null) return;
    pressTaken();
    openPop(entry, 'row');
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

  /** A finger that may be swiping the menu away, from the drawer or the scrim, or pulling it in from the edge. */
  let swipe = null;
  let swiped = false;
  const follow = (by) => {
    drawer.style.transform = `translateX(${by}px)`;
    scrim.style.opacity = String(Math.max(0, 1 + by / (drawer.offsetWidth || DRAWER_PX)));
  };
  root.addEventListener('pointerdown', (event) => {
    // A second finger leaves the first one its swipe.
    if (event.isPrimary === false) return;
    swipe = null;
    swiped = false;
    const origin = event.target instanceof Element ? event.target : null;
    if (event.pointerType === 'mouse' || origin === null) return;
    const pulls = !wide && !open && event.clientX - root.getBoundingClientRect().left <= EDGE_PX && origin.closest(OWN_FINGER) === null && free();
    if (!pulls && (!open || origin.closest('.drawer, .navscrim') === null || origin.closest('input') !== null)) return;
    swipe = { pulls, x: event.clientX, y: event.clientY, from: 0, by: 0, moving: false, trail: [{ pos: event.clientX, at: event.timeStamp }] };
  });
  root.addEventListener('pointermove', (event) => {
    if (swipe === null || event.isPrimary === false) return;
    const dx = event.clientX - swipe.x;
    if (!swipe.moving) {
      const dy = Math.abs(event.clientY - swipe.y);
      if (Math.max(Math.abs(dx), dy) <= SWIPE_SLOP_PX) return;
      // Up and down is the list's own scroll, and a row held long enough has its popover.
      const along = swipe.pulls ? dx : -dx;
      if (held || along <= 0 || dy >= along || (swipe.pulls && !free())) {
        swipe = null;
        return;
      }
      swipe.moving = swiped = true;
      closePop();
      if (swipe.pulls) closeSmall();
      const away = drawer.hidden;
      if (swipe.pulls && !reduced()) {
        unveil();
        draw();
      }
      // A move still under way is taken over where it stands.
      swipe.from = away ? -(drawer.offsetWidth || DRAWER_PX) : drawer.getBoundingClientRect().left - root.getBoundingClientRect().left;
      if (!reduced()) settle();
    }
    swipe.by = Math.min(0, swipe.from + dx);
    swipe.trail.push({ pos: event.clientX, at: event.timeStamp });
    if (!reduced()) follow(swipe.by);
  });
  const letGo = (event) => {
    if (event.isPrimary === false) return;
    const was = swipe;
    swipe = null;
    if (was === null || !was.moving || open === was.pulls) return;
    const speed = fingerSpeed(was.trail, event.clientX, event.timeStamp);
    const width = drawer.offsetWidth || DRAWER_PX;
    const lifted = event.type === 'pointerup';
    if (was.pulls) {
      const far = was.by + width > width / 3 && speed > -FLICK_PX_PER_MS;
      if (lifted && (far || speed > FLICK_PX_PER_MS)) openMenu();
      else if (!reduced()) void withdraw(-speed);
      return;
    }
    const far = -was.by > width / 3;
    if (lifted && (far || -speed > FLICK_PX_PER_MS)) void closeMenu(true, -speed);
    else if (!reduced()) rise(stands());
  };
  for (const type of ['pointerup', 'pointercancel']) root.addEventListener(type, letGo);

  root.addEventListener('click', (event) => {
    const origin = event.target instanceof Element ? event.target : null;
    if (origin === null) return;
    // A swipe is no tap, should the browser still send one.
    if (swiped && event.detail !== 0) {
      swiped = false;
      return;
    }
    // The click that ends a long press has done its work already.
    if (held) {
      held = false;
      if (origin.closest('[data-nav="open"]') !== null) return;
    }
    const target = origin.closest('[data-nav]');
    if (pop !== null && origin.closest('.moremenu') === null && !['titlemenu', 'rowmenu'].includes(target?.dataset.nav)) {
      closePop();
      // The chat's own listener on the page comes after this one: a tap on a bubble only closes the popover.
      if (origin.closest('.me, .ai') !== null) event.stopImmediatePropagation();
      // A tap beside the popover, on a row or on the scrim, only closes it.
      if (target === null || ['open', 'close'].includes(target.dataset.nav)) return;
    }
    // A click the keyboard made carries no pointer position.
    if (target !== null) act(target, event.detail === 0);
  });
  root.addEventListener('input', (event) => {
    if (!onScreen() || !(event.target instanceof Element) || event.target.getAttribute('type') !== 'search') return;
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
      if (event.key === 'Tab' && pop !== null) {
        closePop(true);
        // The key goes on from the button the popover was opened at, not to the menu's next stop.
        event.stopImmediatePropagation();
      }
    },
    true,
  );

  toastslot.addEventListener('mousedown', (event) => {
    if (event.target.closest?.('[data-nav="undo"]')) event.preventDefault();
  });
  toastslot.addEventListener('focusin', (event) => {
    if (event.relatedTarget && !toastslot.contains(event.relatedTarget)) cameFrom = event.relatedTarget;
  });
  if (typeof globalThis.ResizeObserver === 'function') {
    new globalThis.ResizeObserver(seatToast).observe(composer);
    new globalThis.ResizeObserver(keepInView).observe(drawer);
    new globalThis.ResizeObserver(placePop).observe(root);
  }

  for (const limit of [ROOM_BESIDE, WIDE_ENOUGH]) globalThis.matchMedia?.(limit).addEventListener?.('change', () => draw());
  // A menu that stayed for the keyboard's sake is judged again once the field is left and the keyboard is gone.
  root.addEventListener('focusout', () => {
    if (wide && !fits(ROOM_BESIDE)) window.setTimeout(draw, KEYBOARD_MS);
  });

  /**
   * Says `words` in the toast, with nothing to undo, as something that went wrong unless `done`; false while an offer to
   * undo still stands there, unless that one `yields` to what went wrong. `act` is a way on from what is said: its
   * `label`, and what it `run`s.
   */
  const tell = (words, { done = false, act } = {}) => {
    if (toast !== null && toast.plain !== true && toast.stays !== true && (done || toast.yields !== true)) return false;
    setToast({ words, plain: true, ...(done ? { done } : {}), ...(act === undefined ? {} : { act }) });
    draw();
    return true;
  };

  return {
    draw,
    offer,
    tell,
    /** Takes the offered Undo, for the keys; false where none stands. */
    undoNow: () => {
      if (toast?.undo === undefined) return false;
      undo(true);
      return true;
    },
    /** Takes the given toast off, when it still stands. */
    drop: (given) => {
      if (toast !== given) return;
      setToast(null);
      draw();
    },
    /** Takes off the word that something failed, when it stands there as one of `lines`, once it went through. */
    unsay: (lines) => {
      if (toast?.plain !== true || !lines.includes(toast.words)) return;
      setToast(null);
      draw();
    },
    /** Takes off the word that something was sent, when the form for the next one opens. */
    passed: () => {
      if (toast?.done !== true) return;
      setToast(null);
      draw();
    },
    settle: endOffer,
    /** The menu's controls in order while it is open, else null. */
    stops: () => (open ? [...drawer.querySelectorAll('button, input'), ...toastslot.querySelectorAll('button')] : null),
    /** What can be open here, for the one list of the steps back. */
    layers: {
      popover: { open: () => pop !== null, close: () => closePop(true) },
      rename: { open: () => renaming !== null, close: cancelRename },
      toast: { open: () => toast !== null && toast.stays !== true, close: (byKey) => dismiss(byKey) },
      // With the focus on it, the toast is stepped out of before the page it stands over.
      heldToast: { open: () => toast !== null && toast.stays !== true && toastslot.contains(document.activeElement), close: (byKey) => dismiss(byKey) },
      // Escape alone ends an offer before the page it stands over; Telegram's Back is for the page.
      offer: { open: (byKey) => byKey === true && toast !== null && toast.plain !== true && toast.stays !== true, close: (byKey) => dismiss(byKey) },
      drawer: { open: () => open, close: () => void closeMenu() },
    },
  };
}
