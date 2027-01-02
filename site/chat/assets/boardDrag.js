// Holding and dragging a card. With a mouse the card goes with the pointer to another column, and the column shows the
// place it will take. A finger holds a card until it lifts, and on a phone the landing places rise from below with its
// first move; let go without one, it opens the card's menu. A row of the list is only held, which opens its menu. Only
// the pointer that began it moves or ends any of this.

import { keepsVertical } from './common.js?v=7b3fe16f990a';
import { glyph, make } from './formSheet.js?v=8c4e6ea50aeb';
import { face, free, groupMark } from './boardView.js?v=d73c1efa7f88';

/** A finger held this long lifts a card. */
const HOLD_MS = 380;
const SLOP_PX = 6;
/** A folded column under a held card opens after this long. */
const OPEN_MS = 300;

/**
 * `desk()` says whether the board is the wide one. `task(id)` and `groups()` are what is drawn, `picked(id)` the ids that
 * go along with a card, `drop(ids, group)` moves them, `menu(ids, point, id)` opens the menu, `lifted()` follows a lift
 * and `redraw()` puts the board back. `covered()` is the width the drawer takes from the right.
 */
export function boardDrag({ root, page, webApp, desk, task, groups, picked, drop, menu, lifted, redraw, covered, unfold, enabled }) {
  let press = null;
  let held = null;
  /** The click a hold or a drag ends with does nothing, wherever it lands; the next press begins anew. */
  let swallow = false;
  /** The finger that holds something, until it lifts. */
  let finger = null;
  /** What waits until the card is let go. */
  let waiting = [];

  const cardsOf = (id) => [...page.querySelectorAll('[data-card]')].find((node) => node.dataset.card === id) ?? null;

  const ghostFor = (source) => {
    const node = make('div', { class: 'bd-ghost', 'aria-hidden': 'true' });
    const copy = source.cloneNode(true);
    copy.querySelector('.bd-tick')?.remove();
    copy.removeAttribute('data-card');
    node.append(copy);
    if (held.ids.length > 1) node.append(make('span', { class: 'bd-count' }, String(held.ids.length)));
    return node;
  };

  const tag = (one) => {
    const node = make('div', { class: 'bd-tag', 'aria-hidden': 'true' });
    node.append(one.assignee === null ? free(26) : face(one.assignee.name, 26), make('span', {}, one.title));
    return node;
  };

  const lift = () => {
    const { x, y, id, touch, pointer } = press;
    const one = task(id);
    // The board may have been drawn anew since the press.
    const node = cardsOf(id);
    if (one === undefined || node === null) return;
    const box = node.getBoundingClientRect();
    held = { id, touch, pointer, ids: picked(id), node, x, y, x0: x, y0: y, dx: x - box.left, dy: y - box.top, w: box.width, h: box.height, under: null, over: null, moved: false, frame: 0 };
    lifted();
    // Telegram takes a finger that goes down for its own way out of the app.
    if (touch) keepsVertical(webApp, true, 'card');
    if (desk()) {
      held.ghost = ghostFor(node);
      held.ghost.style.width = `${box.width}px`;
      if (held.ids.length > 1) held.ghost.classList.add('many');
      root.classList.add('bd-dragging');
      for (const other of held.ids) cardsOf(other)?.classList.add('lifted');
      held.frame = window.requestAnimationFrame(edge);
    } else {
      held.ghost = tag(one);
      node.classList.add('pressed');
      try {
        webApp?.HapticFeedback?.impactOccurred?.('light');
      } catch {
        // Older clients lack the call.
      }
    }
    root.append(held.ghost);
    place(x, y);
  };

  /** The landing places come with the first move, so letting go without one opens the menu. */
  const tray = () => {
    held.moved = true;
    held.node.classList.remove('pressed');
    held.node.classList.add('lifted');
    const now = task(held.id);
    const targets = groups().map((group) => {
      const here = group.tasks.some((each) => each.id === now.id);
      return make(
        'span',
        here ? { class: 'bd-target now' } : group.drop ? { class: 'bd-target', 'data-drop': group.id } : { class: 'bd-target off' },
        groupMark(group),
        make('span', {}, group.name),
        ...(here ? [glyph('tick', 16)] : []),
      );
    });
    const sheet = make('div', { class: 'bd-targets' }, make('div', {}, ...targets));
    const box = make('div', { class: 'bd-tray' }, make('div', { class: 'bd-soft' }), sheet);
    root.append(box, held.ghost);
    held.tray = box;
    held.top = root.getBoundingClientRect().top + root.clientHeight - sheet.offsetHeight;
  };

  const leave = () => {
    if (held === null || held.over === null) return;
    held.over.classList.remove('over');
    window.clearTimeout(held.timer);
    page.querySelector('.bd-slot')?.remove();
    held.over = null;
  };

  /** Where the card will stand: the board is ordered by deadline, so the place is shown before it is let go. */
  const land = (over) => {
    const group = groups().find((each) => each.id === over.dataset.drop);
    if (group === undefined) return;
    if (over.classList.contains('bd-strip-col')) {
      held.timer = window.setTimeout(() => {
        if (held === null) return;
        const column = unfold(group.id);
        if (column === null) return;
        held.under = held.over = column;
        column.classList.add('over');
        land(column);
      }, OPEN_MS);
      return;
    }
    const box = over.querySelector('.bd-scroll');
    const one = task(held.id);
    if (one === undefined || box === null || group.tasks.some((each) => each.id === one.id)) return;
    const slot = make('div', { class: 'bd-slot' });
    slot.style.height = `${held.h}px`;
    const after = group.tasks.find((each) => (each.due ?? '9999') > (one.due ?? '9999'));
    const at = after === undefined ? null : [...box.querySelectorAll('[data-card]')].find((node) => node.dataset.card === after.id);
    const cards = box.querySelectorAll('[data-card]');
    if (at) box.insertBefore(slot, at);
    else if (cards.length > 0) box.insertBefore(slot, cards[cards.length - 1].nextElementSibling);
    else box.prepend(slot);
  };

  const place = (x, y) => {
    Object.assign(held, { x, y });
    const frame = root.getBoundingClientRect();
    if (!desk()) {
      const far = Math.hypot(x - held.x0, y - held.y0);
      if (!held.moved && far > 10) tray();
      // Over the finger, and never over a landing place: at the tray it waits on its upper edge.
      const wide = held.ghost.offsetWidth;
      const top = Math.min(y - frame.top - 76, held.moved ? held.top - frame.top - 52 : 10_000);
      held.ghost.style.transform = `translate(${Math.max(8, Math.min(x - frame.left - wide / 2, frame.width - wide - 8))}px,${Math.max(8, top)}px)`;
      if (far < 24) return;
    } else {
      if (Math.hypot(x - held.x0, y - held.y0) > SLOP_PX) held.moved = true;
      held.ghost.style.transform = `translate(${x - frame.left - held.dx}px,${y - frame.top - held.dy}px)`;
    }
    aim();
  };

  /** Marks what lies under the pointer as where the card would land. */
  const aim = () => {
    const under = document.elementFromPoint?.(held.x, held.y)?.closest('[data-drop]') ?? null;
    if (under === held.under) return;
    held.under = under;
    // A group that takes no card, as Triage, is no landing place.
    const over = groups().find((each) => each.id === under?.dataset.drop)?.drop === true ? under : null;
    if (over === held.over) return;
    leave();
    held.over = over;
    if (over === null) return;
    over.classList.add('over');
    if (desk()) land(over);
  };

  /** Near its edge a column and the board scroll on by themselves, and what comes under the card is where it lands. */
  function edge() {
    if (held === null) return;
    const speed = (at, from, to, zone) => (at < from + zone ? -Math.ceil((from + zone - at) / 6) : at > to - zone ? Math.ceil((at - to + zone) / 6) : 0);
    const columns = page.querySelector('.bd-cols');
    if (columns !== null) {
      const box = columns.getBoundingClientRect();
      columns.scrollLeft += Math.max(-14, Math.min(14, speed(held.x, box.left, box.right - covered(), 56)));
      const inner = held.over?.querySelector?.('.bd-scroll');
      if (inner) {
        const within = inner.getBoundingClientRect();
        inner.scrollTop += Math.max(-12, Math.min(12, speed(held.y, within.top, within.bottom, 56)));
      }
      aim();
    }
    held.frame = window.requestAnimationFrame(edge);
  }

  const end = (to) => {
    if (held === null) return;
    const was = held;
    leave();
    held = null;
    press = null;
    globalThis.cancelAnimationFrame?.(was.frame);
    was.tray?.remove();
    root.classList.remove('bd-dragging');
    was.ghost.remove();
    if (was.touch) keepsVertical(webApp, false, 'card');
    was.node.classList.remove('pressed');
    const waited = waiting;
    waiting = [];
    const group = to === null ? undefined : groups().find((each) => each.id === to);
    if (group !== undefined && group.drop) drop(was.ids, group.id);
    else redraw();
    for (const run of waited) run();
  };

  page.addEventListener('pointerdown', (event) => {
    // A second finger does nothing.
    if (event.isPrimary === false || held !== null) return;
    window.clearTimeout(press?.timer);
    press = null;
    if (!enabled() || (event.button ?? 0) !== 0) return;
    const node = event.target.closest('[data-card]');
    if (node === null || event.target.closest('.bd-st, .bd-take, .bd-takefree, .bd-unsent') !== null || task(node.dataset.card)?.local !== undefined) return;
    // The kind of pointer decides what holding does, not the width of the window.
    const touch = event.pointerType === 'touch' || event.pointerType === 'pen';
    const pointer = event.pointerId;
    if (touch) finger = pointer;
    press = { pointer, id: node.dataset.card, x: event.clientX, y: event.clientY, touch, board: node.classList.contains('bd-card') };
    if (touch)
      press.timer = window.setTimeout(() => {
        if (press === null || held !== null) return;
        if (press.board) return lift();
        swallow = true;
        const { id, x, y } = press;
        press = null;
        return menu([id], { x, y }, id);
      }, HOLD_MS);
  });
  /** A mouse whose button was let go where the page does not hear it, as outside the window: nothing is moved. */
  const lost = () => {
    if (press === null || press.touch) return;
    window.clearTimeout(press.timer);
    press = null;
    if (held !== null) swallow = true;
    end(null);
  };
  globalThis.addEventListener?.('blur', lost);
  document.addEventListener('pointermove', (event) => {
    if (press === null || event.pointerId !== press.pointer) return;
    if (!press.touch && event.buttons === 0) return lost();
    if (held !== null) return void place(event.clientX, event.clientY);
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < SLOP_PX) return;
    if (!press.touch && press.board) {
      lift();
      if (held !== null) place(event.clientX, event.clientY);
    } else {
      window.clearTimeout(press.timer);
      press = null;
    }
  });
  const release = (event) => {
    if (event.pointerId === finger) finger = null;
    if (press === null || event.pointerId !== press.pointer) return;
    window.clearTimeout(press.timer);
    const done = held;
    press = null;
    if (done === null) return;
    swallow = true;
    const rested = event.type === 'pointerup' && done.touch && !done.moved && Math.hypot(event.clientX - done.x0, event.clientY - done.y0) < SLOP_PX;
    end(event.type === 'pointerup' ? (done.over?.dataset.drop ?? null) : null);
    if (rested) menu(done.ids, { x: done.x, y: done.y }, done.id);
  };
  document.addEventListener('pointerup', release);
  document.addEventListener('pointercancel', release);
  document.addEventListener('touchmove', (event) => held !== null && event.preventDefault(), { passive: false });
  page.addEventListener('dragstart', (event) => event.preventDefault());
  root.addEventListener('pointerdown', (event) => event.isPrimary !== false && (swallow = false), true);
  root.addEventListener(
    'click',
    (event) => {
      // The keyboard's clicks have no count.
      if ((!swallow && held === null) || event.detail === 0) return;
      swallow = false;
      event.stopPropagation();
      event.preventDefault();
    },
    true,
  );

  return {
    /** A card is held: nothing else is to happen. */
    held: () => held !== null,
    /** True when a touch is what is pressing, whose context menu the hold stands for. */
    touching: () => finger !== null || held !== null,
    /** Runs `then` at once, or as soon as no card is held. */
    free: (then) => (held === null ? then() : void waiting.push(then)),
    cancel: () => {
      window.clearTimeout(press?.timer);
      press = null;
      end(null);
    },
  };
}
