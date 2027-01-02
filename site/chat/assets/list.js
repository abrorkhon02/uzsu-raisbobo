// The message list keeps its nodes: a draw compares the new descriptions with the ones on the page and touches only what
// differs. Nodes come from the page's own `build`, so its allowlists hold here too.

/** What other modules put between the rows; it stays through a draw and belongs to the row before it. */
const GUESTS = '.ans, .tline, .fold';

const classesOf = (item) => (item.attrs?.class ?? '').split(' ').filter(Boolean);

/**
 * What a question's bubble may stand in: the row with its arrow for the newest one, or the block with Try again for one
 * that was not sent. By the class of the frame: which of its children, from the outside in, leads to the bubble.
 */
const FRAMES = { mrow: [1], mw: [0, 1], broke: [0] };
const frameOf = (item) => {
  const [name] = classesOf(item);
  return name in FRAMES ? name : '';
};
/** Walks from a frame to what `steps` lead to; `kidsOf` gives the children. */
const walk = (from, steps, kidsOf) => steps.reduce((at, step) => kidsOf(at)[step], from);
const bubbleOf = (item) => walk(item, FRAMES[frameOf(item)] ?? [], ({ children }) => children);

function sameAttrs(one = {}, two = {}) {
  const names = Object.keys(one);
  return names.length === Object.keys(two).length && names.every((name) => one[name] === two[name]);
}

function same(one, two) {
  if (one === two) return true;
  if (typeof one === 'string' || typeof two === 'string' || one.tag !== two.tag || !sameAttrs(one.attrs, two.attrs)) return false;
  const [mine, theirs] = [one.children ?? [], two.children ?? []];
  return mine.length === theirs.length && mine.every((child, at) => same(child, theirs[at]));
}

/** Children of one parent stand for each other when these agree. */
const kind = (item) => (typeof item === 'string' ? '' : `${item.tag} ${item.attrs?.['data-action'] ?? ''} ${classesOf(item)[0] ?? ''}`);

/** `msgs` is the list and `build` makes nodes from descriptions. */
export function keyedList({ msgs, build }) {
  /** What is on the page, in order: { key, held }, where `held` pairs a description with its node and its children. */
  let entries = [];

  // The pairs are made at once, since a reveal wraps words and other modules add nodes of their own later.
  const pair = (item, node) => ({ item, node, kids: typeof item === 'string' ? [] : (item.children ?? []).map((child, at) => pair(child, node.childNodes[at])) });
  const make = (item) => pair(item, build([item])[0]);

  /** Classes and attributes set by others stay; only what the description says is changed. */
  const patchAttrs = (held, item) => {
    const old = held.item.attrs ?? {};
    const next = item.attrs ?? {};
    if (sameAttrs(old, next)) return;
    // An empty twin puts the new values through the allowlist of the mount.
    const [twin] = build([{ ...item, children: [] }]);
    for (const name of Object.keys(old)) if (name !== 'class' && !(name in next)) held.node.removeAttribute(name);
    for (const name of Object.keys(next)) if (name !== 'class' && next[name] !== old[name]) held.node.setAttribute(name, twin.getAttribute(name));
    const [had, has] = [classesOf(held.item), classesOf(item)];
    const gone = had.filter((name) => !has.includes(name));
    const come = has.filter((name) => !had.includes(name));
    if (gone.length > 0) held.node.classList.remove(...gone);
    if (come.length > 0) held.node.classList.add(...come);
  };

  /** Brings one node in line with `item`; false when it has to be made anew. */
  const patch = (held, item) => {
    if (same(held.item, item)) return true;
    if (typeof held.item === 'string' || typeof item === 'string' || held.item.tag !== item.tag || item.tag === 'a') return false;
    const kids = held.kids;
    const next = item.children ?? [];
    let head = 0;
    while (head < kids.length && head < next.length && kind(kids[head].item) === kind(next[head])) head += 1;
    let tail = 0;
    while (tail < kids.length - head && tail < next.length - head && kind(kids[kids.length - 1 - tail].item) === kind(next[next.length - 1 - tail])) tail += 1;
    const pairs = [...kids.slice(0, head).map((kid, at) => [kid, next[at]]), ...kids.slice(kids.length - tail).map((kid, at) => [kid, next[next.length - tail + at]])];
    // A word the reveal has wrapped is no longer where it was put.
    if (pairs.some(([kid, to]) => kid.node.parentNode !== held.node && !same(kid.item, to))) return false;
    if (kids.slice(head, kids.length - tail).some((kid) => kid.node.parentNode !== held.node)) return false;
    patchAttrs(held, item);
    const kept = pairs.map(([kid, to]) => {
      if (patch(kid, to)) return kid;
      const made = make(to);
      held.node.insertBefore(made.node, kid.node);
      held.node.removeChild(kid.node);
      return made;
    });
    for (const kid of kids.slice(head, kids.length - tail)) held.node.removeChild(kid.node);
    const after = kept[head]?.node;
    const before = after?.parentNode === held.node ? after : null;
    const middle = next.slice(head, next.length - tail).map(make);
    for (const { node } of middle) held.node.insertBefore(node, before);
    held.kids = [...kept.slice(0, head), ...middle, ...kept.slice(head)];
    held.item = item;
    return true;
  };

  /** A bubble is the same node in any frame and in none. */
  const bring = (held, item) => {
    const frame = frameOf(item);
    if (frameOf(held.item) === frame) return patch(held, item) ? held : make(item);
    const bubble = walk(held, FRAMES[frameOf(held.item)] ?? [], ({ kids }) => kids);
    const kept = patch(bubble, bubbleOf(item)) ? bubble : make(bubbleOf(item));
    if (frame === '') {
      if (kept.node.parentNode !== null) kept.node.parentNode.removeChild(kept.node);
      return kept;
    }
    // Made whole, then the bubble that is there takes the place of the new one.
    const made = make(item);
    const steps = FRAMES[frame];
    const around = walk(made, steps.slice(0, -1), ({ kids }) => kids);
    const spare = around.kids[steps.at(-1)];
    around.node.insertBefore(kept.node, spare.node);
    around.node.removeChild(spare.node);
    around.kids[steps.at(-1)] = kept;
    return made;
  };

  /** Names each node: its kind and the message it is of. `idOf` gives a stored question the id it was sent under. */
  const named = (items, idOf) => {
    const taken = new Map();
    let below = '';
    const keys = items
      .map((item) => {
        const bubble = bubbleOf(item);
        const id = bubble.attrs?.['data-id'] ?? item.children?.[0]?.attrs?.['data-id'];
        const name = classesOf(bubble)[0] ?? '';
        // Cards and the work on an answer are no messages and carry their own names.
        const { 'data-deck': deck, 'data-run': run } = item.attrs ?? {};
        if (deck !== undefined || run !== undefined) return { name, id: deck === undefined ? `run ${run}` : `deck ${deck}` };
        return { name, id: id === undefined ? '' : idOf(id) };
      })
      .reverse()
      .map(({ name, id }) => {
        // A date is that of the message under it.
        if (name !== 'ts') below = id;
        return `${name}:${name === 'ts' ? below : id}`;
      })
      .reverse();
    return items.map((item, at) => {
      const count = taken.get(keys[at]) ?? 0;
      taken.set(keys[at], count + 1);
      return { item, key: count === 0 ? keys[at] : `${keys[at]}#${count}` };
    });
  };

  /** The pairs that lead to `node`, from the row of the list down to it. */
  const pathTo = (held, node) => {
    if (held.node === node) return [held];
    for (const kid of held.kids) {
      const below = pathTo(kid, node);
      if (below !== null) return [held, ...below];
    }
    return null;
  };

  const drop = (node) => {
    const all = [...msgs.children];
    const at = all.indexOf(node);
    if (at < 0) return;
    if (all[at + 1]?.classList.contains('fold')) all[at + 1].remove();
    node.remove();
  };

  return {
    /** Draws the list. */
    sync(items, idOf) {
      const old = new Map(entries.filter(({ held }) => held.node.parentNode === msgs).map((entry) => [entry.key, entry.held]));
      const was = new Set([...old.values()].map((held) => held.node));
      entries = named(items, idOf).map(({ item, key }) => {
        const held = old.get(key);
        return { key, held: held === undefined ? make(item) : bring(held, item) };
      });
      const now = new Set(entries.map(({ held }) => held.node));
      for (const node of [...msgs.children]) {
        if (was.has(node) && !now.has(node)) drop(node);
        else if (!now.has(node) && !node.matches(GUESTS)) node.remove();
      }
      const standing = [...msgs.children].filter((node) => now.has(node));
      let next = null;
      for (const { held } of [...entries].reverse()) {
        if (standing.at(-1) === held.node) standing.pop();
        else {
          const at = standing.indexOf(held.node);
          if (at >= 0) standing.splice(at, 1);
          msgs.insertBefore(held.node, next);
        }
        next = held.node;
      }
    },
    /**
     * Puts the reaction `item` on `node`, a bubble of the list or a card in one, in place of the one it holds, or takes
     * that one away for null. Nothing else in it is touched, so a reveal under way goes on.
     */
    mark(node, item) {
      let path = null;
      for (const { held } of entries) if ((path = pathTo(held, node)) !== null) break;
      if (path === null) return null;
      const host = path.at(-1);
      const old = host.kids.find((kid) => classesOf(kid.item)[0] === 'rmk');
      if (old !== undefined) host.node.removeChild(old.node);
      const made = item === null ? null : make(item);
      if (made !== null) host.node.appendChild(made.node);
      host.kids = [...host.kids.filter((kid) => kid !== old), ...(made === null ? [] : [made])];
      // What the boxes around it are said to hold follows, so the next draw finds the page as described.
      for (const held of path.reverse()) held.item = { ...held.item, children: held.kids.map((kid) => kid.item) };
      return made?.node ?? null;
    },
    /** Empties the list for another chat. */
    clear() {
      entries = [];
      msgs.replaceChildren();
    },
  };
}
