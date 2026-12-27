// How the windows of the task menu move: one that stands travels to its new place and size, and a pointer on its way to
// the choice beside the menu does not exchange it for another.

/** A pointer passing over an entry on its way down the menu does not exchange the choice. */
const HOVER_MS = 120;
/** One on its way to the window takes this long a rest on an entry to exchange it. */
const AIM_MS = 200;
/** How far past the window's corners a way to it may point. */
const SLACK = 6;
/** One ease-out, gentle enough at its start that no picture jumps. */
const EASE = 'ease-out';
/** The glides under way, by node. */
const RUNS = new WeakMap();

/**
 * Takes where `node` stands now, halfway there too. What it returns is called once the node has its new content and
 * place, and lets it travel there over `keys`, its offsets and sizes.
 */
export function glide(node, keys, ms, still) {
  if (node === undefined || typeof node.animate !== 'function') return () => {};
  const read = (key) => `${node[`offset${key[0].toUpperCase()}${key.slice(1)}`]}px`;
  const frame = () => Object.fromEntries([...keys.map((key) => [key, read(key)]), ['overflow', 'hidden']]);
  // A node with nothing in it yet has nowhere to come from.
  const from = still || node.firstElementChild === null ? null : frame();
  RUNS.get(node)?.cancel();
  return () => {
    if (from === null) return;
    const to = frame();
    if (keys.some((key) => from[key] !== to[key])) RUNS.set(node, node.animate([from, to], { duration: ms, easing: EASE }));
  };
}

/**
 * Exchanges the choice as the pointer comes to another entry of the menu. `panel()` is the window that stands, `shown()`
 * the kind it holds, and `exchange(kind)` shows another, or none for null. A way that leads to the window's near edge
 * passes the entries between.
 */
export function menuAim({ panel, shown, exchange }) {
  let timer = 0;
  /** The kind waited for, undefined for none. */
  let waits;
  /** Where the pointer was last. */
  let trail = [];

  const drop = () => {
    window.clearTimeout(timer);
    waits = undefined;
  };

  /** Whether the way from where the pointer was to `to` ends on the near edge of the window. */
  const towards = (to) => {
    const box = panel()?.getBoundingClientRect();
    const [from] = trail;
    if (box === undefined || from === undefined) return false;
    const edge = box.left >= from.x ? box.left : box.right;
    const times = (edge - from.x) / (to.x - from.x);
    const at = from.y + (to.y - from.y) * times;
    return times > 0 && at >= box.top - SLACK && at <= box.bottom + SLACK;
  };

  const move = (event) => {
    if (event.pointerType === 'touch') return;
    const to = { x: event.clientX, y: event.clientY };
    const heading = towards(to);
    trail = [...trail.slice(-3), to];
    if (event.target.closest('.ta-sub') !== null) return drop();
    const entry = event.target.closest('.ta-menu .ta-item');
    const kind = entry === null ? waits : (entry.dataset.kind ?? null);
    if (kind === undefined) return;
    if (kind === shown()) return drop();
    // One that rests is counted from where it came to rest.
    if (!heading && kind === waits) return;
    drop();
    waits = kind;
    timer = window.setTimeout(
      () => {
        waits = undefined;
        exchange(kind);
      },
      heading ? AIM_MS : HOVER_MS,
    );
  };

  return { move, drop };
}
