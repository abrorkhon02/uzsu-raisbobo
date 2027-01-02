// What the two feedback pages share, the form and "My cases": the words both say, the page over the chat, its movement,
// the lines of errors and the question before something is lost. Trees are mounted by the Markdown module and fields are
// created here, so what a person writes reaches a page only as a field value or a text node.

import { el, icon } from './common.js?v=d2b1d9a14eb6';
import { mount } from './markdown.js?v=f8b54a388319';
import { CALM_MS, comeIn, ENTER, travel } from './motion.js?v=3b9f05f6c709';

/** How far the chat underneath gives way, as a share of the width, and how much it darkens: as for a thread. */
const UNDER = 0.24;
const SHADED = 'brightness(.6)';

export const KINDS = [
  ['IDEA', 'Idea', 'idea'],
  ['FEEDBACK', 'Feedback', 'chat'],
  ['PERSON', 'Working with someone', 'person'],
  ['COMPLIANCE', 'Compliance concern', 'scales'],
];
export const COUNTRIES = [
  ['DE', 'Germany'],
  ['UK', 'United Kingdom'],
  ['Global', 'UzSU Global'],
];
export const kindOf = (value) => KINDS.find(([kind]) => kind === value) ?? KINDS[1];
export const countryName = (value) => COUNTRIES.find(([country]) => country === value)?.[1] ?? '';

export const HOLDS_KEY = 'Take the access key out';
export const TOO_LONG = 'Too long';
export const NOT_SENT = 'Not sent. Try again.';
export const LIMIT = 'Too many today. Try later.';

export const button = (cls, action, children, attrs = {}) => el('button', { class: cls, type: 'button', 'data-action': action, ...attrs }, ...children);
export const make = (tree) => mount(document, tree);
/** An input or a text area, which `mount` does not build. */
export const field = (tag, attrs) => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
};

/** One feedback call; a failed one is answered with status 0. */
export const caller = (api) => async (op, fields = {}) => {
  try {
    return await api.feedback(op, fields);
  } catch {
    return { status: 0, body: null };
  }
};

/** The head of a page: the step back, named after where it leads, and the title. */
export const pageHead = (action, titleId) => el('header', { class: 'mhead' }, button('mback', action, [icon('back'), el('span', null, 'Chat')]), el('h2', { id: titleId }));

/** Shows an error line, or takes it away. */
export const line = (node, text) => {
  // Set only when it differs, so that a standing line is announced once.
  if (node.textContent !== (text ?? '')) node.textContent = text ?? '';
  node.hidden = text === null;
  // The chat keeps one live region: these lines are alerts only while they say something.
  if (text === null) node.removeAttribute('role');
  else node.setAttribute('role', 'alert');
};

/** The question before something is lost: the veil behind it, and two ways out. */
export const question = ({ titleId, head, text, stay: [stayAction, stayLabel], go: [goAction, goLabel] }) => [
  make(el('div', { class: 'fbscrim', 'data-action': stayAction })),
  make(
    el(
      'div',
      { class: 'dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      el('h2', { id: titleId }, head),
      ...(text === undefined ? [] : [el('p', null, text)]),
      el('div', { class: 'row2' }, button('mb sec', stayAction, [stayLabel]), button('mb dang', goAction, [goLabel])),
    ),
  ),
];

export const FADE = { transform: 'none', opacity: 0 };

/** A day as the server says it, `YYYY-MM-DD`, with its year only when that is not this one. */
export function dayOf(day) {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getUTCFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' };
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', ...year }).format(date);
}

/**
 * For a page that `run` is sliding in. Until it is there it takes no press but Back, and the page itself holds the focus
 * that `target` gets then, so that a second Enter presses nothing. Returns the call that says whether it is there.
 */
export function arrival(page, run, target) {
  const there = () => run?.playState !== 'running';
  if (there()) target.focus({ preventScroll: true });
  else {
    page.focus({ preventScroll: true });
    void run.finished.then(
      () => {
        if (document.activeElement === page) target.focus({ preventScroll: true });
      },
      // Left before it was there: the way back has placed the focus.
      () => {},
    );
  }
  return there;
}

/** How the layers of the pages come and go; `behind` is what a page slides over. */
export function movement({ behind, reduced }) {
  /** Shows or hides a layer; an interrupted move turns round from where it stands. */
  const layer = (node, show, away) => {
    node.turn = (node.turn ?? 0) + 1;
    const turn = node.turn;
    const was = node.hidden;
    const now = was ? null : globalThis.getComputedStyle?.(node);
    const from = now ? { transform: now.transform, opacity: now.opacity } : away;
    for (const running of node.getAnimations?.() ?? []) running.cancel();
    if (show) node.hidden = false;
    node.inert = !show;
    if ((!show && was) || typeof node.animate !== 'function') {
      node.hidden = !show;
      return;
    }
    const still = reduced();
    const to = show ? { transform: 'none', opacity: 1 } : away;
    const frames = still ? [{ opacity: was ? 0 : from.opacity }, { opacity: show ? 1 : 0 }] : [from, to];
    const timing = { fill: 'both', ...(still ? { duration: CALM_MS, easing: 'linear' } : {}) };
    // One that turns round is on the page already and goes on at once; one just put there is drawn first.
    const run = show && !was ? node.animate(frames, { ...ENTER, ...timing }) : travel(show, node, frames, timing);
    run.onfinish = () => {
      if (node.turn !== turn) return;
      if (!show) node.hidden = true;
      run.cancel();
    };
    return run;
  };

  /** Returns the run of the page's own movement, where the browser can animate. */
  const slide = (page, coming) => {
    const run = layer(page, coming, { transform: 'translateX(100%)', opacity: 1 });
    if (reduced()) return run;
    const flat = { transform: 'none', filter: 'none' };
    const under = { transform: `translateX(${-UNDER * 100}%)`, filter: SHADED };
    for (const node of behind) if (typeof node.animate === 'function') travel(coming, node, coming ? [flat, under] : [under, flat]);
    return run;
  };

  /** What a page shows next comes in from the side it lies on; `way` is 1 going further and -1 going back. */
  const swap = (nodes, way) => {
    const still = reduced();
    for (const node of nodes)
      if (typeof node.animate === 'function') comeIn(node, still ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: `translateX(${way * 24}px)` }, { opacity: 1, transform: 'none' }], still ? { duration: CALM_MS, easing: 'linear' } : {});
  };

  return { layer, slide, swap };
}
