// What the run's card (work.js) and the action cards (cards.js) are drawn with: the nodes, the icons and the movements
// they share. Every word is set as text.
import { CURVE, GLIDE_MS } from './motion.js?v=ffc0f527e727';

const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  waiting: [['circle', { cx: '12', cy: '12', r: '7' }]],
  done: [['path', { d: 'M5 12.5l4.5 4.5L19 7.5' }]],
  failed: [['path', { d: 'M7 7l10 10M17 7L7 17' }]],
  you: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M10 9v6M14 9v6' }]],
  chev: [['path', { d: 'M9 6l6 6-6 6' }]],
  back: [['path', { d: 'M15 6l-6 6 6 6' }]],
  x: [['path', { d: 'M6 6l12 12M18 6L6 18' }]],
  up: [['path', { d: 'M12 19V5M6 11l6-6 6 6' }]],
  undo: [['path', { d: 'M9 14L4 9l5-5' }], ['path', { d: 'M4 9h10a6 6 0 0 1 0 12h-3' }]],
  alert: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 8v5M12 16.5h.01' }]],
  out: [['path', { d: 'M7 17L17 7M9 7h8v8' }]],
  dropped: [['path', { d: 'M7 12h10' }]],
  clock: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 7v5l3 2' }]],
  changed: [['path', { d: 'M19.5 9A8 8 0 0 0 5 8' }], ['path', { d: 'M5 4v4h4' }], ['path', { d: 'M4.5 15A8 8 0 0 0 19 16' }], ['path', { d: 'M19 20v-4h-4' }]],
  create: [['rect', { x: '4', y: '4', width: '16', height: '16', rx: '4' }], ['path', { d: 'M12 8.5v7M8.5 12h7' }]],
  date: [['rect', { x: '4', y: '5', width: '16', height: '15', rx: '3' }], ['path', { d: 'M4 10h16M9 3v4M15 3v4' }]],
  msg: [['path', { d: 'M21 4L3 11l7 3 3 7z' }], ['path', { d: 'M10 14l5-5' }]],
  arrow: [['path', { d: 'M5 12h14M13 6l6 6-6 6' }]],
  note: [['path', { d: 'M7 3h7l4 4v14H7z' }], ['path', { d: 'M14 3v4h4M10 12h5M10 16h5' }]],
  person: [['circle', { cx: '12', cy: '8', r: '4' }], ['path', { d: 'M4 21a8 8 0 0 1 16 0' }]],
};

/** Moves what `record` shows into `row`, the node the list keeps for it. A row that holds it already is not touched. */
export function rehome(record, row) {
  if (record.node === row) return;
  row.replaceChildren(...record.node.childNodes);
  record.node.remove();
  record.node = row;
}

/** The nodes and movements that the run's card and the action cards share. */
export function kit(doc, reduced) {
  const make = (tag, attrs, ...children) => {
    const node = doc.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    for (const child of children) node.appendChild(child);
    return node;
  };
  const words = (tag, attrs, value) => {
    const node = make(tag, attrs);
    node.textContent = value;
    return node;
  };
  const shape = (tag, attrs, ...children) => {
    const node = doc.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    for (const child of children) node.appendChild(child);
    return node;
  };
  const icon = (name, cls, size, width) =>
    shape('svg', { class: cls, width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, ...ICONS[name].map(([tag, attrs]) => shape(tag, attrs)));
  const chev = () => icon('chev', 'chev', '14', '2.5');
  /** Six rays in two interleaved halves, for the step under way. */
  const star = () => {
    const at = (degrees, radius) => [10 + radius * Math.sin((degrees * Math.PI) / 180), 10 - radius * Math.cos((degrees * Math.PI) / 180)].map((value) => value.toFixed(2));
    const half = (list) =>
      shape('g', {}, ...list.map((degrees) => {
        const [[x1, y1], [x2, y2]] = [at(degrees, 2.6), at(degrees, 8)];
        return shape('line', { x1, y1, x2, y2 });
      }));
    return shape('svg', { class: 'star', width: '18', height: '18', viewBox: '0 0 20 20', 'aria-hidden': 'true' }, half([0, 120, 240]), half([60, 180, 300]));
  };
  const fade = (node, ms = 200, delay = 0, y = 0) =>
    node?.animate?.(reduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: 'translateY(0)' }], { duration: reduced() ? 120 : ms, delay: reduced() ? 0 : delay, easing: CURVE, fill: 'backwards' });
  /** What follows `part` in `card`, at any depth. */
  const under = (part, card) => {
    const found = [];
    for (let at = part; at !== null && at !== card; at = at.parentElement) {
      const all = [...(at.parentElement?.children ?? [])];
      found.push(...all.slice(all.indexOf(at) + 1));
    }
    return found;
  };
  /**
   * Runs `change`, which gives `card` another height. It has that height at once and the list moves what stands around
   * it; in the same time what is seen of a taller card opens downwards and what follows `part` in it goes to its place.
   */
  const reshape = (card, change, part = null) => {
    if (reduced() || typeof card.animate !== 'function') return change();
    const from = card.offsetHeight;
    const topOf = (node) => node.getBoundingClientRect().top - card.getBoundingClientRect().top;
    const lines = part === null ? [] : under(part, card).map((node) => ({ node, top: topOf(node) }));
    const result = change();
    const timing = { duration: GLIDE_MS, easing: CURVE };
    const more = card.offsetHeight - from;
    if (more >= 1) card.animate([{ clipPath: `inset(0 0 ${more}px 0 round 20px)` }, { clipPath: 'inset(0 0 0 0 round 20px)' }], timing);
    for (const { node, top } of lines) {
      const y = top - topOf(node);
      if (Math.abs(y) >= 1) node.animate([{ transform: `translateY(${y}px)` }, { transform: 'translateY(0)' }], timing);
    }
    return result;
  };
  const unfold = (button, part) => {
    const opens = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(opens));
    reshape(button.closest('.kard'), () => (part.hidden = !opens), part);
    if (opens) fade(part.firstElementChild);
    return opens;
  };

  return { make, words, shape, icon, chev, star, fade, reshape, unfold };
}
