/**
 * The press of every control. `:active` can end within a few milliseconds of a quick tap, and it also reaches the
 * bubble around a pressed control, so the pressed control carries `data-press` instead: `down` from pointerdown for
 * at least PRESS_MS, then `up` for the LIFT_MS it takes to come back. press.css says what each control looks like.
 */
export const PRESS_MS = 120;
export const LIFT_MS = 220;
/** A finger that travels this far is scrolling or swiping, not pressing. */
const SLOP_PX = 10;
const CONTROLS = 'button,a,summary,[role="button"],[role="radio"],[role="menuitem"],[role="slider"],[data-action="select"]';

export function watchPresses(doc) {
  let held = null;
  const timers = new WeakMap();

  const show = (node, state) => {
    globalThis.clearTimeout(timers.get(node));
    if (state === null) node.removeAttribute('data-press');
    else node.setAttribute('data-press', state);
  };
  const lift = (node) => {
    show(node, 'up');
    timers.set(node, globalThis.setTimeout(() => show(node, null), LIFT_MS));
  };
  const release = (event) => {
    if (held === null || held.id !== event.pointerId) return;
    const { node, at } = held;
    held = null;
    timers.set(node, globalThis.setTimeout(() => lift(node), Math.max(0, at + PRESS_MS - Date.now())));
  };
  const drop = (event) => {
    if (held === null || held.id !== event.pointerId) return;
    show(held.node, null);
    held = null;
  };
  const press = (event) => {
    if (event.isPrimary === false || event.button > 0) return;
    const node = event.target?.closest?.(CONTROLS);
    if (!node || node.matches('[disabled],[aria-disabled="true"]')) return;
    // A pointer whose end never arrived must not leave its control pressed.
    if (held !== null) show(held.node, null);
    held = { node, id: event.pointerId, at: Date.now(), x: event.clientX, y: event.clientY, finger: event.pointerType !== 'mouse' };
    show(node, 'down');
  };
  const move = (event) => {
    if (held !== null && held.id === event.pointerId && held.finger && Math.hypot(event.clientX - held.x, event.clientY - held.y) > SLOP_PX) drop(event);
  };

  for (const [type, listener] of [['pointerdown', press], ['pointermove', move], ['pointerup', release], ['pointercancel', drop]]) {
    doc.addEventListener(type, listener, { capture: true, passive: true });
  }
}

if (typeof globalThis.document?.addEventListener === 'function') watchPresses(globalThis.document);
