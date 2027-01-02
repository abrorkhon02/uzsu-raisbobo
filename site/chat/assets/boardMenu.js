// A short list to choose from on a board, in the look of the app's task menu: a window at its button with a mouse on a
// window with room, else one of the page's sheets.

import { glyph, make, sheetFrame } from './formSheet.js?v=8c4e6ea50aeb';
import { spendTap, takeOff } from './motion.js?v=3b9f05f6c709';
import { finePointer } from './taskParts.js?v=28c61287d975';

const EDGE = 8;

/** `moved()` follows every opening and closing. */
export function boardMenu({ root, reduced, webApp, moved }) {
  let open = null;

  const close = ({ exit, refocus = true } = {}) => {
    if (open === null) return;
    const was = open;
    open = null;
    if (was.frame !== undefined) was.frame.leave(exit);
    else {
      takeOff(was.layer);
      spendTap(root);
    }
    was.under.inert = false;
    moved();
    if (refocus) was.anchor?.focus?.({ preventScroll: true });
  };

  /** `items` are `{ name, on?, value?, run }`. */
  const show = ({ title, items, anchor, under }) => {
    close({ refocus: false });
    const nodes = items.map((item, at) =>
      make(
        'button',
        { type: 'button', class: 'ta-item', role: item.on === undefined ? 'menuitem' : 'menuitemradio', ...(item.on === undefined ? {} : { 'aria-checked': String(item.on) }), 'data-at': String(at), title: item.name },
        make('span', { class: 'ta-grow' }, item.name),
        ...(item.value === undefined ? [] : [make('span', { class: 'ta-val' }, String(item.value))]),
        make('span', { class: 'ta-tick' }, ...(item.on === true ? [glyph('tick', 15)] : [])),
      ),
    );
    const list = make('div', { class: 'ta-list', role: 'menu', 'aria-label': title }, ...nodes);
    const press = (event) => {
      const button = event.target.closest('[data-at]');
      if (button === null) return;
      const item = items[Number(button.dataset.at)];
      close({ refocus: false });
      item.run();
    };
    const arrows = (event) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab'].includes(event.key)) return;
      if (event.key === 'Tab') {
        if (open?.frame === undefined) {
          event.preventDefault();
          close();
        }
        return;
      }
      event.preventDefault();
      const from = nodes.indexOf(document.activeElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? nodes.length - 1 : from < 0 ? 0 : (from + step + nodes.length) % nodes.length;
      nodes[next]?.focus({ preventScroll: true });
    };
    const first = () => (nodes.find((node) => node.getAttribute('aria-checked') === 'true') ?? nodes[0])?.focus({ preventScroll: true });
    under.inert = true;
    if (finePointer() && root.getBoundingClientRect().width >= 560) {
      const window_ = make('div', { class: 'ta-menu bd-menu' }, list);
      const layer = make('div', { class: 'ta-layer' }, window_);
      layer.addEventListener('pointerdown', (event) => event.stopPropagation());
      layer.addEventListener('click', (event) => {
        event.stopPropagation();
        if (event.target === layer) close();
        else press(event);
      });
      layer.addEventListener('keydown', arrows);
      root.append(layer);
      const frame = root.getBoundingClientRect();
      const box = anchor.getBoundingClientRect();
      const left = Math.max(EDGE, Math.min(box.left - frame.left, frame.width - window_.offsetWidth - EDGE));
      window_.style.left = `${Math.round(left)}px`;
      window_.style.top = `${Math.round(Math.max(EDGE, Math.min(box.bottom - frame.top + 6, frame.height - window_.offsetHeight - EDGE)))}px`;
      open = { layer, under, anchor };
      moved();
      first();
      return;
    }
    const frame = sheetFrame({ root, title, content: list, reduced, webApp, cls: 'ta-sheet choice', close: (exit) => close({ exit }) });
    frame.sheet.addEventListener('click', press);
    frame.sheet.addEventListener('keydown', arrows);
    open = { frame, under, anchor };
    moved();
    first();
  };

  return {
    open: show,
    close,
    isOpen: () => open !== null,
    stops: () => open?.frame?.stops() ?? null,
  };
}
