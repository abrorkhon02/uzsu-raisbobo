// A picture in full: over the whole window on a dark ground, fitted, from the file the page holds. Two fingers or a
// double tap zoom it, a swipe or the arrow keys go to the next one, and a tap beside it closes it.

import { el, icon, keepsVertical } from './common.js?v=d2b1d9a14eb6';
import { takeOff } from './motion.js?v=3b9f05f6c709';

const DOUBLE_ZOOM = 2.5;
const MAX_ZOOM = 6;
/** Two taps closer in time and place than this are one double tap. */
const DOUBLE_MS = 300;
const DOUBLE_PX = 30;
/** A finger that travels this far is moving the picture, not tapping it. */
const SLOP_PX = 8;
const SWIPE_PX = 48;

const button = (cls, label, glyph) => el('button', { class: `pv-b ${cls}`, type: 'button', 'aria-label': label }, icon(glyph, 24, '2'));

/** The one viewer of the chat. `root` is what it lies over, `build` mounts its tree, `changed` runs after it opened or closed. */
export function pictureViewer({ root, build, webApp, changed }) {
  let view = null;

  const distance = ([one, two]) => Math.hypot(one.x - two.x, one.y - two.y);
  const middle = ([one, two]) => ({ x: (one.x + two.x) / 2, y: (one.y + two.y) / 2 });

  /** A point of the window as seen from the middle of the stage, which the picture is centred on. */
  const fromMiddle = ({ x, y }) => {
    const box = view.stage.getBoundingClientRect();
    return { x: x - box.left - box.width / 2, y: y - box.top - box.height / 2 };
  };

  /** Writes where the picture stands; a zoomed one never leaves a gap between its edge and the window's. */
  const place = ({ animate = false } = {}) => {
    const { image, stage, zoom } = view;
    const room = (size, space) => Math.max(0, (size * zoom.scale - space) / 2);
    const clamp = (value, limit) => Math.min(limit, Math.max(-limit, value));
    zoom.x = clamp(zoom.x, room(image.offsetWidth, stage.clientWidth || 0));
    zoom.y = clamp(zoom.y, room(image.offsetHeight, stage.clientHeight || 0));
    image.classList.toggle('ease', animate);
    image.style.transform = zoom.scale === 1 ? '' : `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;
    view.node.classList.toggle('zoomed', zoom.scale > 1);
  };

  /** Scales to `scale` with the part of the picture under `from` moving to `to`. */
  const scaleTo = (scale, from, to = from, at = view.zoom) => {
    const next = Math.min(MAX_ZOOM, Math.max(1, scale));
    const part = { x: (from.x - at.x) / at.scale, y: (from.y - at.y) / at.scale };
    Object.assign(view.zoom, { scale: next, x: to.x - part.x * next, y: to.y - part.y * next });
  };

  const show = (at) => {
    const { pictures } = view;
    view.at = (at + pictures.length) % pictures.length;
    const picture = pictures[view.at];
    view.image.setAttribute('src', picture.src);
    view.image.setAttribute('alt', picture.name);
    view.node.setAttribute('aria-label', picture.name);
    if (view.count !== null) view.count.textContent = `${view.at + 1} of ${pictures.length}`;
    Object.assign(view.zoom, { scale: 1, x: 0, y: 0 });
    view.tapped = null;
    place();
  };

  const step = (by) => view !== null && view.pictures.length > 1 && show(view.at + by);

  const keyed = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    step(event.key === 'ArrowRight' ? 1 : -1);
  };

  const close = () => {
    if (view === null) return;
    const { node, from } = view;
    view = null;
    takeOff(node);
    document.removeEventListener('keydown', keyed);
    keepsVertical(webApp, false, 'viewer');
    changed();
    from()?.focus({ preventScroll: true });
  };

  /** Follows the fingers: two of them zoom, one moves a zoomed picture or pulls the next one in. */
  const gestures = (stage) => {
    const fingers = new Map();
    let start = null;
    let pinch = null;

    const begin = () => {
      const points = [...fingers.values()];
      pinch = points.length > 1 ? { distance: distance(points), at: { ...view.zoom }, from: fromMiddle(middle(points)) } : null;
      start = points.length === 1 ? { ...points[0], at: { ...view.zoom } } : null;
    };

    stage.addEventListener('pointerdown', (event) => {
      if (view === null || event.button > 0) return;
      if (fingers.size === 0) view.moved = false;
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      begin();
    });
    stage.addEventListener('pointermove', (event) => {
      if (view === null || !fingers.has(event.pointerId)) return;
      // A mouse whose button came up out of reach drags no longer.
      if (event.pointerType === 'mouse' && event.buttons === 0) return lift(event);
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const points = [...fingers.values()];
      if (pinch !== null && points.length > 1) {
        view.moved = true;
        scaleTo((pinch.at.scale * distance(points)) / (pinch.distance || 1), pinch.from, fromMiddle(middle(points)), pinch.at);
        return place();
      }
      if (start === null) return;
      const across = points[0].x - start.x;
      const down = points[0].y - start.y;
      if (!view.moved && Math.hypot(across, down) <= SLOP_PX) return;
      view.moved = true;
      if (view.zoom.scale > 1) {
        Object.assign(view.zoom, { x: start.at.x + across, y: start.at.y + down });
        return place();
      }
      if (view.pictures.length > 1) view.image.style.transform = `translateX(${across}px)`;
    });
    const lift = (event) => {
      if (view === null || !fingers.delete(event.pointerId)) return;
      // The finger that stays after a zoom moves the picture on from where it is.
      if (fingers.size > 0) return begin();
      const across = start === null ? 0 : event.clientX - start.x;
      const down = start === null ? 0 : event.clientY - start.y;
      start = null;
      pinch = null;
      if (view.zoom.scale === 1 && event.type === 'pointerup' && Math.abs(across) > SWIPE_PX && Math.abs(across) > Math.abs(down)) step(across < 0 ? 1 : -1);
      else place({ animate: true });
    };
    stage.addEventListener('pointerup', lift);
    stage.addEventListener('pointercancel', lift);

    stage.addEventListener('click', (event) => {
      if (view === null) return;
      // The click that ends a drag is no tap.
      if (view.moved) return void (view.moved = false);
      if (event.target !== view.image) return close();
      const tap = { at: Date.now(), x: event.clientX ?? 0, y: event.clientY ?? 0 };
      const last = view.tapped;
      view.tapped = tap;
      if (last === null || tap.at - last.at > DOUBLE_MS || Math.hypot(tap.x - last.x, tap.y - last.y) > DOUBLE_PX) return;
      view.tapped = null;
      if (view.zoom.scale > 1) Object.assign(view.zoom, { scale: 1, x: 0, y: 0 });
      else scaleTo(DOUBLE_ZOOM, fromMiddle(tap));
      place({ animate: true });
    });
  };

  /** Opens `pictures`, each `{ src, name }`, at the one of index `at`. `from()` gives the control the focus returns to. */
  const open = (pictures, at, from) => {
    if (view !== null || pictures.length === 0) return;
    const many = pictures.length > 1;
    const [node] = build([
      el(
        'div',
        { class: 'pv', role: 'dialog' },
        el('div', { class: 'pv-stage' }, el('img', { class: 'pv-img', src: pictures[at].src, alt: '' })),
        ...(many ? [el('p', { class: 'pv-n', role: 'status' })] : []),
        button('pv-x', 'Close picture', 'close'),
        ...(many ? [button('pv-prev', 'Previous picture', 'back'), button('pv-next', 'Next picture', 'chevron')] : []),
      ),
    ], pictures.map(({ src }) => src));
    const stage = node.querySelector('.pv-stage');
    const image = node.querySelector('.pv-img');
    image.setAttribute('draggable', 'false');
    node.setAttribute('aria-modal', 'true');
    view = { pictures, at, from, node, stage, image, count: node.querySelector('.pv-n'), zoom: { scale: 1, x: 0, y: 0 }, tapped: null, moved: false };
    node.querySelector('.pv-x').addEventListener('click', close);
    node.querySelector('.pv-prev')?.addEventListener('click', () => step(-1));
    node.querySelector('.pv-next')?.addEventListener('click', () => step(1));
    gestures(stage);
    root.appendChild(node);
    document.addEventListener('keydown', keyed);
    keepsVertical(webApp, true, 'viewer');
    show(at);
    changed();
    node.querySelector('.pv-x').focus({ preventScroll: true });
  };

  return {
    open,
    close,
    isOpen: () => view !== null,
    /** The controls Tab goes round, null while it is closed. */
    stops: () => (view === null ? null : [...view.node.querySelectorAll('button')]),
  };
}
