// The task as a drawer over a board: the app's own task page (task.js), from below on a phone, in two heights that follow
// the finger, and from the right on a wide window, as wide as it was last pulled. It moves and sizes the page and gives
// its head the controls of a drawer; what the page shows stays the page's.

import { glyph, make } from './formSheet.js?v=7e57fb6cb4a6';
import { keepsVertical } from './common.js?v=d2b1d9a14eb6';
import { comeIn, LEAVE, travel, wayOut } from './motion.js?v=3b9f05f6c709';

const CURVE = 'cubic-bezier(.2,.8,.2,1)';
const MOVE_MS = 240;
/** A drag that ends faster than this, in px per ms, is a flick. */
const FLICK = 0.4;
/** A finger moves this far before it is a drag and not a press. */
const SLOP = 8;
/** The share of the window the drawer stands at first. */
const MID = 0.66;
const NARROWEST = 420;
const WIDEST = 720;
/** How wide a task is until it is pulled, and the window that holds the side menu, a column and the narrowest drawer (board.css). */
const FIRST = 480;
const ROOMY = 1044;
/** A column of the board and its place: what stays clear beside the drawer where the window allows. */
const CLEAR = 312;
/** The least of the board a pull leaves beside the drawer, for what stands over it, such as the selection bar. */
const LEFT_OVER = 240;

/** `close()` asks for the drawer to go, `step(by)` shows the task before or after, `resized()` follows a new width. */
export function taskDrawer({ root, reduced, webApp, place, close, step, resized }) {
  /** What is up: the page, whether on a wide window, and the parts added to it. */
  let open = null;
  let full = false;
  /** How far the phone's drawer stands lowered. */
  let lowered = 0;
  let coasting = 0;
  let pull = null;
  /** The click that a drag ends with does nothing. */
  let swallow = false;

  const width = () => {
    const room = root.getBoundingClientRect().width || 0;
    // Beside the side menu the board is narrower than the window.
    const board = root.querySelector('.bdpage')?.clientWidth || room;
    const most = Math.max(NARROWEST, Math.min(WIDEST, room - 320, board - LEFT_OVER));
    const least = room === 0 ? NARROWEST : Math.max(360, Math.min(NARROWEST, room - CLEAR));
    const wanted = place.width ?? (room < ROOMY ? NARROWEST : FIRST);
    return Math.round(Math.max(least, Math.min(wanted, most)));
  };
  const midOff = () => Math.max(0, open.page.offsetHeight - Math.round((root.clientHeight || 0) * MID));
  const currentY = (node) => {
    const moved = globalThis.getComputedStyle?.(node).transform;
    return moved && moved !== 'none' && globalThis.DOMMatrixReadOnly !== undefined ? new globalThis.DOMMatrixReadOnly(moved).m42 : lowered;
  };
  const scroller = () => open.page.querySelector('.mbody');
  const dock = () => open.page.querySelector('.tddock');
  const run = (node, frames, timing) => (node === null || typeof node.animate !== 'function' ? undefined : node.animate(frames, timing));
  const stop = () => [open.page, dock(), open.dim].forEach((node) => node?.getAnimations?.().forEach((animation) => animation.cancel()));

  /** Stands the phone's drawer `y` px lowered. The comment field stays at the foot of what is seen. */
  const seat = (y) => {
    const up = Math.min(y, midOff());
    lowered = y;
    open.page.style.transform = `translateY(${y}px)`;
    dock().style.transform = `translateY(${-up}px)`;
    scroller().style.paddingBottom = `${24 + up}px`;
    open.page.style.setProperty?.('--up', `${up}px`);
    const mid = midOff();
    open.dim.style.opacity = y <= mid ? '1' : String(Math.max(0, 1 - (y - mid) / ((open.page.offsetHeight || 1) - mid)));
  };

  /** How the drawer leaves after a finger has flicked it; null when it is closed in another way. */
  let flicked = null;

  /** To full height or to two thirds, from wherever it stands. */
  const settle = (up) => {
    const from = currentY(open.page);
    const fieldFrom = currentY(dock());
    stop();
    full = up;
    seat(up ? 0 : midOff());
    if (reduced() || Math.abs(from - lowered) < 1) return;
    const timing = { duration: MOVE_MS, easing: CURVE };
    run(open.page, [{ transform: `translateY(${from}px)` }, { transform: `translateY(${lowered}px)` }], timing);
    run(dock(), [{ transform: `translateY(${fieldFrom}px)` }, { transform: dock().style.transform }], timing);
  };

  const coast = (box, speed) => {
    let last = globalThis.performance.now();
    const next = (now) => {
      const ms = Math.max(0, now - last);
      last = now;
      box.scrollTop += speed * ms;
      speed *= 0.996 ** ms;
      if (Math.abs(speed) > 0.02 && box.isConnected) coasting = window.requestAnimationFrame(next);
    };
    coasting = window.requestAnimationFrame(next);
  };

  const down = (event) => {
    // A second finger neither moves the drawer nor ends the pull of the first.
    if (event.isPrimary === false) return;
    globalThis.cancelAnimationFrame?.(coasting);
    pull = null;
    if (open === null || open.desk || (event.button ?? 0) !== 0) return;
    // A mouse takes the drawer by its head; its wheel and its selecting stay its own.
    if (event.pointerType === 'mouse' && event.target.closest('.bd-grab, .mhead') === null) return;
    pull = { id: event.pointerId, x: event.clientX, y: event.clientY, last: event.clientY, moving: false, scrolled: false, trail: [{ pos: event.clientY, at: event.timeStamp }] };
  };
  const move = (event) => {
    if (pull === null || open === null || event.pointerId !== pull.id) return;
    if (!pull.moving) {
      const aside = Math.abs(event.clientX - pull.x);
      const along = Math.abs(event.clientY - pull.y);
      if (Math.max(aside, along) <= SLOP) return;
      if (aside > along) {
        pull = null;
        return;
      }
      pull.moving = true;
      const at = currentY(open.page);
      stop();
      seat(at);
    }
    const box = scroller();
    const by = event.clientY - pull.last;
    pull.last = event.clientY;
    pull.trail.push({ pos: event.clientY, at: event.timeStamp });
    // Up raises the drawer and then scrolls its text; down scrolls back and then lowers it.
    if (by < 0) {
      const rise = Math.min(lowered, -by);
      seat(lowered - rise);
      if (-by > rise) {
        box.scrollTop += -by - rise;
        pull.scrolled = true;
      }
    } else {
      const back = Math.min(box.scrollTop, by);
      box.scrollTop -= back;
      seat(Math.min(open.page.offsetHeight, lowered + by - back));
    }
  };
  const letGo = (event) => {
    if (pull === null || open === null || event.pointerId !== pull.id) return;
    const was = pull;
    pull = null;
    if (!was.moving) return;
    swallow = true;
    window.setTimeout(() => (swallow = false), 60);
    const recent = was.trail.find((point) => event.timeStamp - point.at <= 100);
    const speed = event.type !== 'pointerup' || recent === undefined || event.timeStamp === recent.at ? 0 : (event.clientY - recent.pos) / (event.timeStamp - recent.at);
    const mid = midOff();
    if (lowered < 0.5) {
      full = true;
      if (was.scrolled && Math.abs(speed) > 0.1) coast(scroller(), -speed);
      return undefined;
    }
    if (speed < -FLICK) return settle(lowered <= mid);
    if (speed > FLICK) {
      if (lowered < mid) return settle(false);
      flicked = wayOut(open.page.offsetHeight - lowered, speed);
      return close();
    }
    if (lowered > mid + (open.page.offsetHeight - mid) / 3) return close();
    return settle(lowered < mid / 2);
  };

  const wheel = (event) => {
    if (open === null || open.desk || full || event.deltaY <= 0) return;
    event.preventDefault();
    settle(true);
  };
  /** Typing takes the whole height: the keyboard covers the rest. */
  const typing = (event) => {
    if (open !== null && !open.desk && !full && event.target.matches?.('.tdtext')) settle(true);
  };
  const clicked = (event) => {
    if (!swallow && pull?.moving !== true) return;
    swallow = false;
    event.stopPropagation();
    event.preventDefault();
  };

  const grow = (by) => {
    place.width = width() + by;
    place.width = width();
    open.page.style.width = `${place.width}px`;
    place.save();
    resized();
  };

  const parts = (page, desk) => {
    const head = page.querySelector('.mhead');
    const more = page.querySelector('.tdmore');
    const x = make('button', { type: 'button', class: 'bd-ib bd-x', 'aria-label': 'Close task', title: 'Close' }, glyph('close', 20));
    x.addEventListener('click', () => close());
    const added = [x];
    if (desk) {
      const arrow = (by, name, label) => {
        const node = make('button', { type: 'button', class: `bd-ib bd-${label}`, 'aria-label': `${name} task`, title: name }, glyph(label === 'prev' ? 'up' : 'chevron-down', 20));
        node.addEventListener('click', () => step(by));
        return node;
      };
      const prev = arrow(-1, 'Previous', 'prev');
      const next = arrow(1, 'Next', 'next');
      const pos = make('span', { class: 'bd-pos' });
      const grip = make('div', { class: 'bd-grip', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Width of the task', tabindex: '0' });
      grip.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.isPrimary === false) return;
        const from = { x: event.clientX, w: width() };
        const drag = (at) => {
          if (at.pointerId !== event.pointerId) return;
          place.width = from.w + from.x - at.clientX;
          page.style.width = `${width()}px`;
          resized();
        };
        const end = (at) => {
          if (at.pointerId !== event.pointerId) return;
          document.removeEventListener('pointermove', drag);
          document.removeEventListener('pointerup', end);
          document.removeEventListener('pointercancel', end);
          place.width = width();
          place.save();
          resized();
        };
        document.addEventListener('pointermove', drag);
        document.addEventListener('pointerup', end);
        document.addEventListener('pointercancel', end);
      });
      grip.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        event.stopPropagation();
        grow(event.key === 'ArrowLeft' ? 24 : -24);
      });
      head.insertBefore(prev, head.firstElementChild);
      head.insertBefore(next, more);
      head.insertBefore(pos, more);
      head.append(x);
      page.append(grip);
      added.push(prev, next, pos, grip);
      return { added, pos, prev, next };
    }
    const grab = make('div', { class: 'bd-grab', 'aria-hidden': 'true' });
    const sub = make('p', { class: 'bd-sub' });
    page.insertBefore(grab, head);
    head.insertBefore(sub, head.firstElementChild);
    head.append(x);
    added.push(grab, sub);
    return { added, sub };
  };

  /** Takes off what a drawer added, so that the page is the list's again. */
  const strip = (was) => {
    for (const node of was.added) node.remove();
    was.page.classList.remove('bd-drawer', 'desk', 'leaving');
    for (const name of ['role', 'aria-modal']) was.page.removeAttribute(name);
    was.page.style.transform = '';
    was.page.style.width = '';
    was.page.querySelector('.tddock').style.transform = '';
    was.page.querySelector('.mbody').style.paddingBottom = '';
    for (const [type, listener, options] of was.listeners) was.page.removeEventListener(type, listener, options);
  };
  /** The drawer that is on its way out, which a new one takes over at once. */
  let going = null;
  const gone = () => {
    if (going === null) return;
    const { was, timer } = going;
    going = null;
    window.clearTimeout(timer);
    strip(was);
    was.dim?.remove();
    Object.assign(was.page, { hidden: true, inert: true });
  };

  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', letGo);
  document.addEventListener('pointercancel', letGo);
  globalThis.addEventListener?.('resize', () => {
    if (open === null) return;
    if (open.desk) open.page.style.width = `${width()}px`;
    else seat(full ? 0 : midOff());
  });

  return {
    isOpen: () => open !== null,
    width: () => (open?.desk === true ? width() : 0),
    /** Brings `page` up, or keeps it up for the next task. */
    enter(page, { desk }) {
      if (open !== null) return;
      gone();
      full = false;
      const dim = desk ? null : make('div', { class: 'bd-dim' });
      dim?.addEventListener('click', () => pull?.moving !== true && close());
      if (dim !== null) page.parentNode.insertBefore(dim, page);
      page.classList.add('bd-drawer');
      if (desk) page.classList.add('desk');
      else {
        page.setAttribute('role', 'dialog');
        page.setAttribute('aria-modal', 'true');
      }
      Object.assign(page, { hidden: false, inert: false });
      const listeners = [
        ['pointerdown', down],
        ['wheel', wheel, { passive: false }],
        ['focusin', typing],
        ['click', clicked, true],
      ];
      open = { page, desk, dim, listeners, ...parts(page, desk) };
      for (const [type, listener, options] of listeners) page.addEventListener(type, listener, options);
      flicked = null;
      if (desk) page.style.width = `${width()}px`;
      else {
        keepsVertical(webApp, true, 'task');
        seat(midOff());
      }
      if (reduced()) {
        for (const node of [page, dim]) run(node, [{ opacity: 0 }, { opacity: 1 }], { duration: 120 });
        return;
      }
      if (typeof page.animate !== 'function') return;
      if (desk) comeIn(page, [{ transform: 'translateX(100%)' }, { transform: 'none' }]);
      else {
        comeIn(page, [{ transform: `translateY(${page.offsetHeight}px)` }, { transform: `translateY(${lowered}px)` }]);
        comeIn(dim, [{ opacity: 0 }, { opacity: 1 }]);
      }
    },
    /** Ends the closing of a drawer on its way out at once, before its page or another is shown anew. */
    finish: gone,
    /** `still` takes it away at once. */
    leave({ still = false } = {}) {
      if (open === null) return;
      const was = open;
      const y = was.desk ? 0 : currentY(was.page);
      open = null;
      pull = null;
      globalThis.cancelAnimationFrame?.(coasting);
      if (!was.desk) keepsVertical(webApp, false, 'task');
      was.page.inert = true;
      was.page.classList.add('leaving');
      const exit = flicked ?? LEAVE;
      flicked = null;
      const ms = reduced() ? 100 : Math.round(exit.duration);
      going = { was, timer: window.setTimeout(gone, still ? 0 : ms) };
      if (still) return gone();
      const timing = { duration: ms, easing: exit.easing, fill: 'forwards' };
      const way = reduced() ? [{ opacity: 1 }, { opacity: 0 }] : was.desk ? [{ transform: 'none' }, { transform: 'translateX(105%)' }] : [{ transform: `translateY(${y}px)` }, { transform: `translateY(${was.page.offsetHeight}px)` }];
      const leaves = (node, frames) => (node === null || typeof node.animate !== 'function' ? undefined : travel(false, node, frames, timing));
      const moving = [leaves(was.page, way), leaves(was.dim, [{ opacity: 1 }, { opacity: 0 }])];
      moving[0]?.finished.then(() => {
        for (const one of moving) one?.cancel();
        gone();
      }, () => {});
      return undefined;
    },
    /** The line of the phone's head, and on a wide window where the task stands among those of its column. */
    label({ words, at, of }) {
      if (open === null) return;
      if (open.sub !== undefined) open.sub.textContent = words;
      if (open.pos === undefined) return;
      open.pos.textContent = at < 0 ? '' : `${at + 1} of ${of}`;
      open.prev.disabled = !(at > 0);
      open.next.disabled = !(at >= 0 && at < of - 1);
    },
  };
}
