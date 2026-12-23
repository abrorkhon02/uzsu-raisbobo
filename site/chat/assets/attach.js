// The composer's two parts for files: the tray of chosen files and the menu of the plus button.

import { trayItem } from './files.js?v=54dca3ed000a';

/** Draws the tray for the files given; chips are kept from one draw to the next, so only a new one enters. */
export function trayDrawing({ tray, trayslot, add, build, reduced, focusField, say }) {
  let trayTimer = 0;
  const drawnAs = new WeakMap();
  /** The refused files already told: each is told once, not again when its chat is shown again. */
  const told = new WeakSet();
  return (files) => {
    const refused = files.filter((file) => file.status === 'error' && !told.has(file));
    for (const file of refused) told.add(file);
    // Files refused together share one line, since a second write would replace the first before it is read.
    if (refused.length > 0) say(refused.map((file) => `${file.name}. ${file.error}`).join('. '));
    const active = document.activeElement;
    const heldAt = tray.contains(active) ? [...tray.children].findIndex((node) => node.contains(active)) : -1;
    const heldKey = heldAt < 0 ? null : tray.children[heldAt].dataset.id;
    window.clearTimeout(trayTimer);
    if (files.length === 0) {
      trayslot.classList.remove('on');
      // The chips stay while the tray closes over them.
      if (reduced()) tray.replaceChildren();
      else trayTimer = window.setTimeout(() => tray.replaceChildren(), 160);
      if (heldKey !== null) {
        if (add.disabled) focusField();
        else add.focus({ preventScroll: true });
      }
      return;
    }
    // A chip changes its width when its upload ends: a tray that stood at its end stays there, with the newest chip whole.
    const atEnd = tray.scrollWidth - tray.clientWidth - tray.scrollLeft <= 2;
    const old = new Map([...tray.children].map((node) => [node.dataset.id, node]));
    let added = false;
    const nodes = files.map((file) => {
      const drawn = `${file.status} ${file.pages ?? ''} ${file.url ?? ''}`;
      const kept = old.get(file.key);
      if (kept !== undefined && drawnAs.get(kept) === drawn) {
        kept.classList.remove('enter');
        return kept;
      }
      const [node] = build([trayItem(file)]);
      drawnAs.set(node, drawn);
      if (kept === undefined) {
        node.classList.add('enter');
        added = true;
      }
      return node;
    });
    for (const node of [...tray.children]) if (!nodes.includes(node)) node.remove();
    nodes.forEach((node, at) => {
      if (tray.children[at] !== node) tray.insertBefore(node, tray.children[at] ?? null);
    });
    trayslot.classList.add('on');
    if (added || atEnd) tray.scrollLeft = tray.scrollWidth;
    if (heldKey !== null && !tray.contains(document.activeElement)) {
      const next = nodes.find((node) => node.dataset.id === heldKey) ?? nodes[Math.min(heldAt, nodes.length - 1)];
      (next.querySelector('button') ?? add).focus({ preventScroll: true });
    }
  };
}

/**
 * The menu of the plus button; `opening` closes what else is open before it shows. On a touch screen a tap on the plus
 * or in the menu leaves the focus in the field: losing it would hide the phone keyboard and move the menu as it opens.
 */
export function attachMenu({ add, attach, field, reduced, opening, changed }) {
  let attachTimer = 0;
  const typing = () => document.activeElement === field && globalThis.matchMedia?.('(pointer:coarse)').matches === true;
  for (const node of [add, attach]) {
    node.addEventListener('mousedown', (event) => {
      if (typing()) event.preventDefault();
    });
  }
  const isOpen = () => add.getAttribute('aria-expanded') === 'true';
  const items = () => [...attach.querySelectorAll('button')].filter((node) => !node.hidden && !node.disabled);
  const close = () => {
    if (!isOpen()) return;
    add.setAttribute('aria-expanded', 'false');
    add.classList.remove('on');
    changed();
    attach.classList.add('leaving');
    attach.inert = true;
    attachTimer = window.setTimeout(() => {
      attach.hidden = true;
      attach.classList.remove('leaving');
    }, reduced() ? 120 : 100);
  };
  const open = () => {
    window.clearTimeout(attachTimer);
    opening();
    attach.classList.remove('leaving');
    attach.inert = false;
    attach.hidden = false;
    add.setAttribute('aria-expanded', 'true');
    add.classList.add('on');
    changed();
    if (!typing()) items()[0]?.focus({ preventScroll: true });
  };
  /** One step back: closes the menu and returns to the plus, or to the field that never lost the focus. */
  const back = () => {
    close();
    if (!typing()) add.focus({ preventScroll: true });
  };
  /** Takes a key pressed while the menu is open; true once nothing else is to act on it. */
  const key = (event) => {
    if (!isOpen()) return false;
    // Tab leaves the menu for what follows the plus; the arrows, Home and End move in it.
    if (event.key === 'Tab') {
      if (attach.contains(document.activeElement)) add.focus({ preventScroll: true });
      close();
      return false;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !(attach.contains(event.target) || event.target === add)) return false;
    const choices = items();
    const at = choices.indexOf(event.target);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = event.key === 'Home' || (at < 0 && step === 1) ? 0 : event.key === 'End' || at < 0 ? choices.length - 1 : (at + step + choices.length) % choices.length;
    event.preventDefault();
    choices[next].focus({ preventScroll: true });
    return true;
  };

  // Camera asks the device for a new picture, which only one held in the hand can give.
  attach.querySelector('[data-action="attach-camera"]').hidden = globalThis.matchMedia?.('(pointer:coarse)').matches !== true;

  return { isOpen, open, close, back, key };
}
