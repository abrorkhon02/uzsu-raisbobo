// The pull that closes a sheet from the bottom edge: a finger on its head takes it down, and past a third or by a flick
// it closes. One owner for every sheet; how a sheet comes in and leaves stays with the module that draws it.

import { CURVE, fingerSpeed, FLICK_PX_PER_MS, SWIPE_SLOP_PX, wayOut } from './motion.js?v=ad6babb7deb7';

/** Telegram takes a finger that goes down for its own way out of the app; while a sheet is open it is the sheet's. */
export function keepsVertical(webApp, on) {
  try {
    if (on) webApp?.disableVerticalSwipes?.();
    else webApp?.enableVerticalSwipes?.();
  } catch {
    // Older clients lack the calls.
  }
}

/** How far down from its place a sheet stands right now. */
export const sheetOff = (sheet) => Number(/^matrix\(([^)]*)\)$/.exec(globalThis.getComputedStyle(sheet).transform ?? '')?.[1].split(',')[5] ?? 0);

/**
 * `root` holds the sheet at any time. `open()` gives the { sheet, scrim } a finger may pull, null while there is none,
 * and `head` is the selector of what it is pulled by. `taken()` ends the sheet's own entry as a finger takes it over;
 * `close(exit)` closes it with the timing { duration, easing } of the way that is left.
 */
export function sheetPull({ root, head, open, reduced, taken, close }) {
  /** A finger on the head of the sheet that may be pulling it down. */
  let pull = null;
  let pulled = false;
  /** The moves of an open sheet: its way back from a finger, or a slide of its owner. */
  let slides = [];

  const slide = (runs) => {
    slides = runs;
    runs[0].onfinish = () => {
      if (slides === runs) slides = [];
    };
  };
  const settle = () => {
    for (const run of slides) run.cancel();
    slides = [];
  };
  const pulledTo = ({ from, y, last }) => Math.max(0, from + last - y);
  const drag = () => {
    const parts = open();
    if (reduced() || parts === null) return;
    const by = pulledTo(pull);
    parts.sheet.style.transform = `translateY(${by}px)`;
    parts.scrim.style.opacity = String(Math.max(0, 1 - by / (parts.sheet.offsetHeight || 1)));
  };
  /** Lets the sheet go back up from where the finger left it. */
  const springBack = () => {
    pull = null;
    const parts = open();
    if (reduced() || parts === null) return;
    const { sheet, scrim } = parts;
    const { transform } = globalThis.getComputedStyle(sheet);
    const { opacity } = globalThis.getComputedStyle(scrim);
    for (const node of [sheet, scrim]) node.style.transform = node.style.opacity = '';
    if (typeof sheet.animate !== 'function') return;
    const timing = { duration: 280, easing: CURVE };
    slide([sheet.animate([{ transform }, { transform: 'none' }], timing), scrim.animate([{ opacity }, { opacity: 1 }], timing)]);
  };

  root.addEventListener('pointerdown', (event) => {
    // A second finger leaves the first one its pull.
    if (event.isPrimary === false) return;
    pulled = false;
    if (pull?.moving) return;
    pull = null;
    if (event.pointerType === 'mouse' || event.target.closest?.(head) == null || open() === null) return;
    pull = { x: event.clientX, y: event.clientY, last: event.clientY, low: event.clientY, from: 0, moving: false, trail: [{ pos: event.clientY, at: event.timeStamp }] };
  });
  // The sheet may be made anew under the finger, so the page is listened to and not the sheet.
  root.addEventListener('pointermove', (event) => {
    if (pull === null || event.isPrimary === false) return;
    const down = event.clientY - pull.y;
    const aside = Math.abs(event.clientX - pull.x);
    if (!pull.moving) {
      if (Math.max(Math.abs(down), aside) <= SWIPE_SLOP_PX) return;
      const parts = open();
      if (down <= aside || parts === null) {
        pull = null;
        return;
      }
      pull.moving = pulled = true;
      // A move under way is taken over where it stands.
      pull.from = reduced() ? 0 : sheetOff(parts.sheet);
      taken();
      settle();
    }
    pull.last = event.clientY;
    pull.low = Math.max(pull.low, event.clientY);
    if (aside > down || pull.low - event.clientY > SWIPE_SLOP_PX) return springBack();
    pull.trail.push({ pos: event.clientY, at: event.timeStamp });
    drag();
  });
  const release = (event) => {
    if (pull === null || event.isPrimary === false) return;
    const was = pull;
    if (!was.moving) {
      pull = null;
      return;
    }
    const speed = fingerSpeed(was.trail, event.clientY, event.timeStamp);
    const height = open()?.sheet.offsetHeight ?? 0;
    const by = pulledTo(was);
    if (event.type !== 'pointerup' || (by <= height / 3 && speed <= FLICK_PX_PER_MS)) return springBack();
    pull = null;
    close(wayOut(height - by, speed));
  };
  for (const type of ['pointerup', 'pointercancel']) root.addEventListener(type, release);
  // A drag is no tap on Close, should the browser still send one.
  root.addEventListener(
    'click',
    (event) => {
      if (!pulled || event.detail === 0) return;
      pulled = false;
      event.stopPropagation();
    },
    true,
  );

  return {
    /** Takes over the moves `runs` of the open sheet, so a finger can end them; `sliding` says whether some run. */
    slide,
    sliding: () => slides.length > 0,
    settle,
    /** Whether a finger has the sheet right now. */
    pulling: () => pull?.moving === true,
    /** Runs `swap`, which makes the sheet anew under the finger: its edge stays there, whatever comes in below it. */
    keep(swap) {
      const height = open().sheet.offsetHeight;
      swap();
      pull.from += open().sheet.offsetHeight - height;
      drag();
    },
    /** Lets go of the finger, for a sheet that closes in another way. */
    drop() {
      pull = null;
    },
  };
}
