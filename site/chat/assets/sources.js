// The sources of an answer: the quiet line under it, and what a press on the line or on a number opens. The whole list is
// a sheet on a phone and a popover from POPOVER_FROM up; a number opens a small card at it, at any width. Rows are read
// from the answer's own line on the page, so a list that was drawn again stays right.

import { el, icon } from './common.js?v=4c3843422647';
import { linkOf, openLink, webAddress } from './links.js?v=52288b8c5115';
import { link, mount, numberOf, sourcesOf } from './markdown.js?v=aba878d04be6';

const POPOVER_FROM = '(min-width: 560px)';
/** Room between a popover and the window's edges, and between it and what opened it. */
const EDGE = 12;
const GAP = 8;
/** A press held this long, or moved this far, is a selection or a scroll and not a tap. */
const HELD_MS = 500;
const MOVED_PX = 10;
/** How long a sheet and a popover take to leave, as sources.css draws it. */
const SHEET_OUT_MS = 180;
const POPOVER_OUT_MS = 120;
const NOTION = ['notion.so', 'notion.com', 'notion.site'];
/** What holds one answer and its line: a chat bubble, the answer of a thread, the answer page. */
const ANSWER = '.ai, .ans, #app';

/** Where a source leads, as its second line says it. */
function siteOf(address) {
  const host = new URL(address).hostname;
  if (NOTION.some((domain) => host === domain || host.endsWith(`.${domain}`))) return { kind: 'file', site: 'UzSU page' };
  return { kind: 'globe', site: host.replace(/^www\./, '') };
}

const tile = (kind) => el('span', { class: 'src-tile', 'aria-hidden': 'true' }, icon(kind, 18));

/** The second line of a source, left out where the title already says it. */
const under = (title, site) => (title.toLowerCase().replace(/^www\./, '') === site.toLowerCase() ? [] : [site]);

const words = (title, site) => el('span', { class: 'src-text' }, el('span', { class: 'src-title' }, title), ...under(title, site).map((line) => el('span', { class: 'src-site' }, line)));

/**
 * The line under an answer for its sources, `{ title, url }` in number order; null without one. One source is a link with
 * its title. More are a button that opens the list, which the links behind it hold.
 */
export function sourceRow(sources) {
  if (!Array.isArray(sources)) return null;
  const shown = sources.filter((source) => typeof source?.url === 'string' && typeof source.title === 'string' && webAddress(source.url) !== null);
  if (shown.length === 0) return null;
  if (shown.length === 1) {
    const [{ title, url }] = shown;
    const { kind, site } = siteOf(url);
    const anchor = link(url, [tile(kind), words(title || site, site), icon('out', 16)]);
    return el('div', { class: 'src one' }, { ...anchor, attrs: { ...anchor.attrs, class: 'src-line solo', 'aria-label': ['Source', title || site, ...under(title || site, site)].join(', ') } });
  }
  return el(
    'div',
    { class: 'src' },
    el(
      'button',
      { class: 'src-line', type: 'button', 'data-action': 'sources', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
      el('span', { class: 'src-stack', 'aria-hidden': 'true' }, ...shown.slice(0, 3).map((source) => tile(siteOf(source.url).kind))),
      el('span', { class: 'src-count' }, `${shown.length} sources`),
      icon('chevron', 16),
    ),
    el('span', { class: 'src-list' }, ...shown.map((source) => link(source.url, [source.title]))),
  );
}

/** The sources of the line in `answer`, as it holds them. */
function listed(answer) {
  return [...(answer.querySelector('.src')?.querySelectorAll('a') ?? [])].map((anchor) => {
    const url = anchor.getAttribute('href') ?? anchor.getAttribute('data-url');
    const title = (anchor.querySelector('.src-title') ?? anchor).textContent;
    return { url, title: title || siteOf(url).site };
  });
}

/** One row of the list, a link to the source. `number` is drawn on its tile; null where the text has no numbers. */
function rowOf({ title, url }, number) {
  const { kind, site } = siteOf(url);
  const anchor = link(url, [
    el('span', { class: 'src-mark' }, tile(kind), ...(number === null ? [] : [el('span', { class: 'src-num', 'aria-hidden': 'true' }, String(number))])),
    words(title, site),
    icon('out', 16),
  ]);
  const name = [...(number === null ? [] : [`Source ${number}`]), title, ...under(title, site)].join(', ');
  return el('li', null, { ...anchor, attrs: { ...anchor.attrs, class: 'src-row', 'aria-label': name } });
}

/**
 * The sheet and the popover of one page, added to `host` while open. `press(event)` takes a click or a key of the page and
 * says whether it was for the sources. `changed()` runs as something opens or closes, so the page can hold what is behind
 * a sheet and show Telegram's Back.
 */
export function sourceLayers({ host, webApp, changed = () => {} }) {
  /** What is open: its layer, its dialog, the control that opened it and where that stands. Null while nothing is. */
  let open = null;
  /** The press a click ends: where and when it began, and what was selected then. */
  let down = null;
  const selected = () => String(document.getSelection() ?? '');

  /** Where `trigger` stands, to find it again in a list that was drawn anew. */
  const placeOf = (trigger) => {
    const answer = trigger.closest(ANSWER);
    return { id: answer.dataset.id, index: [...answer.querySelectorAll('.cite, .src-line')].indexOf(trigger) };
  };
  const refocus = ({ trigger, place }) => {
    const node = host.contains(trigger) ? trigger : [...host.querySelectorAll(ANSWER)].find((answer) => answer.dataset.id === place.id)?.querySelectorAll('.cite, .src-line')[place.index];
    node?.focus({ preventScroll: true });
  };

  /** Closes what is open. `back` returns the focus to what opened it. */
  const close = (back = true) => {
    if (open === null) return;
    const gone = open;
    open = null;
    gone.trigger.setAttribute('aria-expanded', 'false');
    gone.layer.classList.add('leaving');
    window.setTimeout(() => gone.layer.remove(), gone.popover ? POPOVER_OUT_MS : SHEET_OUT_MS);
    // What was held behind a sheet is freed before the focus goes back into it.
    changed();
    if (back) refocus(gone);
  };

  /** Puts the popover above what opened it, or below where there is no room, and never over the composer. */
  const position = (dialog, layer, trigger) => {
    const box = layer.getBoundingClientRect();
    const at = trigger.getBoundingClientRect();
    const left = Math.max(EDGE, Math.min(at.left - box.left - EDGE, box.width - dialog.offsetWidth - EDGE));
    const composer = host.querySelector('.composer');
    const floor = (composer === null || composer.hidden ? box.height : composer.getBoundingClientRect().top - box.top) - GAP;
    const above = at.top - box.top - GAP - dialog.offsetHeight;
    const up = above >= GAP;
    dialog.style.left = `${left}px`;
    dialog.style.top = `${up ? above : Math.max(GAP, Math.min(at.bottom - box.top + GAP, floor - dialog.offsetHeight))}px`;
    dialog.style.transformOrigin = `${at.left - box.left - left + at.width / 2}px ${up ? '100%' : '0'}`;
  };

  /** Opens the sources `numbers` names, counted from 1, at `trigger`; all of them when it names none. */
  const show = (trigger, numbers) => {
    const answer = trigger.closest(ANSWER);
    const all = answer === null ? [] : listed(answer);
    const numbered = numbers === null && answer?.querySelector('.cite') !== null;
    const rows = numbers === null ? all.map((source, index) => rowOf(source, numbered ? index + 1 : null)) : numbers.filter((n) => n <= all.length).map((n) => rowOf(all[n - 1], null));
    if (rows.length === 0) return;
    close(false);
    const popover = numbers !== null || globalThis.matchMedia?.(POPOVER_FROM).matches === true;
    const list = el('ul', { class: 'src-rows' }, ...rows);
    const tree = popover
      ? el('div', { class: numbers === null ? 'src-layer pop' : 'src-layer pop card' }, el('div', { class: 'src-pop', role: 'dialog', 'aria-label': 'Sources' }, list))
      : el(
          'div',
          { class: 'src-layer' },
          el('div', { class: 'src-scrim' }),
          el(
            'div',
            { class: 'src-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Sources' },
            el('div', { class: 'src-grab', 'aria-hidden': 'true' }),
            el('div', { class: 'src-head' }, el('h2', null, `${rows.length} sources`), el('button', { class: 'src-x', type: 'button', 'aria-label': 'Close' }, el('i', null, icon('close', 18)))),
            list,
          ),
        );
    const layer = mount(document, tree);
    const dialog = layer.querySelector(popover ? '.src-pop' : '.src-sheet');
    const rowList = layer.querySelector('.src-rows');
    // Focused as a whole, so a screen reader starts at its name and Tab at its first control.
    dialog.setAttribute('tabindex', '-1');
    host.appendChild(layer);
    open = { layer, dialog, trigger, place: placeOf(trigger), popover };
    trigger.setAttribute('aria-expanded', 'true');

    /** The last row fades while more are below it. */
    const fade = () => dialog.classList.toggle('more', rowList.scrollTop + rowList.clientHeight < rowList.scrollHeight - 2);
    rowList.addEventListener('scroll', fade);
    fade();
    if (popover) position(dialog, layer, trigger);

    const follow = (address) => {
      close();
      void openLink(webApp, address);
    };
    // Events of the layer end here: the page's own handlers would follow a row's link a second time.
    layer.addEventListener('click', (event) => {
      event.stopImmediatePropagation();
      const address = linkOf(event);
      if (address !== null) {
        event.preventDefault();
        follow(address);
      } else if (event.target.closest('.src-x, .src-scrim') !== null) close();
    });
    layer.addEventListener('keydown', (event) => {
      const address = linkOf(event);
      if (address !== null) {
        event.preventDefault();
        event.stopImmediatePropagation();
        follow(address);
      } else if (popover && event.key === 'Tab') {
        // A popover is not held: Tab past its end closes it and goes on from what opened it.
        const stops = [...dialog.querySelectorAll('a')];
        if (event.shiftKey ? document.activeElement === stops[0] || document.activeElement === dialog : document.activeElement === stops.at(-1)) {
          event.preventDefault();
          close();
        }
      }
    });
    changed();
    dialog.focus({ preventScroll: true });
  };

  /** Whether a click ends a tap: a long press and a drag that selects text open nothing. A key is always one. */
  const tapped = (event) => {
    if (event.type !== 'click' || event.detail === 0 || down === null) return true;
    const now = selected();
    return !(Date.now() - down.at >= HELD_MS || Math.hypot(event.clientX - down.x, event.clientY - down.y) > MOVED_PX || (now !== '' && now !== down.selected));
  };

  const press = (event) => {
    const origin = event.target instanceof Element ? event.target : null;
    if (origin === null) return false;
    const number = numberOf(event);
    const trigger = number ?? (event.type === 'click' ? origin.closest('.src-line[aria-haspopup]') : null);
    if (open?.popover === true && event.type === 'click' && !open.layer.contains(origin)) {
      const again = open.trigger === trigger;
      close(again);
      if (again) return true;
      // As with the menus: a tap on a bubble only closes this one.
      if (trigger === null) return origin.closest('a, button, input, textarea') === null;
    }
    if (trigger === null) return false;
    event.preventDefault();
    if (tapped(event)) show(trigger, number === null ? null : sourcesOf(number));
    return true;
  };

  document.addEventListener(
    'pointerdown',
    (event) => {
      down = { x: event.clientX, y: event.clientY, at: Date.now(), selected: selected() };
    },
    true,
  );
  // A click the page's handlers do not see, as on the composer, closes a popover too.
  document.addEventListener('click', (event) => {
    if (open?.popover === true && !open.layer.contains(event.target) && !open.trigger.contains(event.target)) close(false);
  });
  // A popover belongs to the place it opened at.
  document.addEventListener(
    'scroll',
    (event) => {
      if (open?.popover === true && !open.layer.contains(event.target)) close();
    },
    true,
  );
  globalThis.addEventListener?.('resize', () => {
    if (open?.popover === true) close();
  });

  return {
    press,
    close,
    isOpen: () => open !== null,
    /** The controls of the open sheet in order, for the page to hold Tab inside; null while there is none. */
    stops: () => (open === null || open.popover ? null : [...open.dialog.querySelectorAll('button, a')]),
  };
}
