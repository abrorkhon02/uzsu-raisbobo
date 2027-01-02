// The sources of an answer: the quiet line under it, and what a press on the line or on a number opens. The whole list is
// a sheet on a phone and a popover from POPOVER_FROM up; a number opens a small card at it, at any width. Rows are read
// from the answer's own line on the page, so a list that was drawn again stays right.

import { el, icon } from './common.js?v=d2b1d9a14eb6';
import { linkOf, linkQuestion, openLink } from './links.js?v=de05b181a43f';
import { isSource, link, mount, numberOf, siteOf, sourcesOf, under } from './markdown.js?v=f8b54a388319';
import { CALM_MS, holdUntilDrawn, wayOut } from './motion.js?v=3b9f05f6c709';
import { keepsVertical, sheetPull } from './sheet.js?v=297539751342';

const POPOVER_FROM = '(min-width: 560px)';
/** Room between a popover and the window's edges, and between it and what opened it. */
const EDGE = 12;
const GAP = 8;
/** A press held this long, or moved this far, is a selection or a scroll and not a tap. */
const HELD_MS = 500;
const MOVED_PX = 10;
/** How long a sheet that was not pulled and a popover take to leave; sources.css draws it. */
const POPOVER_OUT_MS = 120;
/** A scroll this soon after a wheel, a finger or a key that scrolls is the person's own. */
const OWN_MS = 200;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
/** What holds one answer and its line: a chat bubble, the answer of a thread, the answer page. */
const ANSWER = '.ai, .ans, #app';

/** A link to a source, which holds what `listed` reads back from the page. */
function sourceLink(source, className, children, attrs = {}) {
  const anchor = link(source.url, children);
  return { ...anchor, attrs: { ...anchor.attrs, class: source.ours === true ? `${className} ours` : className, ...attrs } };
}

const tile = (kind) => el('span', { class: 'src-tile', 'aria-hidden': 'true' }, icon(kind, 18));

const words = (title, site) => el('span', { class: 'src-text' }, el('span', { class: 'src-title' }, title), ...under(title, site).map((line) => el('span', { class: 'src-site' }, line)));

/**
 * The line under an answer for its sources, `{ title, url, ours }` in number order; null without one. One source is a link with
 * its title. More are a button that opens the list, which the links behind it hold.
 */
export function sourceRow(sources) {
  if (!Array.isArray(sources)) return null;
  const shown = sources.filter(isSource);
  if (shown.length === 0) return null;
  if (shown.length === 1) {
    const [source] = shown;
    const { kind, site } = siteOf(source);
    const title = source.title || site;
    return el('div', { class: 'src one' }, sourceLink(source, 'src-line solo', [tile(kind), words(title, site), icon('out', 16)], { 'aria-label': ['Source', title, ...under(title, site)].join(', ') }));
  }
  return el(
    'div',
    { class: 'src' },
    el(
      'button',
      { class: 'src-line', type: 'button', 'data-action': 'sources', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
      el('span', { class: 'src-stack', 'aria-hidden': 'true' }, ...shown.slice(0, 3).map((source) => tile(siteOf(source).kind))),
      el('span', { class: 'src-count' }, `${shown.length} sources`),
      icon('chevron', 16),
    ),
    el('span', { class: 'src-list' }, ...shown.map((source) => sourceLink(source, 'src-item', [source.title]))),
  );
}

/** The sources of the line in `answer`, as it holds them. */
function listed(answer) {
  return [...(answer.querySelector('.src')?.querySelectorAll('a') ?? [])].map((anchor) => {
    const url = anchor.getAttribute('href') ?? anchor.getAttribute('data-url');
    const title = (anchor.querySelector('.src-title') ?? anchor).textContent;
    const ours = anchor.classList.contains('ours');
    return { url, ours, title: title || siteOf({ url, ours }).site };
  });
}

/** One row of the list, a link to the source. `number` is drawn on its tile; null where the text has no numbers. */
function rowOf(source, number) {
  const { title } = source;
  const { kind, site } = siteOf(source);
  const children = [
    el('span', { class: 'src-mark' }, tile(kind), ...(number === null ? [] : [el('span', { class: 'src-num', 'aria-hidden': 'true' }, String(number))])),
    words(title, site),
    icon('out', 16),
  ];
  const name = [...(number === null ? [] : [`Source ${number}`]), title, ...under(title, site)].join(', ');
  return el('li', null, sourceLink(source, 'src-row', children, { 'aria-label': name }));
}

/**
 * The sheet and the popover of one page, added to `host` while open. `press(event)` takes a click or a key of the page and
 * says whether it was for the sources. `changed()` runs as something opens or closes, so the page can hold what is behind
 * a sheet and show Telegram's Back. `focusElse()` takes the focus of one that closed after its answer went.
 * `go(row, address, leave)` follows a row's link; `leave` closes what is open.
 */
export function sourceLayers({ host, webApp, changed = () => {}, focusElse = () => {}, go = (row, address, leave) => void openLink(webApp, address, leave) }) {
  /** What is open: its layer, its dialog, the control that opened it and where that stands. Null while nothing is. */
  let open = null;
  /** The press a click ends: where and when it began, and what was selected then. */
  let down = null;
  /** Whether a pointer is down and when the person last did what scrolls. */
  let held = false;
  let scrolledAt = 0;
  const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const selected = () => String(document.getSelection() ?? '');

  const TRIGGERS = '.cite, .src-line';
  /** What `trigger` names and lists: the same after its answer was drawn anew only while both still hold. */
  const keyOf = (trigger) => JSON.stringify([trigger.getAttribute('data-n'), listed(trigger.closest(ANSWER))]);
  /** Where `trigger` stands, to find it again in a list that was drawn anew. */
  const placeOf = (trigger) => {
    const answer = trigger.closest(ANSWER);
    return { id: answer.dataset.id, index: [...answer.querySelectorAll(TRIGGERS)].indexOf(trigger), number: trigger.getAttribute('data-n'), key: keyOf(trigger) };
  };
  /** The controls of the answer at `place`, the one that stands there first. */
  const triggersAt = (place) => {
    // The still copy of a view sliding out is not the page.
    const answer = [...host.querySelectorAll(ANSWER)].find((node) => node.dataset.id === place.id && node.closest('.tghost') === null);
    const triggers = [...(answer?.querySelectorAll(TRIGGERS) ?? [])];
    return triggers[place.index] === undefined ? triggers : [triggers[place.index], ...triggers];
  };
  /** The control `open` came from, as the page holds it now; undefined once its answer was drawn away or has other sources. */
  const current = ({ trigger, place }) => {
    // A list that keeps its nodes may hold the same control for other sources now.
    if (host.contains(trigger) && keyOf(trigger) === place.key) return trigger;
    return triggersAt(place).find((node) => keyOf(node) === place.key);
  };
  /** Gives the focus to what opened `gone`; where its sources changed, one that `held` it leaves it to the same number. */
  const refocus = (gone, held) => {
    const back = current(gone) ?? (held ? triggersAt(gone.place).find((node) => node.getAttribute('data-n') === gone.place.number) : undefined);
    if (back !== undefined) back.focus({ preventScroll: true });
    else if (held) focusElse();
  };

  /** Holds where the sheet stands now, maybe under a finger, for its way out, which takes `exit`. */
  const letGo = ({ layer, dialog }, exit) => {
    grip.drop();
    keepsVertical(webApp, false);
    const { transform } = globalThis.getComputedStyle(dialog);
    const { opacity } = globalThis.getComputedStyle(layer.querySelector('.src-scrim'));
    layer.style.setProperty('--src-from', transform);
    layer.style.setProperty('--src-seen', opacity);
    layer.style.setProperty('--src-ms', `${Math.round(exit.duration)}ms`);
    layer.style.setProperty('--src-out', exit.easing);
    grip.settle();
  };

  /** Closes what is open. `back` returns the focus to what opened it; `exit` is how a sheet that was pulled leaves. */
  const close = (back = true, exit = wayOut()) => {
    if (open === null) return;
    const gone = open;
    const held = gone.layer.contains(document.activeElement);
    open = null;
    gone.trigger.setAttribute('aria-expanded', 'false');
    if (!gone.popover) letGo(gone, exit);
    gone.layer.classList.remove('held');
    gone.layer.classList.add('leaving');
    window.setTimeout(() => gone.layer.remove(), gone.popover ? POPOVER_OUT_MS : reduced() ? CALM_MS : exit.duration);
    // What was held behind a sheet is freed before the focus goes back into it.
    changed();
    if (back) refocus(gone, held);
  };

  const grip = sheetPull({
    root: host,
    head: '.src-grab, .src-head',
    open: () => (open === null || open.popover ? null : { sheet: open.dialog, scrim: open.layer.querySelector('.src-scrim') }),
    reduced,
    taken: () => open.layer.classList.add('taken'),
    close: (exit) => close(true, exit),
  });

  /** Puts the popover above what opened it, or below where there is no room, and never over the composer. */
  const position = (dialog, layer, trigger) => {
    const box = layer.getBoundingClientRect();
    const at = trigger.getBoundingClientRect();
    const left = Math.max(EDGE, Math.min(at.left - box.left - EDGE, box.width - dialog.offsetWidth - EDGE));
    const composer = host.querySelector('.composer');
    const floor = (composer === null || composer.hidden ? box.height : composer.getBoundingClientRect().top - box.top) - GAP;
    const above = at.top - box.top - GAP - dialog.offsetHeight;
    const up = above >= GAP;
    dialog.style.left = `${left}px`;
    dialog.style.top = `${up ? above : Math.max(GAP, Math.min(at.bottom - box.top + GAP, floor - dialog.offsetHeight))}px`;
    dialog.style.transformOrigin = `${at.left - box.left - left + at.width / 2}px ${up ? '100%' : '0'}`;
  };

  /** Whether a number or a line is out of sight: past an edge of the screen, under the header or behind the composer. */
  const offScreen = (at) => {
    const header = host.querySelector('.hdr')?.getBoundingClientRect();
    const composer = host.querySelector('.composer');
    const floor = composer === null || composer.hidden ? globalThis.innerHeight : composer.getBoundingClientRect().top;
    return at.bottom <= (header === undefined ? 0 : header.top + header.height / 2) || at.top >= floor || at.right <= 0 || at.left >= globalThis.innerWidth;
  };

  /** A control's place in the window, and the window's own size. */
  const standing = (at) => `${at.left} ${at.top} ${globalThis.innerWidth} ${globalThis.innerHeight}`;

  /**
   * Follows what opened the sheet or the popover, frame by frame, as the page changes by itself: a new message, a refresh.
   * Both close once its answer was drawn away or has other sources; a popover stays at it and closes once it left the screen.
   */
  const track = (mine) => {
    if (open !== mine) return;
    const trigger = current(mine);
    const at = mine.popover ? trigger?.getBoundingClientRect() : undefined;
    const where = at === undefined ? mine.where : standing(at);
    const moved = where !== mine.where;
    if (trigger === undefined || (moved && offScreen(at))) return close(mine.layer.contains(document.activeElement));
    if (trigger !== mine.trigger) {
      mine.trigger = trigger;
      trigger.setAttribute('aria-expanded', 'true');
    }
    if (moved) position(mine.dialog, mine.layer, trigger);
    mine.where = where;
    globalThis.requestAnimationFrame?.(() => track(mine));
  };

  /** Opens the sources `numbers` names, counted from 1, at `trigger`; all of them when it names none. */
  const show = (trigger, numbers) => {
    const answer = trigger.closest(ANSWER);
    const all = answer === null ? [] : listed(answer);
    const numbered = numbers === null && answer?.querySelector('.cite') !== null;
    const rows = numbers === null ? all.map((source, index) => rowOf(source, numbered ? index + 1 : null)) : numbers.filter((n) => n <= all.length).map((n) => rowOf(all[n - 1], null));
    if (rows.length === 0) return;
    close(false);
    const popover = numbers !== null || globalThis.matchMedia?.(POPOVER_FROM).matches === true;
    const list = el('ul', { class: 'src-rows' }, ...rows);
    const tree = popover
      ? el('div', { class: numbers === null ? 'src-layer pop' : 'src-layer pop card' }, el('div', { class: 'src-pop', role: 'dialog', 'aria-label': 'Sources' }, list))
      : el(
          'div',
          { class: 'src-layer' },
          el('div', { class: 'src-scrim' }),
          el(
            'div',
            { class: 'src-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Sources' },
            el('div', { class: 'src-grab', 'aria-hidden': 'true' }),
            el('div', { class: 'src-head' }, el('h2', null, `${rows.length} sources`), el('button', { class: 'src-x', type: 'button', 'aria-label': 'Close' }, el('i', null, icon('close', 18)))),
            list,
          ),
        );
    const layer = mount(document, tree);
    const dialog = layer.querySelector(popover ? '.src-pop' : '.src-sheet');
    const rowList = layer.querySelector('.src-rows');
    // Focused as a whole, so a screen reader starts at its name and Tab at its first control.
    dialog.setAttribute('tabindex', '-1');
    host.appendChild(layer);
    if (!popover) {
      holdUntilDrawn(layer);
      keepsVertical(webApp, true);
    }
    open = { layer, dialog, trigger, place: placeOf(trigger), popover };
    trigger.setAttribute('aria-expanded', 'true');

    /** The last row fades while more are below it. */
    const fade = () => dialog.classList.toggle('more', rowList.scrollTop + rowList.clientHeight < rowList.scrollHeight - 2);
    rowList.addEventListener('scroll', fade);
    fade();
    const mine = open;
    if (popover) {
      position(dialog, layer, trigger);
      mine.where = standing(trigger.getBoundingClientRect());
    }

    // The list stays under the question and closes when its row opens.
    const follow = (event, address) => go(event.target.closest('a[href], a[data-url]'), address, close);
    // Events of the layer end here: the page's own handlers would follow a row's link a second time.
    layer.addEventListener('click', (event) => {
      event.stopImmediatePropagation();
      const address = linkOf(event);
      if (address !== null) {
        event.preventDefault();
        follow(event, address);
      } else if (event.target.closest('.src-x, .src-scrim') !== null) close();
    });
    layer.addEventListener('keydown', (event) => {
      const address = linkOf(event);
      if (address !== null) {
        event.preventDefault();
        event.stopImmediatePropagation();
        follow(event, address);
      } else if (popover && event.key === 'Tab') {
        // A popover is not held: Tab past its end closes it and goes on from what opened it.
        const stops = [...dialog.querySelectorAll('a')];
        if (event.shiftKey ? document.activeElement === stops[0] || document.activeElement === dialog : document.activeElement === stops.at(-1)) {
          event.preventDefault();
          close();
        }
      }
    });
    changed();
    dialog.focus({ preventScroll: true });
    globalThis.requestAnimationFrame?.(() => track(mine));
  };

  /** Whether a click ends a tap: a long press and a drag that selects text open nothing. A key is always one. */
  const tapped = (event) => {
    if (event.type !== 'click' || event.detail === 0 || down === null) return true;
    const now = selected();
    return !(Date.now() - down.at >= HELD_MS || Math.hypot(event.clientX - down.x, event.clientY - down.y) > MOVED_PX || (now !== '' && now !== down.selected));
  };

  const press = (event) => {
    const origin = event.target instanceof Element ? event.target : null;
    if (origin === null) return false;
    const number = numberOf(event);
    const trigger = number ?? (event.type === 'click' ? origin.closest('.src-line[aria-haspopup]') : null);
    if (open?.popover === true && event.type === 'click' && !open.layer.contains(origin)) {
      const again = open.trigger === trigger;
      close(again);
      if (again) return true;
      // As with the menus: a tap on a bubble only closes this one.
      if (trigger === null) return origin.closest('a, button, input, textarea') === null;
    }
    if (trigger === null) return false;
    event.preventDefault();
    if (tapped(event)) show(trigger, number === null ? null : sourcesOf(number));
    return true;
  };

  document.addEventListener(
    'pointerdown',
    (event) => {
      held = true;
      down = { x: event.clientX, y: event.clientY, at: Date.now(), selected: selected() };
    },
    true,
  );
  const released = () => {
    held = false;
  };
  document.addEventListener('pointerup', released, true);
  document.addEventListener('pointercancel', released, true);
  // A click the page's handlers do not see, as on the composer, closes a popover too.
  document.addEventListener('click', (event) => {
    if (open?.popover === true && !open.layer.contains(event.target) && !open.trigger.contains(event.target)) close(false);
  });
  // A scroll by the person closes a popover; one the page makes by itself does not (`track`).
  const scrolls = () => {
    scrolledAt = Date.now();
  };
  document.addEventListener('wheel', scrolls, { capture: true, passive: true });
  document.addEventListener('touchmove', scrolls, { capture: true, passive: true });
  document.addEventListener(
    'keydown',
    (event) => {
      if (SCROLL_KEYS.has(event.key)) scrolls();
    },
    true,
  );
  document.addEventListener(
    'scroll',
    (event) => {
      if (open?.popover !== true || linkQuestion.isOpen() || open.layer.contains(event.target)) return;
      // A held pointer covers a scrollbar that is dragged and a selection that pulls the list along.
      if (held || Date.now() - scrolledAt < OWN_MS) close();
    },
    true,
  );

  return {
    press,
    close,
    isOpen: () => open !== null,
    /** The controls of the open sheet in order, for the page to hold Tab inside; null while there is none. */
    stops: () => (open === null || open.popover ? null : [...open.dialog.querySelectorAll('button, a')]),
  };
}
