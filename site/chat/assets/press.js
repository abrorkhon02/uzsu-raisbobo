/**
 * The press of every control. `:active` can end within a few milliseconds of a quick tap, and it also reaches the
 * bubble around a pressed control, so the pressed control carries `data-press` instead: `down` from pointerdown for
 * at least PRESS_MS, then `up` for the LIFT_MS it takes to come back. press.css says what each control looks like.
 * `data-hold` marks what a finger presses and may hold for its menu.
 */
export const PRESS_MS = 120;
export const LIFT_MS = 220;
/** In a list that scrolls, the look under a finger waits this long, so that a scroll does not flash what it starts on. */
export const LIST_WAIT_MS = 50;
/** A finger that travels this far is scrolling or swiping, not pressing. */
const SLOP_PX = 10;
const CONTROLS = 'button,a,summary,[role="button"],[role="radio"],[role="menuitem"],[role="slider"]';
const LISTS = '.mbody,.dlist,.bd-scroll,.bd-page,.bd-list,.sk-body,.ta-list';
/** What opens a menu by holding. */
const HOLDS = '.tkrow,.tkfirst,.tkdots,.trow .row,.bd-open';
/** A card or row of a board takes the look as a whole, as its title covers it. */
const WHOLE = '.bd-card,.bd-row';

let taken = null;

/** A menu opened under the finger that holds a control: the control springs back, and with `tap` the phone taps once. */
export function pressTaken(tap = true) {
  taken?.(tap);
}

export function watchPresses(doc) {
  let held = null;
  const timers = new WeakMap();

  const show = (node, state) => {
    globalThis.clearTimeout(timers.get(node));
    if (state !== null) return void node.setAttribute('data-press', state);
    node.removeAttribute('data-press');
    node.removeAttribute('data-hold');
  };
  const lift = (node) => {
    show(node, 'up');
    timers.set(node, globalThis.setTimeout(() => show(node, null), LIFT_MS));
  };
  /** The press is over; one whose look still waits never shows it by itself. */
  const end = () => {
    const was = held;
    held = null;
    globalThis.clearTimeout(was.wait);
    return was;
  };
  const release = (event) => {
    if (held === null || held.id !== event.pointerId) return;
    const { node, at } = end();
    // A tap shorter than the wait of a list still shows.
    show(node, 'down');
    timers.set(node, globalThis.setTimeout(() => lift(node), Math.max(0, at + PRESS_MS - Date.now())));
  };
  const drop = (event) => {
    if (held === null || held.id !== event.pointerId) return;
    show(end().node, null);
  };
  const press = (event) => {
    if (event.isPrimary === false || event.button > 0) return;
    const control = event.target?.closest?.(CONTROLS);
    if (!control || control.matches('[disabled],[aria-disabled="true"]')) return;
    const node = control.matches('.bd-open') ? (control.closest(WHOLE) ?? control) : control;
    // A pointer whose end never arrived must not leave its control pressed.
    if (held !== null) show(end().node, null);
    const finger = event.pointerType !== 'mouse';
    held = { node, id: event.pointerId, at: Date.now(), x: event.clientX, y: event.clientY, finger };
    show(node, null);
    if (finger && control.matches(HOLDS)) node.setAttribute('data-hold', '');
    if (finger && node.closest(LISTS) !== null) held.wait = globalThis.setTimeout(() => show(node, 'down'), LIST_WAIT_MS);
    else show(node, 'down');
    taken = (tap) => {
      if (held?.node !== node || !held.finger) return;
      end();
      lift(node);
      if (!tap) return;
      try {
        globalThis.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('medium');
      } catch {
        // Older clients lack the call.
      }
    };
  };
  const move = (event) => {
    if (held !== null && held.id === event.pointerId && held.finger && Math.hypot(event.clientX - held.x, event.clientY - held.y) > SLOP_PX) drop(event);
  };

  for (const [type, listener] of [['pointerdown', press], ['pointermove', move], ['pointerup', release], ['pointercancel', drop]]) {
    doc.addEventListener(type, listener, { capture: true, passive: true });
  }
}

if (typeof globalThis.document?.addEventListener === 'function') watchPresses(globalThis.document);
