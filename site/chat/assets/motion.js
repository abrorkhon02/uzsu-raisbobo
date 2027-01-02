// The movement of the message list. A change is applied at once, with its final scroll place; what stays in view then
// travels there from where it was, by transform alone, so nothing is laid out again on the way.

/** What moves within a page that stays: rows of the list, a sheet that changes its height or springs back. */
export const CURVE = 'cubic-bezier(.2,.8,.2,1)';
/** A sheet, a drawer, the side menu or a page as it comes; the dimmed ground under it takes the same time. */
export const ENTER = Object.freeze({ duration: 300, easing: 'cubic-bezier(.32,.72,0,1)' });
/** The same as it leaves without a flick. It sets out slowly, so its first frame is all but where it stood. */
export const LEAVE = Object.freeze({ duration: 240, easing: 'cubic-bezier(.4,0,.2,1)' });
export const GLIDE_MS = 240;
const SEND_MS = 280;
/** A change that takes the reader further than one view, as from the top of a long answer to the question under it. */
const FAR_MS = 320;
const GONE_MS = 100;
/** All that moves under reduced motion: one short fade. */
export const CALM_MS = 120;
const THINK = { delay: 120, duration: 200 };
const GROW_MS = 200;
const SHRINK_MS = 140;
/** A transcript waits a moment, so the bubble above it has made room. */
const LINE = { delay: 60, duration: 160 };
/** A row that comes back, or in between others, waits until these have made most of its room. */
const COME = { delay: 120, duration: 160 };
/** What leaves the list and is seen going. */
const LEAVING = '.acts, .think';
/** What stands around a question that was not sent; it comes and goes while the bubble stays. */
const AROUND = '.fi, .retry, .why';
const POP_MS = 160;
const PART_MS = 140;
/** What comes with an answer, or a card on its own, shows at its place when that is clear, one after another. */
const FOLLOW_MS = 200;
const FOLLOW_STEP_MS = 50;
const FOLLOW_Y = 4;
const FOLLOW_ORDER = ['.deckrow', 'button.open', '.tools', '.acts'];
/** The share of a move after which its rows have made room: CURVE has them all but there. */
const ROOM = 0.75;
/** A row of the composer that opens or closes. */
const ROW_MS = 240;
/** A list that was read comes in as its placeholders go. */
const READ_MS = 160;

/** About as long as a sheet takes to close: a tap that starts within it is the second half of the one that closed it. */
const SAME_GESTURE_MS = 350;
const guards = new WeakMap();

/**
 * Called as something closes after a choice: for SAME_GESTURE_MS a tap inside `root` lands on nothing, so that a double
 * tap never reaches what lay under it. A click of the keyboard is no tap and always goes through.
 */
export function spendTap(root) {
  let guard = guards.get(root);
  if (guard === undefined) {
    guards.set(root, (guard = { timer: 0, taken: false }));
    const eat = (event) => {
      // Judged where it starts, so that a finger that rests longer is swallowed whole.
      if (event.type === 'pointerdown') guard.taken = guard.timer !== 0;
      if (!guard.taken || (event.type === 'click' && event.detail === 0)) return;
      if (event.type === 'click') guard.taken = false;
      event.preventDefault();
      event.stopPropagation();
    };
    for (const type of ['pointerdown', 'click']) root.addEventListener(type, eat, true);
  }
  window.clearTimeout(guard.timer);
  guard.timer = window.setTimeout(() => (guard.timer = 0), SAME_GESTURE_MS);
}

/** Takes from a node that is only seen going what a tap, a reader or a lookup could find it by. */
const retire = (node) => {
  for (const inner of [node, ...node.querySelectorAll('[data-id], [data-action]')]) {
    inner.removeAttribute('data-id');
    inner.removeAttribute('data-action');
  }
  // What is open over it would come in again with it.
  for (const over of node.querySelectorAll('.moremenu, .rxp')) over.remove();
  node.inert = true;
  node.setAttribute('aria-hidden', 'true');
};

/**
 * Notes how `node`, something open over the page, stands before a change that may close it. What this returns is called
 * once it is closed: a copy of it fades where it was, in `host`, the positioned element its place is counted from. The
 * copy is out of reach at once, so the next one may open over it. `to` is the transform it leaves by. `foot` counts its
 * place from the foot of a host that stands on it and grows low as this goes. `ms` is how long it takes.
 */
export function farewell(node, { reduced, host = node.parentElement, to = 'translateY(4px) scale(.95)', foot = false, ms = GONE_MS }) {
  if (typeof node.animate !== 'function') return () => {};
  const { opacity, transform } = globalThis.getComputedStyle(node);
  const place = { left: `${node.offsetLeft}px`, width: `${node.offsetWidth}px`, ...(foot ? { top: 'auto', bottom: `${host.offsetHeight - node.offsetTop - node.offsetHeight}px` } : { top: `${node.offsetTop - (node.parentElement?.scrollTop ?? 0)}px`, bottom: 'auto' }) };
  // Taken now: the words in it may be exchanged before it goes.
  const ghost = node.cloneNode(true);
  return () => {
    retire(ghost);
    ghost.classList.add('leaving');
    for (const named of [ghost, ...ghost.querySelectorAll('[id]')]) named.removeAttribute('id');
    Object.assign(ghost.style, { ...place, position: 'absolute', right: 'auto', gridArea: 'auto', boxSizing: 'border-box', margin: '0', animation: 'none', visibility: 'visible', pointerEvents: 'none' });
    host.appendChild(ghost);
    const calm = reduced();
    const frames = [{ opacity, ...(calm ? {} : { transform }) }, { opacity: 0, ...(calm ? {} : { transform: to }) }];
    ghost.animate(frames, { duration: calm ? CALM_MS : ms, easing: 'linear', fill: 'forwards' }).onfinish = () => ghost.remove();
  };
}

/**
 * Takes off `node`, something open over the page that its owner has closed, by the way out its styles give `.leaving`,
 * none longer than CALM_MS. It is out of reach from now on, so the next one may open at once. On a page nobody sees, or
 * where nothing moves, it goes at once.
 */
export function takeOff(node) {
  if (typeof node.animate !== 'function' || document.hidden) return node.remove();
  node.inert = true;
  node.setAttribute('aria-hidden', 'true');
  node.classList.add('leaving');
  window.setTimeout(() => node.remove(), CALM_MS);
}

/** Lets nodes that were added come in by a short fade, or a text that was exchanged. */
export function appear(nodes, ms = CALM_MS) {
  for (const node of nodes) node.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: 'linear' });
}

/**
 * The row of `slot`, one item of a column with a gap, such as the message that waits above the field. It opens its
 * height as it comes, closes it as it goes and follows a change of it, so that the list above takes or gives the room
 * frame by frame and can hold its reader at the end. Reduced motion takes the places at once and only fades; what
 * leaves fades under the list, never over a message.
 */
export function rowSlot({ slot, reduced }) {
  /** The height move under way: { runs, from, to, done }. */
  let move = null;
  const standing = () => [...slot.children].find((node) => !node.inert) ?? null;
  const stop = () => {
    if (move === null) return;
    for (const run of move.runs) run.cancel();
    slot.style.overflow = slot.style.display = '';
    move = null;
  };
  /** A height of 0 is no row: it is not seen, and the column takes no gap for it. */
  const start = (from, to, ms, done = () => {}) => {
    const frame = (height) => ({ height: `${height}px`, opacity: height === 0 ? 0 : 1 });
    slot.style.overflow = 'hidden';
    // Between two heights the row stretches with its slot, so it keeps its shape.
    if (from > 0 && to > 0) slot.style.display = 'grid';
    // Each holds its last frame until what was done with the row stands in the page.
    const timing = { duration: ms, easing: CURVE, fill: 'forwards' };
    const runs = [slot.animate([frame(from), frame(to)], timing)];
    if (from === 0 || to === 0) {
      // A grid keeps its gap beside a row of no height, so the column gives it up from its padding.
      const column = slot.parentElement;
      const style = globalThis.getComputedStyle(column);
      const pad = Number.parseFloat(style.paddingTop) || 0;
      const space = (height) => ({ paddingTop: `${height === 0 ? pad - (Number.parseFloat(style.rowGap) || 0) : pad}px` });
      runs.push(column.animate([space(from), space(to)], timing));
    }
    move = { runs, from, to, done };
    runs[0].onfinish = () => {
      done();
      stop();
    };
  };

  return {
    /** Puts `next` where the row is, null for none. `still` draws it with no motion, as on a change of chat. */
    put(next, { still = false, ms = 200 } = {}) {
      const old = standing();
      const height = old?.offsetHeight ?? 0;
      const words = old?.querySelector?.('.wt') ?? null;
      const line = words === null ? null : { top: words.offsetTop - old.offsetTop, height: words.offsetHeight };
      stop();
      if (still || typeof slot.animate !== 'function') return slot.replaceChildren(...(next === null ? [] : [next]));
      const calm = reduced();
      if (next === null) {
        if (old === null) return slot.replaceChildren();
        if (calm) {
          old.style.zIndex = '-1';
          const gone = farewell(old, { reduced, host: slot.parentElement, foot: true });
          slot.replaceChildren();
          return gone();
        }
        const open = slot.offsetHeight;
        retire(old);
        slot.replaceChildren(old);
        return start(open, 0, ROW_MS, () => slot.replaceChildren());
      }
      slot.replaceChildren(next);
      if (old === null) return calm ? appear([next]) : start(0, slot.offsetHeight, ROW_MS);
      const turned = old.classList.contains('held') !== next.classList.contains('held');
      if (turned) appear([...next.querySelectorAll('.wi, .wn')], calm ? CALM_MS : ms);
      if (calm) return;
      if (next.offsetHeight !== height) start(height, next.offsetHeight, ms);
      const now = next.querySelector?.('.wt') ?? null;
      if (now === null || line === null) return;
      // The words travel to their new place, and a line that joined them unrolls under them.
      const y = line.top - (now.offsetTop - next.offsetTop);
      const more = Math.max(0, now.offsetHeight - line.height);
      if (y !== 0 || more > 0) now.animate([{ transform: `translateY(${y}px)`, clipPath: `inset(0 0 ${more}px 0)` }, { transform: 'translateY(0)', clipPath: 'inset(0 0 0 0)' }], { duration: ms, easing: CURVE });
    },
    /**
     * The rest of the column grew by `px` at once, negative for less, as the row began to move: the move sets out so
     * much lower, or higher, and nothing above jumps.
     */
    give(px) {
      if (move === null || px === 0) return;
      const { from, to, done } = move;
      const gap = from === 0 ? Number.parseFloat(globalThis.getComputedStyle(slot.parentElement).rowGap) || 0 : 0;
      const first = Math.max(0, from - px - gap);
      if (first === from) return;
      const ms = move.runs[0].effect?.getComputedTiming().duration ?? ROW_MS;
      stop();
      if (first === 0 && to === 0) done();
      else start(first, to, ms, done);
    },
  };
}

/**
 * Calls `run` in the frame after the one that draws what was just put on the page, so that drawing it takes nothing from
 * the movement that follows.
 */
export const afterDraw = (run) => {
  if (typeof globalThis.requestAnimationFrame !== 'function') return void run();
  globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(() => run()));
};

/**
 * Moves `node` in over `frames`. It stands on the first of them until the page has been drawn; one cancelled meanwhile
 * stays cancelled.
 */
export function comeIn(node, frames, timing = {}) {
  const run = node.animate(frames, { ...ENTER, fill: 'backwards', ...timing });
  if (typeof run?.pause !== 'function') return run;
  run.pause();
  afterDraw(() => run.playState === 'paused' && run.play());
  return run;
}

/** Slides `node` over `frames`, as it comes in or as it leaves; `timing` overrides what that way takes. */
export const travel = (coming, node, frames, timing = {}) => (coming ? comeIn(node, frames, timing) : node.animate(frames, { ...LEAVE, ...timing }));

/** The same for what its styles move: `held` stops that movement at its start until the page has been drawn. */
export function holdUntilDrawn(...nodes) {
  for (const node of nodes) node.classList.add('held');
  afterDraw(() => nodes.forEach((node) => node.classList.remove('held')));
}

/** A sheet whose `entering` starts the movement. */
export function enterSheet(...nodes) {
  for (const node of nodes) node.classList.add('entering');
  holdUntilDrawn(...nodes);
}

/** A drag that ends faster than this, in px per ms, is a flick. */
export const FLICK_PX_PER_MS = 0.4;

/**
 * The timing of what leaves over `distance` px. After a flick of `speed` px per ms it sets out as fast as the finger
 * was, and takes no longer than without one.
 */
export function wayOut(distance = 0, speed = 0) {
  if (speed <= FLICK_PX_PER_MS || distance <= 0) return { ...LEAVE };
  const duration = Math.max(80, Math.min(LEAVE.duration, (5 * distance) / speed));
  return { duration, easing: `cubic-bezier(.2,${Math.min(1, (0.2 * speed * duration) / distance).toFixed(3)},.2,1)` };
}
/** How far a finger goes before it counts as a drag. */
export const SWIPE_SLOP_PX = 8;
/** The speed a finger has at `now`, in px per ms along the way it went; `trail` holds where it was as { pos, at }. */
export function fingerSpeed(trail, pos, now) {
  const recent = trail.find((point) => now - point.at <= 100);
  return recent === undefined || now === recent.at ? 0 : (pos - recent.pos) / (now - recent.at);
}

const progressOf = (run, unknown) => run.effect?.getComputedTiming().progress ?? unknown;

/** How long the words of an answer that is being revealed still take; the button into a thread follows them. */
const wordsLeft = (answer) =>
  Math.max(
    0,
    ...(answer.getAnimations?.({ subtree: true }) ?? [])
      .filter(({ effect }) => effect.target.matches('.w, .rb'))
      .map((run) => run.effect.getComputedTiming().endTime - (run.currentTime ?? 0)),
  );

/** `msgs` is the list in `stage`; a question sent from here starts at `field`. `shown` is called once a card has come in. */
export function listMotion({ msgs, stage, field, reduced, shown = () => {} }) {
  /** The moves under way, by row: { node, run, y, scale }. */
  const moves = new Map();
  /** What follows and does not show yet, by node. */
  const waiting = new Map();
  let depth = 0;
  let open = null;
  /** Whether a part of an answer is still on its way in; its actions are none. */
  const coming = () => [...waiting.keys()].some((node) => node.parentNode !== null && !node.matches('.acts, .tools'));

  /** The newest question is in a row with its arrow, one not sent in a block with Try again; these come and go, the bubble stays. */
  const rowOf = (node) => (node.matches('.mrow, .mw') ? (node.querySelector('.me') ?? node) : node);
  /** What the list holds, by row and by the id of its message: a row may be made anew for the same message. */
  const heldNow = () => {
    const rows = [...msgs.children].map(rowOf);
    return new Set([...rows, ...rows.map((row) => row.dataset.id).filter((id) => id !== undefined)]);
  };
  const place = (node) => node.offsetTop - msgs.scrollTop;
  /** How far a row is from its place right now. */
  const away = (row) => {
    const move = moves.get(row);
    if (move === undefined) return { y: 0, scale: 1 };
    const left = 1 - progressOf(move.run, 1);
    return { y: move.y * left, scale: 1 - (1 - move.scale) * left };
  };
  const start = (row, node, { y, scale = 1 }, timing) => {
    moves.get(row)?.run.cancel();
    const run = node.animate([{ transform: `translateY(${y}px) scale(${scale})` }, { transform: 'translateY(0) scale(1)' }], { easing: CURVE, fill: 'backwards', ...timing });
    const move = { node, run, y, scale, ms: (timing.delay ?? 0) + timing.duration };
    moves.set(row, move);
    run.onfinish = () => moves.get(row) === move && moves.delete(row);
  };
  const fade = (node, timing) => node.animate([{ opacity: 0 }, { opacity: 1 }], { easing: 'linear', fill: 'backwards', ...timing });
  /** How long until the rows that are moving have made room. */
  const making = () => ROOM * Math.max(0, ...[...moves.values()].map(({ run, ms }) => (1 - progressOf(run, 1)) * ms));

  /**
   * Shows `nodes` after `wait` ms, at their place; until then they are not there to be tapped or read. One that already
   * waits comes in with them, never sooner than it was going to, and one that is coming in is left alone.
   */
  const follow = (nodes, wait) => {
    const calm = reduced();
    for (const node of waiting.keys()) if (node.parentNode === null) waiting.delete(node);
    // One whose fade has begun is still on its way, and is not shown a second time.
    const unseen = [...waiting].filter(([, { run }]) => progressOf(run, 0) === 0);
    const ready = Math.max(wait, ...unseen.map(([, held]) => held.ready - (held.run.currentTime ?? 0)));
    const rank = (node) => FOLLOW_ORDER.findIndex((kind) => node.matches(kind));
    const due = [...new Set([...unseen.map(([node]) => node), ...nodes])].sort((one, other) => rank(one) - rank(other));
    due.forEach((node, at) => {
      const last = waiting.get(node)?.run;
      // `translate`, so that a move of the row, which is a transform, goes on under it.
      const [from, to] = calm ? [{}, {}] : [{ translate: `0 ${FOLLOW_Y}px` }, { translate: '0 0' }];
      const run = node.animate([{ opacity: 0, visibility: 'hidden', ...from }, { opacity: 1, visibility: 'visible', ...to }], { duration: calm ? CALM_MS : FOLLOW_MS, delay: ready + (calm ? 0 : at * FOLLOW_STEP_MS), easing: calm ? 'linear' : CURVE, fill: 'backwards' });
      waiting.set(node, { run, ready });
      last?.cancel();
      // One that is cancelled or has left the page is waited for no longer either.
      const over = () => {
        if (waiting.has(node) && waiting.get(node).run !== run) return;
        waiting.delete(node);
        if (!coming()) shown();
      };
      run.onfinish = over;
      run.oncancel = over;
    });
  };

  /** Where the things around a question that was not sent stand in its block. */
  const partsOf = (node) => {
    if (!node.matches('.mw')) return [];
    const box = node.getBoundingClientRect();
    return [...node.querySelectorAll(AROUND)].map((part) => {
      const { left, top, width } = part.getBoundingClientRect();
      return { node: part, left: left - box.left, top: top - box.top, width };
    });
  };

  /** The rows near the view, from the last one up. */
  const near = () => {
    const found = new Map();
    const room = msgs.clientHeight;
    for (const node of [...msgs.children].reverse()) {
      const top = place(node);
      if (top > 2 * room) continue;
      if (top + node.offsetHeight < -room) break;
      const row = rowOf(node);
      found.set(row, { node, top, height: node.offsetHeight, left: node.offsetLeft, parts: partsOf(node), ...away(row) });
    }
    return found;
  };

  /** Lets a node that has left the list fade where it was, moving on with its neighbours. */
  const leave = ({ node, top, left, y, opacity = 1 }, shift, ms = GONE_MS) => {
    retire(node);
    Object.assign(node.style, { position: 'absolute', margin: '0', left: `${left}px`, top: `${msgs.offsetTop + top + y}px`, pointerEvents: 'none' });
    stage.appendChild(node);
    if (!reduced()) node.animate([{ transform: 'none' }, { transform: `translateY(${shift}px)` }], { duration: GLIDE_MS, easing: CURVE });
    node.animate([{ opacity }, { opacity: 0 }], { duration: reduced() ? CALM_MS : ms, easing: 'linear', fill: 'forwards' }).onfinish = () => node.remove();
  };

  /** What stands around a question comes in as its sending fails, and goes as it is tried again. */
  const around = (was, now) => {
    const calm = reduced();
    if (now.node.matches('.mw') && !was?.node.matches('.mw')) {
      for (const { node } of now.parts) {
        const frames = calm ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'scale(1)' }];
        node.animate(frames, { duration: calm ? CALM_MS : POP_MS, easing: CURVE, fill: 'backwards' });
      }
    } else if (was?.node.matches('.mw') && !now.node.matches('.mw')) {
      for (const { node, left, top, width } of was.parts) {
        node.style.width = `${width}px`;
        leave({ node, left: was.left + left, top: was.top + top, y: was.y }, now.top - was.top, PART_MS);
        // The arrow of Try again turns once under the finger.
        if (!calm && node.matches('.retry')) node.querySelector('svg')?.animate?.([{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], { duration: PART_MS, easing: CURVE });
      }
    }
  };

  const play = ({ before, held, sent, from, rise }) => {
    const after = near();
    const calm = reduced();
    const room = msgs.clientHeight;
    const seen = ({ top, height }) => top < room && top + height > 0;
    const thought = [...before.values()].find(({ node }) => node.classList.contains('think') && node.parentNode === null);
    // A row taller than the view that stays in it fills the way however far that is, and takes its neighbours along.
    const long = [...after].find(([row, now]) => {
      const was = before.get(row);
      return was !== undefined && seen(was) && seen(now) && Math.abs(was.top - now.top) > room;
    });
    /** How far the list comes from as one, null for a change within the view. */
    const far = long === undefined ? null : before.get(long[0]).top + before.get(long[0]).y - long[1].top;
    const reach = far === null ? room : Infinity;
    const shifts = new Map();
    const lines = [];
    const news = [];
    /** Messages that come in with no entry of their own, such as one whose delete was taken back, and what is new around them. */
    const back = [...after].filter(([row, now]) => seen(now) && row.matches('.me, .ai') && !row.matches('.enter, .rev, .think') && !held.has(row) && !held.has(row.dataset.id));
    const comers = back.length === 0 ? [] : [...after].filter(([row, now]) => seen(now) && !held.has(row) && (back.some(([other]) => other === row) || now.node.matches('.ts, .acts, .foot, .tline, .tr')));
    let answer = null;
    const arrived = [...after].find(([row]) => !before.has(row) && row.matches('.ai.enter, .ai.rev'))?.[1];
    // A card that another row passes does not travel across it: it goes at once and comes in at its new place. One that
    // holds the focus would lose it that way, so it moves like any row.
    const orders = [[...before.keys()].filter((row) => after.has(row)), [...after.keys()].filter((row) => before.has(row))];
    const passed = (card) => {
      const [was, now] = orders.map((rows) => new Set(rows.slice(0, rows.indexOf(card))));
      return was.size !== now.size || [...was].some((row) => !now.has(row));
    };
    const cards = [...after.keys()].filter((row) => row.matches('.deckrow') && (before.has(row) ? passed(row) && !row.contains(row.ownerDocument.activeElement) : !held.has(row))).reverse();
    const brings = arrived !== undefined || cards.length > 0;
    for (const [row, now] of after) {
      const was = before.get(row);
      if (seen(now) || (was !== undefined && seen(was))) around(was, now);
      if (was !== undefined) {
        shifts.set(row, now.top - was.top);
        // One that keeps its place keeps the move it is in.
        if (calm || (was.top === now.top && was.node === now.node)) continue;
        const y = was.top + was.y - now.top;
        if (!cards.includes(row) && (seen(was) || seen(now)) && Math.abs(y) >= 1 && Math.abs(y) <= reach) start(row, now.node, { y, scale: was.scale }, { duration: far === null ? GLIDE_MS : FAR_MS });
        else {
          moves.get(row)?.run.cancel();
          moves.delete(row);
        }
        continue;
      }
      if (!seen(now) || comers.some(([other]) => other === row)) continue;
      const { node } = now;
      // The row under an own message travels with it, as the words of a recording do.
      if (node.classList.contains('tr') || node.classList.contains('mine')) lines.push([row, node]);
      else if (node.classList.contains('think')) {
        if (calm) fade(node, { duration: CALM_MS });
        else {
          start(row, node, { y: 8, scale: 0.96 }, THINK);
          fade(node, THINK);
        }
      } else if (node.classList.contains('ts')) {
        // The time over a question from far down comes up with it, not across the text on its way.
        if (!calm && far !== null) start(row, node, { y: far }, { duration: FAR_MS });
      } else if (node.classList.contains('acts')) {
        if (!brings) fade(node, { duration: calm ? CALM_MS : 160 });
      }
      else if (row.classList.contains('enter') && row.classList.contains('ai')) {
        answer = now;
        if (thought === undefined) news.push([row, node]);
        const y = thought === undefined ? 0 : thought.top + thought.y - now.top;
        if (!calm && Math.abs(y) >= 1 && Math.abs(y) <= room) start(row, node, { y }, { duration: GLIDE_MS });
      } else if (rise !== undefined && row.classList.contains('enter') && row.classList.contains('me')) {
        // The message that waited rises out of the row it stood in.
        if (calm) fade(node, { duration: CALM_MS });
        else {
          start(row, node, { y: rise - now.top }, { duration: FAR_MS });
          node.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: FAR_MS, easing: CURVE });
        }
      } else if (!calm && row.classList.contains('enter') && row.classList.contains('me')) {
        if (far !== null) start(row, node, { y: far }, { duration: FAR_MS });
        else if (from !== undefined) start(row, node, { y: from - now.top }, { duration: GLIDE_MS });
        else {
          const y = sent ? field.getBoundingClientRect().bottom - msgs.getBoundingClientRect().top - now.top - now.height : 12;
          start(row, node, sent ? { y, scale: 0.96 } : { y }, { duration: sent ? SEND_MS : GLIDE_MS });
        }
      }
    }
    const pushed = [...shifts.values()].some((by) => Math.abs(by) >= 1);
    for (const [, { node }] of comers) fade(node, calm ? { duration: CALM_MS } : { ...COME, delay: pushed ? COME.delay : 0 });
    // The words of a recording come in under its bubble and travel with it, so the two never cross.
    for (const [row, node] of lines) {
      const above = node.previousElementSibling;
      const y = above === null ? 0 : (moves.get(rowOf(above))?.y ?? 0);
      if (!calm) start(row, node, { y: y === 0 ? -6 : y }, { duration: GLIDE_MS });
      fade(node, calm ? { duration: CALM_MS } : LINE);
    }
    // An answer nobody here waited for comes up with the rows above it, as one.
    for (const [row, node] of calm ? [] : news) {
      const above = [...after.values()].find(({ top }) => top < after.get(row).top);
      const y = moves.get(above === undefined ? null : rowOf(above.node))?.y ?? 0;
      start(row, node, { y: y === 0 ? 8 : y }, { duration: GLIDE_MS });
    }
    // The line of the work goes before anything shows where it stood.
    const cleared = thought === undefined ? 0 : calm ? CALM_MS : GONE_MS;
    if (arrived !== undefined) {
      // A row on its way to below the answer, as a card that was up before it, gets out of its place first.
      const crossed = [...after].some(([row, now]) => before.has(row) && now.top > arrived.top && before.get(row).top + before.get(row).y < arrived.top + arrived.height);
      const wait = Math.max(cleared, crossed && !calm ? making() : 0);
      if (wait > 0) fade(arrived.node, { duration: calm ? CALM_MS : GONE_MS, delay: wait });
    }
    const thread = arrived === undefined ? null : msgs.querySelector(`[data-action="thread-start"][data-id="${arrived.node.dataset.id}"]`);
    const acts = brings ? [...after.keys()].filter((row) => row.matches('.acts:not(.mine)') && !before.has(row)) : [];
    // A row with the button into a thread comes in as two: the button, then the actions beside it.
    const ways = [thread, ...acts.map((row) => row.querySelector('button.open'))].filter((node) => node != null && !node.hidden);
    const words = Math.max(0, ...[...after.keys()].filter((row) => row.matches('.ai.rv')).map(wordsLeft));
    follow([...cards, ...ways, ...acts.map((row) => row.querySelector('.tools') ?? row)], Math.max(cleared, calm ? 0 : making(), words));
    // From the last one up, so the row a leaving node stood under is the next one still there.
    const all = [...before];
    all.forEach(([row, was], at) => {
      if (row.parentNode !== null || !was.node.matches(LEAVING) || !seen(was)) return;
      const above = all.slice(at + 1).find(([other]) => shifts.has(other));
      // Under reduced motion the rows are in their places at once, and one may stand where this would fade.
      if (calm && [...after].some(([other, now]) => before.has(other) && !cards.includes(other) && now.top < was.top + was.height && now.top + now.height > was.top)) return;
      const shift = was === thought && answer !== null ? answer.top - was.top : (shifts.get(above?.[0]) ?? 0);
      leave(was, shift);
    });
  };

  return {
    /** Before a change of the list or of the room it has. Changes nest: the outermost one moves. */
    begin() {
      if (depth === 0) open = typeof msgs.animate === 'function' ? { before: near(), held: heldNow(), sent: false, moves: false } : null;
      depth += 1;
    },
    /**
     * After it, once the list stands where it will. `moves` says that this change is to be seen, `sent` that a question
     * left the field, `from` how far down the view that question stood already, when it did, and `rise` how far down it
     * the row stands that a waiting message leaves.
     */
    end({ moves: seen = false, sent = false, from, rise } = {}) {
      depth -= 1;
      if (open === null) return;
      open.moves ||= seen;
      open.sent ||= sent;
      open.from ??= from;
      open.rise ??= rise;
      if (depth > 0) return;
      const change = open;
      open = null;
      if (change.moves) play(change);
    },
    /**
     * Notes the placeholders of a list that is being read. What this returns is called after the next draw: when they
     * have given way, what was read fades in as they fade out. Under a copy of the last view that still fades over the
     * page (`covered`) it stands at once: that fade shows it, and a second one would let the ground through.
     */
    reading(covered) {
      const bones = [...msgs.querySelectorAll('.skb')].map((node) => ({ node, top: place(node), left: node.offsetLeft, width: node.offsetWidth, y: 0, opacity: Number(globalThis.getComputedStyle(node).opacity) }));
      if (bones.length === 0 || typeof msgs.animate !== 'function') return () => {};
      const held = new Set(msgs.children);
      return () => {
        if (msgs.querySelector('.skb') !== null) return;
        const read = [...msgs.children].filter((node) => !held.has(node));
        if (!covered) appear(read.length === msgs.children.length ? [msgs] : read, reduced() ? CALM_MS : READ_MS);
        // Those of a short wait were never seen.
        for (const bone of bones) {
          if (!(bone.opacity > 0)) continue;
          Object.assign(bone.node.style, { width: `${bone.width}px`, animation: 'none' });
          leave(bone, 0, READ_MS);
        }
      };
    },
    /** The height of the list's content. A row on its way from below the end stretches what the browser reports, so it is read with every row in its place. */
    height() {
      const nodes = [...moves.values()].map(({ node }) => node);
      const coming = [...waiting.keys()];
      for (const node of nodes) node.style.setProperty('transform', 'none', 'important');
      for (const node of coming) node.style.setProperty('translate', 'none', 'important');
      const height = msgs.scrollHeight;
      for (const node of nodes) node.style.removeProperty('transform');
      for (const node of coming) node.style.removeProperty('translate');
      return height;
    },
    coming,
    /** How far the row of `node` still is from its place, in pixels down. */
    shift(node) {
      for (const [row, move] of moves) if (row === node || move.node === node) return away(row).y;
      return 0;
    },
  };
}

/**
 * The recording pill, which takes the place of the composer's pill: it grows out of the microphone, and goes by fading
 * over the composer that is already back. A change under way is taken over from where it stands.
 */
export function pillMotion({ rec, wave, send, reduced }) {
  let runs = [];
  const moving = () => typeof rec.animate === 'function' && !reduced();
  const play = (node, frames, timing) => {
    const run = node.animate(frames, { easing: CURVE, fill: 'backwards', ...timing });
    runs.push(run);
    return run;
  };
  const settle = () => {
    for (const run of runs) run.cancel();
    runs = [];
    rec.classList.remove('leaving');
    rec.inert = false;
    rec.removeAttribute('aria-hidden');
  };
  /** What slides in from the microphone's side: all but the bars and the send button. */
  const rest = () => [...rec.children].filter((node) => node !== wave && node !== send);

  return {
    grow() {
      settle();
      rec.hidden = false;
      if (!moving()) return;
      const timing = { duration: GROW_MS };
      play(send, [{ opacity: 0.5, transform: 'scale(.7)', offset: 0 }], timing);
      play(wave, [{ opacity: 0, transform: 'scaleX(.2)' }, { opacity: 1, transform: 'scaleX(1)' }], timing);
      for (const node of rest()) play(node, [{ opacity: 0, transform: 'translateX(24px)' }, { opacity: 1, transform: 'translateX(0)' }], timing);
    },
    /** `shrink` for a recording that is dropped; one that is sent only fades, as its bubble rises from the pill. */
    leave({ shrink }) {
      if (rec.hidden) return;
      if (!moving()) {
        settle();
        rec.hidden = true;
        return;
      }
      rec.classList.add('leaving');
      rec.inert = true;
      rec.setAttribute('aria-hidden', 'true');
      const ms = shrink ? SHRINK_MS : GONE_MS;
      // What is in the pill goes first and the pill itself after it, so two texts are never read over each other.
      const first = { duration: ms / 2, fill: 'forwards' };
      // One frame each, so they set out from where the growth has them.
      play(wave, [shrink ? { opacity: 0, transform: 'scaleX(.2)' } : { opacity: 0 }], first);
      play(send, [{ opacity: 0 }], first);
      for (const node of rest()) play(node, [shrink ? { opacity: 0, transform: 'translateX(24px)' } : { opacity: 0 }], first);
      play(rec, [{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], { duration: ms, easing: 'linear', fill: 'forwards' }).onfinish = () => {
        rec.hidden = true;
        settle();
      };
    },
  };
}
