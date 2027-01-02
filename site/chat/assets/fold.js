// A person's own long message is shortened to its first lines, with a button that opens it in place.

import { appear, CURVE } from './motion.js?v=3b9f05f6c709';
import { el } from './common.js?v=7b3fe16f990a';

/** A text of more lines than this is shortened to the nine lines of `.cut`, so shortening always saves at least four. */
const LINES = 12;
const MORE = 'Show more';
const LESS = 'Show less';
/** The height of a message that opens or closes. */
const MOTION = { duration: 220, easing: CURVE };

/** A CSS length in pixels, 0 for anything else. */
const px = (value) => Number.parseFloat(value) || 0;

/** How many lines high a text is, read from the layout: all of it, also while only the first lines show. */
function linesOf(text) {
  const style = globalThis.getComputedStyle(text);
  return Math.round((text.scrollHeight - px(style.paddingTop) - px(style.paddingBottom)) / Number.parseFloat(style.lineHeight));
}

/**
 * The own texts of the list, typed or spoken. `fit` shortens the long ones after each draw, before the list is scrolled;
 * what the reader opened stays open until a reload. `clear` is the line below the header, `closeToEnd` takes a list
 * that stands almost at its end the rest of the way, `resized` follows a change of size and `settled` follows a tap.
 */
export function longTexts({ msgs, build, rows, reduced, clear, closeToEnd, resized, settled }) {
  /** The texts the reader opened, by `keyOf`. */
  const open = new Set();
  /** A question sent here keeps its own id for the whole visit, also once the server gives it another. */
  const keyOf = (action, id) => `${action}:${String(rows().find((row) => String(row.id) === id)?.localId ?? id)}`;
  let held = false;
  let frame = 0;
  /** The first child whose margin an opening froze. */
  let pinned = null;
  /** The texts whose size is followed. */
  const watched = new WeakSet();

  const texts = () => [
    ...[...msgs.querySelectorAll('.me[data-id]')].flatMap((message) => [...message.children].filter((node) => node.tagName === 'P').map((text) => ({ text, action: 'fold', id: message.dataset.id }))),
    ...[...msgs.querySelectorAll('.tr[data-id]')].map((text) => ({ text, action: 'fold-words', id: text.dataset.id })),
  ];
  const buttonOf = (text) => {
    const next = text.parentElement.children[[...text.parentElement.children].indexOf(text) + 1];
    return next?.classList.contains('fold') ? next : null;
  };
  const show = (text, button, opened) => {
    text.classList.toggle('cut', !opened);
    button.textContent = opened ? LESS : MORE;
    button.setAttribute('aria-expanded', String(opened));
  };

  /** Opens or closes one text. The top of its message stays where it is, or comes into view when it was above. */
  const toggle = (button, { instant = false } = {}) => {
    const all = [...button.parentElement.children];
    const text = all[all.indexOf(button) - 1];
    const message = text.classList.contains('tr') ? text : text.parentElement;
    const opening = text.classList.contains('cut');
    const above = () => message.getBoundingClientRect().top - msgs.getBoundingClientRect().top;
    const was = above();
    const from = text.offsetHeight;
    const key = keyOf(button.dataset.action, button.dataset.id);
    if (opening) open.add(key);
    else open.delete(key);
    msgs.classList.add('folding');
    // A short thread stands at its end by its first child's auto margin, which would give way to the text that opens.
    const first = msgs.firstElementChild;
    const margin = opening && first !== null ? globalThis.getComputedStyle(first).marginTop : '';
    if (px(margin) > 0) {
      first.style.marginTop = margin;
      pinned = first;
    } else if (!opening) pinned = null;
    show(text, button, opening);
    const done = () => {
      text.classList.remove('moving');
      text.classList.toggle('cut', !open.has(key));
      msgs.classList.remove('folding');
      settled();
    };
    if (!opening && was < clear) {
      msgs.scrollTop += above() - clear;
      // A few pixels short of the end, the last row would stay cut with no button to the latest.
      closeToEnd();
      done();
      appear([text], reduced() ? undefined : 150);
      return;
    }
    const to = text.offsetHeight;
    if (instant || reduced() || typeof text.animate !== 'function' || from === to) {
      done();
      return;
    }
    // A closing text stays unclipped by the shortened height until the animation has brought it there.
    text.classList.remove('cut');
    text.classList.add('moving');
    const run = text.animate([{ maxHeight: `${from}px` }, { maxHeight: `${to}px` }], MOTION);
    run.onfinish = done;
    run.oncancel = done;
  };

  /** A browser scrolls a shortened text to show what a search found in it, or while a selection is dragged past its end. */
  const scrolled = (text) => {
    const button = buttonOf(text);
    if (button === null || !text.classList.contains('cut') || text.scrollTop === 0) return;
    const deep = text.scrollTop;
    text.scrollTop = 0;
    if (held) return;
    toggle(button, { instant: true });
    msgs.scrollTop += deep;
  };

  /** Brings every own text in line with its height. Returns whether any changed. */
  const apply = () => {
    const found = texts().filter(({ text }) => !text.classList.contains('moving'));
    // All heights are read before the first change, without the room at the end of the words for the time, which can take a
    // line of its own. A list that stood at its end is put back there.
    const top = msgs.scrollTop;
    msgs.classList.add('measuring');
    const long = found.map(({ text }) => linesOf(text) > LINES);
    msgs.classList.remove('measuring');
    if (msgs.scrollTop !== top) msgs.scrollTop = top;
    let changed = false;
    found.forEach(({ text, action, id }, at) => {
      let button = buttonOf(text);
      if (!long[at]) {
        if (button === null) return;
        button.remove();
        text.classList.remove('cut');
        changed = true;
        return;
      }
      // A question sent here has a new id once it is stored.
      button?.setAttribute('data-id', id);
      if (button === null) {
        [button] = build([el('button', { class: 'fold', type: 'button', 'data-action': action, 'data-id': id }, MORE)]);
        const siblings = [...text.parentElement.children];
        text.parentElement.insertBefore(button, siblings[siblings.indexOf(text) + 1] ?? null);
        text.addEventListener('scroll', () => scrolled(text));
        changed = true;
      }
      show(text, button, open.has(keyOf(action, id)));
    });
    return changed;
  };

  // A change of width or of the text's size measures again.
  const observer =
    typeof globalThis.ResizeObserver === 'function'
      ? new globalThis.ResizeObserver(() => {
          globalThis.cancelAnimationFrame(frame);
          frame = globalThis.requestAnimationFrame(() => {
            if (apply()) resized();
          });
        })
      : null;

  msgs.addEventListener('pointerdown', () => {
    held = true;
  });
  for (const type of ['pointerup', 'pointercancel']) {
    document.addEventListener(type, () => {
      held = false;
    });
  }

  return {
    fit() {
      // A draw while a text is open keeps the frozen margin, else a short thread would move under its reader.
      const first = msgs.firstElementChild;
      if (pinned !== null && first !== null && first !== pinned && pinned.style.marginTop) {
        first.style.marginTop = pinned.style.marginTop;
        pinned.style.marginTop = '';
        pinned = first;
      }
      apply();
      for (const { text } of texts()) {
        if (watched.has(text)) continue;
        watched.add(text);
        observer?.observe(text);
      }
    },
    /** Whether an open text keeps the margin of `node`. */
    holds: (node) => node === pinned,
    toggle,
  };
}
