// The Settings page: a row for each thing Rais keeps or does for the person, with its state at the end. The page a row
// opens lies on top of this one, which stays underneath. It holds counts and states only, stored and logged nowhere.

import { el, icon } from './common.js?v=4c34d4c7f64a';
import { movement } from './feedbackShared.js?v=6d6645595df5';
import { mount } from './markdown.js?v=d7fb17a88e45';
import { whenOf } from './routines.js?v=b4a481aee919';

/** Each group with its rows as [name, glyph, label]. */
const GROUPS = [
  ['Runs by itself', [['brief', 'sun', 'Morning brief'], ['routines', 'clock', 'Routines'], ['reminders', 'bell', 'Reminders'], ['stickers', 'smile', 'Stickers from Rais']]],
  ['About you', [['memory', 'page', 'Memory'], ['details', 'person', 'My details'], ['people', 'team', 'People']]],
  ['More', [['skills', 'bolt', 'Skills'], ['cando', 'spark', 'What Rais can do'], ['cases', 'inbox', 'My feedback'], ['feedback', 'flag', 'Give feedback']]],
];

/** What the row says of itself, from the answer of the call `settings`; a row without one says nothing. */
const VALUES = {
  brief: ({ brief }) => (brief.on ? whenOf(brief.days, brief.time) : 'Off'),
  routines: ({ routines }) => `${routines} on`,
  reminders: ({ reminders }) => String(reminders),
  skills: ({ skills }) => String(skills),
  memory: ({ notes }) => (notes.enabled ? `${notes.count} ${notes.count === 1 ? 'note' : 'notes'}` : 'Off'),
};

const rowTree = ([name, glyph, label], waiting) => {
  const tile = el('span', { class: 'rtile', 'aria-hidden': 'true' }, ...(waiting ? [] : [icon(glyph, 18, '2')]));
  if (waiting) return el('span', { class: 'strow stwait', 'aria-hidden': 'true' }, tile, el('span', { class: 'stbar' }));
  if (name === 'stickers') return el('button', { class: 'strow', type: 'button', role: 'switch', 'data-action': 'st-switch', 'data-id': name }, tile, el('span', { class: 'stname' }, label), el('span', { class: 'sw', 'aria-hidden': 'true' }));
  return el('button', { class: 'strow', type: 'button', 'data-action': 'st-open', 'data-id': name }, tile, el('span', { class: 'stname' }, label), el('span', { class: 'stval' }), icon('chevron', 16, '2'));
};

/**
 * `api.routine('settings')` is the call; `behind` what the page slides over; `feedback()` whether feedback is on;
 * `plans()` what the server last said of this person planning routines, null while it has not; `go(name, row)` opens
 * the page of a row. `opened`, `moved` and `focusElse` are as for the other pages.
 */
export function settingsPage({ root, behind, api, reduced, feedback, plans, go, opened, moved, focusElse, failed }) {
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = make(el('section', { class: 'rtpage stpage', 'aria-labelledby': 'sttitle' }));
  page.hidden = true;
  page.append(
    make(el('header', { class: 'mhead' }, el('button', { class: 'mback', type: 'button', 'data-action': 'st-back' }, icon('back'), el('span', null, 'Chat')), el('h2', { id: 'sttitle' }, 'Settings'))),
    make(el('div', { class: 'mbody' })),
  );
  root.append(page);
  const title = page.querySelector('h2');
  title.setAttribute('tabindex', '-1');
  const body = page.querySelector('.mbody');

  const state = { open: false, covered: false, failed: false };
  /** The last answer, shown at once on the next opening while it is read anew. */
  let kept = null;
  let reads = 0;
  /** The read of `settings` under way. */
  let pending = null;
  /** What is drawn: rows are only built anew when others stand there, so that the pressed one stays the same node. */
  let shape = '';
  let opener = null;
  /** The row whose page was opened. */
  let pressed = null;

  const rowOf = (name) => [...body.querySelectorAll('[data-action]')].find((node) => node.dataset.id === name);

  /** 'row', 'wait' while it is not known whether this person has it, or null. */
  const standing = (name) => {
    if (name === 'cases' || name === 'feedback') return feedback() ? 'row' : null;
    // Shown only once the server says so, without a placeholder: most have no such row.
    if (name === 'people') return kept?.people === true ? 'row' : null;
    // Likewise: there is a switch only once there are stickers.
    if (name === 'stickers') return typeof kept?.stickers === 'boolean' ? 'row' : null;
    if (name !== 'brief' && name !== 'routines') return 'row';
    if (kept !== null) return kept[name] === undefined ? null : 'row';
    if (state.failed) return name === 'routines' && plans() === true ? 'row' : null;
    return plans() === false ? null : 'wait';
  };

  const groupTrees = () =>
    GROUPS.flatMap(([head, rows]) => {
      const shown = rows.map((row) => [row, standing(row[0])]).filter(([, as]) => as !== null);
      if (shown.length === 0) return [];
      const waits = shown.some(([, as]) => as === 'wait');
      return [
        el('h3', { class: 'sthead' }, head),
        el('div', { class: waits ? 'stcard mloading' : 'stcard', ...(waits ? { 'aria-busy': 'true' } : {}) }, ...shown.map(([row, as]) => rowTree(row, as === 'wait'))),
      ];
    });

  const draw = () => {
    if (!state.open) return;
    const next = JSON.stringify(GROUPS.flatMap(([, rows]) => rows.map(([name]) => standing(name))));
    if (next !== shape) {
      shape = next;
      const held = body.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      const top = body.scrollTop;
      body.replaceChildren(...groupTrees().map(make));
      body.scrollTop = top;
      if (held !== null) (rowOf(held) ?? title).focus({ preventScroll: true });
    }
    for (const row of body.querySelectorAll('[data-action="st-open"]')) row.querySelector('.stval').textContent = valueOf(row.dataset.id);
    body.querySelector('[data-action="st-switch"]')?.setAttribute('aria-checked', String(kept?.stickers === true));
  };

  const valueOf = (name) => {
    return kept === null ? '' : (VALUES[name]?.(kept) ?? '');
  };

  /** Shown as pressed at once; put back, and said, when the server did not take it. */
  const flip = async () => {
    const wanted = !kept.stickers;
    // A read under way was asked before this press and would paint the old state.
    reads += 1;
    pending = null;
    kept = { ...kept, stickers: wanted };
    draw();
    const reply = await api.routine('stickerswitch', { on: wanted });
    if (reply.status === 200 && reply.body?.on === wanted) return;
    if (kept.stickers === wanted) kept = { ...kept, stickers: !wanted };
    draw();
    failed();
  };

  /** `join` waits for a read already under way instead of asking again. */
  const load = ({ join = false } = {}) => {
    if (join && pending !== null) return pending;
    reads += 1;
    const turn = reads;
    pending = api.routine('settings', {}).then((reply) => {
      if (turn !== reads) return;
      pending = null;
      if (reply.status === 200 && typeof reply.body?.reminders === 'number') kept = reply.body;
      else state.failed = true;
      draw();
    });
    return pending;
  };

  /** Reads what has no answer yet, so that the first opening does not show rows that go away. */
  const ahead = () => {
    if (state.open) return;
    if (kept === null) void load({ join: true });
  };

  /** `still` shows the page at once, for a launch that names it. */
  const open = (from = null, { still = false } = {}) => {
    if (state.open) return;
    opened();
    // Opened by a typed command, the focus goes back to the field only with a mouse: a phone would bring its keyboard up.
    opener = from?.matches?.('textarea') && globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches !== true ? null : from;
    Object.assign(state, { open: true, covered: false, failed: false });
    pressed = null;
    draw();
    body.scrollTop = 0;
    if (still) Object.assign(page, { hidden: false, inert: false });
    else slide(page, true);
    moved();
    title.focus({ preventScroll: true });
    void load({ join: true });
  };

  const close = ({ refocus = true } = {}) => {
    if (!state.open) return true;
    state.open = false;
    slide(page, false);
    moved();
    if (!refocus) return true;
    if (opener?.isConnected === true) opener.focus({ preventScroll: true });
    if (opener === null || document.activeElement !== opener) focusElse();
    return true;
  };

  page.addEventListener('click', (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    if (target?.dataset.action === 'st-back') close();
    else if (target?.dataset.action === 'st-switch') void flip();
    else if (target?.dataset.action === 'st-open') {
      pressed = target.dataset.id;
      go(pressed, target);
    }
  });

  return {
    node: page,
    open,
    close,
    isOpen: () => state.open,
    ahead,
    /** For what a row says that arrives from elsewhere. */
    draw,
    /** A page lies on top, and this one takes no part; once it has gone, what it may have changed is read again. */
    cover: (covered) => {
      if (!state.open || covered === state.covered) return;
      state.covered = covered;
      page.inert = covered;
      // Later, since a way out of both pages closes this one right after.
      if (!covered)
        globalThis.queueMicrotask(() => {
          if (!state.open || state.covered) return;
          draw();
          void load();
        });
    },
    /** Back to the row whose page was open. */
    refocus: () => (rowOf(pressed) ?? title).focus({ preventScroll: true }),
    /** For Telegram's Back and Escape. */
    layers: [{ open: () => state.open, close: () => close() }],
  };
}
